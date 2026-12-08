"""Unit tests for :mod:`cgs_client.absorber_kinematics`."""

from __future__ import annotations

from dataclasses import FrozenInstanceError
import math

import pytest

from cgs_client.absorber_kinematics import (
    AOD_PREFACTOR_CM2_PER_KMS_ANGSTROM,
    ELECTRON_MASS_G,
    ELEMENTARY_CHARGE_ESU,
    MEC_OVER_PI_E2_CGS,
    SPEED_OF_LIGHT_CMS,
    DoubletRatioResult,
    KinematicsSummary,
    aod_column_density_per_kms,
    apparent_optical_depth,
    delta_v90_kms,
    doublet_ratio_diagnostic,
    doublet_ratio_result,
    integrate_aod_column_density,
    summarize_absorber_kinematics,
    tau_weighted_kinematics,
)


def _linspace(start: float, stop: float, num: int) -> list[float]:
    step = (stop - start) / (num - 1)
    return [start + i * step for i in range(num)]


class TestPhysicalConstants:
    def test_savage_sembach_aod_prefactor(self) -> None:
        """AOD prefactor matches Savage & Sembach (1991, Eq. 8) ~3.768e14."""
        expected_mec_over_pi_e2 = (ELECTRON_MASS_G * SPEED_OF_LIGHT_CMS) / (math.pi * ELEMENTARY_CHARGE_ESU**2)
        assert math.isclose(MEC_OVER_PI_E2_CGS, expected_mec_over_pi_e2, rel_tol=1e-12)
        assert math.isclose(AOD_PREFACTOR_CM2_PER_KMS_ANGSTROM, 3.768e14, rel_tol=5e-4)
        assert 3.767e14 < AOD_PREFACTOR_CM2_PER_KMS_ANGSTROM < 3.769e14


class TestApparentOpticalDepth:
    def test_exact_values_and_clamping(self) -> None:
        assert apparent_optical_depth(1.0) == 0.0
        assert apparent_optical_depth(1.25) == 0.0
        assert math.isclose(apparent_optical_depth(math.exp(-1.5)), 1.5, rel_tol=1e-12)
        assert math.isclose(apparent_optical_depth(0.5), math.log(2.0), rel_tol=1e-12)

    def test_flux_floor_for_saturated_and_negative_pixels(self) -> None:
        assert math.isclose(apparent_optical_depth(0.0), -math.log(1e-4), rel_tol=1e-12)
        assert math.isclose(apparent_optical_depth(-0.05), -math.log(1e-4), rel_tol=1e-12)
        assert math.isclose(
            apparent_optical_depth(1e-6, min_flux=1e-2),
            -math.log(1e-2),
            rel_tol=1e-12,
        )
        assert apparent_optical_depth(0.2, min_flux=1.0) == 0.0

    @pytest.mark.parametrize("bad_flux", [math.nan, math.inf, -math.inf, True, False, "0.5"])
    def test_invalid_norm_flux_rejected(self, bad_flux: object) -> None:
        with pytest.raises(ValueError):
            apparent_optical_depth(bad_flux)  # type: ignore[arg-type]

    @pytest.mark.parametrize("bad_min_flux", [0.0, -1e-4, 1.01, math.nan, math.inf, True, False])
    def test_invalid_min_flux_rejected(self, bad_min_flux: object) -> None:
        with pytest.raises(ValueError):
            apparent_optical_depth(0.5, min_flux=bad_min_flux)  # type: ignore[arg-type]


class TestAodColumnDensity:
    def test_per_kms_mgii_and_scaling(self) -> None:
        # Mg II 2796.3543 A, f = 0.6155
        lam_mgii = 2796.3543
        f_mgii = 0.6155
        tau = 1.2
        na_v = aod_column_density_per_kms(tau, lam_mgii, f_mgii)
        expected = (AOD_PREFACTOR_CM2_PER_KMS_ANGSTROM / (f_mgii * lam_mgii)) * tau
        assert math.isclose(na_v, expected, rel_tol=1e-12)
        assert aod_column_density_per_kms(0.0, lam_mgii, f_mgii) == 0.0
        assert math.isclose(
            aod_column_density_per_kms(2.0 * tau, lam_mgii, f_mgii),
            2.0 * na_v,
            rel_tol=1e-12,
        )

    @pytest.mark.parametrize(
        ("tau_a", "lam", "f_osc"),
        [
            (-0.1, 2796.0, 0.6155),
            (1.0, 0.0, 0.6155),
            (1.0, -2796.0, 0.6155),
            (1.0, 2796.0, 0.0),
            (1.0, 2796.0, -0.5),
            (math.nan, 2796.0, 0.6155),
            (1.0, math.inf, 0.6155),
            (True, 2796.0, 0.6155),
            (1.0, True, 0.6155),
            (1.0, 2796.0, False),
        ],
    )
    def test_per_kms_validation(self, tau_a: object, lam: object, f_osc: object) -> None:
        with pytest.raises(ValueError):
            aod_column_density_per_kms(
                tau_a,  # type: ignore[arg-type]
                lam,  # type: ignore[arg-type]
                f_osc,  # type: ignore[arg-type]
            )

    def test_integrate_aod_recovers_gaussian_column_density(self) -> None:
        """Exact analytical recovery for Gaussian tau(v) = tau0 * exp(-v^2 / (2 sigma^2))."""
        tau0 = 0.85
        sigma = 18.0  # km/s
        lam = 1548.204  # C IV 1548 A
        f_osc = 0.1908

        vel = _linspace(-8.0 * sigma, 8.0 * sigma, 2001)
        flux = [math.exp(-tau0 * math.exp(-0.5 * (v / sigma) ** 2)) for v in vel]

        n_a = integrate_aod_column_density(vel, flux, lam, f_osc)
        n_exact = (AOD_PREFACTOR_CM2_PER_KMS_ANGSTROM / (f_osc * lam)) * (tau0 * sigma * math.sqrt(2.0 * math.pi))
        assert math.isclose(n_a, n_exact, rel_tol=1e-6)

    def test_integrate_aod_non_uniform_grid_and_continuum(self) -> None:
        vel = [-20.0, -5.0, 0.0, 2.0, 15.0]
        # Pure continuum returns 0.0
        assert integrate_aod_column_density(vel, [1.0, 1.05, 1.0, 1.2, 1.0], 2796.35, 0.6155) == 0.0

        # Boxcar optical depth tau = 0.5 everywhere on [-20, 15] -> integral = 0.5 * 35 = 17.5
        flux = [math.exp(-0.5)] * len(vel)
        n_a = integrate_aod_column_density(vel, flux, 2796.35, 0.6155)
        n_exact = (AOD_PREFACTOR_CM2_PER_KMS_ANGSTROM / (0.6155 * 2796.35)) * 17.5
        assert math.isclose(n_a, n_exact, rel_tol=1e-12)

    def test_integrate_aod_validation_errors(self) -> None:
        with pytest.raises(ValueError, match="at least 2"):
            integrate_aod_column_density([0.0], [0.5], 2796.0, 0.6)
        with pytest.raises(ValueError, match="strictly increasing"):
            integrate_aod_column_density([0.0, 0.0, 1.0], [0.5, 0.5, 0.5], 2796.0, 0.6)
        with pytest.raises(ValueError, match="strictly increasing"):
            integrate_aod_column_density([2.0, 1.0], [0.5, 0.5], 2796.0, 0.6)
        with pytest.raises(ValueError, match="same length"):
            integrate_aod_column_density([0.0, 1.0, 2.0], [0.5, 0.5], 2796.0, 0.6)
        with pytest.raises(ValueError):
            integrate_aod_column_density([0.0, 1.0], [True, 0.5], 2796.0, 0.6)  # type: ignore[list-item]
        with pytest.raises(ValueError):
            integrate_aod_column_density("ab", [0.5, 0.5], 2796.0, 0.6)  # type: ignore[arg-type]


class TestDeltaV90:
    def test_uniform_boxcar_exact_analytical_match(self) -> None:
        """Uniform boxcar of width W has exact dv90 = 0.90 * W."""
        a, b = -35.0, 65.0
        width = b - a
        vel = _linspace(a, b, 101)
        tau = [2.3] * len(vel)

        dv90, v05, v95 = delta_v90_kms(vel, tau)
        assert math.isclose(v05, a + 0.05 * width, rel_tol=1e-12, abs_tol=1e-12)
        assert math.isclose(v95, a + 0.95 * width, rel_tol=1e-12, abs_tol=1e-12)
        assert math.isclose(dv90, 0.90 * width, rel_tol=1e-12, abs_tol=1e-12)

    def test_minimal_two_point_boxcar(self) -> None:
        dv90, v05, v95 = delta_v90_kms([10.0, 110.0], [1.0, 1.0])
        assert math.isclose(v05, 15.0, rel_tol=1e-12)
        assert math.isclose(v95, 105.0, rel_tol=1e-12)
        assert math.isclose(dv90, 90.0, rel_tol=1e-12)

    def test_gaussian_analytical_match(self) -> None:
        """Gaussian profile has dv90 = 2 * 1.64485362695 * sigma ~ 3.2897 * sigma."""
        sigma = 25.0
        v0 = -12.5
        vel = _linspace(v0 - 7.0 * sigma, v0 + 7.0 * sigma, 2801)
        tau = [1.4 * math.exp(-0.5 * ((v - v0) / sigma) ** 2) for v in vel]

        dv90, v05, v95 = delta_v90_kms(vel, tau)
        z95 = 1.644_853_626_951_472_2
        expected_dv90 = 2.0 * z95 * sigma
        assert math.isclose(dv90, expected_dv90, rel_tol=1e-4)
        assert math.isclose(v05, v0 - z95 * sigma, rel_tol=1e-4)
        assert math.isclose(v95, v0 + z95 * sigma, rel_tol=1e-4)

    def test_zero_padded_wings_and_scale_invariance(self) -> None:
        vel = [-100.0, -50.0, -50.0 + 1e-6, 50.0 - 1e-6, 50.0, 100.0]
        tau = [0.0, 0.0, 1.0, 1.0, 0.0, 0.0]
        dv90_a, v05_a, v95_a = delta_v90_kms(vel, tau)
        dv90_b, v05_b, v95_b = delta_v90_kms(vel, [5.0 * t for t in tau])
        assert math.isclose(dv90_a, 90.0, rel_tol=1e-5)
        assert math.isclose(dv90_a, dv90_b, rel_tol=1e-12)
        assert math.isclose(v05_a, v05_b, rel_tol=1e-12)
        assert math.isclose(v95_a, v95_b, rel_tol=1e-12)

    def test_delta_v90_validation_errors(self) -> None:
        with pytest.raises(ValueError, match="non-negative"):
            delta_v90_kms([0.0, 1.0, 2.0], [0.1, -0.2, 0.1])
        with pytest.raises(ValueError, match="strictly positive velocity integral"):
            delta_v90_kms([0.0, 1.0, 2.0], [0.0, 0.0, 0.0])
        with pytest.raises(ValueError, match="strictly increasing"):
            delta_v90_kms([0.0, 2.0, 1.0], [0.1, 0.2, 0.1])
        with pytest.raises(ValueError, match="same length"):
            delta_v90_kms([0.0, 1.0], [0.1, 0.2, 0.3])
        with pytest.raises(ValueError):
            delta_v90_kms([0.0, 1.0], [False, True])  # type: ignore[list-item]


class TestTauWeightedKinematics:
    def test_symmetric_gaussian_moments(self) -> None:
        sigma = 22.0
        vel = _linspace(-8.0 * sigma, 8.0 * sigma, 2001)
        tau = [0.9 * math.exp(-0.5 * (v / sigma) ** 2) for v in vel]

        v_c, v_s, asym = tau_weighted_kinematics(vel, tau)
        assert abs(v_c) < 1e-12
        assert math.isclose(v_s, sigma, rel_tol=1e-6)
        assert abs(asym) < 1e-12

    def test_shifted_gaussian_moments(self) -> None:
        sigma = 15.0
        v0 = 42.5
        vel = _linspace(v0 - 8.0 * sigma, v0 + 8.0 * sigma, 2001)
        tau = [1.2 * math.exp(-0.5 * ((v - v0) / sigma) ** 2) for v in vel]

        v_c, v_s, asym = tau_weighted_kinematics(vel, tau)
        assert math.isclose(v_c, v0, rel_tol=1e-12)
        assert math.isclose(v_s, sigma, rel_tol=1e-6)
        assert abs(asym) < 1e-11

    def test_uniform_boxcar_dispersion(self) -> None:
        width = 60.0
        vel = _linspace(-width / 2.0, width / 2.0, 2001)
        tau = [1.0] * len(vel)
        v_c, v_s, asym = tau_weighted_kinematics(vel, tau)
        assert abs(v_c) < 1e-12
        assert math.isclose(v_s, width / math.sqrt(12.0), rel_tol=1e-5)
        assert abs(asym) < 1e-12

    def test_asymmetry_sign_and_reflection(self) -> None:
        vel = _linspace(-150.0, 150.0, 1501)
        # Strong core at v=0 plus weaker red wing at v=+50 -> positive skewness
        tau_pos = [
            1.5 * math.exp(-0.5 * (v / 12.0) ** 2) + 0.35 * math.exp(-0.5 * ((v - 50.0) / 18.0) ** 2) for v in vel
        ]
        tau_neg = list(reversed(tau_pos))

        vc_p, vs_p, asym_p = tau_weighted_kinematics(vel, tau_pos)
        vc_n, vs_n, asym_n = tau_weighted_kinematics(vel, tau_neg)

        assert asym_p > 0.3
        assert math.isclose(vc_p, -vc_n, rel_tol=1e-12)
        assert math.isclose(vs_p, vs_n, rel_tol=1e-12)
        assert math.isclose(asym_p, -asym_n, rel_tol=1e-12)

    def test_tau_weighted_validation_errors(self) -> None:
        with pytest.raises(ValueError, match="strictly positive velocity integral"):
            tau_weighted_kinematics([0.0, 10.0], [0.0, 0.0])
        with pytest.raises(ValueError, match="non-negative"):
            tau_weighted_kinematics([0.0, 10.0], [1.0, -0.1])
        with pytest.raises(ValueError, match="at least 2"):
            tau_weighted_kinematics([0.0], [1.0])


class TestDoubletRatioDiagnostic:
    @pytest.mark.parametrize(
        ("ew_s", "ew_w", "f_ratio", "expected_regime"),
        [
            (0.20, 0.10, 2.0, "optically_thin"),
            (1.80, 1.00, 2.0, "optically_thin"),  # exact 0.9 * f_ratio boundary
            (0.179, 0.10, 2.0, "intermediate"),
            (0.15, 0.10, 2.0, "intermediate"),
            (0.116, 0.10, 2.0, "intermediate"),
            (1.15, 1.00, 2.0, "saturated"),  # exact 1.15 boundary
            (0.10, 0.10, 2.0, "saturated"),  # exact 1.0 boundary
            (0.095, 0.10, 2.0, "unphysical_blend"),  # DR < 1.0
            (0.21, 0.10, 2.0, "unphysical_blend"),  # DR > f_ratio
            (2.70, 1.00, 3.0, "optically_thin"),  # custom f_ratio = 3.0
            (0.26, 0.10, 3.0, "intermediate"),
        ],
    )
    def test_regimes(
        self,
        ew_s: float,
        ew_w: float,
        f_ratio: float,
        expected_regime: str,
    ) -> None:
        dr, regime = doublet_ratio_diagnostic(ew_s, ew_w, f_ratio=f_ratio)
        assert math.isclose(dr, ew_s / ew_w, rel_tol=1e-12)
        assert regime == expected_regime

    def test_doublet_ratio_result_dataclass_frozen(self) -> None:
        res = doublet_ratio_result(0.32, 0.20, f_ratio=2.0)
        assert isinstance(res, DoubletRatioResult)
        assert math.isclose(res.ratio, 1.6, rel_tol=1e-12)
        assert res.regime == "intermediate"
        assert res.f_ratio == 2.0
        with pytest.raises(FrozenInstanceError):
            res.regime = "saturated"  # type: ignore[misc]

    def test_optically_thin_mgii_physical_ratio_and_strict_tol(self) -> None:
        """Optically thin Mg II 2796/2803 (DR ~ 2.002) classifies as optically_thin by default."""
        dr, regime = doublet_ratio_diagnostic(2.002_003_6, 1.0)
        assert math.isclose(dr, 2.002_003_6, rel_tol=1e-12)
        assert regime == "optically_thin"

        # Strict tol=0.0 enforces exact [1.0, f_ratio] bounds
        _, strict_hi = doublet_ratio_diagnostic(2.002_003_6, 1.0, tol=0.0)
        _, strict_lo = doublet_ratio_diagnostic(0.995, 1.0, tol=0.0)
        assert strict_hi == "unphysical_blend"
        assert strict_lo == "unphysical_blend"

    @pytest.mark.parametrize("bad_tol", [-0.01, 1.0, 1.5, math.nan, math.inf, True, False])
    def test_doublet_ratio_invalid_tol(self, bad_tol: object) -> None:
        with pytest.raises(ValueError):
            doublet_ratio_diagnostic(0.15, 0.10, tol=bad_tol)  # type: ignore[arg-type]

    @pytest.mark.parametrize(
        ("ew_s", "ew_w", "f_ratio"),
        [
            (0.0, 0.1, 2.0),
            (-0.1, 0.1, 2.0),
            (0.1, 0.0, 2.0),
            (0.1, -0.1, 2.0),
            (0.1, 0.1, 1.0),
            (0.1, 0.1, 0.5),
            (math.nan, 0.1, 2.0),
            (0.1, math.inf, 2.0),
            (True, 0.1, 2.0),
            (0.1, False, 2.0),
            (0.1, 0.1, True),
        ],
    )
    def test_doublet_ratio_validation(
        self,
        ew_s: object,
        ew_w: object,
        f_ratio: object,
    ) -> None:
        with pytest.raises(ValueError):
            doublet_ratio_diagnostic(
                ew_s,  # type: ignore[arg-type]
                ew_w,  # type: ignore[arg-type]
                f_ratio=f_ratio,  # type: ignore[arg-type]
            )


class TestKinematicsSummary:
    def test_summarize_absorber_kinematics_end_to_end(self) -> None:
        sigma = 20.0
        tau0 = 0.7
        lam = 2796.3543
        f_osc = 0.6155
        vel = _linspace(-8.0 * sigma, 8.0 * sigma, 1601)
        flux = [math.exp(-tau0 * math.exp(-0.5 * (v / sigma) ** 2)) for v in vel]

        summary = summarize_absorber_kinematics(vel, flux, lam, f_osc)
        assert isinstance(summary, KinematicsSummary)
        expected_tau_int = tau0 * sigma * math.sqrt(2.0 * math.pi)
        expected_col = (AOD_PREFACTOR_CM2_PER_KMS_ANGSTROM / (f_osc * lam)) * expected_tau_int
        assert math.isclose(summary.total_tau_kms, expected_tau_int, rel_tol=1e-6)
        assert math.isclose(summary.column_density_cm2, expected_col, rel_tol=1e-6)
        assert math.isclose(summary.log10_column_density, math.log10(expected_col), rel_tol=1e-12)
        assert math.isclose(summary.delta_v90_kms, 3.28970725 * sigma, rel_tol=1e-4)
        assert abs(summary.v_centroid_kms) < 1e-12
        assert math.isclose(summary.v_sigma_kms, sigma, rel_tol=1e-6)
        assert abs(summary.asymmetry) < 1e-12

        with pytest.raises(FrozenInstanceError):
            summary.delta_v90_kms = 0.0  # type: ignore[misc]

    def test_summarize_rejects_zero_absorption_continuum(self) -> None:
        with pytest.raises(ValueError, match="zero integrated apparent optical depth"):
            summarize_absorber_kinematics([-10.0, 0.0, 10.0], [1.0, 1.0, 1.0], 2796.35, 0.6155)
