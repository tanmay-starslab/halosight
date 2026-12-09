"""Tests for cgs_client.cosmic_variance."""

from __future__ import annotations

from dataclasses import FrozenInstanceError
import math

import pytest

from cgs_client import cosmic_variance as cv
from cgs_client.cosmic_variance import (
    DRIVER10_ASPECT_COEFF,
    DRIVER10_MAX_REF_VOL_MPC3,
    DRIVER10_MIN_REF_VOL_MPC3,
    DRIVER10_POLY_C0,
    DRIVER10_POLY_C1,
    DRIVER10_POLY_C2,
    DRIVER10_REF_DEPTH_MPC,
    PoissonCountLimits,
    SurveyVarianceBudget,
    VMaxEstimate,
    driver_robotham10_cosmic_variance_frac,
    effective_survey_volume_mpc3,
    evaluate_poisson_limits,
    evaluate_survey_variance_budget,
    evaluate_v_max_bin,
    gehrels86_poisson_limits,
    total_count_fractional_error,
    v_max_luminosity_function,
)


class TestGehrels86PoissonLimits:
    """Tests for Gehrels (1986) analytical Poisson confidence limits."""

    def test_zero_counts_one_sigma(self) -> None:
        lower, upper = gehrels86_poisson_limits(0, sigma_level=1.0)
        assert lower == 0.0
        # Wilson-Hilferty Eq. 9 gives (1 - 1/9 + 1/3)^3 = (11/9)^3 ≈ 1.8258, within 1% of exact 1.841
        assert math.isclose(upper, (11.0 / 9.0) ** 3, rel_tol=1e-12)
        assert math.isclose(upper, 1.841, rel_tol=0.01)

    @pytest.mark.parametrize("n", [1, 2, 3, 5, 10, 25, 100, 1000])
    @pytest.mark.parametrize("sigma", [0.5, 1.0, 2.0, 3.0])
    def test_brackets_observed_count_for_positive_n(self, n: int, sigma: float) -> None:
        lower, upper = gehrels86_poisson_limits(n, sigma_level=sigma)
        assert 0.0 <= lower < n < upper

    def test_lower_limit_clamped_non_negative_for_high_sigma_small_n(self) -> None:
        # For N=1, S=3: 1 - 1/9 - 3/3 = -1/9 < 0; must clamp cleanly to 0.0
        lower, upper = gehrels86_poisson_limits(1, sigma_level=3.0)
        assert lower == 0.0
        assert upper > 1.0

    def test_asymmetry_upper_exceeds_lower_error(self) -> None:
        for n in (1, 5, 20, 100):
            lower, upper = gehrels86_poisson_limits(n, sigma_level=1.0)
            assert (upper - n) > (n - lower)

    def test_monotonicity_in_n_and_sigma(self) -> None:
        prev_l, prev_u = gehrels86_poisson_limits(0, sigma_level=1.0)
        for n in (1, 2, 5, 10, 50):
            cur_l, cur_u = gehrels86_poisson_limits(n, sigma_level=1.0)
            assert cur_l > prev_l
            assert cur_u > prev_u
            prev_l, prev_u = cur_l, cur_u

        l1, u1 = gehrels86_poisson_limits(10, sigma_level=1.0)
        l2, u2 = gehrels86_poisson_limits(10, sigma_level=2.0)
        l3, u3 = gehrels86_poisson_limits(10, sigma_level=3.0)
        assert l3 < l2 < l1 < 10.0 < u1 < u2 < u3

    @pytest.mark.parametrize("sigma", [1.0, 2.0, 3.0])
    def test_large_n_asymptotic_gaussian_convergence(self, sigma: float) -> None:
        n = 100_000
        lower, upper = gehrels86_poisson_limits(n, sigma_level=sigma)
        gauss_l = n - sigma * math.sqrt(n)
        gauss_u = n + sigma * math.sqrt(n)
        assert math.isclose(lower, gauss_l, rel_tol=1e-4)
        assert math.isclose(upper, gauss_u, rel_tol=1e-4)

    @pytest.mark.parametrize("bad_n", [-1, -10, 1.5, True, False, "5", None])
    def test_invalid_n_counts_raises(self, bad_n: object) -> None:
        with pytest.raises(ValueError, match="n_counts"):
            gehrels86_poisson_limits(bad_n)  # type: ignore[arg-type]

    @pytest.mark.parametrize("bad_s", [0.0, -1.0, math.nan, math.inf, -math.inf, True, "1"])
    def test_invalid_sigma_level_raises(self, bad_s: object) -> None:
        with pytest.raises(ValueError, match="sigma_level"):
            gehrels86_poisson_limits(5, sigma_level=bad_s)  # type: ignore[arg-type]


class TestDriverRobotham10CosmicVariance:
    """Tests for Driver & Robotham (2010, Eq. 4) empirical cosmic variance."""

    def test_reference_square_volume_exact_formula(self) -> None:
        a = 100.0
        b = 100.0
        c = DRIVER10_REF_DEPTH_MPC
        cv_frac = driver_robotham10_cosmic_variance_frac(a, b, c, n_fields=1)
        x = math.log10(a * b * DRIVER10_REF_DEPTH_MPC)
        expected = (DRIVER10_POLY_C0 + DRIVER10_POLY_C1 * x + DRIVER10_POLY_C2 * x * x) / 100.0
        assert math.isclose(cv_frac, expected, rel_tol=1e-12)
        assert 0.14 < cv_frac < 0.16

    def test_transverse_symmetry(self) -> None:
        cv_ab = driver_robotham10_cosmic_variance_frac(200.0, 50.0, 300.0, n_fields=2)
        cv_ba = driver_robotham10_cosmic_variance_frac(50.0, 200.0, 300.0, n_fields=2)
        assert math.isclose(cv_ab, cv_ba, rel_tol=1e-15)

    def test_n_fields_inverse_sqrt_scaling(self) -> None:
        cv1 = driver_robotham10_cosmic_variance_frac(50.0, 50.0, 200.0, n_fields=1)
        cv4 = driver_robotham10_cosmic_variance_frac(50.0, 50.0, 200.0, n_fields=4)
        cv9 = driver_robotham10_cosmic_variance_frac(50.0, 50.0, 200.0, n_fields=9)
        assert math.isclose(cv4, cv1 / 2.0, rel_tol=1e-12)
        assert math.isclose(cv9, cv1 / 3.0, rel_tol=1e-12)

    def test_depth_inverse_sqrt_scaling(self) -> None:
        cv_c1 = driver_robotham10_cosmic_variance_frac(40.0, 40.0, 100.0)
        cv_c4 = driver_robotham10_cosmic_variance_frac(40.0, 40.0, 400.0)
        assert math.isclose(cv_c4, cv_c1 / 2.0, rel_tol=1e-12)

    def test_elongated_strip_reduces_cosmic_variance(self) -> None:
        cv_square = driver_robotham10_cosmic_variance_frac(100.0, 100.0, 291.0)
        cv_strip = driver_robotham10_cosmic_variance_frac(200.0, 50.0, 291.0)
        expected_ratio = 1.0 - DRIVER10_ASPECT_COEFF * math.sqrt(200.0 / 50.0 - 1.0)
        assert cv_strip < cv_square
        assert math.isclose(cv_strip / cv_square, expected_ratio, rel_tol=1e-12)

    def test_strictly_decreasing_across_valid_domain(self) -> None:
        # Span A = B from near lower bound (A*B*291 = 1e2 -> A ≈ 0.59) to upper bound (1e8 -> A ≈ 586)
        sides = [0.6, 2.0, 10.0, 50.0, 200.0, 580.0]
        values = [driver_robotham10_cosmic_variance_frac(s, s, 291.0) for s in sides]
        for earlier, later in zip(values, values[1:]):
            assert earlier > later > 0.0

    def test_domain_bounds_enforced(self) -> None:
        # Below 10^2
        with pytest.raises(ValueError, match="valid domain"):
            driver_robotham10_cosmic_variance_frac(0.5, 0.5, 291.0)
        # Above 10^8 (prevents quadratic upturn)
        with pytest.raises(ValueError, match="valid domain"):
            driver_robotham10_cosmic_variance_frac(600.0, 600.0, 291.0)
        # Boundary values are accepted
        low_side = math.sqrt(DRIVER10_MIN_REF_VOL_MPC3 / DRIVER10_REF_DEPTH_MPC) * (1.0 + 1e-12)
        high_side = math.sqrt(DRIVER10_MAX_REF_VOL_MPC3 / DRIVER10_REF_DEPTH_MPC) * (1.0 - 1e-12)
        assert driver_robotham10_cosmic_variance_frac(low_side, low_side, 291.0) > 0.0
        assert driver_robotham10_cosmic_variance_frac(high_side, high_side, 291.0) > 0.0

    def test_extreme_aspect_ratio_rejected(self) -> None:
        # A/B = 1200 -> 1 - 0.03 * sqrt(1199) < 0; A*B*291 = 1200 * 0.25 * 291 = 87300 (in vol domain)
        with pytest.raises(ValueError, match="aspect-ratio"):
            driver_robotham10_cosmic_variance_frac(600.0, 0.5, 291.0)

    @pytest.mark.parametrize("bad", [0.0, -5.0, math.nan, math.inf, True, False, "10"])
    def test_invalid_dimensions_raise(self, bad: object) -> None:
        with pytest.raises(ValueError):
            driver_robotham10_cosmic_variance_frac(bad, 10.0, 100.0)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            driver_robotham10_cosmic_variance_frac(10.0, bad, 100.0)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            driver_robotham10_cosmic_variance_frac(10.0, 10.0, bad)  # type: ignore[arg-type]

    @pytest.mark.parametrize("bad_nf", [0, -2, 1.5, True, False, "2"])
    def test_invalid_n_fields_raises(self, bad_nf: object) -> None:
        with pytest.raises(ValueError, match="n_fields"):
            driver_robotham10_cosmic_variance_frac(10.0, 10.0, 100.0, n_fields=bad_nf)  # type: ignore[arg-type]


class TestTotalCountFractionalError:
    """Tests for combined Poisson + cosmic-variance fractional error."""

    def test_pure_poisson_when_cv_zero(self) -> None:
        assert math.isclose(total_count_fractional_error(100.0, 0.0), 0.1, rel_tol=1e-15)

    def test_quadrature_combination(self) -> None:
        # 1/sqrt(100) = 0.1, sigma_cv = 0.1 -> sqrt(2) * 0.1
        err = total_count_fractional_error(100.0, 0.1)
        assert math.isclose(err, 0.1 * math.sqrt(2.0), rel_tol=1e-15)

    def test_cosmic_variance_floor_at_large_n(self) -> None:
        sigma_cv = 0.08
        err = total_count_fractional_error(1.0e12, sigma_cv)
        assert math.isclose(err, sigma_cv, rel_tol=1e-9)

    @pytest.mark.parametrize("bad_n", [0.0, -10.0, math.nan, math.inf, True])
    def test_invalid_n_counts_raises(self, bad_n: object) -> None:
        with pytest.raises(ValueError, match="n_counts"):
            total_count_fractional_error(bad_n, 0.1)  # type: ignore[arg-type]

    @pytest.mark.parametrize("bad_cv", [-0.01, math.nan, math.inf, False])
    def test_invalid_cv_raises(self, bad_cv: object) -> None:
        with pytest.raises(ValueError, match="cosmic_variance_frac"):
            total_count_fractional_error(10.0, bad_cv)  # type: ignore[arg-type]


class TestVMaxLuminosityFunction:
    """Tests for Schmidt (1968) 1/V_max estimator."""

    def test_identical_volumes_exact_poisson_identity(self) -> None:
        n = 25
        v = 1.0e5
        dm = 0.5
        phi, sigma_phi = v_max_luminosity_function([v] * n, bin_width=dm)
        assert math.isclose(phi, n / (v * dm), rel_tol=1e-14)
        assert math.isclose(sigma_phi, math.sqrt(n) / (v * dm), rel_tol=1e-14)

    def test_heterogeneous_volumes(self) -> None:
        vols = [100.0, 200.0, 500.0]
        dm = 0.25
        phi, sigma_phi = v_max_luminosity_function(vols, bin_width=dm)
        expected_phi = (1.0 / 100.0 + 1.0 / 200.0 + 1.0 / 500.0) / dm
        expected_sigma = math.sqrt(1.0 / 100.0**2 + 1.0 / 200.0**2 + 1.0 / 500.0**2) / dm
        assert math.isclose(phi, expected_phi, rel_tol=1e-14)
        assert math.isclose(sigma_phi, expected_sigma, rel_tol=1e-14)

    def test_extreme_volume_scales_no_overflow_or_underflow(self) -> None:
        # 1e-200 squared would underflow naive sum(1/v^2), but math.hypot stays exact
        phi_hi, sig_hi = v_max_luminosity_function([1.0e200, 1.0e200], bin_width=1.0)
        assert math.isclose(phi_hi, 2.0e-200, rel_tol=1e-12)
        assert math.isclose(sig_hi, math.sqrt(2.0) * 1.0e-200, rel_tol=1e-12)

    @pytest.mark.parametrize("bad_seq", [[], (), "123", b"123", 42, None])
    def test_invalid_sequence_raises(self, bad_seq: object) -> None:
        with pytest.raises(ValueError, match="v_max_list_mpc3"):
            v_max_luminosity_function(bad_seq)  # type: ignore[arg-type]

    @pytest.mark.parametrize("bad_elem", [0.0, -10.0, math.nan, math.inf, True, "100"])
    def test_invalid_element_raises(self, bad_elem: object) -> None:
        with pytest.raises(ValueError, match="v_max_list_mpc3"):
            v_max_luminosity_function([100.0, bad_elem])  # type: ignore[list-item]

    @pytest.mark.parametrize("bad_dm", [0.0, -0.5, math.nan, math.inf, True])
    def test_invalid_bin_width_raises(self, bad_dm: object) -> None:
        with pytest.raises(ValueError, match="bin_width"):
            v_max_luminosity_function([100.0], bin_width=bad_dm)  # type: ignore[arg-type]


class TestEffectiveSurveyVolume:
    """Tests for completeness-weighted effective survey volume."""

    def test_boundaries_and_linearity(self) -> None:
        v = 2.5e6
        assert effective_survey_volume_mpc3(v, 0.0) == 0.0
        assert effective_survey_volume_mpc3(v, 1.0) == v
        assert math.isclose(effective_survey_volume_mpc3(v, 0.72), 0.72 * v, rel_tol=1e-15)

    @pytest.mark.parametrize("bad_vol", [0.0, -1.0, math.nan, math.inf, True])
    def test_invalid_volume_raises(self, bad_vol: object) -> None:
        with pytest.raises(ValueError, match="comoving_volume_mpc3"):
            effective_survey_volume_mpc3(bad_vol, 0.5)  # type: ignore[arg-type]

    @pytest.mark.parametrize("bad_comp", [-0.01, 1.01, math.nan, math.inf, True, False])
    def test_invalid_completeness_raises(self, bad_comp: object) -> None:
        with pytest.raises(ValueError, match="completeness"):
            effective_survey_volume_mpc3(1.0e6, bad_comp)  # type: ignore[arg-type]


class TestDataclassEvaluators:
    """Tests for frozen dataclass summary evaluators and exports."""

    def test_evaluate_poisson_limits(self) -> None:
        res = evaluate_poisson_limits(10, sigma_level=1.0)
        assert isinstance(res, PoissonCountLimits)
        assert res.n_counts == 10
        assert res.sigma_level == 1.0
        assert math.isclose(res.err_minus, 10.0 - res.lower, rel_tol=1e-15)
        assert math.isclose(res.err_plus, res.upper - 10.0, rel_tol=1e-15)
        with pytest.raises(FrozenInstanceError):
            res.n_counts = 11  # type: ignore[misc]

    def test_evaluate_survey_variance_budget_regimes(self) -> None:
        # Shot-noise dominated (small N in large volume)
        shot = evaluate_survey_variance_budget(100.0, 100.0, 291.0, n_counts=5.0, n_fields=2)
        assert isinstance(shot, SurveyVarianceBudget)
        assert math.isclose(shot.volume_mpc3, 2.0 * 100.0 * 100.0 * 291.0, rel_tol=1e-15)
        assert not shot.cv_dominated
        assert shot.total_frac_error > shot.poisson_frac_error

        # Cosmic-variance dominated (large N in small volume)
        cv_dom = evaluate_survey_variance_budget(20.0, 20.0, 100.0, n_counts=10_000.0, n_fields=1)
        assert cv_dom.cv_dominated
        assert math.isclose(cv_dom.total_frac_error, cv_dom.cosmic_variance_frac, rel_tol=1e-2)
        with pytest.raises(FrozenInstanceError):
            cv_dom.n_fields = 3  # type: ignore[misc]

    def test_evaluate_v_max_bin_kish_effective_n(self) -> None:
        uniform = evaluate_v_max_bin([500.0, 500.0, 500.0, 500.0], bin_width=0.5)
        assert isinstance(uniform, VMaxEstimate)
        assert uniform.n_objects == 4
        assert math.isclose(uniform.effective_n, 4.0, rel_tol=1e-14)

        skewed = evaluate_v_max_bin([10.0, 1000.0, 1000.0, 1000.0], bin_width=0.5)
        assert 1.0 < skewed.effective_n < 4.0
        with pytest.raises(FrozenInstanceError):
            skewed.n_objects = 5  # type: ignore[misc]

    def test_all_exports_present(self) -> None:
        for name in cv.__all__:
            assert hasattr(cv, name)
