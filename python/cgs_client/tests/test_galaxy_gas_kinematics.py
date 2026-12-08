"""Unit tests for cgs_client.galaxy_gas_kinematics."""

from __future__ import annotations

import dataclasses
import math

import pytest

from cgs_client.galaxy_gas_kinematics import (
    DEFAULT_INTRINSIC_Q0,
    ROTATION_DOMINATED_THRESHOLD,
    TURBULENT_DISK_THRESHOLD,
    UBLER19_IONIZED_INTERCEPT_KMS,
    UBLER19_IONIZED_SLOPE_KMS,
    GalaxyKinematicsSummary,
    burkert10_asymmetric_drift_vc_kms,
    deproject_rotation_velocity_kms,
    inclination_from_axis_ratio_deg,
    rotational_support_v_over_sigma,
    summarize_galaxy_gas_kinematics,
    turbulent_disk_aspect_ratio,
    ubler19_ionized_sigma0_kms,
    velocity_dispersion_beam_smearing_corrected_kms,
)


class TestDeprojectRotationVelocity:
    """Tests for deproject_rotation_velocity_kms."""

    def test_edge_on_exact_identity(self) -> None:
        assert deproject_rotation_velocity_kms(185.5, 90.0) == 185.5

    def test_thirty_degrees_exact_factor_of_two(self) -> None:
        v_obs = 110.0
        assert deproject_rotation_velocity_kms(v_obs, 30.0) == pytest.approx(2.0 * v_obs, rel=1e-14)

    def test_general_inclination_and_zero_velocity(self) -> None:
        assert deproject_rotation_velocity_kms(100.0, 45.0) == pytest.approx(100.0 * math.sqrt(2.0), rel=1e-14)
        assert deproject_rotation_velocity_kms(0.0, 60.0) == 0.0

    def test_decreases_monotonically_with_inclination(self) -> None:
        v_low_i = deproject_rotation_velocity_kms(120.0, 25.0)
        v_mid_i = deproject_rotation_velocity_kms(120.0, 55.0)
        v_edge = deproject_rotation_velocity_kms(120.0, 90.0)
        assert v_low_i > v_mid_i > v_edge

    @pytest.mark.parametrize(
        ("v_obs", "inc"),
        [
            (-1.0, 45.0),
            (100.0, 0.0),
            (100.0, -30.0),
            (100.0, 90.01),
            (math.nan, 45.0),
            (math.inf, 45.0),
            (100.0, math.nan),
            (100.0, math.inf),
            (True, 45.0),
            (100.0, False),
        ],
    )
    def test_invalid_inputs_raise(self, v_obs: object, inc: object) -> None:
        with pytest.raises(ValueError):
            deproject_rotation_velocity_kms(v_obs, inc)  # type: ignore[arg-type]


class TestInclinationFromAxisRatio:
    """Tests for inclination_from_axis_ratio_deg."""

    def test_face_on_and_edge_on_limits(self) -> None:
        assert inclination_from_axis_ratio_deg(1.0) == 0.0
        assert inclination_from_axis_ratio_deg(DEFAULT_INTRINSIC_Q0) == 90.0
        assert inclination_from_axis_ratio_deg(0.10) == 90.0

    def test_thin_disk_limit_q0_zero(self) -> None:
        assert inclination_from_axis_ratio_deg(0.5, intrinsic_q0=0.0) == pytest.approx(60.0, rel=1e-14)
        assert inclination_from_axis_ratio_deg(math.sqrt(0.5), intrinsic_q0=0.0) == pytest.approx(45.0, rel=1e-14)

    def test_hubble26_formula_with_default_q0(self) -> None:
        q = 0.6
        q0 = 0.20
        expected = math.degrees(math.acos(math.sqrt((q * q - q0 * q0) / (1.0 - q0 * q0))))
        assert inclination_from_axis_ratio_deg(q) == pytest.approx(expected, rel=1e-14)

    def test_monotonic_with_axis_ratio(self) -> None:
        i_high = inclination_from_axis_ratio_deg(0.30)
        i_mid = inclination_from_axis_ratio_deg(0.60)
        i_low = inclination_from_axis_ratio_deg(0.90)
        assert 90.0 > i_high > i_mid > i_low > 0.0

    @pytest.mark.parametrize(
        ("q", "q0"),
        [
            (0.0, 0.20),
            (-0.5, 0.20),
            (1.01, 0.20),
            (0.5, -0.05),
            (0.5, 1.0),
            (0.5, 1.2),
            (math.nan, 0.20),
            (0.5, math.inf),
            (True, 0.20),
            (0.5, False),
        ],
    )
    def test_invalid_inputs_raise(self, q: object, q0: object) -> None:
        with pytest.raises(ValueError):
            inclination_from_axis_ratio_deg(q, intrinsic_q0=q0)  # type: ignore[arg-type]


class TestRotationalSupport:
    """Tests for rotational_support_v_over_sigma."""

    def test_three_kinematic_regimes_and_boundaries(self) -> None:
        ratio_rot, cls_rot = rotational_support_v_over_sigma(200.0, 40.0)
        assert ratio_rot == pytest.approx(5.0)
        assert cls_rot == "rotation_dominated"

        ratio_b1, cls_b1 = rotational_support_v_over_sigma(ROTATION_DOMINATED_THRESHOLD * 30.0, 30.0)
        assert ratio_b1 == pytest.approx(3.0)
        assert cls_b1 == "rotation_dominated"

        ratio_turb, cls_turb = rotational_support_v_over_sigma(90.0, 45.0)
        assert ratio_turb == pytest.approx(2.0)
        assert cls_turb == "turbulent_disk"

        ratio_b2, cls_b2 = rotational_support_v_over_sigma(TURBULENT_DISK_THRESHOLD * 50.0, 50.0)
        assert ratio_b2 == pytest.approx(1.0)
        assert cls_b2 == "turbulent_disk"

        ratio_disp, cls_disp = rotational_support_v_over_sigma(30.0, 60.0)
        assert ratio_disp == pytest.approx(0.5)
        assert cls_disp == "dispersion_dominated"

        ratio_zero, cls_zero = rotational_support_v_over_sigma(0.0, 50.0)
        assert ratio_zero == 0.0
        assert cls_zero == "dispersion_dominated"

    @pytest.mark.parametrize(
        ("v_rot", "sigma0"),
        [
            (-10.0, 40.0),
            (100.0, 0.0),
            (100.0, -5.0),
            (math.nan, 40.0),
            (100.0, math.inf),
            (True, 40.0),
            (100.0, True),
        ],
    )
    def test_invalid_inputs_raise(self, v_rot: object, sigma0: object) -> None:
        with pytest.raises(ValueError):
            rotational_support_v_over_sigma(v_rot, sigma0)  # type: ignore[arg-type]


class TestBurkert10AsymmetricDrift:
    """Tests for burkert10_asymmetric_drift_vc_kms."""

    def test_exact_equality_when_sigma_zero_or_radius_zero(self) -> None:
        assert burkert10_asymmetric_drift_vc_kms(180.0, 0.0, 6.0, 3.0) == 180.0
        assert burkert10_asymmetric_drift_vc_kms(180.0, 45.0, 0.0, 3.0) == 180.0

    def test_analytic_pressure_correction(self) -> None:
        # v_rot = 150, sigma0 = 50, r / R_d = 2 => sqrt(150^2 + 2 * 50^2 * 2) = sqrt(32500)
        vc = burkert10_asymmetric_drift_vc_kms(150.0, 50.0, 6.0, 3.0)
        assert vc == pytest.approx(math.sqrt(32_500.0), rel=1e-14)
        assert vc > 150.0

    def test_pure_pressure_support_limit(self) -> None:
        vc = burkert10_asymmetric_drift_vc_kms(0.0, 50.0, 3.0, 3.0)
        assert vc == pytest.approx(50.0 * math.sqrt(2.0), rel=1e-14)

    def test_increases_with_radius_and_dispersion(self) -> None:
        vc_inner = burkert10_asymmetric_drift_vc_kms(160.0, 40.0, 2.0, 3.0)
        vc_outer = burkert10_asymmetric_drift_vc_kms(160.0, 40.0, 8.0, 3.0)
        vc_hotter = burkert10_asymmetric_drift_vc_kms(160.0, 70.0, 8.0, 3.0)
        assert vc_hotter > vc_outer > vc_inner > 160.0

    @pytest.mark.parametrize(
        ("v_rot", "sigma0", "r_kpc", "r_disk"),
        [
            (-1.0, 40.0, 4.0, 2.0),
            (150.0, -1.0, 4.0, 2.0),
            (150.0, 40.0, -0.5, 2.0),
            (150.0, 40.0, 4.0, 0.0),
            (150.0, 40.0, 4.0, -2.0),
            (math.nan, 40.0, 4.0, 2.0),
            (150.0, math.inf, 4.0, 2.0),
            (False, 40.0, 4.0, 2.0),
            (150.0, 40.0, 4.0, True),
        ],
    )
    def test_invalid_inputs_raise(self, v_rot: object, sigma0: object, r_kpc: object, r_disk: object) -> None:
        with pytest.raises(ValueError):
            burkert10_asymmetric_drift_vc_kms(
                v_rot,
                sigma0,
                r_kpc,
                r_disk,  # type: ignore[arg-type]
            )


class TestUbler19IonizedSigma0:
    """Tests for ubler19_ionized_sigma0_kms."""

    def test_default_kmos3d_evolution(self) -> None:
        assert ubler19_ionized_sigma0_kms(0.0) == pytest.approx(UBLER19_IONIZED_INTERCEPT_KMS)
        assert ubler19_ionized_sigma0_kms(1.0) == pytest.approx(
            UBLER19_IONIZED_INTERCEPT_KMS + UBLER19_IONIZED_SLOPE_KMS
        )
        assert ubler19_ionized_sigma0_kms(2.0) == pytest.approx(42.9)
        assert ubler19_ionized_sigma0_kms(2.5) == pytest.approx(47.8)

    def test_custom_parameters_including_zero_slope(self) -> None:
        assert ubler19_ionized_sigma0_kms(2.0, intercept_kms=20.0, slope_kms=0.0) == pytest.approx(20.0)
        assert ubler19_ionized_sigma0_kms(1.5, intercept_kms=25.0, slope_kms=10.0) == pytest.approx(40.0)

    @pytest.mark.parametrize(
        ("z", "intercept", "slope"),
        [
            (-0.1, 23.3, 9.8),
            (1.0, 0.0, 9.8),
            (1.0, -5.0, 9.8),
            (1.0, 23.3, -1.0),
            (math.nan, 23.3, 9.8),
            (math.inf, 23.3, 9.8),
            (True, 23.3, 9.8),
            (1.0, False, 9.8),
        ],
    )
    def test_invalid_inputs_raise(self, z: object, intercept: object, slope: object) -> None:
        with pytest.raises(ValueError):
            ubler19_ionized_sigma0_kms(
                z,  # type: ignore[arg-type]
                intercept_kms=intercept,  # type: ignore[arg-type]
                slope_kms=slope,  # type: ignore[arg-type]
            )


class TestTurbulentDiskAspectRatio:
    """Tests for turbulent_disk_aspect_ratio."""

    def test_values_and_reciprocity_with_v_over_sigma(self) -> None:
        ratio = turbulent_disk_aspect_ratio(45.0, 180.0)
        assert ratio == pytest.approx(0.25)
        v_over_s, _ = rotational_support_v_over_sigma(180.0, 45.0)
        assert ratio == pytest.approx(1.0 / v_over_s, rel=1e-14)
        assert turbulent_disk_aspect_ratio(0.0, 200.0) == 0.0

    @pytest.mark.parametrize(
        ("sigma0", "v_rot"),
        [
            (-1.0, 200.0),
            (40.0, 0.0),
            (40.0, -100.0),
            (math.nan, 200.0),
            (40.0, math.inf),
            (True, 200.0),
            (40.0, False),
        ],
    )
    def test_invalid_inputs_raise(self, sigma0: object, v_rot: object) -> None:
        with pytest.raises(ValueError):
            turbulent_disk_aspect_ratio(sigma0, v_rot)  # type: ignore[arg-type]


class TestBeamSmearingCorrection:
    """Tests for velocity_dispersion_beam_smearing_corrected_kms."""

    def test_pythagorean_triple_and_zero_instrumental(self) -> None:
        assert velocity_dispersion_beam_smearing_corrected_kms(50.0, 30.0) == pytest.approx(40.0, rel=1e-14)
        assert velocity_dispersion_beam_smearing_corrected_kms(45.0, 0.0) == pytest.approx(45.0, rel=1e-14)

    def test_unresolved_returns_zero_cleanly(self) -> None:
        assert velocity_dispersion_beam_smearing_corrected_kms(30.0, 30.0) == 0.0
        assert velocity_dispersion_beam_smearing_corrected_kms(25.0, 30.0) == 0.0
        assert velocity_dispersion_beam_smearing_corrected_kms(0.0, 0.0) == 0.0

    @pytest.mark.parametrize(
        ("sigma_obs", "sigma_inst"),
        [
            (-1.0, 20.0),
            (50.0, -5.0),
            (math.nan, 20.0),
            (50.0, math.inf),
            (True, 20.0),
            (50.0, False),
        ],
    )
    def test_invalid_inputs_raise(self, sigma_obs: object, sigma_inst: object) -> None:
        with pytest.raises(ValueError):
            velocity_dispersion_beam_smearing_corrected_kms(
                sigma_obs,
                sigma_inst,  # type: ignore[arg-type]
            )


class TestSummarizeGalaxyGasKinematics:
    """Tests for GalaxyKinematicsSummary and summarize_galaxy_gas_kinematics."""

    def test_end_to_end_z2_disk_summary_and_immutability(self) -> None:
        summary = summarize_galaxy_gas_kinematics(
            v_obs_kms=140.0,
            sigma_obs_kms=55.0,
            sigma_inst_kms=33.0,
            axis_ratio_q=0.55,
            r_kpc=6.0,
            r_disk_kpc=3.0,
            redshift=2.0,
        )
        assert isinstance(summary, GalaxyKinematicsSummary)
        assert 50.0 < summary.inclination_deg < 65.0
        assert summary.v_rot_kms > 140.0
        assert summary.sigma_int_kms == pytest.approx(44.0, rel=1e-14)
        assert summary.v_over_sigma == pytest.approx(summary.v_rot_kms / summary.sigma_int_kms, rel=1e-14)
        assert summary.kinematic_class == "rotation_dominated"
        assert summary.v_circ_kms > summary.v_rot_kms
        assert summary.disk_aspect_ratio == pytest.approx(1.0 / summary.v_over_sigma, rel=1e-14)
        assert summary.expected_sigma0_kms == pytest.approx(42.9)

        with pytest.raises(dataclasses.FrozenInstanceError):
            summary.v_rot_kms = 999.0  # type: ignore[misc]

    def test_without_redshift(self) -> None:
        summary = summarize_galaxy_gas_kinematics(
            v_obs_kms=80.0,
            sigma_obs_kms=60.0,
            sigma_inst_kms=20.0,
            axis_ratio_q=0.50,
            r_kpc=4.0,
            r_disk_kpc=2.0,
        )
        assert summary.expected_sigma0_kms is None
        assert summary.kinematic_class == "turbulent_disk"

    def test_rejects_face_on_unresolved_or_non_positive_v_obs(self) -> None:
        with pytest.raises(ValueError, match="inclination_deg"):
            summarize_galaxy_gas_kinematics(
                v_obs_kms=100.0,
                sigma_obs_kms=50.0,
                sigma_inst_kms=20.0,
                axis_ratio_q=1.0,
                r_kpc=4.0,
                r_disk_kpc=2.0,
            )

        with pytest.raises(ValueError, match="unresolved"):
            summarize_galaxy_gas_kinematics(
                v_obs_kms=100.0,
                sigma_obs_kms=20.0,
                sigma_inst_kms=25.0,
                axis_ratio_q=0.6,
                r_kpc=4.0,
                r_disk_kpc=2.0,
            )

        with pytest.raises(ValueError, match="v_obs_kms"):
            summarize_galaxy_gas_kinematics(
                v_obs_kms=0.0,
                sigma_obs_kms=50.0,
                sigma_inst_kms=20.0,
                axis_ratio_q=0.6,
                r_kpc=4.0,
                r_disk_kpc=2.0,
            )
