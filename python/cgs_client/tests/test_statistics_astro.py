"""Unit tests for cgs_client.statistics_astro."""

from __future__ import annotations

import math
import statistics

import pytest

from cgs_client.statistics_astro import (
    MAD_TO_SIGMA,
    biweight_location,
    biweight_scale,
    kaplan_meier_survival,
    mad_sigma,
    spearman_rho,
    weighted_linear_fit,
)


# ---------------------------------------------------------------------------
# mad_sigma
# ---------------------------------------------------------------------------


class TestMadSigma:
    def test_exact_odd_and_even(self) -> None:
        # [1, 2, 3, 4, 5]: median=3, |x-3|=[2, 1, 0, 1, 2] -> MAD=1
        assert mad_sigma([1.0, 2.0, 3.0, 4.0, 5.0]) == pytest.approx(MAD_TO_SIGMA, rel=1e-12)
        # [1, 2, 4, 5]: median=3, |x-3|=[2, 1, 1, 2] -> MAD=1.5
        assert mad_sigma([1.0, 2.0, 4.0, 5.0]) == pytest.approx(1.5 * MAD_TO_SIGMA, rel=1e-12)

    def test_single_and_constant_zero(self) -> None:
        assert mad_sigma([42.0]) == 0.0
        assert mad_sigma([7.5, 7.5, 7.5, 7.5]) == 0.0

    def test_outlier_robustness(self) -> None:
        clean = [-2.0, -1.0, -0.5, 0.0, 0.5, 1.0, 2.0]
        contaminated = [*clean, 1000.0]
        assert mad_sigma(contaminated) == pytest.approx(mad_sigma(clean), rel=0.3)

    @pytest.mark.parametrize(
        "bad",
        [
            [],
            [1.0, math.nan],
            [1.0, math.inf],
            [1.0, -math.inf],
            [True, 2.0],
            [1.0, False],
            "1234",
        ],
    )
    def test_invalid_inputs_raise(self, bad: object) -> None:
        with pytest.raises(ValueError):
            mad_sigma(bad)  # type: ignore[arg-type]


# ---------------------------------------------------------------------------
# biweight_location & biweight_scale
# ---------------------------------------------------------------------------


class TestBiweight:
    def test_symmetric_distribution_matches_center(self) -> None:
        vals = [-2.0, -1.0, -0.5, 0.0, 0.5, 1.0, 2.0]
        assert biweight_location(vals) == pytest.approx(0.0, abs=1e-12)
        # Beers et al. (1990) eq. (9) exact hand check:
        # M = 0, MAD = 1.0, c = 9.0 -> u_i = x_i / 9
        num = sum((x * x) * ((1.0 - (x / 9.0) ** 2) ** 4) for x in vals)
        den = sum((1.0 - (x / 9.0) ** 2) * (1.0 - 5.0 * (x / 9.0) ** 2) for x in vals)
        expected_scale = math.sqrt(len(vals) * num) / abs(den)
        assert biweight_scale(vals) == pytest.approx(expected_scale, rel=1e-12)

    def test_outlier_immunity_10x_and_100x(self) -> None:
        # Simulated galaxy-cluster radial velocities [km/s] around 1000 km/s
        core = [985.0, 992.0, 997.0, 1000.0, 1003.0, 1008.0, 1015.0, 990.0, 1010.0, 1001.0]
        contaminated = [*core, 10_000.0]  # 10x interloper outlier

        mean_clean = statistics.fmean(core)
        mean_contam = statistics.fmean(contaminated)
        std_clean = statistics.stdev(core)
        std_contam = statistics.stdev(contaminated)

        loc_clean = biweight_location(core)
        loc_contam = biweight_location(contaminated)
        scale_clean = biweight_scale(core)
        scale_contam = biweight_scale(contaminated)

        # Arithmetic mean and std blow up under the 10x outlier
        assert abs(mean_contam - mean_clean) > 800.0
        assert std_contam > 200.0 * std_clean

        # Biweight location and scale remain tightly anchored to the core
        assert abs(loc_contam - loc_clean) < 1.0
        assert abs(scale_contam - scale_clean) < 1.5

    def test_zero_mad_fallback(self) -> None:
        # >50% identical values -> MAD == 0
        vals = [5.0, 5.0, 5.0, 5.0, 100.0]
        assert biweight_location(vals) == 5.0
        assert biweight_scale(vals) == 0.0

        # Single element
        assert biweight_location([12.3]) == 12.3
        assert biweight_scale([12.3]) == 0.0

    def test_tiny_c_fallback(self) -> None:
        # Even-length array with no element equal to median -> tiny c excludes all points
        vals = [1.0, 2.0, 4.0, 5.0]
        assert biweight_location(vals, c=0.01) == pytest.approx(3.0)
        assert biweight_scale(vals, c=0.01) == 0.0

    @pytest.mark.parametrize("bad_c", [0.0, -6.0, math.nan, math.inf, True])
    def test_invalid_c_raises(self, bad_c: object) -> None:
        with pytest.raises(ValueError):
            biweight_location([1.0, 2.0, 3.0], c=bad_c)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            biweight_scale([1.0, 2.0, 3.0], c=bad_c)  # type: ignore[arg-type]

    @pytest.mark.parametrize("bad_vals", [[], [1.0, math.nan], [False, 2.0]])
    def test_invalid_values_raise(self, bad_vals: object) -> None:
        with pytest.raises(ValueError):
            biweight_location(bad_vals)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            biweight_scale(bad_vals)  # type: ignore[arg-type]


# ---------------------------------------------------------------------------
# kaplan_meier_survival
# ---------------------------------------------------------------------------


class TestKaplanMeierSurvival:
    def test_uncensored_textbook_exact(self) -> None:
        values = [10.0, 20.0, 30.0, 40.0]
        is_det = [True, True, True, True]
        steps = kaplan_meier_survival(values, is_det)

        assert len(steps) == 4
        # S(t_j) = (4 - j) / 4, Greenwood SE = sqrt(S * (1 - S) / 4) for uncensored data
        expected_s = [0.75, 0.50, 0.25, 0.0]
        for (val, s, err), x_exp, s_exp in zip(steps, values, expected_s):
            assert val == x_exp
            assert s == pytest.approx(s_exp, abs=1e-12)
            expected_err = math.sqrt(s_exp * (1.0 - s_exp) / 4.0) if s_exp > 0.0 else 0.0
            assert err == pytest.approx(expected_err, abs=1e-12)

    def test_right_censored_textbook_with_ties(self) -> None:
        # Classic right-censored example (unordered input to verify sorting):
        # t=1 (det), t=2 (det, censored tie -> censored stays at risk at t=2),
        # t=3 (censored), t=4 (det), t=5 (censored)
        values = [4.0, 1.0, 2.0, 5.0, 2.0, 3.0]
        is_det = [True, True, False, False, True, False]
        steps = kaplan_meier_survival(values, is_det, censored_type="right")

        assert len(steps) == 3

        # t=1: n=6, d=1 -> S=5/6, GW_sum = 1/(6*5) = 1/30
        assert steps[0][0] == 1.0
        assert steps[0][1] == pytest.approx(5.0 / 6.0, rel=1e-12)
        assert steps[0][2] == pytest.approx((5.0 / 6.0) * math.sqrt(1.0 / 30.0), rel=1e-12)

        # t=2: n=5, d=1, c=1 -> S=(5/6)*(4/5)=2/3, GW_sum = 1/30 + 1/(5*4) = 1/30 + 1/20 = 1/12
        assert steps[1][0] == 2.0
        assert steps[1][1] == pytest.approx(2.0 / 3.0, rel=1e-12)
        assert steps[1][2] == pytest.approx((2.0 / 3.0) * math.sqrt(1.0 / 12.0), rel=1e-12)

        # t=3: c=1 (n drops from 3 to 2, no step)
        # t=4: n=2, d=1 -> S=(2/3)*(1/2)=1/3, GW_sum = 1/12 + 1/(2*1) = 7/12
        assert steps[2][0] == 4.0
        assert steps[2][1] == pytest.approx(1.0 / 3.0, rel=1e-12)
        assert steps[2][2] == pytest.approx((1.0 / 3.0) * math.sqrt(7.0 / 12.0), rel=1e-12)

    def test_left_censored_cgm_upper_limits(self) -> None:
        # CGM log10(N_OVI / cm^-2) sample with non-detection upper limits:
        # 13.0 (det), 13.5 (upper limit), 14.0 (det), 14.5 (det)
        values = [14.0, 13.5, 14.5, 13.0]
        is_det = [True, False, True, True]
        steps = kaplan_meier_survival(values, is_det, censored_type="left")

        # Returned ascending in value, non-increasing in survival_prob = P(X >= x)
        assert [row[0] for row in steps] == [13.0, 14.0, 14.5]
        # Axis reversal y = -x:
        # x=14.5 (det): n=4, d=1 -> S_Y=3/4 -> S_X=1/4, err=(3/4)*sqrt(1/12)
        # x=14.0 (det): n=3, d=1 -> S_Y=1/2 -> S_X=1/2, err=(1/2)*sqrt(1/12 + 1/6) = 0.25
        # x=13.5 (upper limit): n drops 2 -> 1
        # x=13.0 (det): n=1, d=1 -> S_Y=0 -> S_X=1.0, err=0.0
        assert steps[0][1] == pytest.approx(1.0, abs=1e-12)
        assert steps[0][2] == pytest.approx(0.0, abs=1e-12)

        assert steps[1][1] == pytest.approx(0.5, abs=1e-12)
        assert steps[1][2] == pytest.approx(0.25, abs=1e-12)

        assert steps[2][1] == pytest.approx(0.25, abs=1e-12)
        assert steps[2][2] == pytest.approx(0.75 * math.sqrt(1.0 / 12.0), abs=1e-12)

    def test_left_censored_zero_value_not_negative_zero(self) -> None:
        steps = kaplan_meier_survival([0.0, 1.0], [True, True], censored_type="left")
        assert steps[0][0] == 0.0
        assert math.copysign(1.0, steps[0][0]) > 0.0

    def test_all_censored_returns_empty(self) -> None:
        assert kaplan_meier_survival([1.0, 2.0, 3.0], [False, False, False]) == []
        assert kaplan_meier_survival([1.0, 2.0, 3.0], [False, False, False], censored_type="left") == []

    def test_strict_guards(self) -> None:
        with pytest.raises(ValueError):
            kaplan_meier_survival([], [])
        with pytest.raises(ValueError):
            kaplan_meier_survival([1.0, 2.0], [True])
        with pytest.raises(ValueError):
            # Strict boolean guard: integer 1/0 must be rejected
            kaplan_meier_survival([1.0, 2.0], [1, 0])  # type: ignore[list-item]
        with pytest.raises(ValueError):
            kaplan_meier_survival([1.0, math.nan], [True, True])
        with pytest.raises(ValueError):
            kaplan_meier_survival([True, 2.0], [True, True])  # type: ignore[list-item]
        with pytest.raises(ValueError):
            kaplan_meier_survival([1.0, 2.0], [True, True], censored_type="interval")  # type: ignore[arg-type]


# ---------------------------------------------------------------------------
# weighted_linear_fit
# ---------------------------------------------------------------------------


class TestWeightedLinearFit:
    def test_exact_noiseless_recovery_and_errors(self) -> None:
        x = [0.0, 1.0, 2.0, 3.0, 4.0]
        true_slope = 2.5
        true_intercept = -1.25
        y = [true_intercept + true_slope * xi for xi in x]
        sigma = [0.5] * len(x)

        res = weighted_linear_fit(x, y, sigma)
        assert res["slope"] == pytest.approx(true_slope, abs=1e-12)
        assert res["intercept"] == pytest.approx(true_intercept, abs=1e-12)
        assert res["chi2"] == pytest.approx(0.0, abs=1e-12)
        assert res["dof"] == 3.0
        assert res["reduced_chi2"] == pytest.approx(0.0, abs=1e-12)

        # Analytical errors for equal sigma=0.5, x=[0,1,2,3,4]:
        # S_w = 5 / 0.25 = 20, x_bar = 2, S_tt = (4+1+0+1+4) / 0.25 = 40
        assert res["slope_err"] == pytest.approx(math.sqrt(1.0 / 40.0), rel=1e-12)
        assert res["intercept_err"] == pytest.approx(math.sqrt(1.0 / 20.0 + 4.0 / 40.0), rel=1e-12)

    def test_heteroscedastic_weights_and_reduced_chi2(self) -> None:
        # First three points lie near y = 2x + 1 with tight errors; 4th point is noisy
        x = [1.0, 2.0, 3.0, 4.0]
        y = [3.1, 4.9, 7.1, 20.0]
        sigma = [0.1, 0.1, 0.1, 100.0]

        res = weighted_linear_fit(x, y, sigma)
        # Tight points dominate the fit
        assert res["slope"] == pytest.approx(2.0, abs=0.05)
        assert res["intercept"] == pytest.approx(1.0, abs=0.1)
        assert res["dof"] == 2.0
        assert res["reduced_chi2"] == pytest.approx(res["chi2"] / 2.0, rel=1e-12)

        # Verify against direct Bevington & Robinson normal equations
        w = [1.0 / (s * s) for s in sigma]
        sw = sum(w)
        sx = sum(wi * xi for wi, xi in zip(w, x))
        sy = sum(wi * yi for wi, yi in zip(w, y))
        sxx = sum(wi * xi * xi for wi, xi in zip(w, x))
        sxy = sum(wi * xi * yi for wi, xi, yi in zip(w, x, y))
        delta = sw * sxx - sx * sx
        assert res["slope"] == pytest.approx((sw * sxy - sx * sy) / delta, rel=1e-10)
        assert res["intercept"] == pytest.approx((sxx * sy - sx * sxy) / delta, rel=1e-10)
        assert res["slope_err"] == pytest.approx(math.sqrt(sw / delta), rel=1e-10)
        assert res["intercept_err"] == pytest.approx(math.sqrt(sxx / delta), rel=1e-10)

    def test_large_x_offset_numerical_stability(self) -> None:
        offset = 1.0e8
        x = [offset + i for i in range(5)]
        y = [3.0 * i + 7.0 for i in range(5)]
        sigma = [0.2] * 5
        res = weighted_linear_fit(x, y, sigma)
        assert res["slope"] == pytest.approx(3.0, rel=1e-10)
        assert res["chi2"] == pytest.approx(0.0, abs=1e-8)

    def test_two_points_dof_zero(self) -> None:
        res = weighted_linear_fit([0.0, 2.0], [1.0, 5.0], [0.5, 0.5])
        assert res["slope"] == pytest.approx(2.0, abs=1e-12)
        assert res["intercept"] == pytest.approx(1.0, abs=1e-12)
        assert res["chi2"] == pytest.approx(0.0, abs=1e-12)
        assert res["dof"] == 0.0
        assert math.isnan(res["reduced_chi2"])

    def test_invalid_inputs_raise(self) -> None:
        with pytest.raises(ValueError):
            weighted_linear_fit([1.0], [2.0], [0.1])
        with pytest.raises(ValueError):
            weighted_linear_fit([1.0, 2.0], [1.0], [0.1, 0.1])
        with pytest.raises(ValueError):
            weighted_linear_fit([1.0, 2.0], [1.0, 2.0], [0.1])
        with pytest.raises(ValueError):
            weighted_linear_fit([1.0, 2.0], [1.0, 2.0], [0.0, 0.1])
        with pytest.raises(ValueError):
            weighted_linear_fit([1.0, 2.0], [1.0, 2.0], [-0.1, 0.1])
        with pytest.raises(ValueError):
            weighted_linear_fit([5.0, 5.0, 5.0], [1.0, 2.0, 3.0], [0.1, 0.1, 0.1])
        with pytest.raises(ValueError):
            # Non-binary-exact constant x must still be rejected before floating-point centering
            weighted_linear_fit([0.1, 0.1, 0.1], [0.0, 1.0, 2.0], [0.1, 0.1, 0.1])
        with pytest.raises(ValueError):
            weighted_linear_fit([1.0, math.nan], [1.0, 2.0], [0.1, 0.1])
        with pytest.raises(ValueError):
            weighted_linear_fit([True, 2.0], [1.0, 2.0], [0.1, 0.1])  # type: ignore[list-item]


# ---------------------------------------------------------------------------
# spearman_rho
# ---------------------------------------------------------------------------


class TestSpearmanRho:
    def test_perfect_monotone_positive_and_negative(self) -> None:
        x = [1.0, 2.0, 3.0, 4.0, 5.0]
        y_exp = [math.exp(v) for v in x]
        y_neg = [-v * v for v in x]
        assert spearman_rho(x, y_exp) == pytest.approx(1.0, abs=1e-12)
        assert spearman_rho(x, y_neg) == pytest.approx(-1.0, abs=1e-12)

    def test_exact_tie_averaged_ranks(self) -> None:
        # x = [1, 2, 2, 4] -> ranks = [1.0, 2.5, 2.5, 4.0], centered = [-1.5, 0.0, 0.0, 1.5], sum sq = 4.5
        # y = [10, 30, 20, 40] -> ranks = [1.0, 3.0, 2.0, 4.0], centered = [-1.5, 0.5, -0.5, 1.5], sum sq = 5.0
        # cov = (-1.5)(-1.5) + 0 + 0 + (1.5)(1.5) = 4.5
        # rho = 4.5 / sqrt(4.5 * 5.0) = sqrt(4.5 / 5.0) = sqrt(0.9)
        x = [1.0, 2.0, 2.0, 4.0]
        y = [10.0, 30.0, 20.0, 40.0]
        assert spearman_rho(x, y) == pytest.approx(math.sqrt(0.9), rel=1e-12)

        # Identical tied sequences -> rho == 1.0; negated -> rho == -1.0
        assert spearman_rho(x, x) == pytest.approx(1.0, abs=1e-12)
        assert spearman_rho(x, [-v for v in x]) == pytest.approx(-1.0, abs=1e-12)

    def test_symmetry_and_sign_flip(self) -> None:
        x = [1.0, 4.0, 2.0, 5.0, 3.0, 2.0]
        y = [2.0, 3.0, 5.0, 4.0, 1.0, 5.0]
        rho_xy = spearman_rho(x, y)
        assert -1.0 <= rho_xy <= 1.0
        assert spearman_rho(y, x) == pytest.approx(rho_xy, abs=1e-12)
        assert spearman_rho(x, [-v for v in y]) == pytest.approx(-rho_xy, abs=1e-12)

    def test_invalid_inputs_raise(self) -> None:
        with pytest.raises(ValueError):
            spearman_rho([1.0], [2.0])
        with pytest.raises(ValueError):
            spearman_rho([1.0, 2.0], [1.0])
        with pytest.raises(ValueError):
            spearman_rho([3.0, 3.0, 3.0], [1.0, 2.0, 3.0])
        with pytest.raises(ValueError):
            spearman_rho([1.0, 2.0, 3.0], [4.0, 4.0, 4.0])
        with pytest.raises(ValueError):
            spearman_rho([1.0, math.inf], [1.0, 2.0])
        with pytest.raises(ValueError):
            spearman_rho([1.0, 2.0], [False, True])  # type: ignore[list-item]
