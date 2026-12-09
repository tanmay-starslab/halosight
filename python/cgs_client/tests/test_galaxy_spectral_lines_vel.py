"""Tests for cgs_client.galaxy_spectral_lines_vel."""

from __future__ import annotations

import dataclasses
import math

import pytest

from cgs_client.galaxy_spectral_lines_vel import (
    C_KMS,
    FWHM_PER_DOPPLER_B,
    FWHM_PER_SIGMA,
    DopplerVelocitySummary,
    LineWidthSummary,
    compose_cosmological_and_peculiar_z,
    doppler_b_from_fwhm_kms,
    fwhm_from_doppler_b_kms,
    gaussian_fwhm_to_sigma,
    gaussian_sigma_to_fwhm,
    optical_velocity_from_z_kms,
    peculiar_velocity_from_redshifts_kms,
    radio_velocity_from_z_kms,
    relativistic_relative_velocity_kms,
    relativistic_velocity_from_z_kms,
    summarize_doppler_velocities,
    summarize_line_width,
    velocity_shift_between_redshifts_kms,
    z_from_optical_velocity_kms,
    z_from_radio_velocity_kms,
    z_from_relativistic_velocity_kms,
)


class TestOpticalVelocity:
    """Tests for FITS WCS-III optical velocity convention."""

    def test_known_values(self) -> None:
        assert optical_velocity_from_z_kms(0.0) == 0.0
        assert optical_velocity_from_z_kms(1.0) == pytest.approx(C_KMS, rel=1e-15)
        assert optical_velocity_from_z_kms(0.01) == pytest.approx(0.01 * C_KMS, rel=1e-15)
        assert optical_velocity_from_z_kms(-0.5) == pytest.approx(-0.5 * C_KMS, rel=1e-15)

    @pytest.mark.parametrize("z", [-0.9, -0.25, -1e-6, 0.0, 1e-12, 1e-4, 0.3, 1.5, 10.0])
    def test_round_trip(self, z: float) -> None:
        v_opt = optical_velocity_from_z_kms(z)
        z_rec = z_from_optical_velocity_kms(v_opt)
        assert z_rec == pytest.approx(z, rel=1e-13, abs=1e-15)

    @pytest.mark.parametrize(
        "bad_z",
        [-1.0, -1.5, float("nan"), float("inf"), float("-inf"), True, False, "0.1"],
    )
    def test_invalid_redshift_rejected(self, bad_z: object) -> None:
        with pytest.raises(ValueError):
            optical_velocity_from_z_kms(bad_z)  # type: ignore[arg-type]

    @pytest.mark.parametrize(
        "bad_v",
        [-C_KMS, -C_KMS - 1.0, float("nan"), float("inf"), float("-inf"), True, False],
    )
    def test_invalid_velocity_rejected(self, bad_v: object) -> None:
        with pytest.raises(ValueError):
            z_from_optical_velocity_kms(bad_v)  # type: ignore[arg-type]


class TestRadioVelocity:
    """Tests for FITS WCS-III radio velocity convention."""

    def test_known_values(self) -> None:
        assert radio_velocity_from_z_kms(0.0) == 0.0
        assert radio_velocity_from_z_kms(1.0) == pytest.approx(0.5 * C_KMS, rel=1e-15)
        assert radio_velocity_from_z_kms(3.0) == pytest.approx(0.75 * C_KMS, rel=1e-15)
        assert radio_velocity_from_z_kms(-0.5) == pytest.approx(-C_KMS, rel=1e-15)

    def test_asymptotic_bound_below_c(self) -> None:
        v_rad = radio_velocity_from_z_kms(1e6)
        assert v_rad < C_KMS
        assert v_rad == pytest.approx(C_KMS * (1e6 / (1.0 + 1e6)), rel=1e-15)

    @pytest.mark.parametrize("z", [-0.9, -0.25, -1e-6, 0.0, 1e-12, 1e-4, 0.3, 1.5, 10.0, 100.0])
    def test_round_trip(self, z: float) -> None:
        v_rad = radio_velocity_from_z_kms(z)
        z_rec = z_from_radio_velocity_kms(v_rad)
        assert z_rec == pytest.approx(z, rel=1e-13, abs=1e-15)

    @pytest.mark.parametrize(
        "bad_z",
        [-1.0, -2.0, float("nan"), float("inf"), float("-inf"), True, False],
    )
    def test_invalid_redshift_rejected(self, bad_z: object) -> None:
        with pytest.raises(ValueError):
            radio_velocity_from_z_kms(bad_z)  # type: ignore[arg-type]

    @pytest.mark.parametrize(
        "bad_v",
        [C_KMS, C_KMS + 10.0, float("nan"), float("inf"), float("-inf"), True, False],
    )
    def test_invalid_velocity_rejected(self, bad_v: object) -> None:
        with pytest.raises(ValueError):
            z_from_radio_velocity_kms(bad_v)  # type: ignore[arg-type]


class TestRelativisticVelocity:
    """Tests for exact special-relativistic Doppler velocity."""

    def test_known_values(self) -> None:
        assert relativistic_velocity_from_z_kms(0.0) == 0.0
        # At z = 1, (1+z)^2 = 4 -> beta = (4 - 1)/(4 + 1) = 3/5 = 0.6
        assert relativistic_velocity_from_z_kms(1.0) == pytest.approx(0.6 * C_KMS, rel=1e-15)
        # At z = -0.5, (1+z)^2 = 0.25 -> beta = -0.75 / 1.25 = -0.6
        assert relativistic_velocity_from_z_kms(-0.5) == pytest.approx(-0.6 * C_KMS, rel=1e-15)

    def test_small_z_cancellation_free(self) -> None:
        z_tiny = 1e-12
        v_rel = relativistic_velocity_from_z_kms(z_tiny)
        # To first order v_rel = c * z * (1 - z/2 + ...)
        assert v_rel == pytest.approx(C_KMS * z_tiny, rel=1e-11)
        z_rec = z_from_relativistic_velocity_kms(v_rel)
        assert z_rec == pytest.approx(z_tiny, rel=1e-13)

    def test_extreme_large_z_no_overflow(self) -> None:
        v_rel = relativistic_velocity_from_z_kms(1e160)
        assert math.isfinite(v_rel)
        assert v_rel == pytest.approx(C_KMS, rel=1e-15)

    @pytest.mark.parametrize("z", [-0.95, -0.5, -1e-7, 0.0, 1e-12, 1e-6, 0.01, 0.5, 1.0, 5.0, 20.0])
    def test_round_trip(self, z: float) -> None:
        v_rel = relativistic_velocity_from_z_kms(z)
        assert abs(v_rel) < C_KMS
        z_rec = z_from_relativistic_velocity_kms(v_rel)
        assert z_rec == pytest.approx(z, rel=1e-13, abs=1e-15)

    @pytest.mark.parametrize(
        "bad_z",
        [-1.0, -3.0, float("nan"), float("inf"), float("-inf"), True, False],
    )
    def test_invalid_redshift_rejected(self, bad_z: object) -> None:
        with pytest.raises(ValueError):
            relativistic_velocity_from_z_kms(bad_z)  # type: ignore[arg-type]

    @pytest.mark.parametrize(
        "bad_v",
        [
            C_KMS,
            -C_KMS,
            C_KMS + 1.0,
            -C_KMS - 1.0,
            float("nan"),
            float("inf"),
            float("-inf"),
            True,
            False,
        ],
    )
    def test_invalid_velocity_rejected(self, bad_v: object) -> None:
        with pytest.raises(ValueError):
            z_from_relativistic_velocity_kms(bad_v)  # type: ignore[arg-type]


class TestVelocityOrdering:
    """Verify v_rad < v_rel < v_opt for all z > 0 (and z < 0)."""

    @pytest.mark.parametrize("z", [1e-6, 1e-3, 0.05, 0.2, 0.5, 1.0, 2.5, 6.0, 15.0])
    def test_strict_ordering_positive_z(self, z: float) -> None:
        v_rad = radio_velocity_from_z_kms(z)
        v_rel = relativistic_velocity_from_z_kms(z)
        v_opt = optical_velocity_from_z_kms(z)
        assert 0.0 < v_rad < v_rel < v_opt

    @pytest.mark.parametrize("z", [-0.8, -0.5, -0.1, -1e-4])
    def test_strict_ordering_negative_z(self, z: float) -> None:
        v_rad = radio_velocity_from_z_kms(z)
        v_rel = relativistic_velocity_from_z_kms(z)
        v_opt = optical_velocity_from_z_kms(z)
        assert v_rad < v_rel < v_opt < 0.0

    def test_equality_at_zero(self) -> None:
        assert radio_velocity_from_z_kms(0.0) == 0.0
        assert relativistic_velocity_from_z_kms(0.0) == 0.0
        assert optical_velocity_from_z_kms(0.0) == 0.0


class TestCosmologicalPeculiarComposition:
    """Tests for Davis & Lineweaver (2004, Eq. 11) redshift composition."""

    @pytest.mark.parametrize("z_cosmo", [0.0, 0.01, 0.5, 2.0, 8.0])
    @pytest.mark.parametrize("v_pec_kms", [-50_000.0, -300.0, 0.0, 300.0, 50_000.0])
    @pytest.mark.parametrize("relativistic", [True, False])
    def test_exact_round_trip(self, z_cosmo: float, v_pec_kms: float, relativistic: bool) -> None:
        z_obs = compose_cosmological_and_peculiar_z(z_cosmo, v_pec_kms, relativistic=relativistic)
        v_rec = peculiar_velocity_from_redshifts_kms(z_obs, z_cosmo, relativistic=relativistic)
        assert v_rec == pytest.approx(v_pec_kms, rel=1e-13, abs=1e-9)

    def test_multiplicative_law_not_additive(self) -> None:
        z_cosmo = 1.0
        v_pec = 3000.0  # ~0.01 c
        z_obs = compose_cosmological_and_peculiar_z(z_cosmo, v_pec, relativistic=False)
        z_pec = v_pec / C_KMS
        # (1 + z_obs) = (1 + z_cosmo) * (1 + z_pec) -> z_obs = z_cosmo + (1 + z_cosmo) * z_pec
        assert z_obs == pytest.approx(z_cosmo + z_pec + z_cosmo * z_pec, rel=1e-15)
        assert z_obs != pytest.approx(z_cosmo + z_pec, rel=1e-3)

    def test_zero_peculiar_velocity_preserves_redshift(self) -> None:
        assert compose_cosmological_and_peculiar_z(1.234, 0.0) == pytest.approx(1.234, rel=1e-15)
        assert peculiar_velocity_from_redshifts_kms(1.234, 1.234) == 0.0

    def test_validation_errors(self) -> None:
        with pytest.raises(ValueError):
            compose_cosmological_and_peculiar_z(-1.0, 100.0)
        with pytest.raises(ValueError):
            compose_cosmological_and_peculiar_z(0.5, C_KMS, relativistic=True)
        with pytest.raises(ValueError):
            compose_cosmological_and_peculiar_z(0.5, -C_KMS, relativistic=False)
        with pytest.raises(ValueError):
            compose_cosmological_and_peculiar_z(
                0.5, 100.0, relativistic=1  # type: ignore[arg-type]
            )
        with pytest.raises(ValueError):
            peculiar_velocity_from_redshifts_kms(-1.0, 0.5)
        with pytest.raises(ValueError):
            peculiar_velocity_from_redshifts_kms(0.5, -1.0)
        with pytest.raises(ValueError):
            peculiar_velocity_from_redshifts_kms(0.5, 0.4, relativistic=0)  # type: ignore[arg-type]


class TestRelativeVelocities:
    """Tests for optical velocity shift and antisymmetric relativistic relative velocity."""

    def test_optical_velocity_shift_known_values(self) -> None:
        assert velocity_shift_between_redshifts_kms(0.5, 0.5) == 0.0
        assert velocity_shift_between_redshifts_kms(0.0, 0.1) == pytest.approx(
            0.1 * C_KMS, rel=1e-15
        )
        assert velocity_shift_between_redshifts_kms(1.0, 1.002) == pytest.approx(
            C_KMS * 0.002 / 2.0, rel=1e-15
        )
        assert velocity_shift_between_redshifts_kms(1.0, 0.998) == pytest.approx(
            -C_KMS * 0.002 / 2.0, rel=1e-15
        )

    @pytest.mark.parametrize(
        ("z1", "z2"),
        [
            (0.0, 0.0),
            (0.0, 0.5),
            (0.2, 0.2005),
            (0.5, 3.0),
            (-0.3, 1.2),
            (2.0, 10.0),
            (1e155, 2e155),
        ],
    )
    def test_relativistic_relative_velocity_exact_antisymmetry(self, z1: float, z2: float) -> None:
        v12 = relativistic_relative_velocity_kms(z1, z2)
        v21 = relativistic_relative_velocity_kms(z2, z1)
        assert v12 == -v21

    def test_relativistic_relative_reduces_to_single_z(self) -> None:
        for z in (-0.4, 0.0, 0.05, 1.0, 4.5):
            assert relativistic_relative_velocity_kms(0.0, z) == pytest.approx(
                relativistic_velocity_from_z_kms(z), rel=1e-15
            )

    def test_small_offset_agreement(self) -> None:
        z1 = 2.0
        z2 = 2.0 + 1e-6
        v_opt = velocity_shift_between_redshifts_kms(z1, z2)
        v_rel = relativistic_relative_velocity_kms(z1, z2)
        assert v_rel == pytest.approx(v_opt, rel=1e-6)

    def test_invalid_inputs_rejected(self) -> None:
        with pytest.raises(ValueError):
            velocity_shift_between_redshifts_kms(-1.0, 0.5)
        with pytest.raises(ValueError):
            velocity_shift_between_redshifts_kms(0.5, -1.0)
        with pytest.raises(ValueError):
            relativistic_relative_velocity_kms(-1.0, 0.5)
        with pytest.raises(ValueError):
            relativistic_relative_velocity_kms(0.5, float("nan"))


class TestLineWidths:
    """Tests for Gaussian FWHM, sigma, and Doppler b conversions."""

    def test_exact_constants(self) -> None:
        assert FWHM_PER_SIGMA == pytest.approx(2.3548200450309493, rel=1e-15)
        assert FWHM_PER_DOPPLER_B == pytest.approx(1.6651092223153954, rel=1e-15)
        assert FWHM_PER_SIGMA / FWHM_PER_DOPPLER_B == pytest.approx(math.sqrt(2.0), rel=1e-15)

    @pytest.mark.parametrize("fwhm", [0.1, 10.0, 100.0, 350.5, 5000.0])
    def test_fwhm_sigma_round_trip(self, fwhm: float) -> None:
        sigma = gaussian_fwhm_to_sigma(fwhm)
        assert sigma == pytest.approx(fwhm / 2.3548200450309493, rel=1e-14)
        assert gaussian_sigma_to_fwhm(sigma) == pytest.approx(fwhm, rel=1e-15)

    @pytest.mark.parametrize("fwhm_kms", [1.0, 25.0, 120.0, 1000.0])
    def test_fwhm_doppler_b_round_trip(self, fwhm_kms: float) -> None:
        b = doppler_b_from_fwhm_kms(fwhm_kms)
        sigma = gaussian_fwhm_to_sigma(fwhm_kms)
        assert b == pytest.approx(math.sqrt(2.0) * sigma, rel=1e-15)
        assert b == pytest.approx(fwhm_kms / 1.6651092223153954, rel=1e-14)
        assert fwhm_from_doppler_b_kms(b) == pytest.approx(fwhm_kms, rel=1e-15)

    @pytest.mark.parametrize(
        "bad",
        [0.0, -1.0, float("nan"), float("inf"), float("-inf"), True, False, "10"],
    )
    def test_invalid_widths_rejected(self, bad: object) -> None:
        with pytest.raises(ValueError):
            gaussian_fwhm_to_sigma(bad)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            gaussian_sigma_to_fwhm(bad)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            doppler_b_from_fwhm_kms(bad)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            fwhm_from_doppler_b_kms(bad)  # type: ignore[arg-type]


class TestSummaries:
    """Tests for frozen summary dataclasses and helper constructors."""

    def test_doppler_velocity_summary(self) -> None:
        summary = summarize_doppler_velocities(1.0)
        assert isinstance(summary, DopplerVelocitySummary)
        assert summary.redshift == 1.0
        assert summary.v_opt_kms == pytest.approx(C_KMS, rel=1e-15)
        assert summary.v_rad_kms == pytest.approx(0.5 * C_KMS, rel=1e-15)
        assert summary.v_rel_kms == pytest.approx(0.6 * C_KMS, rel=1e-15)
        assert summary.beta == pytest.approx(0.6, rel=1e-15)
        # gamma = 1 / sqrt(1 - 0.36) = 1 / 0.8 = 1.25
        assert summary.lorentz_gamma == pytest.approx(1.25, rel=1e-15)
        assert summary.lorentz_gamma**2 * (1.0 - summary.beta**2) == pytest.approx(1.0, rel=1e-14)

        with pytest.raises(dataclasses.FrozenInstanceError):
            summary.redshift = 2.0  # type: ignore[misc]

    def test_doppler_velocity_summary_large_z(self) -> None:
        summary = summarize_doppler_velocities(1e160)
        assert math.isfinite(summary.lorentz_gamma)
        assert summary.lorentz_gamma == pytest.approx(0.5e160, rel=1e-14)

    def test_line_width_summary_consistency(self) -> None:
        from_fwhm = summarize_line_width(fwhm_kms=100.0)
        from_sigma = summarize_line_width(sigma_kms=from_fwhm.sigma_kms)
        from_b = summarize_line_width(doppler_b_kms=from_fwhm.doppler_b_kms)

        assert isinstance(from_fwhm, LineWidthSummary)
        assert from_sigma.fwhm_kms == pytest.approx(from_fwhm.fwhm_kms, rel=1e-14)
        assert from_sigma.doppler_b_kms == pytest.approx(from_fwhm.doppler_b_kms, rel=1e-14)
        assert from_b.fwhm_kms == pytest.approx(from_fwhm.fwhm_kms, rel=1e-14)
        assert from_b.sigma_kms == pytest.approx(from_fwhm.sigma_kms, rel=1e-14)

        with pytest.raises(dataclasses.FrozenInstanceError):
            from_fwhm.fwhm_kms = 200.0  # type: ignore[misc]

    def test_line_width_summary_argument_validation(self) -> None:
        with pytest.raises(ValueError):
            summarize_line_width()
        with pytest.raises(ValueError):
            summarize_line_width(fwhm_kms=100.0, sigma_kms=40.0)
        with pytest.raises(ValueError):
            summarize_line_width(fwhm_kms=100.0, sigma_kms=40.0, doppler_b_kms=60.0)
        with pytest.raises(ValueError):
            summarize_line_width(fwhm_kms=-5.0)
