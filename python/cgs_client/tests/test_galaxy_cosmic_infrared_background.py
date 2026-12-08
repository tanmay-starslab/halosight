"""Tests for cgs_client.galaxy_cosmic_infrared_background."""

from __future__ import annotations

import dataclasses
import math

import pytest

from cgs_client import galaxy_cosmic_infrared_background as cib


class TestConstantsAndExports:
    def test_all_exports_exist(self) -> None:
        for name in cib.__all__:
            assert hasattr(cib, name), f"Missing exported symbol {name}"

    def test_physical_constants(self) -> None:
        assert math.isclose(cib.ARCSEC_PER_RADIAN * cib.RADIANS_PER_ARCSEC, 1.0, rel_tol=1e-15)
        assert math.isclose(cib.GAUSSIAN_BEAM_FACTOR, math.pi / (4.0 * math.log(2.0)), rel_tol=1e-15)
        assert math.isclose(cib.DEG2_PER_SR, (180.0 / math.pi) ** 2, rel_tol=1e-15)
        assert cib.RAYLEIGH_K_TAPER == 1.22
        assert cib.DEFAULT_CONFUSION_BEAMS_PER_SOURCE == 30.0
        assert cib.DEFAULT_DUST_BETA == 1.8
        assert cib.WHITAKER17_A_PARAM == 1.96e9
        assert cib.WHITAKER17_B_PARAM == -2.277
        assert cib.MEURER99_B_IRX == 1.68
        assert cib.HAO11_A_FUV == 0.46
        assert math.isclose(cib.HAO11_B_IRX, 1.0 / 0.46, rel_tol=1e-15)


class TestDiffractionBeamAndSolidAngle:
    def test_jcmt_850um_benchmark(self) -> None:
        # 15-m JCMT at 850 um with Rayleigh k_taper = 1.22 -> ~14.26 arcsec
        fwhm = cib.diffraction_beam_fwhm_arcsec(850.0, 15.0)
        expected = 1.22 * (850.0e-6 / 15.0) * (180.0 * 3600.0 / math.pi)
        assert math.isclose(fwhm, expected, rel_tol=1e-14)
        assert abs(fwhm - 14.3) < 0.05

    def test_herschel_spire_250um_benchmark(self) -> None:
        # 3.5-m Herschel at 250 um -> ~17.97 arcsec
        fwhm = cib.diffraction_beam_fwhm_arcsec(250.0, 3.5)
        assert math.isclose(fwhm, 1.22 * (250e-6 / 3.5) * cib.ARCSEC_PER_RADIAN, rel_tol=1e-14)
        assert 17.5 < fwhm < 18.5

    def test_beam_scaling_laws(self) -> None:
        base = cib.diffraction_beam_fwhm_arcsec(850.0, 15.0)
        assert math.isclose(cib.diffraction_beam_fwhm_arcsec(1700.0, 15.0), 2.0 * base, rel_tol=1e-14)
        assert math.isclose(cib.diffraction_beam_fwhm_arcsec(850.0, 30.0), 0.5 * base, rel_tol=1e-14)
        assert math.isclose(
            cib.diffraction_beam_fwhm_arcsec(850.0, 15.0, k_taper=1.02),
            base * (1.02 / 1.22),
            rel_tol=1e-14,
        )

    @pytest.mark.parametrize("bad", [0.0, -1.0, float("nan"), float("inf"), float("-inf"), True, False, "15"])
    def test_diffraction_invalid_inputs(self, bad: object) -> None:
        with pytest.raises(ValueError):
            cib.diffraction_beam_fwhm_arcsec(bad, 15.0)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            cib.diffraction_beam_fwhm_arcsec(850.0, bad)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            cib.diffraction_beam_fwhm_arcsec(850.0, 15.0, k_taper=bad)  # type: ignore[arg-type]

    def test_diffraction_overflow_rejected(self) -> None:
        with pytest.raises(ValueError):
            cib.diffraction_beam_fwhm_arcsec(1e308, 1e-10)

    def test_gaussian_solid_angle_circular_and_elliptical(self) -> None:
        omega_circ = cib.gaussian_beam_solid_angle_sr(14.3)
        omega_explicit = cib.gaussian_beam_solid_angle_sr(14.3, 14.3)
        assert math.isclose(omega_circ, omega_explicit, rel_tol=1e-15)

        expected = (math.pi / (4.0 * math.log(2.0))) * (14.3 * cib.RADIANS_PER_ARCSEC) ** 2
        assert math.isclose(omega_circ, expected, rel_tol=1e-14)

        # Symmetry and linear scaling in minor axis
        omega_ellip = cib.gaussian_beam_solid_angle_sr(20.0, 10.0)
        omega_swapped = cib.gaussian_beam_solid_angle_sr(10.0, 20.0)
        assert math.isclose(omega_ellip, omega_swapped, rel_tol=1e-15)
        assert math.isclose(
            omega_ellip,
            0.5 * cib.gaussian_beam_solid_angle_sr(20.0),
            rel_tol=1e-14,
        )

    @pytest.mark.parametrize("bad", [0.0, -5.0, float("nan"), float("inf"), True, False, "10"])
    def test_solid_angle_invalid_inputs(self, bad: object) -> None:
        with pytest.raises(ValueError):
            cib.gaussian_beam_solid_angle_sr(bad)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            cib.gaussian_beam_solid_angle_sr(10.0, bad)  # type: ignore[arg-type]

    def test_solid_angle_overflow_rejected(self) -> None:
        with pytest.raises(ValueError):
            cib.gaussian_beam_solid_angle_sr(1e200, 1e200)


class TestCondonConfusion:
    def test_beams_per_source_analytic_and_scaling(self) -> None:
        fwhm = 14.3
        n_src = 1000.0
        n_beams = cib.beams_per_source(n_src, fwhm)
        omega_deg2 = cib.GAUSSIAN_BEAM_FACTOR * (fwhm / 3600.0) ** 2
        assert math.isclose(n_beams, 1.0 / (omega_deg2 * n_src), rel_tol=1e-14)

        # Halving source density doubles beams per source
        assert math.isclose(cib.beams_per_source(500.0, fwhm), 2.0 * n_beams, rel_tol=1e-14)
        # Doubling beam FWHM quarters beams per source
        assert math.isclose(cib.beams_per_source(n_src, 2.0 * fwhm), 0.25 * n_beams, rel_tol=1e-14)

    def test_scuba2_confusion_regime(self) -> None:
        fwhm_jcmt = cib.diffraction_beam_fwhm_arcsec(850.0, 15.0)
        # Deep 850 um counts (~2000 deg^-2) -> confusion-limited (< 30 beams/source)
        assert cib.beams_per_source(2000.0, fwhm_jcmt) < 30.0
        assert cib.is_confusion_limited(2000.0, fwhm_jcmt) is True
        # Bright 850 um counts (~100 deg^-2) -> not confusion-limited
        assert cib.beams_per_source(100.0, fwhm_jcmt) > 30.0
        assert cib.is_confusion_limited(100.0, fwhm_jcmt) is False

    def test_confusion_exact_threshold_boundary(self) -> None:
        fwhm = 15.0
        n_src = 500.0
        exact_n_beams = cib.beams_per_source(n_src, fwhm)
        assert cib.is_confusion_limited(n_src, fwhm, min_beams_per_source=exact_n_beams) is False
        assert cib.is_confusion_limited(n_src, fwhm, min_beams_per_source=exact_n_beams * (1.0 + 1e-9)) is True

    @pytest.mark.parametrize("bad", [0.0, -10.0, float("nan"), float("inf"), True, False])
    def test_confusion_invalid_inputs(self, bad: object) -> None:
        with pytest.raises(ValueError):
            cib.beams_per_source(bad, 15.0)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            cib.beams_per_source(100.0, bad)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            cib.is_confusion_limited(100.0, 15.0, min_beams_per_source=bad)  # type: ignore[arg-type]


class TestNegativeKCorrection:
    def test_zero_redshift_anchor(self) -> None:
        assert cib.submm_negative_k_correction_factor(0.0) == 1.0
        assert cib.submm_negative_k_correction_factor(0.0, beta_dust=0.0) == 1.0
        assert cib.submm_negative_k_correction_factor(0.0, beta_dust=2.0) == 1.0

    @pytest.mark.parametrize(
        ("z", "beta"),
        [
            (1.0, 1.8),
            (2.0, 1.8),
            (4.0, 1.5),
            (6.0, 2.0),
            (8.0, 0.0),
        ],
    )
    def test_analytic_power_law(self, z: float, beta: float) -> None:
        val = cib.submm_negative_k_correction_factor(z, beta_dust=beta)
        assert math.isclose(val, (1.0 + z) ** (3.0 + beta), rel_tol=1e-14)

    def test_monotonic_in_z_and_beta(self) -> None:
        z_vals = [0.0, 0.5, 1.0, 2.0, 4.0, 8.0]
        factors = [cib.submm_negative_k_correction_factor(z) for z in z_vals]
        assert all(factors[i] < factors[i + 1] for i in range(len(factors) - 1))

        f_low = cib.submm_negative_k_correction_factor(3.0, beta_dust=1.0)
        f_high = cib.submm_negative_k_correction_factor(3.0, beta_dust=2.0)
        assert f_high > f_low

    @pytest.mark.parametrize("bad", [-0.1, -2.0, float("nan"), float("inf"), float("-inf"), True, False, "2"])
    def test_invalid_inputs(self, bad: object) -> None:
        with pytest.raises(ValueError):
            cib.submm_negative_k_correction_factor(bad)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            cib.submm_negative_k_correction_factor(2.0, beta_dust=bad)  # type: ignore[arg-type]

    def test_overflow_rejected(self) -> None:
        with pytest.raises(ValueError):
            cib.submm_negative_k_correction_factor(1e100, beta_dust=5.0)


class TestObscuredSFRAndWhitaker17:
    def test_obscured_sfr_endpoints_and_values(self) -> None:
        assert cib.obscured_sfr_fraction(0.0, 5.0) == 0.0
        assert cib.obscured_sfr_fraction(5.0, 0.0) == 1.0
        assert math.isclose(cib.obscured_sfr_fraction(10.0, 10.0), 0.5, rel_tol=1e-15)
        assert math.isclose(cib.obscured_sfr_fraction(90.0, 10.0), 0.9, rel_tol=1e-15)

    def test_obscured_sfr_invalid_inputs(self) -> None:
        with pytest.raises(ValueError):
            cib.obscured_sfr_fraction(0.0, 0.0)
        for bad in [-1.0, float("nan"), float("inf"), True, False, "1.0"]:
            with pytest.raises(ValueError):
                cib.obscured_sfr_fraction(bad, 1.0)  # type: ignore[arg-type]
            with pytest.raises(ValueError):
                cib.obscured_sfr_fraction(1.0, bad)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            cib.obscured_sfr_fraction(1e308, 1e308)

    def test_whitaker17_physical_benchmarks_and_monotonicity(self) -> None:
        masses = [1e8, 3e8, 1e9, 10**9.4, 1e10, 1e11, 1e12]
        fracs = [cib.whitaker17_obscured_fraction_from_mstar(m) for m in masses]

        # Strictly in (0, 1) and monotonically increasing
        assert all(0.0 < f < 1.0 for f in fracs)
        assert all(fracs[i] < fracs[i + 1] for i in range(len(fracs) - 1))

        # Famous Whitaker+17 benchmarks: ~0.5 at log(M*/Msun) ~ 9.4, >0.9 at 10^11 Msun
        f_1e9 = cib.whitaker17_obscured_fraction_from_mstar(1e9)
        f_turn = cib.whitaker17_obscured_fraction_from_mstar(10**9.4)
        f_1e11 = cib.whitaker17_obscured_fraction_from_mstar(1e11)
        assert 0.05 < f_1e9 < 0.35
        assert math.isclose(f_turn, 0.5, abs_tol=0.01)
        assert f_1e11 > 0.95

        # Exact analytic check against Eq. 1
        expected_1e10 = 1.0 / (1.0 + 1.96e9 * math.exp(-2.277 * 10.0))
        assert math.isclose(
            cib.whitaker17_obscured_fraction_from_mstar(1e10),
            expected_1e10,
            rel_tol=1e-14,
        )

    def test_whitaker17_overflow_safe_extremes(self) -> None:
        # Must not raise OverflowError at extreme masses
        f_tiny = cib.whitaker17_obscured_fraction_from_mstar(1e-200)
        f_huge = cib.whitaker17_obscured_fraction_from_mstar(1e200)
        assert 0.0 <= f_tiny <= 1e-100
        assert math.isclose(f_huge, 1.0, rel_tol=1e-15)

    @pytest.mark.parametrize("bad", [0.0, -1e9, float("nan"), float("inf"), True, False, "1e10"])
    def test_whitaker17_invalid_inputs(self, bad: object) -> None:
        with pytest.raises(ValueError):
            cib.whitaker17_obscured_fraction_from_mstar(bad)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            cib.whitaker17_obscured_fraction_from_mstar(1e10, a_param=bad)  # type: ignore[arg-type]
        for bad_b in [float("nan"), float("inf"), float("-inf"), True, False, "-2.0"]:
            with pytest.raises(ValueError):
                cib.whitaker17_obscured_fraction_from_mstar(1e10, b_param=bad_b)  # type: ignore[arg-type]


class TestIRXAndUVAttenuation:
    def test_irx_values_and_zero_ir(self) -> None:
        assert cib.irx_from_luminosities(0.0, 1e43) == 0.0
        assert math.isclose(cib.irx_from_luminosities(5e44, 1e43), 50.0, rel_tol=1e-15)

    def test_irx_invalid_inputs(self) -> None:
        with pytest.raises(ValueError):
            cib.irx_from_luminosities(-1.0, 1e43)
        with pytest.raises(ValueError):
            cib.irx_from_luminosities(1e44, 0.0)
        with pytest.raises(ValueError):
            cib.irx_from_luminosities(1e308, 1e-10)
        for bad in [float("nan"), float("inf"), True, False, "1e44"]:
            with pytest.raises(ValueError):
                cib.irx_from_luminosities(bad, 1e43)  # type: ignore[arg-type]
            with pytest.raises(ValueError):
                cib.irx_from_luminosities(1e44, bad)  # type: ignore[arg-type]

    def test_a_uv_exact_zero_and_small_irx_precision(self) -> None:
        assert cib.a_uv_from_irx_mag(0.0) == 0.0

        # For tiny IRX, log1p avoids catastrophic cancellation: A_UV ~ (2.5 / ln 10) * (irx / b_irx)
        tiny = 1e-12
        a_tiny = cib.a_uv_from_irx_mag(tiny)
        expected_linear = (2.5 / math.log(10.0)) * (tiny / cib.MEURER99_B_IRX)
        assert math.isclose(a_tiny, expected_linear, rel_tol=1e-10)

    def test_a_uv_meurer99_and_hao11_calibrations(self) -> None:
        irx = 10.0
        # Default Meurer et al. (1999) b_irx = 1.68
        expected_m99 = 2.5 * math.log10(1.0 + irx / 1.68)
        assert math.isclose(cib.a_uv_from_irx_mag(irx), expected_m99, rel_tol=1e-14)

        # Hao et al. (2011, Eq. 2): A_FUV = 2.5 log10(1 + 0.46 * IRX)
        expected_h11 = 2.5 * math.log10(1.0 + 0.46 * irx)
        assert math.isclose(
            cib.a_uv_from_irx_mag(irx, b_irx=cib.HAO11_B_IRX),
            expected_h11,
            rel_tol=1e-14,
        )

    def test_a_uv_invalid_inputs(self) -> None:
        for bad in [-0.1, float("nan"), float("inf"), True, False, "1.0"]:
            with pytest.raises(ValueError):
                cib.a_uv_from_irx_mag(bad)  # type: ignore[arg-type]
        for bad_b in [0.0, -1.68, float("nan"), float("inf"), True, False]:
            with pytest.raises(ValueError):
                cib.a_uv_from_irx_mag(5.0, b_irx=bad_b)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            cib.a_uv_from_irx_mag(1e308, b_irx=1e-10)


class TestSummaryDataclasses:
    def test_submm_confusion_summary_frozen(self) -> None:
        summary = cib.summarize_submm_confusion(850.0, 15.0, 2000.0)
        assert isinstance(summary, cib.SubmmConfusionSummary)
        assert summary.is_confusion_limited is True
        assert math.isclose(summary.fwhm_arcsec, cib.diffraction_beam_fwhm_arcsec(850.0, 15.0), rel_tol=1e-15)
        assert math.isclose(
            summary.beam_solid_angle_sr,
            cib.gaussian_beam_solid_angle_sr(summary.fwhm_arcsec),
            rel_tol=1e-15,
        )
        assert math.isclose(
            summary.beams_per_source,
            cib.beams_per_source(2000.0, summary.fwhm_arcsec),
            rel_tol=1e-15,
        )
        with pytest.raises(dataclasses.FrozenInstanceError):
            summary.is_confusion_limited = False  # type: ignore[misc]

    def test_obscured_sfr_summary_minimal_and_full(self) -> None:
        minimal = cib.summarize_obscured_sfr(80.0, 20.0)
        assert isinstance(minimal, cib.ObscuredSFRSummary)
        assert math.isclose(minimal.sfr_total_msun_yr, 100.0, rel_tol=1e-15)
        assert math.isclose(minimal.f_obscured, 0.8, rel_tol=1e-15)
        assert minimal.irx is None
        assert minimal.a_uv_mag is None
        assert minimal.whitaker17_f_obscured is None

        full = cib.summarize_obscured_sfr(
            80.0,
            20.0,
            l_ir_erg_s=1e45,
            l_uv_erg_s=1e44,
            m_star_msun=1e10,
        )
        assert full.irx is not None and math.isclose(full.irx, 10.0, rel_tol=1e-15)
        assert full.a_uv_mag is not None and math.isclose(
            full.a_uv_mag,
            cib.a_uv_from_irx_mag(10.0),
            rel_tol=1e-15,
        )
        assert full.whitaker17_f_obscured is not None and math.isclose(
            full.whitaker17_f_obscured,
            cib.whitaker17_obscured_fraction_from_mstar(1e10),
            rel_tol=1e-15,
        )

        with pytest.raises(dataclasses.FrozenInstanceError):
            full.f_obscured = 0.5  # type: ignore[misc]

    def test_obscured_sfr_summary_partial_luminosity_raises(self) -> None:
        with pytest.raises(ValueError):
            cib.summarize_obscured_sfr(80.0, 20.0, l_ir_erg_s=1e45)
        with pytest.raises(ValueError):
            cib.summarize_obscured_sfr(80.0, 20.0, l_uv_erg_s=1e44)
