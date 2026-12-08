"""Unit tests for ``cgs_client.galaxy_xray_reflection``."""

from __future__ import annotations

import dataclasses
import itertools
import math

import pytest

from cgs_client import galaxy_xray_reflection as xr
from cgs_client.galaxy_xray_reflection import (
    AGN_OBSCURATION_CLASSES,
    COMPTON_THICK_MIN_NH_CM2,
    COMPTON_WAVELENGTH_ANGSTROM,
    DEFAULT_FE_KALPHA_CT_EW_EV,
    DEFAULT_NE_PER_H,
    ELECTRON_REST_ENERGY_KEV,
    FE_KALPHA_ENERGY_KEV,
    KN_SERIES_THRESHOLD,
    KN_ULTRAREL_THRESHOLD,
    THOMSON_CROSS_SECTION_CM2,
    UNOBSCURED_MAX_NH_CM2,
    AGNReflectionDiagnostic,
    ComptonScatterResult,
    classify_agn_obscuration,
    compton_scattered_energy_kev,
    compton_wavelength_shift_angstrom,
    evaluate_agn_reflection,
    evaluate_compton_scattering,
    is_compton_thick_fe_kalpha,
    klein_nishina_total_cross_section_cm2,
    thomson_optical_depth,
)


class TestThomsonOpticalDepth:
    def test_pure_hydrogen_unit_optical_depth(self) -> None:
        n_h_unit = 1.0 / THOMSON_CROSS_SECTION_CM2
        assert n_h_unit == pytest.approx(1.50320361e24, rel=1e-7)
        assert thomson_optical_depth(n_h_unit, n_e_per_h=1.0) == pytest.approx(1.0, rel=1e-15)

    def test_solar_abundance_unit_optical_depth(self) -> None:
        n_h_solar = 1.0 / (DEFAULT_NE_PER_H * THOMSON_CROSS_SECTION_CM2)
        assert n_h_solar == pytest.approx(1.25266968e24, rel=1e-7)
        assert thomson_optical_depth(n_h_solar) == pytest.approx(1.0, rel=1e-15)

    def test_zero_column_density(self) -> None:
        assert thomson_optical_depth(0.0) == 0.0

    def test_linear_scaling(self) -> None:
        tau_1 = thomson_optical_depth(1.0e23, n_e_per_h=1.2)
        tau_2 = thomson_optical_depth(5.0e23, n_e_per_h=1.2)
        assert tau_2 == pytest.approx(5.0 * tau_1, rel=1e-15)

    @pytest.mark.parametrize("bad_nh", [-1.0, -1e22, math.nan, math.inf, -math.inf, True, False, "1e24"])
    def test_invalid_nh_raises(self, bad_nh: object) -> None:
        with pytest.raises(ValueError):
            thomson_optical_depth(bad_nh)  # type: ignore[arg-type]

    @pytest.mark.parametrize("bad_ne", [0.0, -1.2, math.nan, math.inf, True, False, "1.2"])
    def test_invalid_ne_per_h_raises(self, bad_ne: object) -> None:
        with pytest.raises(ValueError):
            thomson_optical_depth(1.0e24, n_e_per_h=bad_ne)  # type: ignore[arg-type]


class TestClassifyAGNObscuration:
    @pytest.mark.parametrize(
        ("n_h", "expected"),
        [
            (0.0, "unobscured"),
            (1.0e20, "unobscured"),
            (9.999999e21, "unobscured"),
            (UNOBSCURED_MAX_NH_CM2, "compton_thin_obscured"),
            (1.0e23, "compton_thin_obscured"),
            (1.499999e24, "compton_thin_obscured"),
            (COMPTON_THICK_MIN_NH_CM2, "compton_thick"),
            (1.0e25, "compton_thick"),
        ],
    )
    def test_boundaries_and_regimes(self, n_h: float, expected: str) -> None:
        result = classify_agn_obscuration(n_h)
        assert result == expected
        assert result in AGN_OBSCURATION_CLASSES

    @pytest.mark.parametrize("bad_nh", [-1.0, math.nan, math.inf, True, False, None])
    def test_invalid_nh_raises(self, bad_nh: object) -> None:
        with pytest.raises(ValueError):
            classify_agn_obscuration(bad_nh)  # type: ignore[arg-type]


class TestComptonScatteredEnergy:
    @pytest.mark.parametrize("energy_kev", [0.1, 6.4, 30.0, 511.0, 1.0e4])
    def test_exact_forward_scattering(self, energy_kev: float) -> None:
        assert compton_scattered_energy_kev(energy_kev, 0.0) == energy_kev

    def test_fe_kalpha_compton_shoulder_backscatter(self) -> None:
        e_back = compton_scattered_energy_kev(FE_KALPHA_ENERGY_KEV, 180.0)
        expected = FE_KALPHA_ENERGY_KEV / (1.0 + 2.0 * FE_KALPHA_ENERGY_KEV / ELECTRON_REST_ENERGY_KEV)
        assert e_back == pytest.approx(expected, rel=1e-15)
        assert e_back == pytest.approx(6.2436, abs=1e-4)

    def test_ninety_degree_scattering(self) -> None:
        e_in = ELECTRON_REST_ENERGY_KEV
        assert compton_scattered_energy_kev(e_in, 90.0) == pytest.approx(0.5 * e_in, rel=1e-15)

    def test_small_angle_cancellation_free(self) -> None:
        angle_deg = 1.0e-5
        theta_rad = math.radians(angle_deg)
        e_in = 100.0
        # For tiny angle, 1 - cos(theta) = theta^2 / 2 to O(theta^4).
        expected = e_in / (1.0 + (e_in / ELECTRON_REST_ENERGY_KEV) * 0.5 * theta_rad * theta_rad)
        assert compton_scattered_energy_kev(e_in, angle_deg) == pytest.approx(expected, rel=1e-15)

    def test_ultrarelativistic_backscatter_ceiling(self) -> None:
        # As E -> inf at 180 deg, E' -> m_e c^2 / 2 ~ 255.5 keV.
        e_out = compton_scattered_energy_kev(1.0e15, 180.0)
        assert e_out == pytest.approx(0.5 * ELECTRON_REST_ENERGY_KEV, rel=1e-12)

    def test_strictly_decreasing_with_angle(self) -> None:
        angles = [0.0, 15.0, 45.0, 90.0, 135.0, 180.0]
        energies = [compton_scattered_energy_kev(6.4, a) for a in angles]
        for prev, curr in itertools.pairwise(energies):
            assert curr < prev

    @pytest.mark.parametrize("bad_e", [0.0, -6.4, math.nan, math.inf, True, False])
    def test_invalid_energy_raises(self, bad_e: object) -> None:
        with pytest.raises(ValueError):
            compton_scattered_energy_kev(bad_e, 90.0)  # type: ignore[arg-type]

    @pytest.mark.parametrize("bad_angle", [-0.1, 180.1, math.nan, math.inf, True, False])
    def test_invalid_angle_raises(self, bad_angle: object) -> None:
        with pytest.raises(ValueError):
            compton_scattered_energy_kev(6.4, bad_angle)  # type: ignore[arg-type]


class TestComptonWavelengthShift:
    def test_exact_endpoints_and_midpoint(self) -> None:
        assert compton_wavelength_shift_angstrom(0.0) == 0.0
        assert compton_wavelength_shift_angstrom(90.0) == pytest.approx(COMPTON_WAVELENGTH_ANGSTROM, rel=1e-15)
        assert compton_wavelength_shift_angstrom(180.0) == pytest.approx(2.0 * COMPTON_WAVELENGTH_ANGSTROM, rel=1e-15)

    def test_small_angle_precision(self) -> None:
        angle_deg = 1.0e-4
        theta_rad = math.radians(angle_deg)
        expected = 0.5 * COMPTON_WAVELENGTH_ANGSTROM * theta_rad * theta_rad
        assert compton_wavelength_shift_angstrom(angle_deg) == pytest.approx(expected, rel=1e-12)

    def test_strictly_increasing_with_angle(self) -> None:
        angles = [0.0, 30.0, 60.0, 90.0, 120.0, 180.0]
        shifts = [compton_wavelength_shift_angstrom(a) for a in angles]
        for prev, curr in itertools.pairwise(shifts):
            assert curr > prev

    @pytest.mark.parametrize("bad_angle", [-1.0, 181.0, math.nan, math.inf, True, False])
    def test_invalid_angle_raises(self, bad_angle: object) -> None:
        with pytest.raises(ValueError):
            compton_wavelength_shift_angstrom(bad_angle)  # type: ignore[arg-type]


class TestKleinNishinaCrossSection:
    def test_thomson_limit_low_energy(self) -> None:
        sigma_very_low = klein_nishina_total_cross_section_cm2(1.0e-6)
        assert sigma_very_low == pytest.approx(THOMSON_CROSS_SECTION_CM2, rel=1e-8)
        assert sigma_very_low < THOMSON_CROSS_SECTION_CM2

    def test_exact_benchmark_at_electron_rest_energy(self) -> None:
        # At x = 1: sigma_KN / sigma_T = 3/4 * [(2)*(4/3 - ln 3) + ln(3)/2 - 4/9]
        # = 5/3 - (9/8) * ln(3)
        expected_ratio = (5.0 / 3.0) - (9.0 / 8.0) * math.log(3.0)
        sigma = klein_nishina_total_cross_section_cm2(ELECTRON_REST_ENERGY_KEV)
        assert sigma / THOMSON_CROSS_SECTION_CM2 == pytest.approx(expected_ratio, rel=1e-14)

    def test_continuity_at_series_threshold(self) -> None:
        e_thresh = KN_SERIES_THRESHOLD * ELECTRON_REST_ENERGY_KEV
        sigma_below = klein_nishina_total_cross_section_cm2(e_thresh * (1.0 - 1.0e-6))
        sigma_at = klein_nishina_total_cross_section_cm2(e_thresh)
        assert sigma_below == pytest.approx(sigma_at, rel=1e-6)
        assert sigma_below > sigma_at

    def test_continuity_at_ultrarelativistic_threshold(self) -> None:
        e_thresh = KN_ULTRAREL_THRESHOLD * ELECTRON_REST_ENERGY_KEV
        sigma_at = klein_nishina_total_cross_section_cm2(e_thresh)
        sigma_above = klein_nishina_total_cross_section_cm2(e_thresh * (1.0 + 1.0e-6))
        assert sigma_above == pytest.approx(sigma_at, rel=1e-5)
        assert sigma_above < sigma_at

    def test_strictly_decreasing_across_energy_range(self) -> None:
        energies_kev = [
            1.0e-4,
            1.0e-2,
            0.1,
            0.5,
            1.0,
            6.4,
            30.0,
            100.0,
            511.0,
            1.0e4,
            1.0e7,
            1.0e11,
        ]
        sigmas = [klein_nishina_total_cross_section_cm2(e) for e in energies_kev]
        for prev, curr in itertools.pairwise(sigmas):
            assert curr < prev
            assert curr > 0.0

    def test_fe_kalpha_and_compton_hump_reduction(self) -> None:
        # At 6.4 keV (x ~ 0.0125), sigma_KN / sigma_T ~ 0.976.
        ratio_fe = klein_nishina_total_cross_section_cm2(FE_KALPHA_ENERGY_KEV) / THOMSON_CROSS_SECTION_CM2
        assert 0.97 < ratio_fe < 0.98
        # At 30 keV (Compton hump peak, x ~ 0.0587), sigma_KN / sigma_T ~ 0.898.
        ratio_hump = klein_nishina_total_cross_section_cm2(30.0) / THOMSON_CROSS_SECTION_CM2
        assert 0.89 < ratio_hump < 0.91

    @pytest.mark.parametrize("bad_e", [0.0, -1.0, math.nan, math.inf, True, False])
    def test_invalid_energy_raises(self, bad_e: object) -> None:
        with pytest.raises(ValueError):
            klein_nishina_total_cross_section_cm2(bad_e)  # type: ignore[arg-type]


class TestFeKalphaDiagnostic:
    def test_canonical_threshold(self) -> None:
        assert is_compton_thick_fe_kalpha(0.0) is False
        assert is_compton_thick_fe_kalpha(150.0) is False
        assert is_compton_thick_fe_kalpha(999.9) is False
        assert is_compton_thick_fe_kalpha(DEFAULT_FE_KALPHA_CT_EW_EV) is True
        assert is_compton_thick_fe_kalpha(1800.0) is True

    def test_custom_threshold(self) -> None:
        assert is_compton_thick_fe_kalpha(600.0, threshold_ev=500.0) is True
        assert is_compton_thick_fe_kalpha(400.0, threshold_ev=500.0) is False

    @pytest.mark.parametrize("bad_ew", [-10.0, math.nan, math.inf, True, False])
    def test_invalid_ew_raises(self, bad_ew: object) -> None:
        with pytest.raises(ValueError):
            is_compton_thick_fe_kalpha(bad_ew)  # type: ignore[arg-type]

    @pytest.mark.parametrize("bad_thresh", [0.0, -100.0, math.nan, math.inf, True, False])
    def test_invalid_threshold_raises(self, bad_thresh: object) -> None:
        with pytest.raises(ValueError):
            is_compton_thick_fe_kalpha(1200.0, threshold_ev=bad_thresh)  # type: ignore[arg-type]


class TestDataclassesAndEvaluators:
    def test_evaluate_compton_scattering_fe_kalpha_backscatter(self) -> None:
        res = evaluate_compton_scattering(FE_KALPHA_ENERGY_KEV, 180.0)
        assert isinstance(res, ComptonScatterResult)
        assert res.energy_in_kev == FE_KALPHA_ENERGY_KEV
        assert res.scatter_angle_deg == 180.0
        assert res.energy_out_kev == pytest.approx(6.2436, abs=1e-4)
        assert res.energy_loss_kev == pytest.approx(res.energy_in_kev - res.energy_out_kev, rel=1e-12)
        assert res.fractional_energy_loss == pytest.approx(res.energy_loss_kev / res.energy_in_kev, rel=1e-12)
        assert res.wavelength_shift_angstrom == pytest.approx(2.0 * COMPTON_WAVELENGTH_ANGSTROM, rel=1e-15)
        assert res.sigma_over_thomson == pytest.approx(
            res.klein_nishina_sigma_cm2 / THOMSON_CROSS_SECTION_CM2, rel=1e-15
        )
        with pytest.raises(dataclasses.FrozenInstanceError):
            res.energy_out_kev = 6.0  # type: ignore[misc]

    def test_evaluate_compton_scattering_forward_zero_loss(self) -> None:
        res = evaluate_compton_scattering(10.0, 0.0)
        assert res.energy_out_kev == 10.0
        assert res.energy_loss_kev == 0.0
        assert res.fractional_energy_loss == 0.0
        assert res.wavelength_shift_angstrom == 0.0

    def test_evaluate_agn_reflection_consistent_compton_thick(self) -> None:
        diag = evaluate_agn_reflection(3.0e24, 1500.0)
        assert isinstance(diag, AGNReflectionDiagnostic)
        assert diag.obscuration_class == "compton_thick"
        assert diag.fe_kalpha_compton_thick is True
        assert diag.consistent_compton_thick is True
        assert diag.thomson_tau == pytest.approx(DEFAULT_NE_PER_H * THOMSON_CROSS_SECTION_CM2 * 3.0e24, rel=1e-15)
        with pytest.raises(dataclasses.FrozenInstanceError):
            diag.obscuration_class = "unobscured"  # type: ignore[misc]

    def test_evaluate_agn_reflection_discordant_and_unobscured(self) -> None:
        unobscured = evaluate_agn_reflection(1.0e21, 80.0)
        assert unobscured.obscuration_class == "unobscured"
        assert unobscured.fe_kalpha_compton_thick is False
        assert unobscured.consistent_compton_thick is False

        discordant = evaluate_agn_reflection(2.0e24, 300.0)
        assert discordant.obscuration_class == "compton_thick"
        assert discordant.fe_kalpha_compton_thick is False
        assert discordant.consistent_compton_thick is False

    def test_dataclass_post_init_validation(self) -> None:
        with pytest.raises(ValueError):
            AGNReflectionDiagnostic(
                n_h_cm2=1.0e24,
                n_e_per_h=1.2,
                thomson_tau=0.8,
                obscuration_class="invalid_class",
                ew_fe_kalpha_ev=500.0,
                fe_kalpha_compton_thick=False,
                consistent_compton_thick=False,
            )

        with pytest.raises(ValueError):
            ComptonScatterResult(
                energy_in_kev=6.4,
                scatter_angle_deg=200.0,
                energy_out_kev=6.2,
                energy_loss_kev=0.2,
                fractional_energy_loss=0.03,
                wavelength_shift_angstrom=0.04,
                klein_nishina_sigma_cm2=6.5e-25,
                sigma_over_thomson=0.97,
            )

    def test_all_exports_accessible(self) -> None:
        for name in xr.__all__:
            assert hasattr(xr, name)
