"""Tests for cgs_client.galaxy_intergalactic_opacity."""

from __future__ import annotations

import dataclasses
import math

import pytest

import cgs_client.galaxy_intergalactic_opacity as igm
from cgs_client.galaxy_intergalactic_opacity import (
    ELECTRON_REST_ENERGY_EV,
    LYMAN_ALPHA_ANGSTROM,
    LYMAN_LIMIT_ANGSTROM,
    MADAU95_LINE_EXPONENT,
    MADAU95_LYMAN_COEFFICIENTS,
    MAG_PER_TAU,
    PLANCK_C_EV_MICRON,
    EblPairProductionThreshold,
    IgmOpacityBreakdown,
    LymanBreakDropoutSummary,
    ebl_pair_production_summary,
    ebl_pair_production_threshold_ev,
    ebl_pair_production_threshold_wavelength_micron,
    lyman_break_dropout_summary,
    lyman_break_observed_wavelengths_angstrom,
    lyman_series_wavelength_angstrom,
    madau95_igm_opacity_breakdown,
    madau95_igm_transmission,
    madau95_lyman_continuum_tau,
    madau95_lyman_line_tau,
)


class TestLymanSeriesWavelength:
    def test_canonical_transitions(self) -> None:
        assert lyman_series_wavelength_angstrom(2) == pytest.approx(1215.67, abs=1e-2)
        assert lyman_series_wavelength_angstrom(3) == pytest.approx(1025.72, abs=1e-2)
        assert lyman_series_wavelength_angstrom(4) == pytest.approx(972.54, abs=1e-2)
        assert lyman_series_wavelength_angstrom(5) == pytest.approx(949.74, abs=1e-2)

    def test_exact_rydberg_relation(self) -> None:
        for n in (2, 3, 4, 5, 10, 50):
            expected = LYMAN_LIMIT_ANGSTROM / (1.0 - 1.0 / (n * n))
            assert lyman_series_wavelength_angstrom(n) == pytest.approx(expected, rel=1e-15)

    def test_monotonic_convergence_to_lyman_limit(self) -> None:
        wavelengths = [lyman_series_wavelength_angstrom(n) for n in range(2, 25)]
        assert all(wavelengths[i] > wavelengths[i + 1] for i in range(len(wavelengths) - 1))
        assert lyman_series_wavelength_angstrom(10_000) == pytest.approx(LYMAN_LIMIT_ANGSTROM, rel=1e-7)
        assert lyman_series_wavelength_angstrom(10_000) > LYMAN_LIMIT_ANGSTROM

    @pytest.mark.parametrize("bad_n", [1, 0, -2, True, False, 2.0, 3.5, "2", None])
    def test_invalid_n_upper_rejected(self, bad_n: object) -> None:
        with pytest.raises(ValueError):
            lyman_series_wavelength_angstrom(bad_n)  # type: ignore[arg-type]


class TestMadau95LymanLineTau:
    def test_zero_redshift_is_exactly_zero(self) -> None:
        for lam in (900.0, LYMAN_LIMIT_ANGSTROM, LYMAN_ALPHA_ANGSTROM, 5000.0):
            assert madau95_lyman_line_tau(lam, 0.0) == 0.0

    def test_redward_of_lya_is_exactly_zero(self) -> None:
        for z in (0.5, 2.0, 3.5, 6.0):
            lam_red = LYMAN_ALPHA_ANGSTROM * (1.0 + z) + 0.01
            assert madau95_lyman_line_tau(lam_red, z) == 0.0
            assert madau95_lyman_line_tau(10_000.0 * (1.0 + z), z) == 0.0

    def test_blueward_of_lyman_delta_rest_is_zero(self) -> None:
        # Observer wavelength below Ly-delta rest wavelength cannot intersect any of the 4 lines
        assert madau95_lyman_line_tau(900.0, 3.0) == 0.0

    def test_lya_only_regime_matches_analytic_formula(self) -> None:
        z = 3.0
        # Rest-frame 1120 A sits strictly between Ly-beta (1025.72 A) and Ly-alpha (1215.67 A)
        lam_obs = 1120.0 * (1.0 + z)
        expected = 0.0036 * (lam_obs / LYMAN_ALPHA_ANGSTROM) ** MADAU95_LINE_EXPONENT
        assert madau95_lyman_line_tau(lam_obs, z) == pytest.approx(expected, rel=1e-14)

    def test_all_four_lines_summed_when_overlapping(self) -> None:
        z = 3.0
        # Rest-frame 920 A -> observed 3680 A: lies in [lam_j, lam_j*(1+z)] for all n=2..5
        lam_obs = 920.0 * (1.0 + z)
        expected = sum(
            coeff * (lam_obs / lyman_series_wavelength_angstrom(n)) ** MADAU95_LINE_EXPONENT
            for n, coeff in MADAU95_LYMAN_COEFFICIENTS
        )
        assert madau95_lyman_line_tau(lam_obs, z) == pytest.approx(expected, rel=1e-14)

    def test_monotonic_increase_with_redshift_in_forest(self) -> None:
        # At fixed rest-frame wavelength 1120 A, tau increases strictly with z
        redshifts = [0.5, 1.0, 2.0, 3.0, 4.0, 5.0, 6.0]
        taus_rest = [madau95_lyman_line_tau(1120.0 * (1.0 + z), z) for z in redshifts]
        assert all(taus_rest[i] < taus_rest[i + 1] for i in range(len(taus_rest) - 1))

        # At fixed observed wavelength 4000 A, tau is monotonically non-decreasing with z
        taus_obs = [madau95_lyman_line_tau(4000.0, z) for z in [2.0, 2.5, 3.0, 3.5, 4.0]]
        assert all(taus_obs[i] <= taus_obs[i + 1] for i in range(len(taus_obs) - 1))
        assert taus_obs[0] == 0.0  # 4000 > 1215.67 * 3
        assert taus_obs[-1] > taus_obs[1]  # Higher lines enter as z increases

    @pytest.mark.parametrize("bad_lam", [0.0, -100.0, math.nan, math.inf, -math.inf, True, "4000"])
    def test_invalid_wavelength_rejected(self, bad_lam: object) -> None:
        with pytest.raises(ValueError):
            madau95_lyman_line_tau(bad_lam, 2.0)  # type: ignore[arg-type]

    @pytest.mark.parametrize("bad_z", [-0.1, math.nan, math.inf, -math.inf, False, "2.0"])
    def test_invalid_redshift_rejected(self, bad_z: object) -> None:
        with pytest.raises(ValueError):
            madau95_lyman_line_tau(4000.0, bad_z)  # type: ignore[arg-type]


class TestMadau95LymanContinuumTau:
    def test_zero_redward_of_lyman_limit_and_at_z0(self) -> None:
        assert madau95_lyman_continuum_tau(500.0, 0.0) == 0.0
        for z in (1.0, 3.0, 6.0):
            lam_ll_obs = LYMAN_LIMIT_ANGSTROM * (1.0 + z)
            assert madau95_lyman_continuum_tau(lam_ll_obs, z) == 0.0
            assert madau95_lyman_continuum_tau(lam_ll_obs + 10.0, z) == 0.0

    def test_matches_madau95_footnote3_formula(self) -> None:
        z = 3.0
        lam_obs = 3000.0
        x_c = lam_obs / LYMAN_LIMIT_ANGSTROM
        x_em = 1.0 + z
        expected = (
            0.25 * (x_c**3) * (x_em**0.46 - x_c**0.46)
            + 9.4 * (x_c**1.5) * (x_em**0.18 - x_c**0.18)
            - 0.7 * (x_c**3) * (x_c ** (-1.32) - x_em ** (-1.32))
            - 0.023 * (x_em**1.68 - x_c**1.68)
        )
        assert expected > 0.0
        assert madau95_lyman_continuum_tau(lam_obs, z) == pytest.approx(expected, rel=1e-14)

    def test_high_opacity_blueward_of_lyman_limit_at_high_z(self) -> None:
        # At z=3 and z=5, continuum opacity well blueward of Lyman limit is optically thick
        tau_z3 = madau95_lyman_continuum_tau(800.0 * 4.0, 3.0)
        tau_z5 = madau95_lyman_continuum_tau(800.0 * 6.0, 5.0)
        assert tau_z3 > 1.0
        assert tau_z5 > tau_z3

    def test_clamped_non_negative_everywhere(self) -> None:
        for z in (0.01, 0.5, 2.0, 5.0):
            for lam in (10.0, 100.0, 911.0, 911.752 * (1.0 + z)):
                assert madau95_lyman_continuum_tau(lam, z) >= 0.0

    def test_invalid_inputs_rejected(self) -> None:
        with pytest.raises(ValueError):
            madau95_lyman_continuum_tau(-1.0, 2.0)
        with pytest.raises(ValueError):
            madau95_lyman_continuum_tau(3000.0, -0.5)
        with pytest.raises(ValueError):
            madau95_lyman_continuum_tau(True, 2.0)  # type: ignore[arg-type]


class TestMadau95IgmTransmission:
    def test_exact_unity_redward_of_lya_and_at_z0(self) -> None:
        assert madau95_igm_transmission(1000.0, 0.0) == 1.0
        assert madau95_igm_transmission(5000.0, 3.0) == 1.0  # > 1215.67 * 4 = 4862.68 A
        assert madau95_igm_transmission(9000.0, 6.0) == 1.0  # > 1215.67 * 7 = 8509.69 A

    def test_sharp_drop_across_lya_and_near_zero_blueward_of_ll(self) -> None:
        z = 4.0
        t_red = madau95_igm_transmission(1300.0 * (1.0 + z), z)
        t_forest = madau95_igm_transmission(1120.0 * (1.0 + z), z)
        t_blue_ll = madau95_igm_transmission(800.0 * (1.0 + z), z)
        assert t_red == 1.0
        assert 0.1 < t_forest < 0.7
        assert t_blue_ll < 0.02
        assert madau95_igm_transmission(800.0 * 6.0, 5.0) < 1e-3

    def test_bounded_between_zero_and_one_at_extreme_z(self) -> None:
        for z in (0.0, 1.0, 3.0, 6.0, 10.0):
            for rest_lam in (500.0, 880.0, 950.0, 1120.0, 1300.0):
                t = madau95_igm_transmission(rest_lam * (1.0 + z), z)
                assert 0.0 <= t <= 1.0

    def test_equals_exp_minus_total_tau(self) -> None:
        lam_obs = 3500.0
        z = 3.5
        tau = madau95_lyman_line_tau(lam_obs, z) + madau95_lyman_continuum_tau(lam_obs, z)
        assert madau95_igm_transmission(lam_obs, z) == pytest.approx(math.exp(-tau), rel=1e-15)


class TestLymanBreakWavelengths:
    def test_z_zero_rest_wavelengths(self) -> None:
        ll, lya = lyman_break_observed_wavelengths_angstrom(0.0)
        assert ll == pytest.approx(911.753, rel=1e-15)
        assert lya == pytest.approx(1215.67, abs=1e-2)

    def test_dropout_bands_across_redshift(self) -> None:
        # U-dropout at z ~ 3 (Steidel et al. 1996)
        ll_3, lya_3 = lyman_break_observed_wavelengths_angstrom(3.0)
        assert ll_3 == pytest.approx(911.753 * 4.0, rel=1e-15)
        assert lya_3 == pytest.approx(LYMAN_ALPHA_ANGSTROM * 4.0, rel=1e-15)

        # i-dropout at z ~ 6
        ll_6, lya_6 = lyman_break_observed_wavelengths_angstrom(6.0)
        assert ll_6 == pytest.approx(911.753 * 7.0, rel=1e-15)
        assert lya_6 == pytest.approx(LYMAN_ALPHA_ANGSTROM * 7.0, rel=1e-15)

        # Y/J-dropout at z ~ 10
        ll_10, lya_10 = lyman_break_observed_wavelengths_angstrom(10.0)
        assert ll_10 == pytest.approx(911.753 * 11.0, rel=1e-15)
        assert lya_10 == pytest.approx(LYMAN_ALPHA_ANGSTROM * 11.0, rel=1e-15)

    @pytest.mark.parametrize("bad_z", [-1.0, math.nan, math.inf, True, "3"])
    def test_invalid_redshift_rejected(self, bad_z: object) -> None:
        with pytest.raises(ValueError):
            lyman_break_observed_wavelengths_angstrom(bad_z)  # type: ignore[arg-type]


class TestEblPairProductionThreshold:
    def test_one_tev_gamma_ray_threshold(self) -> None:
        # 1 TeV gamma-ray pairs with ~0.261 eV (~4.75 micron) near-IR EBL photon
        e_th = ebl_pair_production_threshold_ev(1.0)
        expected_ev = (ELECTRON_REST_ENERGY_EV**2) / 1.0e12
        assert e_th == pytest.approx(expected_ev, rel=1e-15)
        assert e_th == pytest.approx(0.2611, abs=1e-3)

        lam_th = ebl_pair_production_threshold_wavelength_micron(1.0)
        assert lam_th == pytest.approx(4.748, abs=1e-2)
        assert e_th * lam_th == pytest.approx(PLANCK_C_EV_MICRON, rel=1e-15)

    def test_inverse_energy_scaling(self) -> None:
        e_1 = ebl_pair_production_threshold_ev(1.0)
        e_10 = ebl_pair_production_threshold_ev(10.0)
        e_0p1 = ebl_pair_production_threshold_ev(0.1)
        assert e_10 == pytest.approx(e_1 / 10.0, rel=1e-15)
        assert e_0p1 == pytest.approx(e_1 * 10.0, rel=1e-15)

    @pytest.mark.parametrize("bad_e", [0.0, -1.0, math.nan, math.inf, False, "1.0"])
    def test_invalid_gamma_energy_rejected(self, bad_e: object) -> None:
        with pytest.raises(ValueError):
            ebl_pair_production_threshold_ev(bad_e)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            ebl_pair_production_threshold_wavelength_micron(bad_e)  # type: ignore[arg-type]


class TestDataclassSummariesAndExports:
    def test_igm_opacity_breakdown_consistency_and_immutability(self) -> None:
        bd = madau95_igm_opacity_breakdown(3400.0, 3.5)
        assert isinstance(bd, IgmOpacityBreakdown)
        assert bd.tau_total == pytest.approx(bd.tau_lines + bd.tau_continuum, rel=1e-15)
        assert bd.transmission == pytest.approx(math.exp(-bd.tau_total), rel=1e-15)
        assert bd.attenuation_mag == pytest.approx(MAG_PER_TAU * bd.tau_total, rel=1e-15)
        with pytest.raises(dataclasses.FrozenInstanceError):
            bd.tau_total = 0.0  # type: ignore[misc]

    def test_igm_opacity_breakdown_finite_mag_at_huge_tau(self) -> None:
        # Even when transmission underflows to 0.0, attenuation_mag stays finite
        bd = madau95_igm_opacity_breakdown(800.0 * 11.0, 10.0)
        assert math.isfinite(bd.attenuation_mag)
        assert bd.attenuation_mag > 0.0

    def test_lyman_break_dropout_summary(self) -> None:
        summary = lyman_break_dropout_summary(4.0)
        assert isinstance(summary, LymanBreakDropoutSummary)
        assert summary.z_source == 4.0
        assert summary.lambda_lyman_limit_obs_angstrom == pytest.approx(911.753 * 5.0, rel=1e-15)
        assert summary.lambda_lya_obs_angstrom == pytest.approx(LYMAN_ALPHA_ANGSTROM * 5.0, rel=1e-15)
        assert 0.0 < summary.transmission_blueward_lyman_limit < summary.transmission_lya_forest_mid
        assert summary.transmission_lya_forest_mid < 1.0
        with pytest.raises(dataclasses.FrozenInstanceError):
            summary.z_source = 5.0  # type: ignore[misc]

    def test_ebl_pair_production_summary(self) -> None:
        summary = ebl_pair_production_summary(2.5)
        assert isinstance(summary, EblPairProductionThreshold)
        assert summary.gamma_energy_tev == 2.5
        assert summary.threshold_photon_energy_ev == pytest.approx(ebl_pair_production_threshold_ev(2.5), rel=1e-15)
        assert summary.threshold_wavelength_micron == pytest.approx(
            ebl_pair_production_threshold_wavelength_micron(2.5), rel=1e-15
        )
        with pytest.raises(dataclasses.FrozenInstanceError):
            summary.gamma_energy_tev = 1.0  # type: ignore[misc]

    def test_all_exports_exist(self) -> None:
        for name in igm.__all__:
            assert hasattr(igm, name)
