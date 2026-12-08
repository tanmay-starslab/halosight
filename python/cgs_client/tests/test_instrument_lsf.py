"""Unit tests for cgs_client.instrument_lsf."""

from __future__ import annotations

import math
from dataclasses import FrozenInstanceError
from typing import Any

import pytest

from cgs_client.curve_of_growth import curve_of_growth_ew_ma
from cgs_client.instrument_lsf import (
    FWHM_TO_SIGMA,
    HST_COS_G130M,
    HST_COS_G160M,
    JWST_NIRSPEC_H,
    KECK_HIRES,
    LINEAR_COG_PREFACTOR_CM2_A,
    SDSS_BOSS,
    SPECTROGRAPH_PRESETS,
    SPEED_OF_LIGHT_KMS,
    VLT_UVES,
    SpectrographPreset,
    convolve_gaussian_lsf,
    fwhm_kms_to_sigma_kms,
    get_preset,
    list_presets,
    min_detectable_ew_ma,
    min_detectable_log_n_cm2,
    resolving_power_to_fwhm_kms,
)


def _trapezoid_ew(velocity_kms: list[float], flux: list[float]) -> float:
    """Compute velocity-integrated equivalent width integral (1 - F) dv [km/s]."""
    total = 0.0
    for i in range(1, len(velocity_kms)):
        dv = velocity_kms[i] - velocity_kms[i - 1]
        total += 0.5 * ((1.0 - flux[i - 1]) + (1.0 - flux[i])) * dv
    return total


class TestSpectrographPresets:
    def test_canonical_presets_present_and_consistent(self) -> None:
        presets = list_presets()
        assert len(presets) == 6
        names = {p.name for p in presets}
        assert names == {
            "HST_COS_G130M",
            "HST_COS_G160M",
            "KECK_HIRES",
            "VLT_UVES",
            "JWST_NIRSPEC_H",
            "SDSS_BOSS",
        }
        for preset in presets:
            assert preset.resolving_power > 0.0
            assert preset.fwhm_kms == pytest.approx(
                resolving_power_to_fwhm_kms(preset.resolving_power), rel=1e-12
            )
            assert preset.sigma_kms == pytest.approx(
                fwhm_kms_to_sigma_kms(preset.fwhm_kms), rel=1e-12
            )
            assert preset.lambda_min_a < preset.lambda_max_a
            assert preset.pixel_sampling_kms > 0.0
            assert preset.pixels_per_resel > 1.0
            assert preset.notes.strip()

    def test_preset_immutability(self) -> None:
        with pytest.raises(FrozenInstanceError):
            HST_COS_G130M.resolving_power = 20_000.0  # type: ignore[misc]
        with pytest.raises(TypeError):
            SPECTROGRAPH_PRESETS["CUSTOM"] = HST_COS_G130M  # type: ignore[index]

    def test_get_preset_normalization_and_errors(self) -> None:
        assert get_preset("HST_COS_G130M") is HST_COS_G130M
        assert get_preset("hst-cos-g130m") is HST_COS_G130M
        assert get_preset("  hst cos g160m  ") is HST_COS_G160M
        assert get_preset("keck_hires") is KECK_HIRES
        assert get_preset("vlt-uves") is VLT_UVES
        assert get_preset("jwst nirspec h") is JWST_NIRSPEC_H
        assert get_preset("sdss-boss") is SDSS_BOSS

        with pytest.raises(KeyError, match="Unknown spectrograph preset"):
            get_preset("NONEXISTENT_INSTRUMENT")

        for bad_name in ("", "   ", None, 123, True):
            with pytest.raises(ValueError):
                get_preset(bad_name)  # type: ignore[arg-type]

    def test_preset_constructor_validation(self) -> None:
        with pytest.raises(ValueError, match="name"):
            SpectrographPreset("", 10_000.0, 30.0, 1000.0, 2000.0, 5.0, "notes")
        with pytest.raises(ValueError, match="lambda_max_a"):
            SpectrographPreset("BAD", 10_000.0, 30.0, 2000.0, 1000.0, 5.0, "notes")
        with pytest.raises(ValueError, match="resolving_power"):
            SpectrographPreset("BAD", True, 30.0, 1000.0, 2000.0, 5.0, "notes")  # type: ignore[arg-type]
        with pytest.raises(ValueError, match="notes"):
            SpectrographPreset("BAD", 10_000.0, 30.0, 1000.0, 2000.0, 5.0, 42)  # type: ignore[arg-type]


class TestResolutionConversions:
    def test_resolving_power_to_fwhm_kms(self) -> None:
        assert resolving_power_to_fwhm_kms(18_000.0) == pytest.approx(
            SPEED_OF_LIGHT_KMS / 18_000.0, rel=1e-12
        )
        assert resolving_power_to_fwhm_kms(45_000.0) == pytest.approx(
            SPEED_OF_LIGHT_KMS / 45_000.0, rel=1e-12
        )
        # Doubling R halves FWHM.
        assert resolving_power_to_fwhm_kms(40_000.0) == pytest.approx(
            0.5 * resolving_power_to_fwhm_kms(20_000.0), rel=1e-12
        )

    def test_fwhm_kms_to_sigma_kms(self) -> None:
        expected_factor = 1.0 / (2.0 * math.sqrt(2.0 * math.log(2.0)))
        assert FWHM_TO_SIGMA == pytest.approx(expected_factor, rel=1e-15)
        assert fwhm_kms_to_sigma_kms(16.655) == pytest.approx(16.655 * expected_factor, rel=1e-12)

    @pytest.mark.parametrize(
        "bad",
        [True, False, 0.0, -10.0, float("nan"), float("inf"), float("-inf"), "18000", None],
    )
    def test_conversion_input_guards(self, bad: Any) -> None:
        with pytest.raises(ValueError):
            resolving_power_to_fwhm_kms(bad)
        with pytest.raises(ValueError):
            fwhm_kms_to_sigma_kms(bad)


class TestConvolveGaussianLsf:
    def test_flat_continuum_preserved_to_machine_precision(self) -> None:
        # Uniform grid
        v_uniform = [-200.0 + 2.0 * i for i in range(201)]
        f_ones = [1.0] * len(v_uniform)
        out = convolve_gaussian_lsf(v_uniform, f_ones, HST_COS_G130M.fwhm_kms)
        assert len(out) == len(f_ones)
        assert max(abs(y - 1.0) for y in out) < 1e-14

        # Non-unity constant continuum on a near-uniform grid
        v_near = [v + 0.15 * math.sin(0.05 * v) for v in v_uniform]
        f_const = [0.42] * len(v_near)
        out_const = convolve_gaussian_lsf(v_near, f_const, 18.0)
        assert max(abs(y - 0.42) for y in out_const) < 1e-14

    def test_ew_conserved_under_lsf_convolution_uniform_and_near_uniform(self) -> None:
        # Uniform grid with a multi-component absorption feature (one narrow, one saturated)
        v_grid = [-300.0 + 1.0 * i for i in range(601)]
        flux = [
            math.exp(
                -1.8 * math.exp(-0.5 * ((v + 25.0) / 6.0) ** 2)
                - 0.6 * math.exp(-0.5 * ((v - 40.0) / 10.0) ** 2)
            )
            for v in v_grid
        ]
        ew_before = _trapezoid_ew(v_grid, flux)

        for fwhm in (KECK_HIRES.fwhm_kms, HST_COS_G130M.fwhm_kms, 40.0):
            conv = convolve_gaussian_lsf(v_grid, flux, fwhm)
            ew_after = _trapezoid_ew(v_grid, conv)
            rel_err = abs(ew_after - ew_before) / ew_before
            assert rel_err < 0.005, f"EW drift {rel_err:.6f} exceeded 0.5% for FWHM={fwhm}"

        # Near-uniform grid (gently varying spacing, e.g. relativistic / log-lambda dispersion)
        v_near = [v + 0.0015 * v * abs(v) / 300.0 for v in v_grid]
        flux_near = [1.0 - 0.75 * math.exp(-0.5 * (v / 8.0) ** 2) for v in v_near]
        ew_near_before = _trapezoid_ew(v_near, flux_near)
        conv_near = convolve_gaussian_lsf(v_near, flux_near, HST_COS_G130M.fwhm_kms)
        ew_near_after = _trapezoid_ew(v_near, conv_near)
        rel_err_near = abs(ew_near_after - ew_near_before) / ew_near_before
        assert rel_err_near < 0.005

    def test_ew_conserved_near_grid_boundaries_and_wide_lsf(self) -> None:
        v_grid = [-100.0 + 1.0 * i for i in range(201)]
        # Line within ~1.8 sigma of the left boundary (FWHM=20 -> sigma~8.49 km/s)
        flux_near_edge = [1.0 - 0.7 * math.exp(-0.5 * ((v + 85.0) / 2.0) ** 2) for v in v_grid]
        ew_before = _trapezoid_ew(v_grid, flux_near_edge)
        conv_near_edge = convolve_gaussian_lsf(v_grid, flux_near_edge, 20.0)
        ew_after = _trapezoid_ew(v_grid, conv_near_edge)
        assert abs(ew_after - ew_before) / ew_before < 1e-12

        # Extreme boundary line right next to the right edge
        flux_extreme = [1.0 - 0.7 * math.exp(-0.5 * ((v - 98.0) / 2.0) ** 2) for v in v_grid]
        ew_ext_before = _trapezoid_ew(v_grid, flux_extreme)
        conv_extreme = convolve_gaussian_lsf(v_grid, flux_extreme, 20.0)
        ew_ext_after = _trapezoid_ew(v_grid, conv_extreme)
        assert abs(ew_ext_after - ew_ext_before) / ew_ext_before < 1e-12

        # Very wide LSF (sigma >> grid span) converges to exact trapezoidal mean & conserves EW
        conv_wide = convolve_gaussian_lsf(v_grid, flux_near_edge, 5_000.0)
        ew_wide = _trapezoid_ew(v_grid, conv_wide)
        assert abs(ew_wide - ew_before) / ew_before < 1e-12
        assert max(conv_wide) - min(conv_wide) < 1e-12

    def test_exact_gaussian_profile_broadening(self) -> None:
        sigma_in = 8.0
        fwhm_lsf = 20.0
        sigma_lsf = fwhm_kms_to_sigma_kms(fwhm_lsf)
        sigma_out_expected = math.hypot(sigma_in, sigma_lsf)
        amp_in = 0.7

        v_grid = [-200.0 + 0.5 * i for i in range(801)]
        flux_in = [1.0 - amp_in * math.exp(-0.5 * (v / sigma_in) ** 2) for v in v_grid]
        flux_out = convolve_gaussian_lsf(v_grid, flux_in, fwhm_lsf)

        # Analytic convolved profile: 1 - amp_in * (sigma_in / sigma_out) * exp(-v^2 / (2 sigma_out^2))
        amp_out_expected = amp_in * (sigma_in / sigma_out_expected)
        analytic_out = [
            1.0 - amp_out_expected * math.exp(-0.5 * (v / sigma_out_expected) ** 2)
            for v in v_grid
        ]
        max_abs_diff = max(abs(a - b) for a, b in zip(flux_out, analytic_out))
        assert max_abs_diff < 1e-6

        # Directly verify second moment variance: sigma_out^2 == sigma_in^2 + sigma_lsf^2
        absorption = [1.0 - f for f in flux_out]
        norm = sum(absorption)
        mean_v = sum(v * a for v, a in zip(v_grid, absorption)) / norm
        var_v = sum((v - mean_v) ** 2 * a for v, a in zip(v_grid, absorption)) / norm
        assert var_v == pytest.approx(sigma_in**2 + sigma_lsf**2, rel=1e-4)

    def test_unresolved_narrow_lsf_and_single_pixel(self) -> None:
        v_grid = [0.0, 10.0, 20.0, 30.0]
        flux = [1.0, 0.5, 0.8, 1.0]
        # sigma << dv should smoothly recover input without underflow
        out = convolve_gaussian_lsf(v_grid, flux, 0.01)
        assert out == pytest.approx(flux, abs=1e-12)

        assert convolve_gaussian_lsf([0.0], [0.75], 15.0) == [0.75]

    def test_convolution_input_guards(self) -> None:
        with pytest.raises(ValueError, match="empty"):
            convolve_gaussian_lsf([], [], 15.0)
        with pytest.raises(ValueError, match="same length"):
            convolve_gaussian_lsf([0.0, 1.0], [1.0], 15.0)
        with pytest.raises(ValueError, match="strictly increasing"):
            convolve_gaussian_lsf([0.0, 1.0, 1.0], [1.0, 1.0, 1.0], 15.0)
        with pytest.raises(ValueError, match="strictly increasing"):
            convolve_gaussian_lsf([0.0, 2.0, 1.0], [1.0, 1.0, 1.0], 15.0)
        with pytest.raises(ValueError):
            convolve_gaussian_lsf([0.0, 1.0], [1.0, True], 15.0)  # type: ignore[list-item]
        with pytest.raises(ValueError):
            convolve_gaussian_lsf([0.0, float("nan")], [1.0, 1.0], 15.0)
        with pytest.raises(ValueError):
            convolve_gaussian_lsf([0.0, 1.0], [1.0, float("inf")], 15.0)
        with pytest.raises(ValueError):
            convolve_gaussian_lsf("0123", "1111", 15.0)  # type: ignore[arg-type]
        for bad_fwhm in (0.0, -5.0, True, False, float("nan"), float("inf")):
            with pytest.raises(ValueError):
                convolve_gaussian_lsf([0.0, 1.0], [1.0, 1.0], bad_fwhm)  # type: ignore[arg-type]


class TestDetectionLimits:
    def test_min_detectable_ew_ma_scaling_and_benchmark(self) -> None:
        # HST/COS G130M benchmark at ~1300 A: pix ~ 0.00997 A, FWHM ~ 0.072 A
        w_base = min_detectable_ew_ma(15.0, 0.00997, 0.072, redshift=0.0, n_sigma=3.0)
        expected = (3.0 * math.sqrt(0.072 / 0.00997) * 0.00997 / 15.0) * 1_000.0
        assert w_base == pytest.approx(expected, rel=1e-12)
        assert 5.0 < w_base < 6.0

        # W_min proportional to (S/N)^-1
        w_double_snr = min_detectable_ew_ma(30.0, 0.00997, 0.072, redshift=0.0, n_sigma=3.0)
        assert w_double_snr == pytest.approx(0.5 * w_base, rel=1e-12)

        # W_min proportional to (1 + z)^-1
        w_z1 = min_detectable_ew_ma(15.0, 0.00997, 0.072, redshift=1.0, n_sigma=3.0)
        assert w_z1 == pytest.approx(0.5 * w_base, rel=1e-12)
        w_z2 = min_detectable_ew_ma(15.0, 0.00997, 0.072, redshift=2.0, n_sigma=3.0)
        assert w_z2 == pytest.approx(w_base / 3.0, rel=1e-12)

        # W_min proportional to n_sigma
        w_5sig = min_detectable_ew_ma(15.0, 0.00997, 0.072, redshift=0.0, n_sigma=5.0)
        assert w_5sig == pytest.approx((5.0 / 3.0) * w_base, rel=1e-12)

    @pytest.mark.parametrize(
        "bad",
        [True, False, 0.0, -1.0, float("nan"), float("inf"), float("-inf"), "10", None],
    )
    def test_min_detectable_ew_ma_input_guards(self, bad: Any) -> None:
        with pytest.raises(ValueError):
            min_detectable_ew_ma(bad, 0.01, 0.07)
        with pytest.raises(ValueError):
            min_detectable_ew_ma(10.0, bad, 0.07)
        with pytest.raises(ValueError):
            min_detectable_ew_ma(10.0, 0.01, bad)
        with pytest.raises(ValueError):
            min_detectable_ew_ma(10.0, 0.01, 0.07, n_sigma=bad)

    @pytest.mark.parametrize(
        "bad_z",
        [True, False, -0.01, float("nan"), float("inf"), float("-inf"), "0.5", None],
    )
    def test_min_detectable_ew_ma_redshift_guards(self, bad_z: Any) -> None:
        with pytest.raises(ValueError):
            min_detectable_ew_ma(10.0, 0.01, 0.07, redshift=bad_z)

    def test_min_detectable_log_n_cm2_benchmarks_and_cog_consistency(self) -> None:
        # O VI 1031.9261 A, f = 0.13254, W_min = 20 mA -> log10(N_min) ~ 13.2043
        log_n_ovi = min_detectable_log_n_cm2(20.0, lambda_rest_a=1031.9261, f_osc=0.13254)
        expected_ovi = math.log10(LINEAR_COG_PREFACTOR_CM2_A * 20.0 / (0.13254 * 1031.9261**2))
        assert log_n_ovi == pytest.approx(expected_ovi, rel=1e-12)
        assert log_n_ovi == pytest.approx(13.2043, abs=1e-3)

        # H I Ly-alpha 1215.6701 A, f = 0.4164, W_min = 20 mA -> log10(N_min) ~ 12.565
        log_n_lya = min_detectable_log_n_cm2(20.0, lambda_rest_a=1215.6701, f_osc=0.4164)
        assert log_n_lya == pytest.approx(12.5648, abs=1e-3)

        # Scaling laws: 10x EW -> +1 dex, 10x f_osc -> -1 dex, 10x lambda -> -2 dex
        assert min_detectable_log_n_cm2(200.0, lambda_rest_a=1031.9261, f_osc=0.13254) == pytest.approx(
            log_n_ovi + 1.0, abs=1e-12
        )
        assert min_detectable_log_n_cm2(20.0, lambda_rest_a=1031.9261, f_osc=1.3254) == pytest.approx(
            log_n_ovi - 1.0, abs=1e-12
        )
        assert min_detectable_log_n_cm2(20.0, lambda_rest_a=10_319.261, f_osc=0.13254) == pytest.approx(
            log_n_ovi - 2.0, abs=1e-12
        )

        # Cross-check against exact curve_of_growth_ew_ma in the optically thin limit (1 mA)
        ew_thin_ma = 1.0
        log_n_thin = min_detectable_log_n_cm2(ew_thin_ma, lambda_rest_a=1031.9261, f_osc=0.13254)
        ew_cog = curve_of_growth_ew_ma(log_n_thin, 30.0, "OVI_1032")
        assert ew_cog == pytest.approx(ew_thin_ma, rel=0.01)

    @pytest.mark.parametrize(
        "bad",
        [True, False, 0.0, -5.0, float("nan"), float("inf"), float("-inf"), "20", None],
    )
    def test_min_detectable_log_n_cm2_input_guards(self, bad: Any) -> None:
        with pytest.raises(ValueError):
            min_detectable_log_n_cm2(bad, lambda_rest_a=1215.67, f_osc=0.4164)
        with pytest.raises(ValueError):
            min_detectable_log_n_cm2(20.0, lambda_rest_a=bad, f_osc=0.4164)
        with pytest.raises(ValueError):
            min_detectable_log_n_cm2(20.0, lambda_rest_a=1215.67, f_osc=bad)
