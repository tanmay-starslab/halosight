"""Unit tests for cgs_client.spectral_stacking."""

from __future__ import annotations

import math
import random

import pytest

from cgs_client.spectral_stacking import (
    bootstrap_stack_confidence,
    inverse_variance_stack,
    median_stack,
    normalize_linear_continuum,
    resample_linear,
)


class TestResampleLinear:
    def test_exact_linear_interpolation_sorted_grid(self) -> None:
        x_src = [-100.0, -50.0, 0.0, 50.0, 100.0]
        y_src = [2.0 * x + 10.0 for x in x_src]
        x_dst = [-100.0, -75.0, -25.0, 0.0, 12.5, 50.0, 100.0]

        result = resample_linear(x_src, y_src, x_dst)
        expected = [2.0 * x + 10.0 for x in x_dst]
        assert result == pytest.approx(expected, rel=1e-12, abs=1e-12)

    def test_exact_linear_interpolation_unsorted_dst(self) -> None:
        x_src = [0.0, 10.0, 30.0, 60.0]
        y_src = [1.0, 2.0, 4.0, 1.0]
        x_dst = [45.0, 5.0, 0.0, 60.0, 20.0]

        result = resample_linear(x_src, y_src, x_dst)
        expected = [2.5, 1.5, 1.0, 1.0, 3.0]
        assert result == pytest.approx(expected, rel=1e-12, abs=1e-12)

    def test_out_of_bounds_uses_fill_value_without_extrapolation(self) -> None:
        x_src = [-50.0, 0.0, 50.0]
        y_src = [1.0, 0.5, 1.0]
        x_dst = [-100.0, -50.0001, -50.0, 0.0, 50.0, 50.0001, 200.0, math.nan, math.inf]

        default_res = resample_linear(x_src, y_src, x_dst)
        assert math.isnan(default_res[0])
        assert math.isnan(default_res[1])
        assert default_res[2] == pytest.approx(1.0)
        assert default_res[3] == pytest.approx(0.5)
        assert default_res[4] == pytest.approx(1.0)
        assert math.isnan(default_res[5])
        assert math.isnan(default_res[6])
        assert math.isnan(default_res[7])
        assert math.isnan(default_res[8])

        custom_res = resample_linear(x_src, y_src, x_dst, fill_value=-999.0)
        assert custom_res[0] == -999.0
        assert custom_res[1] == -999.0
        assert custom_res[2] == pytest.approx(1.0)
        assert custom_res[5] == -999.0
        assert custom_res[7] == -999.0
        assert custom_res[8] == -999.0

    def test_nan_in_y_src_preserves_exact_finite_nodes(self) -> None:
        x_src = [0.0, 10.0, 20.0, 30.0]
        y_src = [1.0, math.nan, 2.0, 4.0]
        x_dst = [0.0, 5.0, 10.0, 15.0, 20.0, 25.0]

        res = resample_linear(x_src, y_src, x_dst)
        assert res[0] == pytest.approx(1.0)
        assert math.isnan(res[1])
        assert math.isnan(res[2])
        assert math.isnan(res[3])
        assert res[4] == pytest.approx(2.0)
        assert res[5] == pytest.approx(3.0)

    def test_single_point_and_empty_dst(self) -> None:
        assert resample_linear([10.0], [2.5], [0.0, 10.0, 20.0], fill_value=-1.0) == [-1.0, 2.5, -1.0]
        assert resample_linear([0.0, 1.0], [1.0, 2.0], []) == []

    def test_input_validation(self) -> None:
        with pytest.raises(ValueError, match="empty"):
            resample_linear([], [], [0.0])
        with pytest.raises(ValueError, match="same length"):
            resample_linear([0.0, 1.0], [1.0], [0.5])
        with pytest.raises(ValueError, match="strictly increasing"):
            resample_linear([0.0, 2.0, 1.0], [1.0, 1.0, 1.0], [0.5])
        with pytest.raises(ValueError, match="strictly increasing"):
            resample_linear([0.0, 1.0, 1.0], [1.0, 1.0, 1.0], [0.5])
        with pytest.raises(ValueError, match="finite"):
            resample_linear([0.0, math.nan, 2.0], [1.0, 1.0, 1.0], [0.5])
        with pytest.raises(ValueError, match="real number"):
            resample_linear([0.0, True], [1.0, 2.0], [0.5])  # type: ignore[list-item]
        with pytest.raises(ValueError, match="real number"):
            resample_linear([0.0, 1.0], [1.0, 2.0], [0.5], fill_value=False)  # type: ignore[arg-type]


class TestInverseVarianceStack:
    @pytest.mark.parametrize("n_sightlines", [1, 4, 9, 16, 25])
    def test_snr_improvement_sqrt_n_for_identical_sightlines(self, n_sightlines: int) -> None:
        sigma = 0.2
        base_flux = [1.0, 0.75, 0.4, 0.85, 1.0]
        fluxes = [list(base_flux) for _ in range(n_sightlines)]
        errs = [[sigma] * len(base_flux) for _ in range(n_sightlines)]

        stacked_flux, stacked_err, n_contrib = inverse_variance_stack(fluxes, errs)
        expected_err = sigma / math.sqrt(n_sightlines)

        assert stacked_flux == pytest.approx(base_flux, rel=1e-12, abs=1e-12)
        assert stacked_err == pytest.approx([expected_err] * len(base_flux), rel=1e-12, abs=1e-12)
        assert n_contrib == [n_sightlines] * len(base_flux)

    def test_unequal_error_weighting(self) -> None:
        # w1 = 1 / 0.1^2 = 100, w2 = 1 / 0.2^2 = 25 -> weights 4:1
        fluxes = [[1.0, 0.5], [2.0, 1.5]]
        errs = [[0.1, 0.2], [0.2, 0.1]]

        stacked_flux, stacked_err, n_contrib = inverse_variance_stack(fluxes, errs)
        assert stacked_flux == pytest.approx([1.2, 1.3], rel=1e-12)
        expected_err = 1.0 / math.sqrt(100.0 + 25.0)
        assert stacked_err == pytest.approx([expected_err, expected_err], rel=1e-12)
        assert n_contrib == [2, 2]

    def test_nan_and_non_positive_error_masking(self) -> None:
        fluxes = [
            [1.0, math.nan, 0.8, math.inf],
            [2.0, 0.5, 1.2, math.nan],
            [3.0, 0.7, 1.0, 1.0],
        ]
        errs = [
            [0.1, 0.1, 0.0, 0.1],       # pixel 2 masked by err == 0, pixel 3 by inf flux
            [0.1, 0.1, -0.2, 0.1],      # pixel 2 masked by err < 0, pixel 3 by NaN flux
            [math.nan, 0.1, math.inf, -1.0],  # pixel 0 by NaN err, pixel 2 by inf err, pixel 3 by err < 0
        ]

        stacked_flux, stacked_err, n_contrib = inverse_variance_stack(fluxes, errs)
        # Pixel 0: spectra 0, 1 (1.0, 2.0 with equal err 0.1)
        assert stacked_flux[0] == pytest.approx(1.5)
        assert stacked_err[0] == pytest.approx(0.1 / math.sqrt(2.0))
        assert n_contrib[0] == 2
        # Pixel 1: spectra 1, 2 (0.5, 0.7 with equal err 0.1)
        assert stacked_flux[1] == pytest.approx(0.6)
        assert stacked_err[1] == pytest.approx(0.1 / math.sqrt(2.0))
        assert n_contrib[1] == 2
        # Pixel 2 & 3: zero valid contributors
        assert math.isnan(stacked_flux[2]) and math.isnan(stacked_err[2]) and n_contrib[2] == 0
        assert math.isnan(stacked_flux[3]) and math.isnan(stacked_err[3]) and n_contrib[3] == 0

    def test_extreme_error_scales_no_overflow_or_underflow(self) -> None:
        for scale in (1e-180, 1e180):
            fluxes = [[1.0], [3.0]]
            errs = [[scale], [scale]]
            stacked_flux, stacked_err, n_contrib = inverse_variance_stack(fluxes, errs)
            assert stacked_flux[0] == pytest.approx(2.0)
            assert stacked_err[0] == pytest.approx(scale / math.sqrt(2.0))
            assert n_contrib == [2]

    def test_input_validation(self) -> None:
        assert inverse_variance_stack([[]], [[]]) == ([], [], [])
        with pytest.raises(ValueError, match="at least one spectrum"):
            inverse_variance_stack([], [])
        with pytest.raises(ValueError, match="same number of spectra"):
            inverse_variance_stack([[1.0]], [[0.1], [0.1]])
        with pytest.raises(ValueError, match="same number of pixels"):
            inverse_variance_stack([[1.0, 2.0]], [[0.1]])
        with pytest.raises(ValueError, match="does not match"):
            inverse_variance_stack([[1.0, 2.0], [1.0]], [[0.1, 0.1], [0.1, 0.1]])


class TestMedianStack:
    def test_exact_outlier_rejection(self) -> None:
        fluxes = [
            [0.99, 0.50, 1.01],
            [1.00, 0.52, 1.00],
            [1.01, 0.48, 0.99],
            [1.00, 0.51, 1.00],
            [1.0e6, -500.0, 1.0e9],  # extreme cosmic ray / interloper outlier
        ]

        med, n_contrib = median_stack(fluxes)
        assert med == pytest.approx([1.00, 0.50, 1.00])
        assert n_contrib == [5, 5, 5]

    def test_even_odd_and_nan_masking(self) -> None:
        fluxes = [
            [1.0, 10.0, math.nan],
            [3.0, math.nan, math.nan],
            [5.0, 20.0, math.inf],
            [7.0, 30.0, -math.inf],
        ]

        med, n_contrib = median_stack(fluxes)
        # Pixel 0: [1, 3, 5, 7] -> 4.0 (even)
        assert med[0] == pytest.approx(4.0)
        assert n_contrib[0] == 4
        # Pixel 1: [10, 20, 30] -> 20.0 (odd)
        assert med[1] == pytest.approx(20.0)
        assert n_contrib[1] == 3
        # Pixel 2: all non-finite
        assert math.isnan(med[2])
        assert n_contrib[2] == 0

    def test_input_validation(self) -> None:
        with pytest.raises(ValueError, match="at least one spectrum"):
            median_stack([])
        with pytest.raises(ValueError, match="does not match"):
            median_stack([[1.0, 2.0], [1.0]])
        with pytest.raises(ValueError, match="real number"):
            median_stack([[True, 1.0]])  # type: ignore[list-item]


class TestBootstrapStackConfidence:
    @pytest.mark.parametrize("statistic", ["mean", "median"])
    def test_deterministic_seeded_reproducibility_and_ordering(self, statistic: str) -> None:
        fluxes = [
            [0.90, 0.40, 1.05],
            [1.02, 0.55, 0.95],
            [0.98, 0.50, 1.00],
            [1.10, 0.65, 1.02],
            [0.95, 0.45, 0.98],
            [1.05, 0.90, 1.01],  # slightly skewed at pixel 1
        ]

        random.seed(12345)
        global_before = random.getstate()

        c1, lo1, hi1 = bootstrap_stack_confidence(fluxes, n_boot=300, seed=42, statistic=statistic)
        c2, lo2, hi2 = bootstrap_stack_confidence(fluxes, n_boot=300, seed=42, statistic=statistic)
        c3, lo3, hi3 = bootstrap_stack_confidence(fluxes, n_boot=300, seed=99, statistic=statistic)

        assert random.getstate() == global_before
        assert c1 == c2
        assert lo1 == lo2
        assert hi1 == hi2
        assert (c1, lo1, hi1) != (c3, lo3, hi3)

        for lo, mid, hi in zip(lo1, c1, hi1):
            assert lo <= mid <= hi

    def test_constant_sightlines_and_nan_handling(self) -> None:
        fluxes = [
            [1.0, 0.5, math.nan],
            [1.0, math.nan, math.nan],
            [1.0, 0.5, math.nan],
        ]
        center, p16, p84 = bootstrap_stack_confidence(fluxes, n_boot=100, seed=7, statistic="mean")
        assert p16[0] == pytest.approx(1.0)
        assert center[0] == pytest.approx(1.0)
        assert p84[0] == pytest.approx(1.0)
        assert p16[1] == pytest.approx(0.5)
        assert center[1] == pytest.approx(0.5)
        assert p84[1] == pytest.approx(0.5)
        assert math.isnan(p16[2]) and math.isnan(center[2]) and math.isnan(p84[2])

    def test_input_validation(self) -> None:
        with pytest.raises(ValueError, match="statistic"):
            bootstrap_stack_confidence([[1.0]], statistic="mode")
        with pytest.raises(ValueError, match="n_boot"):
            bootstrap_stack_confidence([[1.0]], n_boot=0)
        with pytest.raises(ValueError, match="integer"):
            bootstrap_stack_confidence([[1.0]], n_boot=True)  # type: ignore[arg-type]
        with pytest.raises(ValueError, match="integer"):
            bootstrap_stack_confidence([[1.0]], seed=3.14)  # type: ignore[arg-type]
        with pytest.raises(ValueError, match="at least one spectrum"):
            bootstrap_stack_confidence([])


class TestNormalizeLinearContinuum:
    def test_recovers_gaussian_line_on_tilted_continuum(self) -> None:
        velocities = [float(v) for v in range(-500, 501, 10)]
        true_profile = [1.0 - 0.65 * math.exp(-0.5 * (v / 35.0) ** 2) for v in velocities]
        continuum = [1.5 + 0.0012 * v for v in velocities]
        raw_flux = [c * p for c, p in zip(continuum, true_profile)]

        normalized = normalize_linear_continuum(
            velocities,
            raw_flux,
            blue_window=(-500.0, -250.0),
            red_window=(250.0, 500.0),
        )

        # In the flanking windows (|v| >= 250 km/s, >7 sigma from line center),
        # the Gaussian absorption is <1e-11, so recovery is exact to ~1e-10.
        assert normalized == pytest.approx(true_profile, rel=1e-9, abs=1e-9)

    def test_nan_pixels_excluded_from_fit_and_preserved(self) -> None:
        velocities = [-300.0, -250.0, -200.0, 0.0, 200.0, 250.0, 300.0]
        continuum = [2.0 + 0.002 * v for v in velocities]
        raw_flux = [c for c in continuum]
        raw_flux[1] = math.nan  # NaN inside blue window
        raw_flux[3] = 0.5 * continuum[3]  # absorption at line center
        raw_flux[5] = math.nan  # NaN inside red window

        normalized = normalize_linear_continuum(
            velocities,
            raw_flux,
            blue_window=(-300.0, -200.0),
            red_window=(200.0, 300.0),
        )

        assert normalized[0] == pytest.approx(1.0)
        assert math.isnan(normalized[1])
        assert normalized[2] == pytest.approx(1.0)
        assert normalized[3] == pytest.approx(0.5)
        assert normalized[4] == pytest.approx(1.0)
        assert math.isnan(normalized[5])
        assert normalized[6] == pytest.approx(1.0)

    def test_input_validation(self) -> None:
        v = [-300.0, -200.0, 0.0, 200.0, 300.0]
        f = [1.0, 1.0, 0.5, 1.0, 1.0]

        with pytest.raises(ValueError, match="empty"):
            normalize_linear_continuum([], [], blue_window=(-300.0, -200.0), red_window=(200.0, 300.0))
        with pytest.raises(ValueError, match="same length"):
            normalize_linear_continuum(v, f[:-1], blue_window=(-300.0, -200.0), red_window=(200.0, 300.0))
        with pytest.raises(ValueError, match="v_min < v_max"):
            normalize_linear_continuum(v, f, blue_window=(-200.0, -300.0), red_window=(200.0, 300.0))
        with pytest.raises(ValueError, match="blue_window contains no finite"):
            normalize_linear_continuum(v, f, blue_window=(-500.0, -400.0), red_window=(200.0, 300.0))
        with pytest.raises(ValueError, match="red_window contains no finite"):
            normalize_linear_continuum(v, f, blue_window=(-300.0, -200.0), red_window=(400.0, 500.0))
        with pytest.raises(ValueError, match="non-positive"):
            normalize_linear_continuum(
                v,
                [0.0, 0.0, 0.0, 0.0, 0.0],
                blue_window=(-300.0, -200.0),
                red_window=(200.0, 300.0),
            )


class TestEndToEndStackingPipeline:
    def test_resample_normalize_stack_and_bootstrap(self) -> None:
        common_v = [float(v) for v in range(-300, 301, 20)]
        rng = random.Random(2026)

        resampled_fluxes: list[list[float]] = []
        resampled_errs: list[list[float]] = []
        for idx in range(9):
            offset = (idx - 4) * 2.5
            v_src = [float(v) + offset for v in range(-400, 401, 20)]
            cont = [1.2 + 0.0005 * v for v in v_src]
            raw = [
                c * (1.0 - 0.5 * math.exp(-0.5 * (v / 40.0) ** 2)) + rng.gauss(0.0, 0.02)
                for v, c in zip(v_src, cont)
            ]
            norm = normalize_linear_continuum(
                v_src,
                raw,
                blue_window=(-380.0, -200.0),
                red_window=(200.0, 380.0),
            )
            resampled_fluxes.append(resample_linear(v_src, norm, common_v))
            resampled_errs.append([0.02] * len(common_v))

        iv_flux, iv_err, n_contrib = inverse_variance_stack(resampled_fluxes, resampled_errs)
        center, p16, p84 = bootstrap_stack_confidence(resampled_fluxes, n_boot=200, seed=42)

        mid_idx = common_v.index(0.0)
        assert n_contrib[mid_idx] == 9
        assert iv_err[mid_idx] == pytest.approx(0.02 / 3.0)
        assert iv_flux[mid_idx] == pytest.approx(0.5, abs=0.04)
        for lo, mid, hi in zip(p16, center, p84):
            assert lo <= mid <= hi
