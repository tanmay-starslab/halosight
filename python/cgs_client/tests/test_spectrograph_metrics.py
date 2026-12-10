"""Tests for cgs_client.spectrograph_metrics."""

from __future__ import annotations

import ast
import dataclasses
import inspect
import math
from pathlib import Path

import pytest

from cgs_client import spectrograph_metrics as sm
from cgs_client.spectrograph_metrics import (
    DEFAULT_NYQUIST_OVERSAMPLING,
    FWHM_TO_SIGMA,
    NYQUIST_MIN_OVERSAMPLING,
    SPEED_OF_LIGHT_KMS,
    DetectionLimitSummary,
    ExposureNoiseBudget,
    SpectrographResolution,
    ccd_noise_budget,
    ccd_snr,
    evaluate_detection_limit,
    exposure_time_for_target_snr_s,
    min_detectable_rest_ew_angstrom,
    nyquist_pixel_scale_kms,
    resolving_power_from_fwhm_kms,
    sigma_lsf_kms,
    snr_per_resel_from_per_pixel,
    velocity_fwhm_kms,
)


class TestResolvingPowerAndLSF:
    """Tests for velocity FWHM, resolving power inversion, LSF sigma, and Nyquist scale."""

    def test_hst_cos_and_keck_hires_benchmarks(self) -> None:
        # HST/COS R = 20,000 -> ~14.99 km/s
        fwhm_cos = velocity_fwhm_kms(20_000.0)
        assert fwhm_cos == pytest.approx(14.9896229, rel=1e-7)

        # Keck/HIRES R = 45,000 -> ~6.66 km/s
        fwhm_hires = velocity_fwhm_kms(45_000.0)
        assert fwhm_hires == pytest.approx(6.6620546222, rel=1e-7)

    @pytest.mark.parametrize("r_val", [100.0, 2_000.0, 20_000.0, 45_000.0, 100_000.0, 1_000_000.0])
    def test_velocity_fwhm_and_resolving_power_roundtrip(self, r_val: float) -> None:
        fwhm = velocity_fwhm_kms(r_val)
        recovered_r = resolving_power_from_fwhm_kms(fwhm)
        assert recovered_r == pytest.approx(r_val, rel=1e-14)
        assert fwhm * r_val == pytest.approx(SPEED_OF_LIGHT_KMS, rel=1e-14)

    def test_sigma_lsf_exact_relation(self) -> None:
        r_val = 20_000.0
        fwhm = velocity_fwhm_kms(r_val)
        sigma = sigma_lsf_kms(r_val)
        expected = fwhm / (2.0 * math.sqrt(2.0 * math.log(2.0)))
        assert sigma == pytest.approx(expected, rel=1e-15)
        assert sigma == pytest.approx(fwhm * FWHM_TO_SIGMA, rel=1e-15)
        assert sigma == pytest.approx(6.36550675, rel=1e-7)

    def test_nyquist_pixel_scale_default_and_custom(self) -> None:
        r_val = 20_000.0
        fwhm = velocity_fwhm_kms(r_val)
        assert nyquist_pixel_scale_kms(r_val) == pytest.approx(
            fwhm / DEFAULT_NYQUIST_OVERSAMPLING, rel=1e-15
        )
        assert nyquist_pixel_scale_kms(r_val, oversampling=NYQUIST_MIN_OVERSAMPLING) == pytest.approx(
            fwhm / 2.0, rel=1e-15
        )
        # HST/COS has ~6 pixels per resolution element
        assert nyquist_pixel_scale_kms(r_val, oversampling=6.0) == pytest.approx(
            fwhm / 6.0, rel=1e-15
        )

    @pytest.mark.parametrize("bad_osamp", [1.999999, 1.5, 1.0, 0.0, -2.5, math.nan, math.inf])
    def test_nyquist_rejects_sub_nyquist_or_non_finite_oversampling(self, bad_osamp: float) -> None:
        with pytest.raises(ValueError):
            nyquist_pixel_scale_kms(20_000.0, oversampling=bad_osamp)


class TestCCDSNRAndExposureTime:
    """Tests for the CCD SNR equation, noise budget, and exact quadratic inversion."""

    @pytest.mark.parametrize(
        ("rate", "texp"),
        [(1.0, 100.0), (12.5, 3600.0), (1e4, 0.5), (0.01, 1e5)],
    )
    def test_pure_poisson_limit(self, rate: float, texp: float) -> None:
        snr = ccd_snr(rate, texp)
        assert snr == pytest.approx(math.sqrt(rate * texp), rel=1e-14)

    @pytest.mark.parametrize("n_exp", [1, 2, 4, 9, 16, 25])
    def test_coadding_scales_as_sqrt_n_exposures(self, n_exp: int) -> None:
        # Must hold for both Poisson-limited and full sky+dark+read-noise exposures
        snr_1 = ccd_snr(
            5.0,
            600.0,
            sky_rate_e_s=1.2,
            dark_rate_e_s=0.005,
            read_noise_e=4.5,
            n_pixels=6.0,
            n_exposures=1,
        )
        snr_n = ccd_snr(
            5.0,
            600.0,
            sky_rate_e_s=1.2,
            dark_rate_e_s=0.005,
            read_noise_e=4.5,
            n_pixels=6.0,
            n_exposures=n_exp,
        )
        assert snr_n == pytest.approx(snr_1 * math.sqrt(n_exp), rel=1e-14)

    def test_ccd_snr_manual_formula_verification(self) -> None:
        s_rate, t_exp = 10.0, 300.0
        sky, dark, rn = 2.0, 0.01, 5.0
        n_pix, n_exp = 4.0, 3

        t_tot = n_exp * t_exp
        expected = (s_rate * t_tot) / math.sqrt(
            s_rate * t_tot + n_pix * (sky + dark) * t_tot + n_exp * n_pix * rn * rn
        )
        actual = ccd_snr(
            s_rate,
            t_exp,
            sky_rate_e_s=sky,
            dark_rate_e_s=dark,
            read_noise_e=rn,
            n_pixels=n_pix,
            n_exposures=n_exp,
        )
        assert actual == pytest.approx(expected, rel=1e-15)

    def test_exposure_time_pure_poisson_and_background_limits(self) -> None:
        # Pure Poisson: t = SNR^2 / S
        assert exposure_time_for_target_snr_s(20.0, 4.0) == pytest.approx(100.0, rel=1e-14)
        # Zero read noise with sky + dark: t = SNR^2 * (S + n_pix*(B+D)) / S^2
        t_bg = exposure_time_for_target_snr_s(
            15.0, 2.0, sky_rate_e_s=3.0, dark_rate_e_s=0.5, read_noise_e=0.0, n_pixels=4.0
        )
        expected = (15.0**2) * (2.0 + 4.0 * 3.5) / (2.0**2)
        assert t_bg == pytest.approx(expected, rel=1e-14)

    @pytest.mark.parametrize(
        ("target_snr", "s_rate", "sky", "dark", "rn", "n_pix"),
        [
            (10.0, 1.0, 0.0, 0.0, 0.0, 1.0),
            (30.0, 2.5, 0.8, 0.002, 3.5, 5.0),
            (5.0, 0.02, 0.5, 0.01, 10.0, 12.0),
            (100.0, 50.0, 10.0, 0.0, 6.0, 3.0),
            (0.5, 0.001, 0.0, 0.0, 25.0, 9.0),
            (500.0, 1e4, 100.0, 0.1, 2.0, 2.5),
        ],
    )
    def test_exposure_time_roundtrip_with_ccd_snr(
        self,
        target_snr: float,
        s_rate: float,
        sky: float,
        dark: float,
        rn: float,
        n_pix: float,
    ) -> None:
        t_req = exposure_time_for_target_snr_s(
            target_snr,
            s_rate,
            sky_rate_e_s=sky,
            dark_rate_e_s=dark,
            read_noise_e=rn,
            n_pixels=n_pix,
        )
        assert t_req > 0.0
        recovered_snr = ccd_snr(
            s_rate,
            t_req,
            sky_rate_e_s=sky,
            dark_rate_e_s=dark,
            read_noise_e=rn,
            n_pixels=n_pix,
            n_exposures=1,
        )
        assert recovered_snr == pytest.approx(target_snr, rel=1e-12)

    def test_ccd_noise_budget_dominant_terms(self) -> None:
        b_src = ccd_noise_budget(100.0, 100.0, sky_rate_e_s=0.1, dark_rate_e_s=0.01, read_noise_e=2.0)
        assert b_src.dominant_noise_term == "source"
        assert b_src.total_variance_e2 == pytest.approx(
            b_src.source_electrons + b_src.sky_electrons + b_src.dark_electrons + b_src.read_noise_variance_e2,
            rel=1e-15,
        )

        b_sky = ccd_noise_budget(1.0, 1000.0, sky_rate_e_s=50.0, n_pixels=4.0)
        assert b_sky.dominant_noise_term == "sky"

        b_dark = ccd_noise_budget(1.0, 1000.0, dark_rate_e_s=20.0, n_pixels=3.0)
        assert b_dark.dominant_noise_term == "dark"

        b_read = ccd_noise_budget(1.0, 1.0, read_noise_e=15.0, n_pixels=4.0, n_exposures=2)
        assert b_read.dominant_noise_term == "read"
        assert b_read.read_noise_variance_e2 == pytest.approx(2 * 4.0 * 225.0, rel=1e-15)
        assert b_read.total_exposure_time_s == pytest.approx(2.0, rel=1e-15)


class TestSNRPerReselAndMinDetectableEW:
    """Tests for per-resel SNR conversion and minimum detectable rest-frame EW."""

    def test_snr_per_resel_scaling(self) -> None:
        assert snr_per_resel_from_per_pixel(10.0, 1.0) == pytest.approx(10.0, rel=1e-15)
        assert snr_per_resel_from_per_pixel(10.0, 4.0) == pytest.approx(20.0, rel=1e-15)
        assert snr_per_resel_from_per_pixel(8.0, 6.0) == pytest.approx(8.0 * math.sqrt(6.0), rel=1e-15)
        assert snr_per_resel_from_per_pixel(12.0, 2.5) == pytest.approx(12.0 * math.sqrt(2.5), rel=1e-15)

    def test_min_detectable_rest_ew_benchmarks(self) -> None:
        # H I Ly-alpha (1215.67 A) with HST/COS (R = 20,000, SNR_res = 10, 3-sigma)
        ew_lya = min_detectable_rest_ew_angstrom(1215.67, 20_000.0, 10.0)
        expected_lya = 3.0 * (1215.67 / 20_000.0) / 10.0
        assert ew_lya == pytest.approx(expected_lya, rel=1e-15)
        assert ew_lya == pytest.approx(0.01823505, rel=1e-7)

        # Mg II 2796.35 A with Keck/HIRES (R = 45,000, SNR_res = 30, 3-sigma)
        ew_mgii = min_detectable_rest_ew_angstrom(2796.35, 45_000.0, 30.0)
        expected_mgii = 3.0 * (2796.35 / 45_000.0) / 30.0
        assert ew_mgii == pytest.approx(expected_mgii, rel=1e-15)

    def test_min_detectable_rest_ew_redshift_cancellation(self) -> None:
        # Explicitly verify (lambda_obs / R) / (1 + z) == lambda_rest / R
        lam_rest = 1031.9261  # O VI 1032
        r_val = 18_000.0
        snr_res = 15.0
        for z in (0.0, 0.25, 1.5, 3.0):
            lam_obs = lam_rest * (1.0 + z)
            delta_lam_obs = lam_obs / r_val
            manual_rest_ew = 3.0 * (delta_lam_obs / (1.0 + z)) / snr_res
            assert min_detectable_rest_ew_angstrom(lam_rest, r_val, snr_res) == pytest.approx(
                manual_rest_ew, rel=1e-14
            )

    def test_min_detectable_rest_ew_scaling_laws(self) -> None:
        base = min_detectable_rest_ew_angstrom(1548.20, 20_000.0, 10.0, n_sigma=3.0, line_width_resels=1.0)
        # Linear in n_sigma
        assert min_detectable_rest_ew_angstrom(
            1548.20, 20_000.0, 10.0, n_sigma=5.0, line_width_resels=1.0
        ) == pytest.approx(base * (5.0 / 3.0), rel=1e-15)
        # Square-root in line_width_resels
        assert min_detectable_rest_ew_angstrom(
            1548.20, 20_000.0, 10.0, n_sigma=3.0, line_width_resels=4.0
        ) == pytest.approx(base * 2.0, rel=1e-15)
        # Inverse in R and SNR_res
        assert min_detectable_rest_ew_angstrom(
            1548.20, 40_000.0, 20.0, n_sigma=3.0, line_width_resels=1.0
        ) == pytest.approx(base / 4.0, rel=1e-15)


class TestFrozenDataclasses:
    """Tests for SpectrographResolution, ExposureNoiseBudget, and DetectionLimitSummary."""

    def test_spectrograph_resolution_factories_and_immutability(self) -> None:
        res = SpectrographResolution.from_resolving_power(20_000.0, oversampling=3.0)
        assert res.resolving_power_r == pytest.approx(20_000.0)
        assert res.fwhm_kms == pytest.approx(velocity_fwhm_kms(20_000.0))
        assert res.sigma_lsf_kms == pytest.approx(sigma_lsf_kms(20_000.0))
        assert res.nyquist_pixel_scale_kms == pytest.approx(res.fwhm_kms / 3.0)
        assert res.oversampling == pytest.approx(3.0)

        res_from_fwhm = SpectrographResolution.from_fwhm_kms(res.fwhm_kms, oversampling=3.0)
        assert res_from_fwhm.resolving_power_r == pytest.approx(20_000.0, rel=1e-14)

        with pytest.raises(dataclasses.FrozenInstanceError):
            res.resolving_power_r = 10_000.0  # type: ignore[misc]

    def test_exposure_noise_budget_immutability(self) -> None:
        budget = ccd_noise_budget(10.0, 100.0, sky_rate_e_s=1.0, read_noise_e=3.0)
        with pytest.raises(dataclasses.FrozenInstanceError):
            budget.snr = 999.0  # type: ignore[misc]

    def test_detection_limit_summary_and_immutability(self) -> None:
        summary = evaluate_detection_limit(1215.67, 20_000.0, 12.0, n_sigma=5.0, line_width_resels=2.0)
        assert summary.delta_lambda_rest_angstrom == pytest.approx(1215.67 / 20_000.0, rel=1e-15)
        assert summary.fwhm_kms == pytest.approx(velocity_fwhm_kms(20_000.0), rel=1e-15)
        assert summary.min_rest_ew_milliangstrom == pytest.approx(
            summary.min_rest_ew_angstrom * 1000.0, rel=1e-15
        )
        with pytest.raises(dataclasses.FrozenInstanceError):
            summary.n_sigma = 1.0  # type: ignore[misc]

    def test_dataclass_post_init_validation(self) -> None:
        with pytest.raises(ValueError):
            SpectrographResolution(
                resolving_power_r=20_000.0,
                fwhm_kms=15.0,
                sigma_lsf_kms=6.3,
                nyquist_pixel_scale_kms=6.0,
                oversampling=1.5,
            )
        with pytest.raises(ValueError):
            ExposureNoiseBudget(
                source_electrons=100.0,
                sky_electrons=-1.0,
                dark_electrons=0.0,
                read_noise_variance_e2=0.0,
                total_variance_e2=100.0,
                snr=10.0,
                total_exposure_time_s=10.0,
                n_exposures=1,
            )
        with pytest.raises(ValueError):
            DetectionLimitSummary(
                lambda_rest_angstrom=1215.67,
                resolving_power_r=20_000.0,
                delta_lambda_rest_angstrom=0.06,
                fwhm_kms=15.0,
                snr_per_resel=10.0,
                n_sigma=3.0,
                line_width_resels=1.0,
                min_rest_ew_angstrom=-0.01,
                min_rest_ew_milliangstrom=-10.0,
            )


class TestStrictInputValidation:
    """Verify strict rejection of booleans, non-finite values, wrong types, and invalid bounds."""

    @pytest.mark.parametrize("bad_pos", [0.0, -1.0, math.nan, math.inf, -math.inf, True, False, "10", None])
    def test_positive_inputs_rejected(self, bad_pos: object) -> None:
        with pytest.raises(ValueError):
            velocity_fwhm_kms(bad_pos)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            resolving_power_from_fwhm_kms(bad_pos)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            sigma_lsf_kms(bad_pos)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            nyquist_pixel_scale_kms(bad_pos)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            ccd_snr(bad_pos, 100.0)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            ccd_snr(10.0, bad_pos)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            ccd_snr(10.0, 100.0, n_pixels=bad_pos)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            exposure_time_for_target_snr_s(bad_pos, 10.0)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            exposure_time_for_target_snr_s(10.0, bad_pos)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            exposure_time_for_target_snr_s(10.0, 10.0, n_pixels=bad_pos)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            snr_per_resel_from_per_pixel(bad_pos, 3.0)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            snr_per_resel_from_per_pixel(10.0, bad_pos)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            min_detectable_rest_ew_angstrom(bad_pos, 20_000.0, 10.0)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            min_detectable_rest_ew_angstrom(1215.67, bad_pos, 10.0)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            min_detectable_rest_ew_angstrom(1215.67, 20_000.0, bad_pos)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            min_detectable_rest_ew_angstrom(1215.67, 20_000.0, 10.0, n_sigma=bad_pos)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            min_detectable_rest_ew_angstrom(1215.67, 20_000.0, 10.0, line_width_resels=bad_pos)  # type: ignore[arg-type]

    @pytest.mark.parametrize("bad_nonneg", [-0.001, -10.0, math.nan, math.inf, -math.inf, True, False, "0", None])
    def test_non_negative_inputs_rejected(self, bad_nonneg: object) -> None:
        with pytest.raises(ValueError):
            ccd_snr(10.0, 100.0, sky_rate_e_s=bad_nonneg)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            ccd_snr(10.0, 100.0, dark_rate_e_s=bad_nonneg)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            ccd_snr(10.0, 100.0, read_noise_e=bad_nonneg)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            exposure_time_for_target_snr_s(10.0, 10.0, sky_rate_e_s=bad_nonneg)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            exposure_time_for_target_snr_s(10.0, 10.0, dark_rate_e_s=bad_nonneg)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            exposure_time_for_target_snr_s(10.0, 10.0, read_noise_e=bad_nonneg)  # type: ignore[arg-type]

    @pytest.mark.parametrize("bad_nexp", [0, -1, -5, 1.0, 2.5, True, False, "2", None])
    def test_n_exposures_validation(self, bad_nexp: object) -> None:
        with pytest.raises(ValueError):
            ccd_snr(10.0, 100.0, n_exposures=bad_nexp)  # type: ignore[arg-type]

    def test_oversampling_rejects_booleans(self) -> None:
        with pytest.raises(ValueError):
            nyquist_pixel_scale_kms(20_000.0, oversampling=True)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            nyquist_pixel_scale_kms(20_000.0, oversampling=False)  # type: ignore[arg-type]


class TestModuleHygiene:
    """Verify __all__ completeness and pure-stdlib import constraints."""

    def test_all_exports_exist(self) -> None:
        for name in sm.__all__:
            assert hasattr(sm, name), f"Missing exported symbol: {name}"

    def test_stdlib_only_imports(self) -> None:
        source_path = Path(inspect.getfile(sm))
        tree = ast.parse(source_path.read_text(encoding="utf-8"))
        allowed = {"__future__", "math", "dataclasses", "typing"}
        imported: set[str] = set()
        for node in ast.walk(tree):
            if isinstance(node, ast.Import):
                for alias in node.names:
                    imported.add(alias.name.split(".")[0])
            elif isinstance(node, ast.ImportFrom) and node.module is not None:
                imported.add(node.module.split(".")[0])
        assert imported <= allowed, f"Unexpected imports: {imported - allowed}"
