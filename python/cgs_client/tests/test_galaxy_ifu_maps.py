"""Unit tests for ``cgs_client.galaxy_ifu_maps``."""

from __future__ import annotations

import dataclasses
import math

import pytest

from cgs_client.galaxy_ifu_maps import (
    BINNEY05_ALPHA,
    CAPPELLARI16_LAMBDA_INTERCEPT,
    CAPPELLARI16_LAMBDA_SLOPE,
    CAPPELLARI16_MAX_ELLIPTICITY,
    EMSELLEM07_KAPPA,
    EMSELLEM11_LAMBDA_COEFF,
    FAST_ROTATOR,
    SLOW_ROTATOR,
    IFUKinematicsSummary,
    analyze_ifu_kinematics,
    cappellari16_slow_rotator_box,
    emsellem11_fast_slow_rotator,
    flux_weighted_v_over_sigma,
    isotropic_rotator_v_over_sigma,
    kinematic_misalignment_deg,
    lambda_r_from_v_over_sigma,
    lambda_r_spin_parameter,
)


class TestLambdaRSpinParameter:
    """Tests for Emsellem et al. (2007) lambda_R spin parameter."""

    def test_zero_velocity_gives_exact_zero(self) -> None:
        lam = lambda_r_spin_parameter(
            fluxes=[10.0, 5.0, 2.0],
            radii=[1.0, 2.0, 3.0],
            velocities_kms=[0.0, 0.0, 0.0],
            dispersions_kms=[150.0, 140.0, 120.0],
        )
        assert lam == 0.0

    def test_zero_dispersion_gives_exact_one(self) -> None:
        lam = lambda_r_spin_parameter(
            fluxes=[10.0, 5.0, 2.0],
            radii=[1.0, 2.0, 3.0],
            velocities_kms=[-80.0, 120.0, -160.0],
            dispersions_kms=[0.0, 0.0, 0.0],
        )
        assert lam == 1.0

    def test_analytic_reference_value(self) -> None:
        # 2 spaxels:
        # i=0: F=2, R=1, V=30, sigma=40 -> hypot=50, num=60, den=100
        # i=1: F=1, R=2, V=-60, sigma=80 -> hypot=100, num=120, den=200
        # lambda_R = (60 + 120) / (100 + 200) = 180 / 300 = 0.6
        lam = lambda_r_spin_parameter(
            fluxes=[2.0, 1.0],
            radii=[1.0, 2.0],
            velocities_kms=[30.0, -60.0],
            dispersions_kms=[40.0, 80.0],
        )
        assert math.isclose(lam, 0.6, rel_tol=1e-15, abs_tol=1e-15)

    def test_scale_invariance_in_flux_and_radius(self) -> None:
        f = [100.0, 40.0, 15.0, 5.0]
        r = [0.5, 1.2, 2.4, 3.8]
        v = [-45.0, 90.0, -135.0, 180.0]
        s = [180.0, 150.0, 120.0, 90.0]

        base = lambda_r_spin_parameter(f, r, v, s)
        for f_scale in (1e-200, 1e-12, 3.7, 1e12, 1e200):
            for r_scale in (1e-200, 0.01, 2.5, 1e200):
                scaled = lambda_r_spin_parameter(
                    [x * f_scale for x in f],
                    [x * r_scale for x in r],
                    v,
                    s,
                )
                assert math.isclose(scaled, base, rel_tol=1e-14, abs_tol=1e-15)

    def test_velocity_sign_symmetry_and_zero_radius_center(self) -> None:
        f = [50.0, 20.0, 10.0]
        r = [0.0, 1.5, 3.0]
        v = [999.0, 100.0, -120.0]
        s = [250.0, 100.0, 80.0]

        lam_pos = lambda_r_spin_parameter(f, r, v, s)
        lam_neg = lambda_r_spin_parameter(f, r, [-x for x in v], s)
        lam_no_center = lambda_r_spin_parameter(f[1:], r[1:], v[1:], s[1:])
        assert math.isclose(lam_pos, lam_neg, rel_tol=1e-15)
        assert math.isclose(lam_pos, lam_no_center, rel_tol=1e-15)

    def test_validation_errors(self) -> None:
        with pytest.raises(ValueError, match="non-empty"):
            lambda_r_spin_parameter([], [], [], [])
        with pytest.raises(ValueError, match="same length"):
            lambda_r_spin_parameter([1.0, 2.0], [1.0], [10.0, 20.0], [10.0, 20.0])
        with pytest.raises(ValueError, match="non-negative"):
            lambda_r_spin_parameter([-1.0], [1.0], [10.0], [10.0])
        with pytest.raises(ValueError, match="non-negative"):
            lambda_r_spin_parameter([1.0], [-1.0], [10.0], [10.0])
        with pytest.raises(ValueError, match="non-negative"):
            lambda_r_spin_parameter([1.0], [1.0], [10.0], [-10.0])
        with pytest.raises(ValueError, match="strictly positive"):
            lambda_r_spin_parameter([0.0, 0.0], [1.0, 2.0], [10.0, 20.0], [10.0, 20.0])
        with pytest.raises(ValueError, match="strictly positive"):
            lambda_r_spin_parameter([1.0, 2.0], [0.0, 0.0], [10.0, 20.0], [10.0, 20.0])
        with pytest.raises(ValueError, match="strictly positive"):
            lambda_r_spin_parameter([1.0], [1.0], [0.0], [0.0])
        with pytest.raises(ValueError, match="finite"):
            lambda_r_spin_parameter([1.0], [1.0], [math.nan], [10.0])
        with pytest.raises(ValueError, match="finite"):
            lambda_r_spin_parameter([1.0], [1.0], [10.0], [math.inf])
        with pytest.raises(ValueError, match="finite real"):
            lambda_r_spin_parameter([True], [1.0], [10.0], [10.0])
        with pytest.raises(ValueError, match="non-empty sequence"):
            lambda_r_spin_parameter("123", [1.0, 2.0, 3.0], [1.0, 2.0, 3.0], [1.0, 2.0, 3.0])  # type: ignore[arg-type]


class TestFluxWeightedVOverSigma:
    """Tests for Binney (2005) / Cappellari et al. (2007) aperture (V/sigma)_e."""

    def test_zero_velocity_gives_exact_zero(self) -> None:
        vs = flux_weighted_v_over_sigma([5.0, 3.0], [0.0, 0.0], [120.0, 100.0])
        assert vs == 0.0

    def test_analytic_reference_value(self) -> None:
        # F = [1, 3], V = [100, -200], sigma = [100, 100]
        # sum F V^2 = 1*1e4 + 3*4e4 = 1.3e5
        # sum F sigma^2 = 4*1e4 = 4e4
        # V/sigma = sqrt(13 / 4) = sqrt(3.25)
        vs = flux_weighted_v_over_sigma([1.0, 3.0], [100.0, -200.0], [100.0, 100.0])
        assert math.isclose(vs, math.sqrt(3.25), rel_tol=1e-15)

    def test_scale_invariance_and_extreme_magnitudes(self) -> None:
        f = [10.0, 25.0, 5.0]
        v = [-50.0, 120.0, -80.0]
        s = [150.0, 100.0, 90.0]
        base = flux_weighted_v_over_sigma(f, v, s)
        scaled = flux_weighted_v_over_sigma(
            [x * 1e200 for x in f],
            [x * 1e150 for x in v],
            [x * 1e150 for x in s],
        )
        assert math.isclose(scaled, base, rel_tol=1e-14)

    def test_validation_errors(self) -> None:
        with pytest.raises(ValueError, match="strictly positive"):
            flux_weighted_v_over_sigma([1.0, 2.0], [50.0, 60.0], [0.0, 0.0])
        with pytest.raises(ValueError, match="strictly positive"):
            flux_weighted_v_over_sigma([0.0, 0.0], [50.0, 60.0], [100.0, 100.0])
        with pytest.raises(ValueError, match="same length"):
            flux_weighted_v_over_sigma([1.0], [10.0, 20.0], [10.0])
        with pytest.raises(ValueError, match="non-negative"):
            flux_weighted_v_over_sigma([1.0], [10.0], [-5.0])
        with pytest.raises(ValueError, match="finite real"):
            flux_weighted_v_over_sigma([1.0], [False], [10.0])


class TestRotatorClassifications:
    """Tests for Emsellem et al. (2011) and Cappellari (2016) classifiers."""

    def test_emsellem11_classification_and_boundary(self) -> None:
        eps = 0.25
        boundary = EMSELLEM11_LAMBDA_COEFF * math.sqrt(eps)  # 0.155
        assert emsellem11_fast_slow_rotator(boundary + 1e-6, eps) == FAST_ROTATOR
        assert emsellem11_fast_slow_rotator(boundary, eps) == SLOW_ROTATOR
        assert emsellem11_fast_slow_rotator(boundary - 1e-6, eps) == SLOW_ROTATOR
        # Round galaxy limit (eps = 0)
        assert emsellem11_fast_slow_rotator(0.0, 0.0) == SLOW_ROTATOR
        assert emsellem11_fast_slow_rotator(0.01, 0.0) == FAST_ROTATOR

    def test_cappellari16_slow_rotator_box_and_boundaries(self) -> None:
        eps = 0.2
        boundary = CAPPELLARI16_LAMBDA_INTERCEPT + CAPPELLARI16_LAMBDA_SLOPE * eps  # 0.13
        assert cappellari16_slow_rotator_box(boundary - 1e-6, eps) == SLOW_ROTATOR
        assert cappellari16_slow_rotator_box(boundary, eps) == FAST_ROTATOR
        assert cappellari16_slow_rotator_box(boundary + 1e-6, eps) == FAST_ROTATOR
        # Above eps >= 0.4, always fast rotator in Cappellari (2016) box
        assert cappellari16_slow_rotator_box(0.05, CAPPELLARI16_MAX_ELLIPTICITY) == FAST_ROTATOR
        assert cappellari16_slow_rotator_box(0.02, 0.6) == FAST_ROTATOR
        # Round slow rotator: Emsellem+11 calls fast, Cappellari+16 calls slow
        assert emsellem11_fast_slow_rotator(0.08, 0.05) == FAST_ROTATOR
        assert cappellari16_slow_rotator_box(0.08, 0.05) == SLOW_ROTATOR

    def test_classifier_validation(self) -> None:
        for fn in (emsellem11_fast_slow_rotator, cappellari16_slow_rotator_box):
            with pytest.raises(ValueError, match=r"\[0, 1\]"):
                fn(-0.01, 0.2)
            with pytest.raises(ValueError, match=r"\[0, 1\]"):
                fn(1.01, 0.2)
            with pytest.raises(ValueError, match=r"\[0, 1\)"):
                fn(0.3, -0.1)
            with pytest.raises(ValueError, match=r"\[0, 1\)"):
                fn(0.3, 1.0)
            with pytest.raises(ValueError, match="finite"):
                fn(math.nan, 0.2)
            with pytest.raises(ValueError, match="finite real"):
                fn(True, 0.2)


class TestKinematicMisalignment:
    """Tests for Franx et al. (1991) / Krajnovic et al. (2011) Psi_mis."""

    def test_exact_aligned_counter_rotating_and_polar(self) -> None:
        assert kinematic_misalignment_deg(45.0, 45.0) == 0.0
        assert kinematic_misalignment_deg(225.0, 45.0) == 0.0
        assert kinematic_misalignment_deg(-135.0, 45.0) == 0.0
        assert kinematic_misalignment_deg(405.0, 45.0) == 0.0
        assert kinematic_misalignment_deg(135.0, 45.0) == 90.0
        assert kinematic_misalignment_deg(-45.0, 45.0) == 90.0
        assert kinematic_misalignment_deg(315.0, 45.0) == 90.0

    def test_matches_arcsin_abs_sin_formula_and_symmetry(self) -> None:
        for pa_kin in (-370.0, -123.5, 0.0, 17.25, 89.9, 142.3, 275.0, 512.7):
            for pa_phot in (-90.0, 0.0, 33.1, 180.0, 310.4):
                psi = kinematic_misalignment_deg(pa_kin, pa_phot)
                expected = math.degrees(math.asin(min(1.0, abs(math.sin(math.radians(pa_kin - pa_phot))))))
                assert 0.0 <= psi <= 90.0
                assert math.isclose(psi, expected, rel_tol=1e-12, abs_tol=1e-12)
                assert math.isclose(
                    psi,
                    kinematic_misalignment_deg(pa_phot, pa_kin),
                    rel_tol=1e-15,
                    abs_tol=1e-15,
                )

    def test_validation_errors(self) -> None:
        with pytest.raises(ValueError, match="finite"):
            kinematic_misalignment_deg(math.inf, 0.0)
        with pytest.raises(ValueError, match="finite real"):
            kinematic_misalignment_deg(0.0, False)


class TestIsotropicRotatorVOverSigma:
    """Tests for Binney (2005) / Cappellari (2016, Eq. 14) oblate rotator curve."""

    def test_zero_ellipticity_gives_exact_zero(self) -> None:
        assert isotropic_rotator_v_over_sigma(0.0) == 0.0

    def test_strictly_increasing_and_literature_benchmarks(self) -> None:
        grid = [0.0, 1e-6, 1e-4, 2e-4, 3e-4, 0.05, 0.1, 0.2, 0.3, 0.5, 0.7, 0.9]
        vals = [isotropic_rotator_v_over_sigma(e) for e in grid]
        for a, b in zip(vals, vals[1:]):
            assert b > a

        # Binney (2005) / Cappellari et al. (2007) with alpha = 0.15:
        assert math.isclose(BINNEY05_ALPHA, 0.15)
        assert math.isclose(isotropic_rotator_v_over_sigma(0.2), 0.4111, abs_tol=5e-4)
        assert math.isclose(isotropic_rotator_v_over_sigma(0.5), 0.7908, abs_tol=5e-4)

    def test_anisotropy_delta_effect_and_bounds(self) -> None:
        iso = isotropic_rotator_v_over_sigma(0.5, anisotropy_delta=0.0)
        aniso_pos = isotropic_rotator_v_over_sigma(0.5, anisotropy_delta=0.2)
        aniso_neg = isotropic_rotator_v_over_sigma(0.5, anisotropy_delta=-0.2)
        assert aniso_pos < iso < aniso_neg

        with pytest.raises(ValueError, match="exceeds maximum oblate anisotropy"):
            isotropic_rotator_v_over_sigma(0.2, anisotropy_delta=0.5)
        with pytest.raises(ValueError, match="anisotropy_delta must be < 1"):
            isotropic_rotator_v_over_sigma(0.5, anisotropy_delta=1.0)
        with pytest.raises(ValueError, match=r"\[0, 1\)"):
            isotropic_rotator_v_over_sigma(-0.01)
        with pytest.raises(ValueError, match=r"\[0, 1\)"):
            isotropic_rotator_v_over_sigma(1.0)
        with pytest.raises(ValueError, match="finite real"):
            isotropic_rotator_v_over_sigma(0.3, anisotropy_delta=True)


class TestLambdaRFromVOverSigmaAndSummary:
    """Tests for Emsellem+07 conversion and end-to-end IFU summary."""

    def test_lambda_r_from_v_over_sigma(self) -> None:
        assert lambda_r_from_v_over_sigma(0.0) == 0.0
        val = lambda_r_from_v_over_sigma(1.0)
        expected = EMSELLEM07_KAPPA / math.hypot(1.0, EMSELLEM07_KAPPA)
        assert math.isclose(val, expected, rel_tol=1e-15)
        assert lambda_r_from_v_over_sigma(100.0) < 1.0
        with pytest.raises(ValueError, match="non-negative"):
            lambda_r_from_v_over_sigma(-0.1)
        with pytest.raises(ValueError, match="strictly positive"):
            lambda_r_from_v_over_sigma(0.5, kappa=0.0)

    def test_analyze_ifu_kinematics_fast_and_slow_rotators(self) -> None:
        # Synthetic edge-on fast-rotator disk
        fast = analyze_ifu_kinematics(
            fluxes=[10.0, 8.0, 6.0, 4.0],
            radii=[0.5, 1.0, 2.0, 3.0],
            velocities_kms=[-80.0, 120.0, -160.0, 190.0],
            dispersions_kms=[90.0, 80.0, 70.0, 60.0],
            ellipticity=0.45,
            pa_kin_deg=32.0,
            pa_phot_deg=30.0,
        )
        assert isinstance(fast, IFUKinematicsSummary)
        assert fast.emsellem11_class == FAST_ROTATOR
        assert fast.cappellari16_class == FAST_ROTATOR
        assert fast.kinematic_misalignment_deg == pytest.approx(2.0)
        assert fast.n_spaxels == 4
        with pytest.raises(dataclasses.FrozenInstanceError):
            fast.lambda_re = 0.0  # type: ignore[misc]

        # Synthetic massive slow-rotator elliptical without PAs
        slow = analyze_ifu_kinematics(
            fluxes=[20.0, 15.0, 10.0],
            radii=[0.5, 1.5, 2.5],
            velocities_kms=[5.0, -8.0, 6.0],
            dispersions_kms=[260.0, 240.0, 220.0],
            ellipticity=0.15,
        )
        assert slow.emsellem11_class == SLOW_ROTATOR
        assert slow.cappellari16_class == SLOW_ROTATOR
        assert slow.kinematic_misalignment_deg is None
        assert slow.lambda_re < 0.05

    def test_analyze_ifu_kinematics_partial_pa_error(self) -> None:
        with pytest.raises(ValueError, match="both be provided or both be None"):
            analyze_ifu_kinematics(
                fluxes=[10.0],
                radii=[1.0],
                velocities_kms=[50.0],
                dispersions_kms=[100.0],
                ellipticity=0.2,
                pa_kin_deg=45.0,
            )
