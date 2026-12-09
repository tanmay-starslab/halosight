"""Unit tests for :mod:`cgs_client.galaxy_xray_coronae`."""

from __future__ import annotations

import dataclasses
import math

import pytest

from cgs_client.galaxy_xray_coronae import (
    BETA_MODEL_MIN_BETA,
    DEFAULT_N_H_OVER_NE,
    DEFAULT_N_TOTAL_OVER_NE,
    GYR_TO_S,
    K_B_ERG_PER_K,
    KEV_TO_K,
    KPC_TO_KM,
    BetaModelCoronaProfile,
    CoronaThermodynamicState,
    anderson15_corona_lx_erg_s,
    beta_model_xray_sb,
    corona_cooling_time_gyr,
    corona_freefall_time_gyr,
    corona_gas_entropy_kev_cm2,
    corona_thermal_pressure_kev_cm3,
    evaluate_corona_state,
    voit15_precipitation_ratio,
)


class TestAnderson15CoronaLx:
    """Tests for Anderson et al. (2015) L_X - M_star scaling relation."""

    def test_exact_pivot_value(self) -> None:
        lx = anderson15_corona_lx_erg_s(1.0e11)
        assert math.isclose(lx, 1.0e40, rel_tol=1e-12)

    def test_power_law_scaling(self) -> None:
        lx_1 = anderson15_corona_lx_erg_s(5.0e10)
        lx_2 = anderson15_corona_lx_erg_s(2.0e11)
        # Ratio of masses is 4; with slope=2.0, L_X scales by 4^2 = 16.
        assert math.isclose(lx_2 / lx_1, 16.0, rel_tol=1e-12)

    def test_custom_parameters(self) -> None:
        lx = anderson15_corona_lx_erg_s(
            1.0e12,
            log10_lx_pivot=39.5,
            slope=1.8,
            log10_mstar_pivot=10.5,
        )
        expected = 10.0 ** (39.5 + 1.8 * (12.0 - 10.5))
        assert math.isclose(lx, expected, rel_tol=1e-12)

    def test_zero_slope_is_constant(self) -> None:
        lx_a = anderson15_corona_lx_erg_s(1.0e9, slope=0.0)
        lx_b = anderson15_corona_lx_erg_s(1.0e12, slope=0.0)
        assert math.isclose(lx_a, 1.0e40, rel_tol=1e-12)
        assert math.isclose(lx_b, 1.0e40, rel_tol=1e-12)

    @pytest.mark.parametrize("bad_mstar", [0.0, -1.0e10, math.nan, math.inf, -math.inf, True, False])
    def test_rejects_invalid_mstar(self, bad_mstar: object) -> None:
        with pytest.raises(ValueError):
            anderson15_corona_lx_erg_s(bad_mstar)  # type: ignore[arg-type]

    @pytest.mark.parametrize("bad_val", [math.nan, math.inf, -math.inf, True, False])
    def test_rejects_invalid_keyword_args(self, bad_val: object) -> None:
        with pytest.raises(ValueError):
            anderson15_corona_lx_erg_s(1.0e11, log10_lx_pivot=bad_val)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            anderson15_corona_lx_erg_s(1.0e11, slope=bad_val)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            anderson15_corona_lx_erg_s(1.0e11, log10_mstar_pivot=bad_val)  # type: ignore[arg-type]

    def test_overflow_raises_value_error(self) -> None:
        with pytest.raises(ValueError, match="overflow"):
            anderson15_corona_lx_erg_s(1.0e11, log10_lx_pivot=400.0)


class TestCoronaCoolingTime:
    """Tests for radiative cooling time t_cool."""

    def test_exact_formula(self) -> None:
        temp_k = 2.0e6
        n_e = 1.0e-3
        lam = 1.0e-23
        t_cool = corona_cooling_time_gyr(temp_k, n_e, lam)
        expected = 1.5 * DEFAULT_N_TOTAL_OVER_NE * K_B_ERG_PER_K * temp_k / (DEFAULT_N_H_OVER_NE * n_e * lam) / GYR_TO_S
        assert math.isclose(t_cool, expected, rel_tol=1e-12)
        # Milky Way L* corona at T=2e6 K, n_e=1e-3 cm^-3 cools in ~3 Gyr.
        assert 2.5 < t_cool < 3.5

    def test_scaling_relations(self) -> None:
        base = corona_cooling_time_gyr(2.0e6, 1.0e-3, 1.0e-23)
        # Linear in T
        assert math.isclose(
            corona_cooling_time_gyr(4.0e6, 1.0e-3, 1.0e-23),
            2.0 * base,
            rel_tol=1e-12,
        )
        # Inverse in n_e
        assert math.isclose(
            corona_cooling_time_gyr(2.0e6, 2.0e-3, 1.0e-23),
            0.5 * base,
            rel_tol=1e-12,
        )
        # Inverse in Lambda
        assert math.isclose(
            corona_cooling_time_gyr(2.0e6, 1.0e-3, 2.0e-23),
            0.5 * base,
            rel_tol=1e-12,
        )
        # Proportional to n_total_over_ne / n_h_over_ne
        custom = corona_cooling_time_gyr(
            2.0e6,
            1.0e-3,
            1.0e-23,
            n_total_over_ne=2.0,
            n_h_over_ne=1.0,
        )
        expected_factor = (2.0 / 1.0) / (DEFAULT_N_TOTAL_OVER_NE / DEFAULT_N_H_OVER_NE)
        assert math.isclose(custom, base * expected_factor, rel_tol=1e-12)

    @pytest.mark.parametrize("bad", [0.0, -1.0, math.nan, math.inf, True, False])
    def test_rejects_invalid_inputs(self, bad: object) -> None:
        with pytest.raises(ValueError):
            corona_cooling_time_gyr(bad, 1e-3, 1e-23)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            corona_cooling_time_gyr(2e6, bad, 1e-23)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            corona_cooling_time_gyr(2e6, 1e-3, bad)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            corona_cooling_time_gyr(2e6, 1e-3, 1e-23, n_total_over_ne=bad)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            corona_cooling_time_gyr(2e6, 1e-3, 1e-23, n_h_over_ne=bad)  # type: ignore[arg-type]


class TestCoronaFreefallTime:
    """Tests for isothermal gravitational free-fall time t_ff."""

    def test_exact_formula(self) -> None:
        r_kpc = 50.0
        v_c = 220.0
        t_ff = corona_freefall_time_gyr(r_kpc, v_c)
        expected = math.sqrt(2.0) * (r_kpc * KPC_TO_KM) / v_c / GYR_TO_S
        assert math.isclose(t_ff, expected, rel_tol=1e-12)
        assert 0.30 < t_ff < 0.33

    def test_scaling(self) -> None:
        base = corona_freefall_time_gyr(50.0, 200.0)
        assert math.isclose(corona_freefall_time_gyr(100.0, 200.0), 2.0 * base, rel_tol=1e-12)
        assert math.isclose(corona_freefall_time_gyr(50.0, 400.0), 0.5 * base, rel_tol=1e-12)

    @pytest.mark.parametrize("bad", [0.0, -5.0, math.nan, math.inf, True, False])
    def test_rejects_invalid_inputs(self, bad: object) -> None:
        with pytest.raises(ValueError):
            corona_freefall_time_gyr(bad, 220.0)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            corona_freefall_time_gyr(50.0, bad)  # type: ignore[arg-type]


class TestVoit15PrecipitationRatio:
    """Tests for Voit et al. (2015) t_cool / t_ff ratio and classification."""

    def test_precipitating_regime_and_boundary(self) -> None:
        ratio_low, regime_low = voit15_precipitation_ratio(1.5, 0.3)
        assert math.isclose(ratio_low, 5.0, rel_tol=1e-12)
        assert regime_low == "precipitating_multiphase"

        ratio_edge, regime_edge = voit15_precipitation_ratio(10.0, 1.0)
        assert math.isclose(ratio_edge, 10.0, rel_tol=1e-12)
        assert regime_edge == "precipitating_multiphase"

    def test_marginally_unstable_regime_and_boundaries(self) -> None:
        ratio_lo, regime_lo = voit15_precipitation_ratio(10.001, 1.0)
        assert math.isclose(ratio_lo, 10.001, rel_tol=1e-12)
        assert regime_lo == "marginally_unstable"

        ratio_hi, regime_hi = voit15_precipitation_ratio(20.0, 1.0)
        assert math.isclose(ratio_hi, 20.0, rel_tol=1e-12)
        assert regime_hi == "marginally_unstable"

    def test_thermally_stable_regime(self) -> None:
        ratio, regime = voit15_precipitation_ratio(20.001, 1.0)
        assert math.isclose(ratio, 20.001, rel_tol=1e-12)
        assert regime == "thermally_stable"

    @pytest.mark.parametrize("bad", [0.0, -1.0, math.nan, math.inf, True, False])
    def test_rejects_invalid_inputs(self, bad: object) -> None:
        with pytest.raises(ValueError):
            voit15_precipitation_ratio(bad, 1.0)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            voit15_precipitation_ratio(1.0, bad)  # type: ignore[arg-type]


class TestBetaModelXraySB:
    """Tests for Cavaliere & Fusco-Femiano (1976) beta-model surface brightness."""

    def test_exact_central_value(self) -> None:
        s0 = 3.7e-12
        assert beta_model_xray_sb(0.0, s0, 10.0, beta=0.5) == s0

    def test_core_radius_closed_form(self) -> None:
        s0 = 1.0e-11
        beta = 0.6
        sb_rc = beta_model_xray_sb(15.0, s0, 15.0, beta=beta)
        expected = s0 * (2.0 ** (0.5 - 3.0 * beta))
        assert math.isclose(sb_rc, expected, rel_tol=1e-12)

    def test_strictly_decreasing_for_beta_gt_one_sixth(self) -> None:
        radii = [0.0, 1.0, 5.0, 10.0, 25.0, 100.0]
        for beta in (0.2, 0.5, 0.75):
            values = [beta_model_xray_sb(b, 1.0, 10.0, beta=beta) for b in radii]
            assert all(values[i] > values[i + 1] for i in range(len(values) - 1))

    def test_asymptotic_power_law_slope(self) -> None:
        beta = 0.5
        sb_1 = beta_model_xray_sb(1000.0, 1.0, 1.0, beta=beta)
        sb_2 = beta_model_xray_sb(2000.0, 1.0, 1.0, beta=beta)
        # For b >> r_c, S_X(b) ~ b^(1 - 6*beta) = b^-2 -> factor 0.25 for 2x radius.
        assert math.isclose(sb_2 / sb_1, 2.0 ** (1.0 - 6.0 * beta), rel_tol=1e-5)

    @pytest.mark.parametrize("bad_b", [-0.1, math.nan, math.inf, True, False])
    def test_rejects_invalid_impact_param(self, bad_b: object) -> None:
        with pytest.raises(ValueError):
            beta_model_xray_sb(bad_b, 1.0, 10.0)  # type: ignore[arg-type]

    @pytest.mark.parametrize("bad_beta", [BETA_MODEL_MIN_BETA, 0.1, 0.0, -0.5, math.nan, math.inf, True])
    def test_rejects_invalid_beta(self, bad_beta: object) -> None:
        with pytest.raises(ValueError):
            beta_model_xray_sb(5.0, 1.0, 10.0, beta=bad_beta)  # type: ignore[arg-type]

    @pytest.mark.parametrize("bad_pos", [0.0, -1.0, math.nan, math.inf, True, False])
    def test_rejects_invalid_s0_and_rcore(self, bad_pos: object) -> None:
        with pytest.raises(ValueError):
            beta_model_xray_sb(5.0, bad_pos, 10.0)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            beta_model_xray_sb(5.0, 1.0, bad_pos)  # type: ignore[arg-type]


class TestEntropyAndPressure:
    """Tests for astrophysical entropy K and thermal pressure P."""

    def test_entropy_and_pressure_identities(self) -> None:
        temp_kev = 0.2
        n_e = 1.0e-3
        k_val = corona_gas_entropy_kev_cm2(temp_kev, n_e)
        p_val = corona_thermal_pressure_kev_cm3(temp_kev, n_e)

        assert math.isclose(k_val, 0.2 * (1.0e-3 ** (-2.0 / 3.0)), rel_tol=1e-12)
        assert math.isclose(p_val, DEFAULT_N_TOTAL_OVER_NE * n_e * temp_kev, rel_tol=1e-12)
        # Exact thermodynamic identity: P_e = P / (n_tot/n_e) = K * n_e^(5/3)
        p_e = p_val / DEFAULT_N_TOTAL_OVER_NE
        assert math.isclose(p_e, k_val * (n_e ** (5.0 / 3.0)), rel_tol=1e-12)

    def test_custom_particle_ratio_pressure(self) -> None:
        p_val = corona_thermal_pressure_kev_cm3(0.5, 2.0e-3, n_total_over_ne=2.0)
        assert math.isclose(p_val, 2.0e-3, rel_tol=1e-12)

    @pytest.mark.parametrize("bad", [0.0, -0.5, math.nan, math.inf, True, False])
    def test_rejects_invalid_inputs(self, bad: object) -> None:
        with pytest.raises(ValueError):
            corona_gas_entropy_kev_cm2(bad, 1e-3)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            corona_gas_entropy_kev_cm2(0.2, bad)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            corona_thermal_pressure_kev_cm3(bad, 1e-3)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            corona_thermal_pressure_kev_cm3(0.2, bad)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            corona_thermal_pressure_kev_cm3(0.2, 1e-3, n_total_over_ne=bad)  # type: ignore[arg-type]


class TestFrozenDataclasses:
    """Tests for BetaModelCoronaProfile, CoronaThermodynamicState, and evaluate_corona_state."""

    def test_beta_profile_is_frozen_and_accurate(self) -> None:
        profile = BetaModelCoronaProfile(s0=2.5e-12, r_core_kpc=12.0, beta=0.55)
        assert profile.surface_brightness(0.0) == profile.s0
        assert math.isclose(
            profile.surface_brightness(24.0),
            beta_model_xray_sb(24.0, 2.5e-12, 12.0, beta=0.55),
            rel_tol=1e-12,
        )
        b_half = profile.half_brightness_radius_kpc()
        assert math.isclose(profile.surface_brightness(b_half), 0.5 * profile.s0, rel_tol=1e-12)

        with pytest.raises(dataclasses.FrozenInstanceError):
            profile.beta = 0.7  # type: ignore[misc]

    def test_beta_profile_validation(self) -> None:
        with pytest.raises(ValueError):
            BetaModelCoronaProfile(s0=1.0, r_core_kpc=10.0, beta=BETA_MODEL_MIN_BETA)
        with pytest.raises(ValueError):
            BetaModelCoronaProfile(s0=-1.0, r_core_kpc=10.0)
        with pytest.raises(ValueError):
            BetaModelCoronaProfile(s0=1.0, r_core_kpc=0.0)

    def test_evaluate_corona_state_consistency_and_immutability(self) -> None:
        state = evaluate_corona_state(
            radius_kpc=30.0,
            temp_k=2.0e6,
            n_e_cm3=1.0e-3,
            cooling_lambda_cgs=1.0e-23,
            v_circ_kms=220.0,
        )
        assert isinstance(state, CoronaThermodynamicState)
        assert math.isclose(state.temp_kev, 2.0e6 / KEV_TO_K, rel_tol=1e-12)
        assert math.isclose(
            state.t_cool_over_t_ff,
            state.t_cool_gyr / state.t_ff_gyr,
            rel_tol=1e-12,
        )
        assert state.precipitation_regime == "marginally_unstable"

        with pytest.raises(dataclasses.FrozenInstanceError):
            state.temp_k = 3.0e6  # type: ignore[misc]

    def test_corona_state_rejects_invalid_regime(self) -> None:
        with pytest.raises(ValueError, match="precipitation_regime"):
            CoronaThermodynamicState(
                radius_kpc=30.0,
                temp_k=2.0e6,
                temp_kev=0.17,
                n_e_cm3=1.0e-3,
                entropy_kev_cm2=17.0,
                pressure_kev_cm3=3.26e-4,
                t_cool_gyr=3.0,
                t_ff_gyr=0.2,
                t_cool_over_t_ff=15.0,
                precipitation_regime="unknown_regime",
            )
