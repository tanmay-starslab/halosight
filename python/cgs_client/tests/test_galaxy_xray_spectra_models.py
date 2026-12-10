"""Tests for pure-Python X-ray spectral diagnostics (K-correction, HR, band flux & Cash C-stat)."""

from __future__ import annotations

from dataclasses import FrozenInstanceError
import math

import pytest

from cgs_client import galaxy_xray_spectra_models as xsm
from cgs_client.galaxy_xray_spectra_models import (
    AU_CM,
    DEFAULT_PHOTON_INDEX_GAMMA,
    FLAT_SPECTRUM_GAMMA,
    GAMMA_TWO_TRANSITION_TOL,
    MPC_CM,
    PC_CM,
    CashStatisticResult,
    XRayHardnessDiagnostic,
    XRayPowerLawLuminosity,
    cash79_c_statistic,
    evaluate_cash79_c_statistic,
    evaluate_xray_hardness,
    evaluate_xray_powerlaw_luminosity,
    xray_band_flux_conversion_factor,
    xray_hardness_ratio,
    xray_photon_to_energy_index,
    xray_powerlaw_k_correction_factor,
    xray_rest_luminosity_erg_s,
)


class TestConstantsAndExports:
    def test_physical_constants(self) -> None:
        assert AU_CM == 1.495_978_707e13
        assert math.isclose(PC_CM, (648_000.0 / math.pi) * AU_CM, rel_tol=1e-15)
        assert math.isclose(MPC_CM, 1.0e6 * PC_CM, rel_tol=1e-15)
        assert math.isclose(MPC_CM, 3.0856775814913673e24, rel_tol=1e-12)
        assert DEFAULT_PHOTON_INDEX_GAMMA == 1.8
        assert FLAT_SPECTRUM_GAMMA == 2.0
        assert GAMMA_TWO_TRANSITION_TOL == 1.0e-7

    def test_all_exports_exist(self) -> None:
        for name in xsm.__all__:
            assert hasattr(xsm, name), f"Missing exported symbol: {name}"


class TestPhotonToEnergyIndex:
    @pytest.mark.parametrize(
        ("gamma", "expected"),
        [
            (1.8, 0.8),
            (2.0, 1.0),
            (1.0, 0.0),
            (1.4, 0.4),
            (0.0, -1.0),
            (2.5, 1.5),
            (-0.5, -1.5),
        ],
    )
    def test_exact_conversion(self, gamma: float, expected: float) -> None:
        assert math.isclose(xray_photon_to_energy_index(gamma), expected, rel_tol=0.0, abs_tol=1e-15)

    @pytest.mark.parametrize("bad", [True, False, float("nan"), float("inf"), float("-inf"), "1.8", None])
    def test_rejects_invalid_inputs(self, bad: object) -> None:
        with pytest.raises(ValueError):
            xray_photon_to_energy_index(bad)  # type: ignore[arg-type]


class TestPowerLawKCorrection:
    @pytest.mark.parametrize("gamma", [0.5, 1.4, 1.8, 2.0, 2.5, 3.2])
    def test_exact_unity_at_zero_redshift(self, gamma: float) -> None:
        assert xray_powerlaw_k_correction_factor(0.0, photon_index_gamma=gamma) == 1.0

    @pytest.mark.parametrize("z", [0.0, 0.1, 0.5, 1.0, 2.5, 6.0, 12.0])
    def test_exact_unity_at_gamma_two(self, z: float) -> None:
        assert xray_powerlaw_k_correction_factor(z, photon_index_gamma=2.0) == 1.0

    def test_known_analytical_values(self) -> None:
        assert xray_powerlaw_k_correction_factor(1.0, photon_index_gamma=3.0) == 2.0
        assert xray_powerlaw_k_correction_factor(1.0, photon_index_gamma=1.0) == 0.5
        assert math.isclose(
            xray_powerlaw_k_correction_factor(1.0),
            2.0 ** (-0.2),
            rel_tol=1e-15,
        )
        assert math.isclose(
            xray_powerlaw_k_correction_factor(3.0, photon_index_gamma=1.8),
            4.0 ** (-0.2),
            rel_tol=1e-15,
        )

    def test_monotonicity_with_redshift(self) -> None:
        z_grid = [0.0, 0.5, 1.0, 2.0, 4.0]
        hard_k = [xray_powerlaw_k_correction_factor(z, photon_index_gamma=1.4) for z in z_grid]
        soft_k = [xray_powerlaw_k_correction_factor(z, photon_index_gamma=2.4) for z in z_grid]
        assert hard_k == sorted(hard_k, reverse=True)
        assert soft_k == sorted(soft_k)

    @pytest.mark.parametrize("bad_z", [-0.01, -1.0, float("nan"), float("inf"), True, False, "1.0"])
    def test_rejects_invalid_redshift(self, bad_z: object) -> None:
        with pytest.raises(ValueError):
            xray_powerlaw_k_correction_factor(bad_z)  # type: ignore[arg-type]

    @pytest.mark.parametrize("bad_gamma", [float("nan"), float("inf"), float("-inf"), True, False])
    def test_rejects_invalid_gamma(self, bad_gamma: object) -> None:
        with pytest.raises(ValueError):
            xray_powerlaw_k_correction_factor(1.0, photon_index_gamma=bad_gamma)  # type: ignore[arg-type]

    def test_overflow_raises_value_error(self) -> None:
        with pytest.raises(ValueError):
            xray_powerlaw_k_correction_factor(10.0, photon_index_gamma=500.0)


class TestRestLuminosity:
    def test_exact_formula(self) -> None:
        flux = 1.0e-14
        d_l_mpc = 1000.0
        z = 0.2
        gamma = 1.8
        expected = 4.0 * math.pi * (d_l_mpc * MPC_CM) ** 2 * flux * (1.0 + z) ** (gamma - 2.0)
        got = xray_rest_luminosity_erg_s(flux, d_l_mpc, z, photon_index_gamma=gamma)
        assert math.isclose(got, expected, rel_tol=1e-15)
        # Typical moderate-luminosity AGN ~ 1e42 erg/s
        assert 1.0e42 < got < 2.0e42

    def test_scaling_relations(self) -> None:
        l0 = xray_rest_luminosity_erg_s(1.0e-14, 500.0, 0.5, photon_index_gamma=1.8)
        l_2f = xray_rest_luminosity_erg_s(2.0e-14, 500.0, 0.5, photon_index_gamma=1.8)
        l_2d = xray_rest_luminosity_erg_s(1.0e-14, 1000.0, 0.5, photon_index_gamma=1.8)
        assert math.isclose(l_2f, 2.0 * l0, rel_tol=1e-15)
        assert math.isclose(l_2d, 4.0 * l0, rel_tol=1e-15)

    def test_gamma_two_no_k_correction(self) -> None:
        l_z0 = xray_rest_luminosity_erg_s(1.0e-15, 2000.0, 0.0, photon_index_gamma=2.0)
        l_z3 = xray_rest_luminosity_erg_s(1.0e-15, 2000.0, 3.0, photon_index_gamma=2.0)
        assert l_z0 == l_z3

    @pytest.mark.parametrize(
        ("flux", "dl", "z", "gamma"),
        [
            (0.0, 100.0, 0.1, 1.8),
            (-1e-14, 100.0, 0.1, 1.8),
            (1e-14, 0.0, 0.1, 1.8),
            (1e-14, -10.0, 0.1, 1.8),
            (1e-14, 100.0, -0.1, 1.8),
            (True, 100.0, 0.1, 1.8),
            (1e-14, False, 0.1, 1.8),
            (float("nan"), 100.0, 0.1, 1.8),
            (1e-14, float("inf"), 0.1, 1.8),
            (1e-14, 100.0, 0.1, float("nan")),
        ],
    )
    def test_rejects_invalid_inputs(
        self,
        flux: object,
        dl: object,
        z: object,
        gamma: object,
    ) -> None:
        with pytest.raises(ValueError):
            xray_rest_luminosity_erg_s(
                flux,  # type: ignore[arg-type]
                dl,  # type: ignore[arg-type]
                z,  # type: ignore[arg-type]
                photon_index_gamma=gamma,  # type: ignore[arg-type]
            )


class TestBandFluxConversionFactor:
    @pytest.mark.parametrize("gamma", [1.0, 1.4, 1.8, 2.0, 2.0 + 1e-9, 2.5, 4.0])
    def test_identical_bands_exact_unity(self, gamma: float) -> None:
        assert xray_band_flux_conversion_factor(0.5, 2.0, 0.5, 2.0, photon_index_gamma=gamma) == 1.0

    def test_exact_gamma_two_logarithmic_ratio(self) -> None:
        got = xray_band_flux_conversion_factor(0.5, 2.0, 2.0, 10.0, photon_index_gamma=2.0)
        expected = math.log(10.0 / 2.0) / math.log(2.0 / 0.5)
        assert got == expected

    def test_canonical_chandra_band_conversions(self) -> None:
        # 0.5-2 keV -> 2-10 keV for Gamma = 1.8: (10^0.2 - 2^0.2) / (2^0.2 - 0.5^0.2)
        p = 0.2
        expected = (10.0**p - 2.0**p) / (2.0**p - 0.5**p)
        got = xray_band_flux_conversion_factor(0.5, 2.0, 2.0, 10.0, photon_index_gamma=1.8)
        assert math.isclose(got, expected, rel_tol=1e-14)

        # Gamma = 1.0 (flat energy flux F_E = const): ratio is simply width ratio (10-2)/(2-0.5) = 8/1.5
        got_g1 = xray_band_flux_conversion_factor(0.5, 2.0, 2.0, 10.0, photon_index_gamma=1.0)
        assert math.isclose(got_g1, 8.0 / 1.5, rel_tol=1e-14)

    def test_smooth_continuity_around_gamma_two(self) -> None:
        exact_g2 = xray_band_flux_conversion_factor(0.5, 2.0, 2.0, 10.0, photon_index_gamma=2.0)
        # First-order analytical derivative d/dp [F_out / F_in] at p = 0:
        # F(E1, E2) = ln(E2/E1) * (1 + p/2 * ln(E1*E2) + O(p^2))
        # Ratio = exact_g2 * (1 + p/2 * ln((E1_out*E2_out)/(E1_in*E2_in)) + O(p^2))
        slope_at_g2 = 0.5 * math.log((2.0 * 10.0) / (0.5 * 2.0))
        for eps in (1e-12, 1e-10, 1e-8, 5e-8, 1e-7, 2e-7, 1e-6):
            for sign in (-1.0, 1.0):
                p = sign * eps
                gamma = 2.0 - p
                got = xray_band_flux_conversion_factor(0.5, 2.0, 2.0, 10.0, photon_index_gamma=gamma)
                linear_approx = exact_g2 * (1.0 + p * slope_at_g2)
                assert math.isclose(got, linear_approx, rel_tol=max(1e-11, 10.0 * eps * eps))

        # Extreme tiny perturbation where p * log_width underflows to 0.0
        tiny = xray_band_flux_conversion_factor(0.5, 2.0, 2.0, 10.0, photon_index_gamma=2.0 + 1e-320)
        assert tiny == exact_g2

    @pytest.mark.parametrize("gamma", [1.2, 1.8, 2.0, 2.0 - 1e-9, 2.0 + 1e-9, 3.0])
    def test_reciprocal_and_band_additivity(self, gamma: float) -> None:
        f_ab = xray_band_flux_conversion_factor(0.5, 2.0, 2.0, 10.0, photon_index_gamma=gamma)
        f_ba = xray_band_flux_conversion_factor(2.0, 10.0, 0.5, 2.0, photon_index_gamma=gamma)
        assert math.isclose(f_ab * f_ba, 1.0, rel_tol=1e-14)

        f_soft = xray_band_flux_conversion_factor(0.5, 8.0, 0.5, 2.0, photon_index_gamma=gamma)
        f_hard = xray_band_flux_conversion_factor(0.5, 8.0, 2.0, 8.0, photon_index_gamma=gamma)
        assert math.isclose(f_soft + f_hard, 1.0, rel_tol=1e-14)

    def test_steep_slopes_no_spurious_overflow(self) -> None:
        # Very steep positive and negative slopes where naive E^p could overflow/underflow
        r_steep_soft = xray_band_flux_conversion_factor(1.0, 10.0, 1.0, 5.0, photon_index_gamma=10.0)
        expected_soft = (1.0 - 5.0 ** (-8.0)) / (1.0 - 10.0 ** (-8.0))
        assert math.isclose(r_steep_soft, expected_soft, rel_tol=1e-14)

        r_steep_hard = xray_band_flux_conversion_factor(1.0, 10.0, 5.0, 10.0, photon_index_gamma=-5.0)
        expected_hard = (1.0 - 0.5**7.0) / (1.0 - 0.1**7.0)
        assert math.isclose(r_steep_hard, expected_hard, rel_tol=1e-14)

    @pytest.mark.parametrize(
        ("e1_in", "e2_in", "e1_out", "e2_out", "gamma"),
        [
            (0.0, 2.0, 2.0, 10.0, 1.8),
            (-0.5, 2.0, 2.0, 10.0, 1.8),
            (2.0, 2.0, 2.0, 10.0, 1.8),
            (3.0, 2.0, 2.0, 10.0, 1.8),
            (0.5, 2.0, 0.0, 10.0, 1.8),
            (0.5, 2.0, 10.0, 10.0, 1.8),
            (0.5, 2.0, 10.0, 2.0, 1.8),
            (0.5, 2.0, 2.0, 10.0, float("nan")),
            (0.5, 2.0, 2.0, 10.0, True),
            (True, 2.0, 2.0, 10.0, 1.8),
        ],
    )
    def test_rejects_invalid_inputs(
        self,
        e1_in: object,
        e2_in: object,
        e1_out: object,
        e2_out: object,
        gamma: object,
    ) -> None:
        with pytest.raises(ValueError):
            xray_band_flux_conversion_factor(
                e1_in,  # type: ignore[arg-type]
                e2_in,  # type: ignore[arg-type]
                e1_out,  # type: ignore[arg-type]
                e2_out,  # type: ignore[arg-type]
                photon_index_gamma=gamma,  # type: ignore[arg-type]
            )


class TestHardnessRatio:
    def test_exact_boundary_and_symmetric_values(self) -> None:
        assert xray_hardness_ratio(10.0, 0.0) == 1.0
        assert xray_hardness_ratio(0.0, 10.0) == -1.0
        assert xray_hardness_ratio(42.5, 42.5) == 0.0
        assert math.isclose(xray_hardness_ratio(75.0, 25.0), 0.5, rel_tol=1e-15)
        assert math.isclose(xray_hardness_ratio(25.0, 75.0), -0.5, rel_tol=1e-15)

    def test_antisymmetry_and_scale_invariance(self) -> None:
        hr1 = xray_hardness_ratio(120.0, 30.0)
        hr2 = xray_hardness_ratio(30.0, 120.0)
        assert math.isclose(hr1, -hr2, rel_tol=1e-15)
        assert math.isclose(xray_hardness_ratio(1.2e308, 0.3e308), hr1, rel_tol=1e-14)

    @pytest.mark.parametrize(
        ("hard", "soft"),
        [
            (0.0, 0.0),
            (-1.0, 10.0),
            (10.0, -0.1),
            (float("nan"), 5.0),
            (5.0, float("inf")),
            (True, 5.0),
            (5.0, False),
        ],
    )
    def test_rejects_invalid_inputs(self, hard: object, soft: object) -> None:
        with pytest.raises(ValueError):
            xray_hardness_ratio(hard, soft)  # type: ignore[arg-type]


class TestCash79CStatistic:
    def test_exact_zero_for_perfect_match(self) -> None:
        counts = [1.0, 5.0, 23.4, 100.0]
        assert cash79_c_statistic(counts, counts) == 0.0

    def test_zero_count_bins_exact_convention(self) -> None:
        # When N_i = 0, each bin contributes 2 * M_i
        model = [0.5, 1.5, 3.0]
        assert math.isclose(cash79_c_statistic([0.0, 0.0, 0.0], model), 2.0 * sum(model), rel_tol=1e-15)

    def test_mixed_bins_against_manual_formula(self) -> None:
        obs = [0.0, 5.0, 12.0, 0.0, 3.0]
        mod = [1.2, 5.0, 10.0, 0.8, 4.5]
        expected = 2.0 * (
            1.2
            + 0.0
            + (10.0 - 12.0 + 12.0 * math.log(12.0 / 10.0))
            + 0.8
            + (4.5 - 3.0 + 3.0 * math.log(3.0 / 4.5))
        )
        got = cash79_c_statistic(obs, mod)
        assert math.isclose(got, expected, rel_tol=1e-14)
        assert got > 0.0

    def test_strictly_positive_for_tiny_mismatch_and_continuous_at_taylor_boundary(self) -> None:
        # Tiny mismatch where naive m - n + n*ln(n/m) would suffer cancellation
        for eps in (1e-10, 1e-8, 1e-6, 5e-5):
            m = 100.0
            n = m * (1.0 + eps)
            c_val = cash79_c_statistic([n], [m])
            assert c_val > 0.0
            # Leading term is 2 * m * eps^2 / 2 = m * eps^2
            assert math.isclose(c_val, m * eps * eps, rel_tol=1e-3)

        # Continuity across _CASH_SMALL_DELTA_TOL = 1e-4
        m = 50.0
        c_below = cash79_c_statistic([m * (1.0 + 0.9999e-4)], [m])
        c_above = cash79_c_statistic([m * (1.0 + 1.0001e-4)], [m])
        assert math.isclose(c_below, c_above, rel_tol=1e-3)

    def test_chi_squared_asymptotic_limit(self) -> None:
        # For large M_i and small |N_i - M_i| / M_i, C -> sum (N_i - M_i)^2 / M_i
        mod = [1.0e5, 2.0e5, 5.0e5]
        obs = [1.001e5, 1.998e5, 5.002e5]
        chi2 = sum((n - m) ** 2 / m for n, m in zip(obs, mod))
        c_val = cash79_c_statistic(obs, mod)
        assert math.isclose(c_val, chi2, rel_tol=1e-3)

    def test_additivity_across_bin_subsets(self) -> None:
        obs_a, mod_a = [0.0, 4.0, 9.0], [1.0, 3.5, 8.0]
        obs_b, mod_b = [2.0, 0.0, 15.0], [2.5, 0.7, 12.0]
        c_total = cash79_c_statistic(obs_a + obs_b, mod_a + mod_b)
        c_sum = cash79_c_statistic(obs_a, mod_a) + cash79_c_statistic(obs_b, mod_b)
        assert math.isclose(c_total, c_sum, rel_tol=1e-15)

    @pytest.mark.parametrize(
        ("obs", "mod"),
        [
            ([], []),
            ([1.0, 2.0], [1.0]),
            ([-1.0], [1.0]),
            ([1.0], [0.0]),
            ([1.0], [-0.5]),
            ([True], [1.0]),
            ([1.0], [True]),
            ([float("nan")], [1.0]),
            ([1.0], [float("inf")]),
            ("12", [1.0, 2.0]),
            ([1.0, 2.0], b"12"),
        ],
    )
    def test_rejects_invalid_inputs(self, obs: object, mod: object) -> None:
        with pytest.raises(ValueError):
            cash79_c_statistic(obs, mod)  # type: ignore[arg-type]


class TestDataclassesAndEvaluators:
    def test_evaluate_xray_powerlaw_luminosity(self) -> None:
        res = evaluate_xray_powerlaw_luminosity(2.5e-14, 1200.0, 0.25, photon_index_gamma=1.9)
        assert isinstance(res, XRayPowerLawLuminosity)
        assert res.flux_obs_cgs == 2.5e-14
        assert res.luminosity_distance_mpc == 1200.0
        assert res.redshift == 0.25
        assert res.photon_index_gamma == 1.9
        assert math.isclose(res.energy_index_alpha, 0.9, rel_tol=1e-15)
        assert res.k_correction_factor == xray_powerlaw_k_correction_factor(0.25, photon_index_gamma=1.9)
        assert res.luminosity_rest_erg_s == xray_rest_luminosity_erg_s(
            2.5e-14, 1200.0, 0.25, photon_index_gamma=1.9
        )
        with pytest.raises(FrozenInstanceError):
            res.redshift = 0.5  # type: ignore[misc]

    def test_evaluate_xray_hardness(self) -> None:
        diag = evaluate_xray_hardness(36.0, 64.0)
        assert isinstance(diag, XRayHardnessDiagnostic)
        assert diag.total_counts == 100.0
        assert math.isclose(diag.hardness_ratio, -0.28, rel_tol=1e-15)
        expected_sigma = 2.0 * math.sqrt(36.0 * 64.0) / (100.0**1.5)
        assert math.isclose(diag.hardness_uncertainty, expected_sigma, rel_tol=1e-15)

        pure_hard = evaluate_xray_hardness(25.0, 0.0)
        assert pure_hard.hardness_ratio == 1.0
        assert pure_hard.hardness_uncertainty == 0.0

        with pytest.raises(FrozenInstanceError):
            diag.hardness_ratio = 0.0  # type: ignore[misc]

        with pytest.raises(ValueError):
            XRayHardnessDiagnostic(
                hard_counts=10.0,
                soft_counts=10.0,
                total_counts=20.0,
                hardness_ratio=1.5,
                hardness_uncertainty=0.1,
            )

    def test_evaluate_cash79_c_statistic(self) -> None:
        obs = (0.0, 4.0, 0.0, 10.0)
        mod = (0.5, 4.0, 1.5, 8.0)
        summary = evaluate_cash79_c_statistic(obs, mod)
        assert isinstance(summary, CashStatisticResult)
        assert summary.n_bins == 4
        assert summary.n_zero_bins == 2
        assert summary.total_observed_counts == 14.0
        assert summary.total_model_counts == 14.0
        assert summary.c_statistic == cash79_c_statistic(obs, mod)

        with pytest.raises(FrozenInstanceError):
            summary.n_bins = 5  # type: ignore[misc]

        with pytest.raises(ValueError):
            CashStatisticResult(
                c_statistic=1.0,
                n_bins=2,
                total_observed_counts=5.0,
                total_model_counts=5.0,
                n_zero_bins=3,
            )
