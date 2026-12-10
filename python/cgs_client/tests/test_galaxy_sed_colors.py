"""Unit tests for cgs_client.galaxy_sed_colors."""

from __future__ import annotations

from dataclasses import FrozenInstanceError
import math
from typing import Any

import pytest

from cgs_client.galaxy_sed_colors import (
    AB_ZERO_POINT_F_NU_CGS,
    AB_ZERO_POINT_JY,
    AB_ZERO_POINT_MAG_UJY,
    AB_ZERO_POINT_UJY,
    C_ANGSTROM_S,
    JY_TO_CGS,
    UJY_TO_CGS,
    BroadbandFluxPoint,
    PhotometricBandSummary,
    ab_mag_to_ujy,
    band_width_equivalent_angstrom,
    delta_mag_from_flux_ratio,
    f_lambda_cgs_a_to_f_nu_cgs,
    f_nu_cgs_to_f_lambda_cgs_a,
    flux_point_from_ab_mag,
    flux_point_from_ujy,
    flux_ratio_from_delta_mag,
    pivot_wavelength_angstrom,
    summarize_bandpass,
    ujy_to_ab_mag,
    uv_slope_beta_from_two_bands,
)


class TestAbMagUjyConversions:
    def test_exact_zero_point(self) -> None:
        assert ab_mag_to_ujy(0.0) == pytest.approx(3.631e9, rel=0.0, abs=0.0)
        mag = ujy_to_ab_mag(AB_ZERO_POINT_UJY)
        assert mag == 0.0
        assert not math.copysign(1.0, mag) < 0.0

    def test_standard_ab_benchmarks(self) -> None:
        # m_AB = 8.9 -> ~1 Jy (1e6 uJy)
        assert ab_mag_to_ujy(8.9) == pytest.approx(1.0e6, rel=1.0e-4)
        # m_AB = 23.9 -> ~1 uJy
        assert ab_mag_to_ujy(23.9) == pytest.approx(1.0, rel=1.0e-4)
        # Exact zero-point magnitude for 1 uJy
        assert ab_mag_to_ujy(AB_ZERO_POINT_MAG_UJY) == pytest.approx(1.0, rel=1.0e-12)
        assert ujy_to_ab_mag(1.0) == pytest.approx(23.90006562228223, rel=1.0e-12)
        assert AB_ZERO_POINT_F_NU_CGS == pytest.approx(AB_ZERO_POINT_JY * JY_TO_CGS, rel=1.0e-15)

    @pytest.mark.parametrize("ab_mag", [-30.0, -5.0, 0.0, 8.9, 18.5, 23.9, 30.0, 45.0])
    def test_round_trip_ab_to_ujy_to_ab(self, ab_mag: float) -> None:
        flux = ab_mag_to_ujy(ab_mag)
        assert flux > 0.0
        assert ujy_to_ab_mag(flux) == pytest.approx(ab_mag, abs=1.0e-12)

    @pytest.mark.parametrize("flux_ujy", [1.0e-12, 1.0e-3, 1.0, 42.5, 1.0e6, 3.631e9, 1.0e15])
    def test_round_trip_ujy_to_ab_to_ujy(self, flux_ujy: float) -> None:
        mag = ujy_to_ab_mag(flux_ujy)
        assert ab_mag_to_ujy(mag) == pytest.approx(flux_ujy, rel=1.0e-12)

    def test_tiny_flux_no_underflow(self) -> None:
        mag = ujy_to_ab_mag(1.0e-305)
        expected = 2.5 * (math.log10(AB_ZERO_POINT_UJY) - (-305.0))
        assert mag == pytest.approx(expected, rel=1.0e-12)

    def test_monotonicity(self) -> None:
        assert ab_mag_to_ujy(20.0) > ab_mag_to_ujy(21.0) > ab_mag_to_ujy(25.0)
        assert ujy_to_ab_mag(10.0) < ujy_to_ab_mag(1.0) < ujy_to_ab_mag(0.1)

    @pytest.mark.parametrize("bad_mag", [True, False, float("nan"), float("inf"), float("-inf"), -1000.0, "20", None])
    def test_ab_mag_to_ujy_validation(self, bad_mag: Any) -> None:
        with pytest.raises(ValueError):
            ab_mag_to_ujy(bad_mag)

    @pytest.mark.parametrize("bad_flux", [True, False, 0.0, -1.0, float("nan"), float("inf"), float("-inf"), "1", None])
    def test_ujy_to_ab_mag_validation(self, bad_flux: Any) -> None:
        with pytest.raises(ValueError):
            ujy_to_ab_mag(bad_flux)


class TestFnuFlambdaConversions:
    def test_exact_formula_and_energy_conservation(self) -> None:
        f_nu = AB_ZERO_POINT_F_NU_CGS
        lam = 5000.0
        f_lam = f_nu_cgs_to_f_lambda_cgs_a(f_nu, lam)
        expected = f_nu * C_ANGSTROM_S / (lam * lam)
        assert f_lam == pytest.approx(expected, rel=1.0e-14)
        # nu * f_nu == lambda * f_lambda
        nu = C_ANGSTROM_S / lam
        assert nu * f_nu == pytest.approx(lam * f_lam, rel=1.0e-14)

    @pytest.mark.parametrize(
        ("f_nu", "lam"),
        [
            (1.0e-30, 1215.67),
            (3.631e-20, 5500.0),
            (1.5e-27, 20000.0),
            (5.0e-25, 1.0e6),
        ],
    )
    def test_round_trip(self, f_nu: float, lam: float) -> None:
        f_lam = f_nu_cgs_to_f_lambda_cgs_a(f_nu, lam)
        assert f_lambda_cgs_a_to_f_nu_cgs(f_lam, lam) == pytest.approx(f_nu, rel=1.0e-14)

    def test_inverse_square_wavelength_scaling(self) -> None:
        f1 = f_nu_cgs_to_f_lambda_cgs_a(1.0e-28, 2000.0)
        f2 = f_nu_cgs_to_f_lambda_cgs_a(1.0e-28, 4000.0)
        assert f1 / f2 == pytest.approx(4.0, rel=1.0e-14)

    @pytest.mark.parametrize("bad_val", [True, False, 0.0, -5.0, float("nan"), float("inf")])
    def test_validation(self, bad_val: Any) -> None:
        with pytest.raises(ValueError):
            f_nu_cgs_to_f_lambda_cgs_a(bad_val, 5000.0)
        with pytest.raises(ValueError):
            f_nu_cgs_to_f_lambda_cgs_a(1.0e-28, bad_val)
        with pytest.raises(ValueError):
            f_lambda_cgs_a_to_f_nu_cgs(bad_val, 5000.0)
        with pytest.raises(ValueError):
            f_lambda_cgs_a_to_f_nu_cgs(1.0e-18, bad_val)


class TestUvSlopeBeta:
    def test_flat_f_nu_gives_exact_minus_two(self) -> None:
        assert uv_slope_beta_from_two_bands(25.0, 1500.0, 25.0, 2500.0) == -2.0
        assert uv_slope_beta_from_two_bands(0.0, 12500.0, 0.0, 15400.0) == -2.0

    @pytest.mark.parametrize("true_beta", [-3.0, -2.5, -2.0, -1.5, -1.0, 0.0, 1.5])
    def test_exact_recovery_of_synthetic_power_law(self, true_beta: float) -> None:
        lam1 = 1500.0
        lam2 = 2500.0
        # Synthetic power-law spectrum f_lambda(lambda) = A * (lambda / 1500)^beta
        norm = 1.0e-19
        f_lam1 = norm * math.pow(lam1 / 1500.0, true_beta)
        f_lam2 = norm * math.pow(lam2 / 1500.0, true_beta)
        f_nu1 = f_lambda_cgs_a_to_f_nu_cgs(f_lam1, lam1)
        f_nu2 = f_lambda_cgs_a_to_f_nu_cgs(f_lam2, lam2)
        m1 = ujy_to_ab_mag(f_nu1 / UJY_TO_CGS)
        m2 = ujy_to_ab_mag(f_nu2 / UJY_TO_CGS)

        recovered = uv_slope_beta_from_two_bands(m1, lam1, m2, lam2)
        assert recovered == pytest.approx(true_beta, abs=1.0e-12)
        # Symmetry under band swap
        swapped = uv_slope_beta_from_two_bands(m2, lam2, m1, lam1)
        assert swapped == pytest.approx(true_beta, abs=1.0e-12)

    def test_dunlop_bouwens_hst_jh_benchmark(self) -> None:
        # HST WFC3 J_125 (12486 A) and H_160 (15369 A): beta = 4.43 * (J - H) - 2.0
        beta_red = uv_slope_beta_from_two_bands(26.5, 12486.0, 26.0, 15369.0)
        assert beta_red > -2.0
        expected_coeff = 0.4 / math.log10(15369.0 / 12486.0)
        assert expected_coeff == pytest.approx(4.43, abs=0.02)
        assert beta_red == pytest.approx(expected_coeff * 0.5 - 2.0, rel=1.0e-12)

        beta_blue = uv_slope_beta_from_two_bands(26.0, 12486.0, 26.5, 15369.0)
        assert beta_blue < -2.0

    def test_validation(self) -> None:
        with pytest.raises(ValueError):
            uv_slope_beta_from_two_bands(25.0, 1500.0, 24.5, 1500.0)
        with pytest.raises(ValueError):
            uv_slope_beta_from_two_bands(25.0, -1500.0, 24.5, 2500.0)
        with pytest.raises(ValueError):
            uv_slope_beta_from_two_bands(25.0, 1500.0, 24.5, 0.0)
        with pytest.raises(ValueError):
            uv_slope_beta_from_two_bands(float("nan"), 1500.0, 24.5, 2500.0)
        with pytest.raises(ValueError):
            uv_slope_beta_from_two_bands(True, 1500.0, 24.5, 2500.0)  # type: ignore[arg-type]


class TestFluxRatioDeltaMag:
    def test_pogson_exact_benchmarks(self) -> None:
        assert flux_ratio_from_delta_mag(0.0) == 1.0
        assert flux_ratio_from_delta_mag(5.0) == pytest.approx(0.01, rel=1.0e-14)
        assert flux_ratio_from_delta_mag(-5.0) == pytest.approx(100.0, rel=1.0e-14)
        assert flux_ratio_from_delta_mag(2.5) == pytest.approx(0.1, rel=1.0e-14)
        dm0 = delta_mag_from_flux_ratio(1.0)
        assert dm0 == 0.0
        assert not math.copysign(1.0, dm0) < 0.0

    @pytest.mark.parametrize("dm", [-15.0, -2.5, -0.1, 0.0, 0.5, 5.0, 12.5])
    def test_round_trip(self, dm: float) -> None:
        ratio = flux_ratio_from_delta_mag(dm)
        assert delta_mag_from_flux_ratio(ratio) == pytest.approx(dm, abs=1.0e-12)

    @pytest.mark.parametrize("bad_dm", [True, False, float("nan"), float("inf"), -1000.0])
    def test_flux_ratio_validation(self, bad_dm: Any) -> None:
        with pytest.raises(ValueError):
            flux_ratio_from_delta_mag(bad_dm)

    @pytest.mark.parametrize("bad_ratio", [True, False, 0.0, -2.0, float("nan"), float("inf")])
    def test_delta_mag_validation(self, bad_ratio: Any) -> None:
        with pytest.raises(ValueError):
            delta_mag_from_flux_ratio(bad_ratio)


class TestBandpassMetrics:
    def test_boxcar_pivot_wavelength_matches_exact_analytic(self) -> None:
        lam1 = 4000.0
        lam2 = 5000.0
        n_pts = 1001
        lams = [lam1 + (lam2 - lam1) * i / (n_pts - 1) for i in range(n_pts)]
        trans = [0.75] * n_pts

        analytic = math.sqrt((lam2 * lam2 - lam1 * lam1) / (2.0 * math.log(lam2 / lam1)))
        numeric = pivot_wavelength_angstrom(lams, trans)
        assert numeric == pytest.approx(analytic, rel=1.0e-7)
        assert lam1 < numeric < lam2

        # Scale invariance under T -> k * T
        scaled = pivot_wavelength_angstrom(lams, [3.5 * t for t in trans])
        assert scaled == pytest.approx(numeric, rel=1.0e-14)

    def test_boxcar_and_triangle_equivalent_width(self) -> None:
        # Constant boxcar: exact W_eq = lam2 - lam1 regardless of amplitude or sampling
        assert band_width_equivalent_angstrom([4000.0, 5000.0], [0.42, 0.42]) == pytest.approx(
            1000.0, rel=1.0e-14
        )
        # Symmetric triangle: exact W_eq = 0.5 * (lam2 - lam1)
        assert band_width_equivalent_angstrom([4000.0, 4500.0, 5000.0], [0.0, 0.8, 0.0]) == pytest.approx(
            500.0, rel=1.0e-14
        )

    def test_asymmetric_filter_shifts_pivot_toward_throughput(self) -> None:
        lams = [4000.0, 4500.0, 5000.0]
        blue_weighted = pivot_wavelength_angstrom(lams, [1.0, 0.2, 0.0])
        red_weighted = pivot_wavelength_angstrom(lams, [0.0, 0.2, 1.0])
        assert blue_weighted < 4500.0 < red_weighted

    def test_bandpass_validation_errors(self) -> None:
        # Mismatched lengths
        with pytest.raises(ValueError):
            pivot_wavelength_angstrom([4000.0, 5000.0], [1.0])
        # Too short
        with pytest.raises(ValueError):
            pivot_wavelength_angstrom([4000.0], [1.0])
        # Non-increasing wavelengths
        with pytest.raises(ValueError):
            pivot_wavelength_angstrom([4000.0, 4000.0, 5000.0], [1.0, 1.0, 1.0])
        with pytest.raises(ValueError):
            pivot_wavelength_angstrom([5000.0, 4000.0], [1.0, 1.0])
        # Non-positive wavelength
        with pytest.raises(ValueError):
            pivot_wavelength_angstrom([0.0, 5000.0], [1.0, 1.0])
        # Negative throughput
        with pytest.raises(ValueError):
            pivot_wavelength_angstrom([4000.0, 5000.0], [1.0, -0.1])
        # All-zero throughput
        with pytest.raises(ValueError):
            pivot_wavelength_angstrom([4000.0, 5000.0], [0.0, 0.0])
        with pytest.raises(ValueError):
            band_width_equivalent_angstrom([4000.0, 5000.0], [0.0, 0.0])
        # Boolean element
        with pytest.raises(ValueError):
            pivot_wavelength_angstrom([4000.0, 5000.0], [True, 1.0])  # type: ignore[list-item]
        # String sequence
        with pytest.raises(ValueError):
            pivot_wavelength_angstrom("45", "11")  # type: ignore[arg-type]


class TestFrozenDataclassesAndBuilders:
    def test_flux_point_consistency_and_frozen(self) -> None:
        pt_mag = flux_point_from_ab_mag(23.9, 15000.0)
        pt_ujy = flux_point_from_ujy(pt_mag.flux_ujy, 15000.0)
        assert pt_mag.ab_mag == pytest.approx(pt_ujy.ab_mag, abs=1.0e-12)
        assert pt_mag.f_nu_erg_s_cm2_hz == pytest.approx(pt_ujy.f_nu_erg_s_cm2_hz, rel=1.0e-14)
        assert pt_mag.f_lambda_erg_s_cm2_a == pytest.approx(pt_ujy.f_lambda_erg_s_cm2_a, rel=1.0e-14)

        with pytest.raises(FrozenInstanceError):
            pt_mag.ab_mag = 20.0  # type: ignore[misc]

    def test_summarize_bandpass_and_frozen(self) -> None:
        lams = [17500.0, 20000.0, 22500.0]
        trans = [0.0, 0.5, 0.0]
        summary = summarize_bandpass("JWST/NIRCam F200W-approx", lams, trans)
        assert summary.name == "JWST/NIRCam F200W-approx"
        assert summary.pivot_wavelength_angstrom == pytest.approx(
            pivot_wavelength_angstrom(lams, trans), rel=1.0e-14
        )
        assert summary.equivalent_width_angstrom == pytest.approx(2500.0, rel=1.0e-14)
        assert summary.peak_throughput == 0.5
        assert summary.lambda_min_angstrom == 17500.0
        assert summary.lambda_max_angstrom == 22500.0

        with pytest.raises(FrozenInstanceError):
            summary.name = "other"  # type: ignore[misc]

    def test_dataclass_post_init_validation(self) -> None:
        with pytest.raises(ValueError):
            PhotometricBandSummary(
                name="   ",
                pivot_wavelength_angstrom=5000.0,
                equivalent_width_angstrom=1000.0,
                peak_throughput=0.8,
                lambda_min_angstrom=4500.0,
                lambda_max_angstrom=5500.0,
            )
        with pytest.raises(ValueError):
            PhotometricBandSummary(
                name="V",
                pivot_wavelength_angstrom=5000.0,
                equivalent_width_angstrom=1000.0,
                peak_throughput=0.8,
                lambda_min_angstrom=5500.0,
                lambda_max_angstrom=4500.0,
            )
        with pytest.raises(ValueError):
            BroadbandFluxPoint(
                wavelength_angstrom=-5000.0,
                ab_mag=20.0,
                flux_ujy=36.31,
                f_nu_erg_s_cm2_hz=3.631e-28,
                f_lambda_erg_s_cm2_a=4.35e-17,
            )
