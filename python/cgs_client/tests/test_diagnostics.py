"""Unit tests for the pure-Python scientific CGM sightline diagnostics module."""

from __future__ import annotations

import math
from statistics import NormalDist

import pytest

import cgs_client
from cgs_client import (
    covering_fraction,
    diagnostics,
    format_radial_profile_latex,
    radial_profile_summary,
    velocity_width_v90,
    wilson_interval,
)


class TestWilsonInterval:
    def test_zero_detections_edge_case(self) -> None:
        lo, hi = wilson_interval(0, 10, confidence=0.6827)
        z = NormalDist().inv_cdf(0.5 + 0.5 * 0.6827)
        expected_hi = (z * z) / (10.0 + z * z)
        assert lo == 0.0
        assert math.isclose(hi, expected_hi, rel_tol=1e-12)
        assert 0.0 < hi < 1.0

    def test_all_detections_edge_case(self) -> None:
        lo, hi = wilson_interval(10, 10, confidence=0.6827)
        z = NormalDist().inv_cdf(0.5 + 0.5 * 0.6827)
        expected_lo = 10.0 / (10.0 + z * z)
        assert hi == 1.0
        assert math.isclose(lo, expected_lo, rel_tol=1e-12)
        assert 0.0 < lo < 1.0

    def test_empty_sample_returns_nan(self) -> None:
        lo, hi = wilson_interval(0, 0)
        assert math.isnan(lo)
        assert math.isnan(hi)

    def test_bounds_never_overflow_unit_interval(self) -> None:
        for conf in (0.6827, 0.90, 0.95, 0.99):
            for n in (1, 2, 5, 25):
                for k in range(n + 1):
                    lo, hi = wilson_interval(k, n, confidence=conf)
                    p = k / n
                    assert 0.0 <= lo <= p <= hi <= 1.0

    def test_higher_confidence_gives_wider_interval(self) -> None:
        lo68, hi68 = wilson_interval(5, 10, confidence=0.6827)
        lo95, hi95 = wilson_interval(5, 10, confidence=0.95)
        assert lo95 < lo68 < 0.5 < hi68 < hi95
        assert math.isclose(0.5 - lo68, hi68 - 0.5, rel_tol=1e-12)
        assert math.isclose(0.5 - lo95, hi95 - 0.5, rel_tol=1e-12)

    def test_validation_errors(self) -> None:
        with pytest.raises(ValueError):
            wilson_interval(-1, 5)
        with pytest.raises(ValueError):
            wilson_interval(6, 5)
        with pytest.raises(ValueError):
            wilson_interval(0, -1)
        with pytest.raises(ValueError):
            wilson_interval(1, 5, confidence=0.0)
        with pytest.raises(ValueError):
            wilson_interval(1, 5, confidence=1.0)
        with pytest.raises(ValueError):
            wilson_interval(1, 5, confidence=math.nan)
        with pytest.raises(ValueError):
            wilson_interval(True, 5)  # type: ignore[arg-type]


class TestCoveringFraction:
    def test_overall_covering_fraction_and_nan_filtering(self) -> None:
        vals = [14.2, 13.8, 12.9, math.nan, 13.5, math.inf, -math.inf, 13.1]
        res = covering_fraction(vals, threshold=13.5)
        assert res["k"] == 3
        assert res["n"] == 5
        assert res["n_ignored"] == 3
        assert math.isclose(res["fraction"], 0.6, rel_tol=1e-12)
        lo, hi = wilson_interval(3, 5)
        assert math.isclose(res["lo"], lo, rel_tol=1e-12)
        assert math.isclose(res["hi"], hi, rel_tol=1e-12)
        assert "bins" not in res

    def test_overall_empty_or_all_nan(self) -> None:
        res = covering_fraction([math.nan, math.inf], threshold=13.5)
        assert res["k"] == 0
        assert res["n"] == 0
        assert res["n_ignored"] == 2
        assert math.isnan(res["fraction"])
        assert math.isnan(res["lo"])
        assert math.isnan(res["hi"])

    def test_binned_covering_fraction_including_right_boundary(self) -> None:
        impact_b = [10.0, 25.0, 50.0, 75.0, 100.0, math.nan, 30.0, 150.0]
        values = [14.5, 14.0, 13.2, 13.9, 13.6, 14.1, math.nan, 12.0]
        bins = [0.0, 50.0, 100.0]

        res = covering_fraction(values, threshold=13.5, bins=bins, impact_b=impact_b)
        # Valid finite pairs: (10,14.5), (25,14.0), (50,13.2), (75,13.9), (100,13.6), (150,12.0)
        assert res["n"] == 6
        assert res["k"] == 4
        assert res["n_ignored"] == 2

        bin_rows = res["bins"]
        assert len(bin_rows) == 2

        # Bin 0: [0, 50) -> (10, 14.5), (25, 14.0) => k=2, n=2
        assert bin_rows[0]["b_min"] == 0.0
        assert bin_rows[0]["b_max"] == 50.0
        assert bin_rows[0]["b_mid"] == 25.0
        assert bin_rows[0]["k"] == 2
        assert bin_rows[0]["n"] == 2
        assert bin_rows[0]["fraction"] == 1.0
        assert bin_rows[0]["hi"] == 1.0
        assert 0.0 < bin_rows[0]["lo"] < 1.0

        # Bin 1: [50, 100] -> (50, 13.2), (75, 13.9), (100, 13.6) => k=2, n=3
        assert bin_rows[1]["k"] == 2
        assert bin_rows[1]["n"] == 3
        assert math.isclose(bin_rows[1]["fraction"], 2.0 / 3.0, rel_tol=1e-12)

    def test_validation_errors(self) -> None:
        with pytest.raises(ValueError):
            covering_fraction([13.0, 14.0], threshold=13.5, bins=[0.0, 50.0])
        with pytest.raises(ValueError):
            covering_fraction([13.0, 14.0], threshold=13.5, impact_b=[10.0, 20.0])
        with pytest.raises(ValueError):
            covering_fraction([13.0, 14.0], threshold=13.5, bins=[0.0, 50.0], impact_b=[10.0])
        with pytest.raises(ValueError):
            covering_fraction([13.0], threshold=13.5, bins=[50.0, 50.0], impact_b=[50.0])
        with pytest.raises(ValueError):
            covering_fraction([13.0], threshold=math.nan)


class TestRadialProfileSummary:
    def test_linear_binning_and_percentiles(self) -> None:
        impact_b = [10.0, 20.0, 30.0, 40.0, 60.0, 70.0, math.nan, 25.0]
        values = [10.0, 20.0, 30.0, 40.0, 0.0, 5.0, 99.0, math.nan]
        rows = radial_profile_summary(impact_b, values, bins=[0.0, 50.0, 100.0, 150.0])
        assert len(rows) == 3

        # Bin 0: [10, 20, 30, 40]
        r0 = rows[0]
        assert r0["count"] == 4
        assert r0["n"] == 4
        assert r0["k"] == 4
        assert math.isclose(r0["median"], 25.0, rel_tol=1e-12)
        assert math.isclose(r0["mean"], 25.0, rel_tol=1e-12)
        assert math.isclose(r0["p16"], 14.8, rel_tol=1e-12)
        assert math.isclose(r0["p84"], 35.2, rel_tol=1e-12)
        assert r0["detection_fraction"] == 1.0
        assert r0["fc_hi"] == 1.0

        # Bin 1: [0, 5] -> 1 detected (value > 0) out of 2
        r1 = rows[1]
        assert r1["count"] == 2
        assert r1["k"] == 1
        assert math.isclose(r1["median"], 2.5, rel_tol=1e-12)
        assert math.isclose(r1["detection_fraction"], 0.5, rel_tol=1e-12)

        # Bin 2: empty
        r2 = rows[2]
        assert r2["count"] == 0
        assert math.isnan(r2["median"])
        assert math.isnan(r2["p16"])
        assert math.isnan(r2["p84"])
        assert math.isnan(r2["mean"])
        assert math.isnan(r2["detection_fraction"])

    def test_log_space_handles_non_positive_values_cleanly(self) -> None:
        impact_b = [10.0, 20.0, 30.0, 40.0]
        values = [1e13, 1e14, 1e15, 0.0]
        rows = radial_profile_summary(impact_b, values, bins=[0.0, 50.0], log_space=True)
        assert len(rows) == 1
        r0 = rows[0]
        assert r0["count"] == 4
        assert r0["k"] == 3
        assert math.isclose(r0["detection_fraction"], 0.75, rel_tol=1e-12)
        assert math.isclose(r0["median"], 14.0, rel_tol=1e-12)
        assert math.isclose(r0["mean"], 14.0, rel_tol=1e-12)
        assert r0["log_space"] is True

    def test_explicit_threshold(self) -> None:
        impact_b = [10.0, 20.0, 30.0]
        values = [13.2, 13.6, 14.1]
        rows = radial_profile_summary(impact_b, values, bins=[0.0, 50.0], threshold=13.5)
        assert rows[0]["k"] == 2
        assert rows[0]["count"] == 3
        assert math.isclose(rows[0]["detection_fraction"], 2.0 / 3.0, rel_tol=1e-12)


class TestVelocityWidthV90:
    def test_gaussian_analytical_parity_tau_and_flux(self) -> None:
        sigma = 25.0
        mu = 12.5
        n_pix = 4001
        v_min, v_max = -250.0, 250.0
        vel = [v_min + (v_max - v_min) * i / (n_pix - 1) for i in range(n_pix)]
        tau = [1.8 * math.exp(-0.5 * ((v - mu) / sigma) ** 2) for v in vel]
        flux = [math.exp(-t) for t in tau]

        expected_dv90 = 2.0 * 1.6448536269514722 * sigma

        res_tau = velocity_width_v90(vel, tau, is_flux=False)
        res_flux = velocity_width_v90(vel, flux, is_flux=True)

        assert math.isclose(res_tau["dv90_kms"], expected_dv90, rel_tol=5e-4)
        assert math.isclose(res_tau["v_centroid_kms"], mu, abs_tol=1e-6)
        assert math.isclose(res_tau["v50_kms"], mu, abs_tol=1e-3)

        assert math.isclose(res_flux["dv90_kms"], expected_dv90, rel_tol=5e-4)
        assert math.isclose(res_flux["v_centroid_kms"], mu, abs_tol=1e-6)
        assert math.isclose(res_flux["dv90_kms"], res_tau["dv90_kms"], rel_tol=1e-12)

    def test_decreasing_velocity_grid_matches_increasing(self) -> None:
        vel = [-100.0 + 2.0 * i for i in range(101)]
        tau = [math.exp(-0.5 * ((v - 5.0) / 15.0) ** 2) for v in vel]
        res_inc = velocity_width_v90(vel, tau)
        res_dec = velocity_width_v90(list(reversed(vel)), list(reversed(tau)))
        assert math.isclose(res_inc["dv90_kms"], res_dec["dv90_kms"], rel_tol=1e-12)
        assert math.isclose(res_inc["v_centroid_kms"], res_dec["v_centroid_kms"], rel_tol=1e-12)

    def test_flux_floor_and_continuum_overshoot_guards(self) -> None:
        vel = [-40.0, -20.0, 0.0, 20.0, 40.0]
        # Overshoot > 1.0 in continuum and saturated/negative core flux
        flux = [1.05, 0.5, -0.1, 0.0, 1.02]
        res = velocity_width_v90(vel, flux, is_flux=True, flux_floor=1e-4)
        assert math.isfinite(res["dv90_kms"])
        assert res["dv90_kms"] > 0.0
        assert math.isfinite(res["v_centroid_kms"])
        assert res["tau_integrated_kms"] > 0.0

    def test_zero_absorption_returns_zero_width_and_nan_velocities(self) -> None:
        vel = [-50.0, 0.0, 50.0]
        res = velocity_width_v90(vel, [1.0, 1.02, 1.0], is_flux=True)
        assert res["dv90_kms"] == 0.0
        assert res["tau_integrated_kms"] == 0.0
        assert math.isnan(res["v05_kms"])
        assert math.isnan(res["v50_kms"])
        assert math.isnan(res["v95_kms"])
        assert math.isnan(res["v_centroid_kms"])

    def test_strict_finiteness_and_monotonicity_guards(self) -> None:
        with pytest.raises(ValueError):
            velocity_width_v90([0.0, math.nan, 2.0], [0.1, 0.2, 0.1])
        with pytest.raises(ValueError):
            velocity_width_v90([0.0, 1.0, 2.0], [0.1, math.inf, 0.1])
        with pytest.raises(ValueError):
            velocity_width_v90([0.0, 1.0, 1.0], [0.1, 0.2, 0.1])
        with pytest.raises(ValueError):
            velocity_width_v90([0.0, 2.0, 1.0], [0.1, 0.2, 0.1])
        with pytest.raises(ValueError):
            velocity_width_v90([0.0], [0.1])
        with pytest.raises(ValueError):
            velocity_width_v90([0.0, 1.0], [0.1, 0.2], flux_floor=0.0)
        with pytest.raises(ValueError):
            velocity_width_v90([0.0, 1.0], [0.1, 0.2], flux_floor=1.0)


class TestFormatRadialProfileLatex:
    def test_formats_radial_profile_and_escapes_special_chars(self) -> None:
        rows = radial_profile_summary(
            [10.0, 25.0, 75.0],
            [14.2, 13.8, 13.1],
            bins=[0.0, 50.0, 100.0, 150.0],
            threshold=13.5,
        )
        latex = format_radial_profile_latex(
            rows,
            caption=r"O_VI 100% profile & stats ($z=0$) \test",
            label="tab:ovi_profile",
            ion_label="O_VI & C_IV",
        )
        assert r"\begin{table}" in latex
        assert r"\end{table}" in latex
        assert r"\begin{tabular}{lcccc}" in latex
        assert r"\label{tab:ovi_profile}" in latex
        # Verify single-pass escaping (no double-escaped \textbackslash\{\})
        assert r"\textbackslash{}test" in latex
        assert r"\textbackslash\{\}" not in latex
        assert r"O\_VI 100\% profile \& stats (\$z=0\$)" in latex
        assert r"Median (O\_VI \& C\_IV)" in latex
        # Empty 3rd bin renders math-mode $\cdots$ (never bare \cdots in text-mode tabular cells)
        assert r"& 0 & $\cdots$ & $\cdots$ & $\cdots$ \\" in latex

    def test_formats_covering_fraction_bins_directly(self) -> None:
        cf = covering_fraction(
            [14.0, 13.0, 14.5],
            threshold=13.5,
            bins=[0.0, 50.0, 100.0],
            impact_b=[20.0, 30.0, 80.0],
        )
        latex = format_radial_profile_latex(cf["bins"], ion_label="Mg II")
        assert r"\begin{tabular}{lccc}" in latex
        assert r"$f_c$ (Mg II)" in latex
        assert "1/2" in latex
        assert "1/1" in latex


def test_package_exports() -> None:
    assert diagnostics.covering_fraction is covering_fraction
    assert cgs_client.covering_fraction is covering_fraction
    assert cgs_client.radial_profile_summary is radial_profile_summary
    assert cgs_client.velocity_width_v90 is velocity_width_v90
    assert cgs_client.format_radial_profile_latex is format_radial_profile_latex
    assert cgs_client.wilson_interval is wilson_interval
