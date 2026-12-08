"""Unit tests for cosmic-ray transport, diffusion, Alfvén-wave heating, and hadronic cooling."""

from __future__ import annotations

import dataclasses
import math
from typing import Any

import pytest

from cgs_client import cosmic_ray_transport as crt
from cgs_client.cosmic_ray_transport import (
    DEFAULT_D0_CM2_S,
    DEFAULT_DELTA,
    DEFAULT_E0_GEV,
    DEFAULT_GAMMA_CR,
    DEFAULT_T_COUL_1CM3_MYR,
    DEFAULT_T_HAD_1CM3_MYR,
    KM_CM,
    KPC_CM,
    MYR_S,
    CosmicRayTransportParams,
    CosmicRayTransportSummary,
    cr_alfven_heating_rate_cgs,
    cr_calorimetric_fraction,
    cr_coulomb_loss_time_myr,
    cr_diffusion_coeff_cm2_s,
    cr_diffusion_length_kpc,
    cr_diffusion_time_myr,
    cr_hadronic_loss_time_myr,
    cr_pressure_cgs,
    cr_total_loss_time_myr,
    cr_transport_summary,
)


class TestDiffusionCoefficient:
    """Tests for cr_diffusion_coeff_cm2_s."""

    def test_exact_pivot_default(self) -> None:
        assert cr_diffusion_coeff_cm2_s(DEFAULT_E0_GEV) == DEFAULT_D0_CM2_S

    def test_exact_pivot_custom(self) -> None:
        assert cr_diffusion_coeff_cm2_s(10.0, d0_cm2_s=5.0e28, e0_gev=10.0, delta=0.5) == 5.0e28

    def test_kolmogorov_energy_scaling(self) -> None:
        d_1 = cr_diffusion_coeff_cm2_s(1.0)
        d_100 = cr_diffusion_coeff_cm2_s(100.0)
        assert d_100 == pytest.approx(d_1 * (100.0**DEFAULT_DELTA), rel=1e-12)
        assert d_100 > d_1

    def test_kraichnan_scaling(self) -> None:
        d_4 = cr_diffusion_coeff_cm2_s(4.0, d0_cm2_s=1.0e28, e0_gev=1.0, delta=0.5)
        assert d_4 == pytest.approx(2.0e28, rel=1e-12)

    def test_zero_delta_is_energy_independent(self) -> None:
        assert cr_diffusion_coeff_cm2_s(1.0e4, d0_cm2_s=2.5e28, delta=0.0) == 2.5e28
        assert cr_diffusion_coeff_cm2_s(0.1, d0_cm2_s=2.5e28, delta=0.0) == 2.5e28

    def test_overflow_raises_value_error(self) -> None:
        with pytest.raises(ValueError, match="overflowed"):
            cr_diffusion_coeff_cm2_s(1.0e100, delta=10.0)

    @pytest.mark.parametrize("bad", [0.0, -1.0, math.nan, math.inf, -math.inf, True, False, "1"])
    def test_invalid_energy_rejected(self, bad: Any) -> None:
        with pytest.raises(ValueError):
            cr_diffusion_coeff_cm2_s(bad)

    @pytest.mark.parametrize("bad", [-0.01, math.nan, math.inf, -math.inf, True, False])
    def test_invalid_delta_rejected(self, bad: Any) -> None:
        with pytest.raises(ValueError):
            cr_diffusion_coeff_cm2_s(1.0, delta=bad)

    @pytest.mark.parametrize("bad", [0.0, -3.0e28, math.nan, math.inf, True])
    def test_invalid_d0_and_e0_rejected(self, bad: Any) -> None:
        with pytest.raises(ValueError):
            cr_diffusion_coeff_cm2_s(1.0, d0_cm2_s=bad)
        with pytest.raises(ValueError):
            cr_diffusion_coeff_cm2_s(1.0, e0_gev=bad)


class TestDiffusionLengthAndTime:
    """Tests for cr_diffusion_length_kpc and cr_diffusion_time_myr."""

    def test_direct_formula_values(self) -> None:
        d_val = 3.0e28
        t_myr = 10.0
        expected_kpc = math.sqrt(2.0 * d_val * t_myr * MYR_S) / KPC_CM
        assert cr_diffusion_length_kpc(d_val, t_myr) == pytest.approx(expected_kpc, rel=1e-13)

        ell_kpc = 5.0
        expected_myr = ((ell_kpc * KPC_CM) ** 2 / (2.0 * d_val)) / MYR_S
        assert cr_diffusion_time_myr(ell_kpc, d_val) == pytest.approx(expected_myr, rel=1e-13)

    @pytest.mark.parametrize(
        ("d_val", "t_myr"),
        [
            (3.0e28, 1.0),
            (3.0e28, 100.0),
            (1.0e27, 0.5),
            (1.0e30, 1000.0),
        ],
    )
    def test_exact_round_trip_time_to_length_to_time(self, d_val: float, t_myr: float) -> None:
        ell = cr_diffusion_length_kpc(d_val, t_myr)
        t_back = cr_diffusion_time_myr(ell, d_val)
        assert t_back == pytest.approx(t_myr, rel=1e-12)

    @pytest.mark.parametrize(
        ("ell_kpc", "d_val"),
        [
            (0.1, 3.0e28),
            (1.0, 3.0e28),
            (50.0, 1.0e29),
            (200.0, 5.0e29),
        ],
    )
    def test_exact_round_trip_length_to_time_to_length(self, ell_kpc: float, d_val: float) -> None:
        t_myr = cr_diffusion_time_myr(ell_kpc, d_val)
        ell_back = cr_diffusion_length_kpc(d_val, t_myr)
        assert ell_back == pytest.approx(ell_kpc, rel=1e-12)

    def test_scaling_laws(self) -> None:
        ell_1 = cr_diffusion_length_kpc(3.0e28, 10.0)
        ell_4 = cr_diffusion_length_kpc(3.0e28, 40.0)
        assert ell_4 == pytest.approx(2.0 * ell_1, rel=1e-12)

        t_1 = cr_diffusion_time_myr(2.0, 3.0e28)
        t_2 = cr_diffusion_time_myr(6.0, 3.0e28)
        assert t_2 == pytest.approx(9.0 * t_1, rel=1e-12)

    @pytest.mark.parametrize("bad", [0.0, -1.0, math.nan, math.inf, True, False])
    def test_invalid_inputs_rejected(self, bad: Any) -> None:
        with pytest.raises(ValueError):
            cr_diffusion_length_kpc(bad, 10.0)
        with pytest.raises(ValueError):
            cr_diffusion_length_kpc(3.0e28, bad)
        with pytest.raises(ValueError):
            cr_diffusion_time_myr(bad, 3.0e28)
        with pytest.raises(ValueError):
            cr_diffusion_time_myr(1.0, bad)


class TestCRPressure:
    """Tests for cr_pressure_cgs."""

    def test_ultrarelativistic_default(self) -> None:
        e_cr = 1.8e-12
        assert cr_pressure_cgs(e_cr) == pytest.approx(e_cr / 3.0, rel=1e-13)

    def test_custom_gamma_cr(self) -> None:
        e_cr = 3.0e-12
        assert cr_pressure_cgs(e_cr, gamma_cr=5.0 / 3.0) == pytest.approx(2.0e-12, rel=1e-13)

    @pytest.mark.parametrize("bad_gamma", [1.0, 0.5, 0.0, -1.0, math.nan, math.inf, True, False])
    def test_invalid_gamma_cr_rejected(self, bad_gamma: Any) -> None:
        with pytest.raises(ValueError):
            cr_pressure_cgs(1.0e-12, gamma_cr=bad_gamma)

    @pytest.mark.parametrize("bad_e", [0.0, -1.0e-12, math.nan, math.inf, True, False])
    def test_invalid_energy_density_rejected(self, bad_e: Any) -> None:
        with pytest.raises(ValueError):
            cr_pressure_cgs(bad_e)


class TestLossTimescales:
    """Tests for hadronic, Coulomb, and combined CR loss timescales."""

    def test_hadronic_default_and_scaling(self) -> None:
        assert cr_hadronic_loss_time_myr(1.0) == pytest.approx(DEFAULT_T_HAD_1CM3_MYR, rel=1e-13)
        assert cr_hadronic_loss_time_myr(100.0) == pytest.approx(0.5, rel=1e-13)
        assert cr_hadronic_loss_time_myr(1.0e-4) == pytest.approx(5.0e5, rel=1e-13)

    def test_coulomb_default_and_scaling(self) -> None:
        assert cr_coulomb_loss_time_myr(1.0) == pytest.approx(DEFAULT_T_COUL_1CM3_MYR, rel=1e-13)
        assert cr_coulomb_loss_time_myr(10.0) == pytest.approx(15.0, rel=1e-13)

    def test_total_loss_harmonic_sum(self) -> None:
        # At n_H = n_e = 1 cm^-3: (1/50 + 1/150)^-1 = 37.5 Myr
        t_tot = cr_total_loss_time_myr(1.0, 1.0)
        assert t_tot == pytest.approx(37.5, rel=1e-13)
        assert t_tot < cr_hadronic_loss_time_myr(1.0)
        assert t_tot < cr_coulomb_loss_time_myr(1.0)

    def test_total_loss_extreme_density_ratio_stability(self) -> None:
        # Hadronic completely dominates when n_H >> n_e
        t_tot = cr_total_loss_time_myr(1.0e6, 1.0e-12)
        assert t_tot == pytest.approx(cr_hadronic_loss_time_myr(1.0e6), rel=1e-12)

        # Coulomb completely dominates when n_e >> n_H
        t_tot_c = cr_total_loss_time_myr(1.0e-12, 1.0e6)
        assert t_tot_c == pytest.approx(cr_coulomb_loss_time_myr(1.0e6), rel=1e-12)

    @pytest.mark.parametrize("bad", [0.0, -1.0, math.nan, math.inf, True, False])
    def test_invalid_densities_and_normalizations_rejected(self, bad: Any) -> None:
        with pytest.raises(ValueError):
            cr_hadronic_loss_time_myr(bad)
        with pytest.raises(ValueError):
            cr_hadronic_loss_time_myr(1.0, t_had_1cm3_myr=bad)
        with pytest.raises(ValueError):
            cr_coulomb_loss_time_myr(bad)
        with pytest.raises(ValueError):
            cr_coulomb_loss_time_myr(1.0, t_coul_1cm3_myr=bad)
        with pytest.raises(ValueError):
            cr_total_loss_time_myr(bad, 1.0)
        with pytest.raises(ValueError):
            cr_total_loss_time_myr(1.0, bad)


class TestAlfvenHeatingRate:
    """Tests for cr_alfven_heating_rate_cgs."""

    def test_exact_unit_conversion(self) -> None:
        v_a_kms = 100.0
        grad_p = 1.0e-13  # dyn cm^-2 kpc^-1
        expected = (v_a_kms * KM_CM) * (grad_p / KPC_CM)
        assert cr_alfven_heating_rate_cgs(v_a_kms, grad_p) == pytest.approx(expected, rel=1e-13)

    def test_bilinear_scaling(self) -> None:
        h0 = cr_alfven_heating_rate_cgs(50.0, 2.0e-13)
        h_scaled = cr_alfven_heating_rate_cgs(150.0, 8.0e-13)
        assert h_scaled == pytest.approx(12.0 * h0, rel=1e-12)

    @pytest.mark.parametrize("bad", [0.0, -10.0, math.nan, math.inf, True, False])
    def test_invalid_inputs_rejected(self, bad: Any) -> None:
        with pytest.raises(ValueError):
            cr_alfven_heating_rate_cgs(bad, 1.0e-13)
        with pytest.raises(ValueError):
            cr_alfven_heating_rate_cgs(50.0, bad)


class TestCalorimetricFraction:
    """Tests for cr_calorimetric_fraction."""

    def test_equal_timescales_half(self) -> None:
        assert cr_calorimetric_fraction(50.0, 50.0) == pytest.approx(0.5, rel=1e-13)

    def test_starburst_and_escape_limits(self) -> None:
        # Starburst: t_loss << t_esc -> f_cal -> 1
        f_sb = cr_calorimetric_fraction(100.0, 0.01)
        assert 0.999 < f_sb < 1.0

        # Escape-dominated: t_esc << t_loss -> f_cal -> 0
        f_esc = cr_calorimetric_fraction(0.01, 100.0)
        assert 0.0 < f_esc < 0.001

    def test_complement_symmetry(self) -> None:
        f_ab = cr_calorimetric_fraction(12.0, 38.0)
        f_ba = cr_calorimetric_fraction(38.0, 12.0)
        assert f_ab + f_ba == pytest.approx(1.0, rel=1e-13)

    @pytest.mark.parametrize("bad", [0.0, -5.0, math.nan, math.inf, True, False])
    def test_invalid_inputs_rejected(self, bad: Any) -> None:
        with pytest.raises(ValueError):
            cr_calorimetric_fraction(bad, 10.0)
        with pytest.raises(ValueError):
            cr_calorimetric_fraction(10.0, bad)


class TestDataclassesAndSummary:
    """Tests for CosmicRayTransportParams, CosmicRayTransportSummary, and cr_transport_summary."""

    def test_params_frozen_and_validated(self) -> None:
        params = CosmicRayTransportParams()
        assert params.d0_cm2_s == DEFAULT_D0_CM2_S
        assert params.gamma_cr == DEFAULT_GAMMA_CR

        with pytest.raises(dataclasses.FrozenInstanceError):
            params.delta = 0.5  # type: ignore[misc]

        with pytest.raises(ValueError):
            CosmicRayTransportParams(gamma_cr=1.0)
        with pytest.raises(ValueError):
            CosmicRayTransportParams(delta=-0.1)

    def test_summary_matches_individual_functions(self) -> None:
        summary = cr_transport_summary(
            energy_gev=10.0,
            length_kpc=5.0,
            energy_density_erg_cm3=1.5e-12,
            n_h_cm3=0.1,
            n_e_cm3=0.12,
            v_alfven_kms=75.0,
            grad_p_cr_cgs_per_kpc=2.0e-13,
        )
        assert isinstance(summary, CosmicRayTransportSummary)

        d_exp = cr_diffusion_coeff_cm2_s(10.0)
        t_diff_exp = cr_diffusion_time_myr(5.0, d_exp)
        t_loss_exp = cr_total_loss_time_myr(0.1, 0.12)

        assert summary.diffusion_coeff_cm2_s == pytest.approx(d_exp, rel=1e-13)
        assert summary.diffusion_time_myr == pytest.approx(t_diff_exp, rel=1e-13)
        assert summary.pressure_cgs == pytest.approx(cr_pressure_cgs(1.5e-12), rel=1e-13)
        assert summary.hadronic_loss_time_myr == pytest.approx(cr_hadronic_loss_time_myr(0.1), rel=1e-13)
        assert summary.coulomb_loss_time_myr == pytest.approx(cr_coulomb_loss_time_myr(0.12), rel=1e-13)
        assert summary.total_loss_time_myr == pytest.approx(t_loss_exp, rel=1e-13)
        assert summary.calorimetric_fraction == pytest.approx(
            cr_calorimetric_fraction(t_diff_exp, t_loss_exp), rel=1e-13
        )
        assert summary.alfven_heating_rate_cgs == pytest.approx(cr_alfven_heating_rate_cgs(75.0, 2.0e-13), rel=1e-13)

        with pytest.raises(dataclasses.FrozenInstanceError):
            summary.pressure_cgs = 0.0  # type: ignore[misc]

    def test_summary_rejects_invalid_params_type(self) -> None:
        with pytest.raises(ValueError, match="CosmicRayTransportParams"):
            cr_transport_summary(
                energy_gev=1.0,
                length_kpc=1.0,
                energy_density_erg_cm3=1.0e-12,
                n_h_cm3=1.0,
                n_e_cm3=1.0,
                v_alfven_kms=50.0,
                grad_p_cr_cgs_per_kpc=1.0e-13,
                params="invalid",  # type: ignore[arg-type]
            )

    def test_dunder_all_exports_exist(self) -> None:
        for name in crt.__all__:
            assert hasattr(crt, name)
