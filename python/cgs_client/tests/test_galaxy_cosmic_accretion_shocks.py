"""Unit tests for cgs_client.galaxy_cosmic_accretion_shocks."""

from __future__ import annotations

import dataclasses
import math
from typing import Any

import pytest

from cgs_client import galaxy_cosmic_accretion_shocks as gas
from cgs_client.galaxy_cosmic_accretion_shocks import (
    BIRNBOIM_DEKEL03_STABILITY_THRESHOLD,
    DEFAULT_GAMMA_AD,
    DEFAULT_MU,
    JULIAN_YEAR_S,
    K_B_ERG_PER_K,
    KEV_TO_ERG,
    KEV_TO_K,
    KM_TO_CM,
    PROTON_MASS_G,
    SHOCK_STABILITY_REGIMES,
    SOLAR_MASS_G,
    AccretionShockState,
    accretion_shock_luminosity_erg_s,
    accretion_shock_postshock_temp_k,
    accretion_shock_ram_pressure_cgs,
    birnboim_dekel03_stability_ratio,
    evaluate_accretion_shock_state,
    postshock_entropy_kev_cm2,
    strong_shock_compression_ratio,
    virial_infall_velocity_kms,
    virial_temperature_k,
)


class TestConstantsAndExports:
    """Verify module exports and physical constant self-consistency."""

    def test_all_exports_exist(self) -> None:
        for name in gas.__all__:
            assert hasattr(gas, name), f"Missing exported symbol {name!r}"

    def test_kev_to_k_consistency(self) -> None:
        assert math.isclose(KEV_TO_K, KEV_TO_ERG / K_B_ERG_PER_K, rel_tol=1e-15)
        assert math.isclose(KEV_TO_K, 1.160451812e7, rel_tol=1e-7)

    def test_default_constants(self) -> None:
        assert math.isclose(DEFAULT_GAMMA_AD, 5.0 / 3.0, rel_tol=1e-15)
        assert DEFAULT_MU == 0.59
        assert BIRNBOIM_DEKEL03_STABILITY_THRESHOLD == 1.0
        assert SHOCK_STABILITY_REGIMES == (
            "stable_hot_virial_shock",
            "unstable_cold_inflow",
        )


class TestVirialInfallAndTemperature:
    """Tests for virial infall velocity, virial temperature, and post-shock temperature."""

    @pytest.mark.parametrize("v_vir", [50.0, 150.0, 200.0, 1000.0])
    def test_virial_infall_velocity_exact(self, v_vir: float) -> None:
        v_ff = virial_infall_velocity_kms(v_vir)
        assert math.isclose(v_ff, math.sqrt(2.0) * v_vir, rel_tol=1e-15)

    def test_strong_shock_compression_ratio(self) -> None:
        assert math.isclose(strong_shock_compression_ratio(5.0 / 3.0), 4.0, rel_tol=1e-15)
        assert math.isclose(strong_shock_compression_ratio(7.0 / 5.0), 6.0, rel_tol=1e-15)
        assert math.isclose(strong_shock_compression_ratio(4.0 / 3.0), 7.0, rel_tol=1e-15)

    def test_postshock_temp_monatomic_prefactor_3_over_16(self) -> None:
        v_in = 300.0
        v_cm = v_in * KM_TO_CM
        expected = (3.0 / 16.0) * (DEFAULT_MU * PROTON_MASS_G / K_B_ERG_PER_K) * (v_cm**2)
        actual = accretion_shock_postshock_temp_k(v_in)
        assert math.isclose(actual, expected, rel_tol=1e-14)

    @pytest.mark.parametrize("v_vir", [75.0, 160.0, 220.0, 1200.0])
    @pytest.mark.parametrize("mu", [0.59, 0.61, 1.22])
    def test_postshock_temp_is_exact_three_quarters_t_vir(self, v_vir: float, mu: float) -> None:
        v_ff = virial_infall_velocity_kms(v_vir)
        t_vir = virial_temperature_k(v_vir, mu=mu)
        t_sh = accretion_shock_postshock_temp_k(v_ff, mu=mu, gamma_ad=5.0 / 3.0)

        v_cm = v_vir * KM_TO_CM
        expected_3_over_8 = (3.0 / 8.0) * (mu * PROTON_MASS_G / K_B_ERG_PER_K) * (v_cm**2)
        assert math.isclose(t_sh, expected_3_over_8, rel_tol=1e-13)
        assert math.isclose(t_sh / t_vir, 0.75, rel_tol=1e-13)

    def test_postshock_temp_general_gamma(self) -> None:
        # For gamma = 7/5: 2*(2/5)/(12/5)^2 = (4/5)/(144/25) = 5/36.
        v_in = 250.0
        v_cm = v_in * KM_TO_CM
        expected = (5.0 / 36.0) * (DEFAULT_MU * PROTON_MASS_G / K_B_ERG_PER_K) * (v_cm**2)
        actual = accretion_shock_postshock_temp_k(v_in, gamma_ad=1.4)
        assert math.isclose(actual, expected, rel_tol=1e-14)

    def test_postshock_temp_mw_physical_scale(self) -> None:
        # Milky Way-like halo: V_vir ~ 160 km/s => T_vir ~ 9e5 K, T_sh ~ 7e5 K.
        v_ff = virial_infall_velocity_kms(160.0)
        t_sh = accretion_shock_postshock_temp_k(v_ff)
        assert 5.0e5 < t_sh < 1.0e6


class TestBirnboimDekel03Stability:
    """Tests for Birnboim & Dekel (2003) virial shock stability criterion."""

    def test_stable_hot_virial_shock(self) -> None:
        ratio, regime = birnboim_dekel03_stability_ratio(5.0, 2.0)
        assert math.isclose(ratio, 2.5, rel_tol=1e-15)
        assert regime == "stable_hot_virial_shock"

    def test_unstable_cold_inflow(self) -> None:
        ratio, regime = birnboim_dekel03_stability_ratio(0.4, 2.0)
        assert math.isclose(ratio, 0.2, rel_tol=1e-15)
        assert regime == "unstable_cold_inflow"

    def test_exact_boundary_is_unstable_cold_inflow(self) -> None:
        ratio, regime = birnboim_dekel03_stability_ratio(1.5, 1.5)
        assert ratio == 1.0
        assert regime == "unstable_cold_inflow"

    def test_just_above_boundary_is_stable(self) -> None:
        ratio, regime = birnboim_dekel03_stability_ratio(1.0 + 1e-9, 1.0)
        assert ratio > 1.0
        assert regime == "stable_hot_virial_shock"


class TestAccretionLuminosityAndRamPressure:
    """Tests for gravitational accretion luminosity and post-shock ram pressure."""

    def test_milky_way_accretion_luminosity(self) -> None:
        # MW-mass halo accreting 5 M_sun/yr at 200 km/s and at sqrt(2)*200 km/s.
        l_200 = accretion_shock_luminosity_erg_s(5.0, 200.0)
        expected_200 = 0.5 * (5.0 * SOLAR_MASS_G / JULIAN_YEAR_S) * ((200.0 * KM_TO_CM) ** 2)
        assert math.isclose(l_200, expected_200, rel_tol=1e-14)
        assert 5.0e40 < l_200 < 1.0e41

        l_ff = accretion_shock_luminosity_erg_s(5.0, virial_infall_velocity_kms(200.0))
        assert math.isclose(l_ff, 2.0 * l_200, rel_tol=1e-14)
        assert 1.0e41 < l_ff < 2.0e41

    def test_luminosity_scaling(self) -> None:
        l_base = accretion_shock_luminosity_erg_s(2.0, 150.0)
        l_double_mdot = accretion_shock_luminosity_erg_s(4.0, 150.0)
        l_double_v = accretion_shock_luminosity_erg_s(2.0, 300.0)
        assert math.isclose(l_double_mdot / l_base, 2.0, rel_tol=1e-14)
        assert math.isclose(l_double_v / l_base, 4.0, rel_tol=1e-14)

    def test_ram_pressure_exact_three_quarters_monatomic(self) -> None:
        rho = 1.0e-28
        v_in = 250.0
        v_cm = v_in * KM_TO_CM
        p_sh = accretion_shock_ram_pressure_cgs(rho, v_in)
        expected = 0.75 * rho * (v_cm**2)
        assert math.isclose(p_sh, expected, rel_tol=1e-14)

    def test_ram_pressure_general_gamma(self) -> None:
        rho = 5.0e-27
        v_in = 1000.0
        gamma = 4.0 / 3.0
        expected = (2.0 / (gamma + 1.0)) * rho * ((v_in * KM_TO_CM) ** 2)
        actual = accretion_shock_ram_pressure_cgs(rho, v_in, gamma_ad=gamma)
        assert math.isclose(actual, expected, rel_tol=1e-14)


class TestPostshockEntropy:
    """Tests for Voit et al. (2005) strong-shock entropy generation."""

    def test_postshock_entropy_exact_formula(self) -> None:
        v_in = 300.0
        n_e_pre = 1.0e-5
        t_sh_k = accretion_shock_postshock_temp_k(v_in)
        t_sh_kev = t_sh_k / KEV_TO_K
        expected = t_sh_kev * ((4.0 * n_e_pre) ** (-2.0 / 3.0))
        actual = postshock_entropy_kev_cm2(v_in, n_e_pre)
        assert math.isclose(actual, expected, rel_tol=1e-14)

    def test_postshock_entropy_scaling(self) -> None:
        k_base = postshock_entropy_kev_cm2(200.0, 1.0e-5)
        k_double_v = postshock_entropy_kev_cm2(400.0, 1.0e-5)
        k_octuple_ne = postshock_entropy_kev_cm2(200.0, 8.0e-5)
        assert math.isclose(k_double_v / k_base, 4.0, rel_tol=1e-14)
        # (8)^(-2/3) = 1/4
        assert math.isclose(k_octuple_ne / k_base, 0.25, rel_tol=1e-14)

    def test_postshock_entropy_non_monatomic(self) -> None:
        gamma = 1.4
        r_sh = (gamma + 1.0) / (gamma - 1.0)
        assert math.isclose(r_sh, 6.0, rel_tol=1e-14)
        t_sh_kev = accretion_shock_postshock_temp_k(500.0, gamma_ad=gamma) / KEV_TO_K
        n_e_pre = 2.0e-5
        expected = t_sh_kev * ((r_sh * n_e_pre) ** (-2.0 / 3.0))
        actual = postshock_entropy_kev_cm2(500.0, n_e_pre, gamma_ad=gamma)
        assert math.isclose(actual, expected, rel_tol=1e-14)


class TestAccretionShockState:
    """Tests for AccretionShockState dataclass and evaluate_accretion_shock_state."""

    def test_evaluate_state_consistency(self) -> None:
        state = evaluate_accretion_shock_state(
            v_vir_kms=200.0,
            mdot_bar_msun_yr=5.0,
            rho_infall_g_cm3=2.0e-28,
            n_e_preshock_cm3=1.0e-4,
            t_cool_gyr=4.0,
            t_comp_gyr=1.5,
        )
        assert isinstance(state, AccretionShockState)
        assert math.isclose(state.v_infall_kms, math.sqrt(2.0) * 200.0, rel_tol=1e-14)
        assert math.isclose(state.postshock_temp_k / state.virial_temp_k, 0.75, rel_tol=1e-13)
        assert math.isclose(state.postshock_temp_kev, state.postshock_temp_k / KEV_TO_K, rel_tol=1e-14)
        assert math.isclose(state.compression_ratio, 4.0, rel_tol=1e-15)
        assert math.isclose(state.stability_ratio, 4.0 / 1.5, rel_tol=1e-14)
        assert state.stability_regime == "stable_hot_virial_shock"

    def test_state_is_frozen(self) -> None:
        state = evaluate_accretion_shock_state(
            v_vir_kms=150.0,
            mdot_bar_msun_yr=3.0,
            rho_infall_g_cm3=1.0e-28,
            n_e_preshock_cm3=5.0e-5,
            t_cool_gyr=0.5,
            t_comp_gyr=1.0,
        )
        assert state.stability_regime == "unstable_cold_inflow"
        with pytest.raises(dataclasses.FrozenInstanceError):
            state.v_vir_kms = 999.0  # type: ignore[misc]

    def test_state_rejects_invalid_fields(self) -> None:
        with pytest.raises(ValueError, match="stability_regime"):
            AccretionShockState(
                v_vir_kms=150.0,
                v_infall_kms=212.1,
                virial_temp_k=8e5,
                postshock_temp_k=6e5,
                postshock_temp_kev=0.05,
                compression_ratio=4.0,
                ram_pressure_cgs=1e-13,
                postshock_entropy_kev_cm2=50.0,
                accretion_luminosity_erg_s=1e41,
                t_cool_gyr=2.0,
                t_comp_gyr=1.0,
                stability_ratio=2.0,
                stability_regime="invalid_mode",
            )

        with pytest.raises(ValueError, match="compression_ratio"):
            AccretionShockState(
                v_vir_kms=150.0,
                v_infall_kms=212.1,
                virial_temp_k=8e5,
                postshock_temp_k=6e5,
                postshock_temp_kev=0.05,
                compression_ratio=1.0,
                ram_pressure_cgs=1e-13,
                postshock_entropy_kev_cm2=50.0,
                accretion_luminosity_erg_s=1e41,
                t_cool_gyr=2.0,
                t_comp_gyr=1.0,
                stability_ratio=2.0,
                stability_regime="stable_hot_virial_shock",
            )


class TestInputValidation:
    """Verify strict validation against booleans, non-finite, non-positive, and bad gamma."""

    @pytest.mark.parametrize(
        "bad_val",
        [True, False, 0, 0.0, -1.0, -100.0, math.nan, math.inf, -math.inf, "200", None],
    )
    def test_positive_float_validation(self, bad_val: Any) -> None:
        with pytest.raises(ValueError):
            virial_infall_velocity_kms(bad_val)
        with pytest.raises(ValueError):
            virial_temperature_k(bad_val)
        with pytest.raises(ValueError):
            virial_temperature_k(200.0, mu=bad_val)
        with pytest.raises(ValueError):
            accretion_shock_postshock_temp_k(bad_val)
        with pytest.raises(ValueError):
            accretion_shock_postshock_temp_k(200.0, mu=bad_val)
        with pytest.raises(ValueError):
            birnboim_dekel03_stability_ratio(bad_val, 1.0)
        with pytest.raises(ValueError):
            birnboim_dekel03_stability_ratio(1.0, bad_val)
        with pytest.raises(ValueError):
            accretion_shock_luminosity_erg_s(bad_val, 200.0)
        with pytest.raises(ValueError):
            accretion_shock_luminosity_erg_s(5.0, bad_val)
        with pytest.raises(ValueError):
            accretion_shock_ram_pressure_cgs(bad_val, 200.0)
        with pytest.raises(ValueError):
            accretion_shock_ram_pressure_cgs(1e-28, bad_val)
        with pytest.raises(ValueError):
            postshock_entropy_kev_cm2(bad_val, 1e-4)
        with pytest.raises(ValueError):
            postshock_entropy_kev_cm2(200.0, bad_val)
        with pytest.raises(ValueError):
            postshock_entropy_kev_cm2(200.0, 1e-4, mu=bad_val)

    @pytest.mark.parametrize(
        "bad_gamma",
        [True, False, 1.0, 0.99, 0.0, -1.0, math.nan, math.inf, -math.inf, "5/3", None],
    )
    def test_gamma_ad_validation(self, bad_gamma: Any) -> None:
        with pytest.raises(ValueError):
            strong_shock_compression_ratio(bad_gamma)
        with pytest.raises(ValueError):
            accretion_shock_postshock_temp_k(200.0, gamma_ad=bad_gamma)
        with pytest.raises(ValueError):
            accretion_shock_ram_pressure_cgs(1e-28, 200.0, gamma_ad=bad_gamma)
        with pytest.raises(ValueError):
            postshock_entropy_kev_cm2(200.0, 1e-4, gamma_ad=bad_gamma)

    def test_overflow_raises_value_error(self) -> None:
        with pytest.raises(ValueError, match="non-finite"):
            virial_infall_velocity_kms(1.5e308)
        with pytest.raises(ValueError, match="non-finite"):
            accretion_shock_postshock_temp_k(1e200)
        with pytest.raises(ValueError, match="non-finite"):
            accretion_shock_luminosity_erg_s(1e200, 1e200)
        with pytest.raises(ValueError, match="non-finite"):
            accretion_shock_ram_pressure_cgs(1e200, 1e200)
        with pytest.raises(ValueError, match="non-finite"):
            birnboim_dekel03_stability_ratio(1e308, 1e-308)
