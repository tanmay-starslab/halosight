"""Unit tests for cgs_client.galaxy_cosmic_turbulent_mixing."""

from __future__ import annotations

import dataclasses
import math
from typing import Any

import pytest

import cgs_client.galaxy_cosmic_turbulent_mixing as trml
from cgs_client.galaxy_cosmic_turbulent_mixing import (
    DEFAULT_GAMMA_AD,
    DEFAULT_INFLOW_NORM_C,
    JULIAN_YEAR_S,
    K_B_CGS,
    KM_CM,
    KPC_CM,
    MSUN_G,
    MixingLayerState,
    TRMLMassTransferSummary,
    begelman_fabian90_mixing_temp_k,
    classify_trml_regime,
    damkohler_number_xi,
    evaluate_mixing_layer_state,
    evaluate_trml_mass_transfer,
    fielding20_inflow_velocity_kms,
    mixing_layer_density_cm3,
    trml_mass_condensation_rate_msun_yr,
    trml_radiative_surface_brightness_cgs,
)


class TestBegelmanFabianMixingTemperature:
    """Tests for Begelman & Fabian (1990) geometric-mean mixing temperature."""

    def test_canonical_cgm_ovi_peak(self) -> None:
        # T_hot = 10^6 K, T_cool = 10^4 K -> T_mix = 10^5 K (O VI & cooling peak)
        t_mix = begelman_fabian90_mixing_temp_k(1.0e6, 1.0e4)
        assert math.isclose(t_mix, 1.0e5, rel_tol=1e-12, abs_tol=0.0)

    def test_cluster_icm_mixing_temperature(self) -> None:
        t_mix = begelman_fabian90_mixing_temp_k(1.0e8, 1.0e4)
        assert math.isclose(t_mix, 1.0e6, rel_tol=1e-12, abs_tol=0.0)

    def test_geometric_mean_bounds_and_monotonicity(self) -> None:
        t_cool = 1.0e4
        t1 = begelman_fabian90_mixing_temp_k(5.0e5, t_cool)
        t2 = begelman_fabian90_mixing_temp_k(2.0e6, t_cool)
        assert t_cool < t1 < 5.0e5
        assert t_cool < t2 < 2.0e6
        assert t2 > t1

    def test_rejects_hot_not_greater_than_cool(self) -> None:
        with pytest.raises(ValueError, match="strictly greater"):
            begelman_fabian90_mixing_temp_k(1.0e4, 1.0e4)
        with pytest.raises(ValueError, match="strictly greater"):
            begelman_fabian90_mixing_temp_k(1.0e4, 1.0e6)

    @pytest.mark.parametrize("bad", [0.0, -1.0e4, math.nan, math.inf, -math.inf, True, False, "1e6"])
    def test_rejects_invalid_temperatures(self, bad: Any) -> None:
        with pytest.raises(ValueError):
            begelman_fabian90_mixing_temp_k(bad, 1.0e4)
        with pytest.raises(ValueError):
            begelman_fabian90_mixing_temp_k(1.0e6, bad)


class TestMixingLayerDensityAndIsobaricEquilibrium:
    """Tests for geometric-mean density and exact isobaric pressure balance."""

    def test_canonical_cgm_density(self) -> None:
        n_mix = mixing_layer_density_cm3(1.0e-4, 1.0e-2)
        assert math.isclose(n_mix, 1.0e-3, rel_tol=1e-12, abs_tol=0.0)

    @pytest.mark.parametrize("chi", [10.0, 100.0, 1000.0])
    def test_exact_isobaric_pressure_equilibrium(self, chi: float) -> None:
        t_cool = 1.0e4
        t_hot = chi * t_cool
        n_hot = 1.0e-4
        n_cool = chi * n_hot

        t_mix = begelman_fabian90_mixing_temp_k(t_hot, t_cool)
        n_mix = mixing_layer_density_cm3(n_hot, n_cool)

        nt_hot = n_hot * t_hot
        nt_cool = n_cool * t_cool
        nt_mix = n_mix * t_mix

        assert math.isclose(nt_mix, nt_hot, rel_tol=1e-12, abs_tol=0.0)
        assert math.isclose(nt_mix, nt_cool, rel_tol=1e-12, abs_tol=0.0)

    @pytest.mark.parametrize("bad", [0.0, -1.0e-4, math.nan, math.inf, True, False, None])
    def test_rejects_invalid_densities(self, bad: Any) -> None:
        with pytest.raises(ValueError):
            mixing_layer_density_cm3(bad, 1.0e-2)
        with pytest.raises(ValueError):
            mixing_layer_density_cm3(1.0e-4, bad)


class TestDamkohlerNumberAndRegime:
    """Tests for Damköhler number xi and TRML regime classification."""

    def test_damkohler_ratio(self) -> None:
        assert math.isclose(damkohler_number_xi(10.0, 2.5), 4.0, rel_tol=1e-12)
        assert math.isclose(damkohler_number_xi(1.0, 5.0), 0.2, rel_tol=1e-12)
        assert math.isclose(damkohler_number_xi(3.0, 3.0), 1.0, rel_tol=1e-12)

    def test_regime_classification_boundary(self) -> None:
        assert classify_trml_regime(1.0) == "fast_cooling_fractal"
        assert classify_trml_regime(10.0) == "fast_cooling_fractal"
        assert classify_trml_regime(1.0 + 1e-12) == "fast_cooling_fractal"
        assert classify_trml_regime(1.0 - 1e-12) == "slow_cooling_laminar"
        assert classify_trml_regime(0.1) == "slow_cooling_laminar"

    @pytest.mark.parametrize("bad", [0.0, -2.0, math.nan, math.inf, True, False, "1.0"])
    def test_rejects_invalid_times_and_xi(self, bad: Any) -> None:
        with pytest.raises(ValueError):
            damkohler_number_xi(bad, 1.0)
        with pytest.raises(ValueError):
            damkohler_number_xi(1.0, bad)
        with pytest.raises(ValueError):
            classify_trml_regime(bad)


class TestFielding20InflowVelocity:
    """Tests for Fielding+20 / Tan+21 inflow velocity scaling."""

    def test_fast_cooling_fractal_quarter_power(self) -> None:
        # xi = 16 -> xi^(1/4) = 2; default C = 0.25 -> v_in = 0.25 * 40 * 2 = 20 km/s
        v_in = fielding20_inflow_velocity_kms(40.0, 16.0)
        assert math.isclose(v_in, 20.0, rel_tol=1e-12)

    def test_slow_cooling_laminar_half_power(self) -> None:
        # xi = 0.25 -> xi^(1/2) = 0.5; default C = 0.25 -> v_in = 0.25 * 40 * 0.5 = 5 km/s
        v_in = fielding20_inflow_velocity_kms(40.0, 0.25)
        assert math.isclose(v_in, 5.0, rel_tol=1e-12)

    def test_continuity_at_unity_damkohler(self) -> None:
        v_turb = 30.0
        v_at_one = fielding20_inflow_velocity_kms(v_turb, 1.0)
        v_left = fielding20_inflow_velocity_kms(v_turb, 1.0 - 1.0e-9)
        v_right = fielding20_inflow_velocity_kms(v_turb, 1.0 + 1.0e-9)

        assert math.isclose(v_at_one, DEFAULT_INFLOW_NORM_C * v_turb, rel_tol=1e-12)
        assert math.isclose(v_left, v_at_one, rel_tol=1e-8)
        assert math.isclose(v_right, v_at_one, rel_tol=1e-8)
        assert v_left < v_at_one < v_right

    def test_custom_norm_c_linearity(self) -> None:
        v_default = fielding20_inflow_velocity_kms(50.0, 81.0)
        v_custom = fielding20_inflow_velocity_kms(50.0, 81.0, norm_c=0.5)
        assert math.isclose(v_custom, 2.0 * v_default, rel_tol=1e-12)

    @pytest.mark.parametrize("bad", [0.0, -5.0, math.nan, math.inf, True, False])
    def test_rejects_invalid_inputs(self, bad: Any) -> None:
        with pytest.raises(ValueError):
            fielding20_inflow_velocity_kms(bad, 2.0)
        with pytest.raises(ValueError):
            fielding20_inflow_velocity_kms(20.0, bad)
        with pytest.raises(ValueError):
            fielding20_inflow_velocity_kms(20.0, 2.0, norm_c=bad)


class TestTRMLSurfaceBrightness:
    """Tests for steady-state enthalpy-flux-balanced TRML surface brightness."""

    def test_monatomic_five_halves_scaling(self) -> None:
        # P/k_B = 100 K cm^-3 -> P = 100 * k_B dyn cm^-2, v_in = 10 km/s = 1e6 cm/s
        pressure = 100.0 * K_B_CGS
        v_in_kms = 10.0
        q_trml = trml_radiative_surface_brightness_cgs(pressure, v_in_kms)
        expected = 2.5 * pressure * (v_in_kms * KM_CM)
        assert math.isclose(q_trml, expected, rel_tol=1e-12)

    def test_alternative_adiabatic_indices(self) -> None:
        pressure = 1.0e-14
        v_in_kms = 20.0
        # gamma = 7/5 -> gamma/(gamma-1) = 3.5
        q_diatomic = trml_radiative_surface_brightness_cgs(pressure, v_in_kms, gamma_ad=1.4)
        assert math.isclose(q_diatomic, 3.5 * pressure * v_in_kms * KM_CM, rel_tol=1e-12)
        # gamma = 4/3 -> gamma/(gamma-1) = 4.0
        q_rel = trml_radiative_surface_brightness_cgs(pressure, v_in_kms, gamma_ad=4.0 / 3.0)
        assert math.isclose(q_rel, 4.0 * pressure * v_in_kms * KM_CM, rel_tol=1e-12)

    @pytest.mark.parametrize("bad_gamma", [1.0, 0.9, 0.0, -1.0, math.nan, math.inf, True])
    def test_rejects_invalid_gamma_ad(self, bad_gamma: Any) -> None:
        with pytest.raises(ValueError):
            trml_radiative_surface_brightness_cgs(1.0e-14, 10.0, gamma_ad=bad_gamma)

    @pytest.mark.parametrize("bad", [0.0, -1.0e-14, math.nan, math.inf, True, False])
    def test_rejects_invalid_pressure_and_velocity(self, bad: Any) -> None:
        with pytest.raises(ValueError):
            trml_radiative_surface_brightness_cgs(bad, 10.0)
        with pytest.raises(ValueError):
            trml_radiative_surface_brightness_cgs(1.0e-14, bad)


class TestTRMLMassCondensationRate:
    """Tests for hot-to-cool CGM mass condensation rate."""

    def test_exact_unit_conversion(self) -> None:
        area_kpc2 = 100.0
        rho_hot = 1.0e-28
        v_in_kms = 10.0
        mdot = trml_mass_condensation_rate_msun_yr(area_kpc2, rho_hot, v_in_kms)
        expected = rho_hot * (v_in_kms * KM_CM) * (area_kpc2 * KPC_CM**2) * (JULIAN_YEAR_S / MSUN_G)
        assert math.isclose(mdot, expected, rel_tol=1e-12)
        # Order-of-magnitude CGM sanity check (~0.015 Msun/yr for 100 kpc^2 cloud ensemble)
        assert 1.0e-3 < mdot < 1.0

    def test_trilinear_scaling(self) -> None:
        base = trml_mass_condensation_rate_msun_yr(10.0, 2.0e-28, 15.0)
        scaled = trml_mass_condensation_rate_msun_yr(20.0, 6.0e-28, 30.0)
        assert math.isclose(scaled, 12.0 * base, rel_tol=1e-12)

    @pytest.mark.parametrize("bad", [0.0, -1.0, math.nan, math.inf, True, False])
    def test_rejects_invalid_inputs(self, bad: Any) -> None:
        with pytest.raises(ValueError):
            trml_mass_condensation_rate_msun_yr(bad, 1.0e-28, 10.0)
        with pytest.raises(ValueError):
            trml_mass_condensation_rate_msun_yr(10.0, bad, 10.0)
        with pytest.raises(ValueError):
            trml_mass_condensation_rate_msun_yr(10.0, 1.0e-28, bad)


class TestSummaryDataclasses:
    """Tests for frozen MixingLayerState and TRMLMassTransferSummary evaluators."""

    def test_evaluate_mixing_layer_state_isobaric(self) -> None:
        state = evaluate_mixing_layer_state(1.0e6, 1.0e4, 1.0e-4, 1.0e-2)
        assert isinstance(state, MixingLayerState)
        assert math.isclose(state.t_mix_k, 1.0e5, rel_tol=1e-12)
        assert math.isclose(state.n_mix_cm3, 1.0e-3, rel_tol=1e-12)
        assert math.isclose(state.density_contrast_chi, 100.0, rel_tol=1e-12)
        assert state.is_isobaric is True
        assert math.isclose(state.pressure_mix_cgs, state.pressure_hot_cgs, rel_tol=1e-12)
        assert math.isclose(state.pressure_mix_cgs, state.pressure_cool_cgs, rel_tol=1e-12)

        with pytest.raises(dataclasses.FrozenInstanceError):
            state.t_mix_k = 0.0  # type: ignore[misc]

    def test_evaluate_mixing_layer_state_non_isobaric(self) -> None:
        state = evaluate_mixing_layer_state(1.0e6, 1.0e4, 1.0e-4, 5.0e-3)
        assert state.is_isobaric is False
        assert state.pressure_hot_cgs > state.pressure_cool_cgs
        assert math.isclose(
            state.pressure_mix_cgs,
            math.sqrt(state.pressure_hot_cgs * state.pressure_cool_cgs),
            rel_tol=1e-12,
        )

    def test_evaluate_trml_mass_transfer_fast_and_slow(self) -> None:
        pressure = 100.0 * K_B_CGS
        fast = evaluate_trml_mass_transfer(
            t_eddy_myr=16.0,
            t_cool_mix_myr=1.0,
            v_turb_kms=40.0,
            pressure_cgs=pressure,
            area_kpc2=50.0,
            rho_hot_g_cm3=1.0e-28,
        )
        assert isinstance(fast, TRMLMassTransferSummary)
        assert math.isclose(fast.damkohler_xi, 16.0, rel_tol=1e-12)
        assert fast.regime == "fast_cooling_fractal"
        assert math.isclose(fast.v_inflow_kms, 20.0, rel_tol=1e-12)
        assert math.isclose(
            fast.surface_brightness_cgs,
            trml_radiative_surface_brightness_cgs(pressure, fast.v_inflow_kms),
            rel_tol=1e-12,
        )
        assert math.isclose(
            fast.mass_condensation_rate_msun_yr,
            trml_mass_condensation_rate_msun_yr(50.0, 1.0e-28, fast.v_inflow_kms),
            rel_tol=1e-12,
        )
        assert fast.gamma_ad == DEFAULT_GAMMA_AD

        slow = evaluate_trml_mass_transfer(
            t_eddy_myr=0.25,
            t_cool_mix_myr=1.0,
            v_turb_kms=40.0,
            pressure_cgs=pressure,
            area_kpc2=50.0,
            rho_hot_g_cm3=1.0e-28,
        )
        assert slow.regime == "slow_cooling_laminar"
        assert math.isclose(slow.v_inflow_kms, 5.0, rel_tol=1e-12)
        assert fast.mass_condensation_rate_msun_yr > slow.mass_condensation_rate_msun_yr

        with pytest.raises(dataclasses.FrozenInstanceError):
            fast.damkohler_xi = 1.0  # type: ignore[misc]

    def test_module_all_exports_exist(self) -> None:
        for name in trml.__all__:
            assert hasattr(trml, name), f"Missing exported symbol {name!r}"
