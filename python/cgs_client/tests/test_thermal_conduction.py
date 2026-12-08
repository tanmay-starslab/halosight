"""Tests for pure-Python Spitzer thermal conduction, Field length, and cloud evaporation."""

from __future__ import annotations

from dataclasses import FrozenInstanceError
import math
from typing import Any

import pytest

from cgs_client import thermal_conduction as tc
from cgs_client.thermal_conduction import (
    COULOMB_LOG_TRANSITION_K,
    JULIAN_YEAR_S,
    KB_ERG_K,
    ME_G,
    MP_G,
    MSUN_G,
    PC_CM,
    PHI_SAT_COWIE_MCKEE,
    SPITZER_KAPPA_COEFF_CGS,
    CloudEvaporationSummary,
    ThermalConductionState,
    classical_evaporation_rate_msun_yr,
    cloud_evaporation_time_myr,
    coulomb_logarithm_electron,
    effective_heat_flux_cgs,
    evaluate_cloud_evaporation,
    evaluate_thermal_conduction,
    field_length_pc,
    saturated_heat_flux_cgs,
    spitzer_conductivity_cgs,
)


class TestCoulombLogarithm:
    """Tests for Spitzer (1962) / Cowie & McKee (1977) electron Coulomb logarithm."""

    def test_high_temp_reference_point(self) -> None:
        # At T = 10^6 K, n_e = 1 cm^-3 -> ln(Lambda) = 29.7 exactly.
        assert coulomb_logarithm_electron(1.0e6, 1.0) == pytest.approx(29.7, rel=1e-12)

    def test_low_temp_reference_point(self) -> None:
        # At T = 10^4 K, n_e = 1 cm^-3 -> ln(Lambda) = 23.2 exactly.
        assert coulomb_logarithm_electron(1.0e4, 1.0) == pytest.approx(23.2, rel=1e-12)

    def test_cgm_and_icm_values(self) -> None:
        # Hot ICM: T = 10^7 K, n_e = 10^-3 cm^-3 -> 29.7 + ln(10) - 0.5*ln(1e-3) ~ 35.456
        expected = 29.7 + math.log(10.0) - 0.5 * math.log(1.0e-3)
        assert coulomb_logarithm_electron(1.0e7, 1.0e-3) == pytest.approx(expected, rel=1e-12)

        # Warm CGM: T = 10^5 K, n_e = 10^-2 cm^-3 -> 23.2 + 1.5*ln(10) - 0.5*ln(1e-2)
        expected_warm = 23.2 + 1.5 * math.log(10.0) - 0.5 * math.log(1.0e-2)
        assert coulomb_logarithm_electron(1.0e5, 1.0e-2) == pytest.approx(expected_warm, rel=1e-12)

    def test_near_continuity_at_transition(self) -> None:
        n_e = 1.0e-3
        below = coulomb_logarithm_electron(COULOMB_LOG_TRANSITION_K, n_e)
        above = coulomb_logarithm_electron(COULOMB_LOG_TRANSITION_K * (1.0 + 1.0e-9), n_e)
        # Piecewise Spitzer approximation agrees to ~0.09% at T = 4.2e5 K.
        assert abs(above - below) < 0.03

    def test_strongly_coupled_plasma_rejected(self) -> None:
        # Very low T and very high n_e yields ln(Lambda) <= 1.
        with pytest.raises(ValueError, match="Strongly coupled regime"):
            coulomb_logarithm_electron(100.0, 1.0e20)

    def test_monotonicity(self) -> None:
        assert coulomb_logarithm_electron(1.0e7, 1.0e-3) > coulomb_logarithm_electron(1.0e6, 1.0e-3)
        assert coulomb_logarithm_electron(1.0e6, 1.0e-4) > coulomb_logarithm_electron(1.0e6, 1.0e-2)


class TestSpitzerConductivity:
    """Tests for Spitzer (1962) electron thermal conductivity."""

    def test_canonical_value_at_1e6_k(self) -> None:
        # 1.84e-5 * (1e6)^2.5 / 30 = 6.133333...e8 erg s^-1 cm^-1 K^-1
        expected = SPITZER_KAPPA_COEFF_CGS * (1.0e6**2.5) / 30.0
        assert spitzer_conductivity_cgs(1.0e6) == pytest.approx(expected, rel=1e-12)

    def test_temperature_scaling_t_5_2(self) -> None:
        k1 = spitzer_conductivity_cgs(1.0e6, ln_lambda=30.0)
        k2 = spitzer_conductivity_cgs(4.0e6, ln_lambda=30.0)
        # 4^(5/2) = 32
        assert k2 / k1 == pytest.approx(32.0, rel=1e-12)

    def test_ln_lambda_and_magnetic_suppression_scaling(self) -> None:
        k_base = spitzer_conductivity_cgs(1.0e7, ln_lambda=30.0, f_spitzer=1.0)
        k_half_f = spitzer_conductivity_cgs(1.0e7, ln_lambda=30.0, f_spitzer=0.5)
        k_double_ln = spitzer_conductivity_cgs(1.0e7, ln_lambda=60.0, f_spitzer=1.0)
        assert k_half_f == pytest.approx(0.5 * k_base, rel=1e-12)
        assert k_double_ln == pytest.approx(0.5 * k_base, rel=1e-12)

    def test_f_spitzer_bounds(self) -> None:
        assert spitzer_conductivity_cgs(1.0e6, f_spitzer=1.0) > 0.0
        assert spitzer_conductivity_cgs(1.0e6, f_spitzer=1.0e-6) > 0.0
        for bad in (0.0, -0.1, 1.0001, 2.0):
            with pytest.raises(ValueError, match="f_spitzer"):
                spitzer_conductivity_cgs(1.0e6, f_spitzer=bad)

    def test_overflow_raises(self) -> None:
        with pytest.raises(OverflowError):
            spitzer_conductivity_cgs(1.0e200)


class TestSaturatedAndEffectiveHeatFlux:
    """Tests for Cowie & McKee (1977) saturated and harmonic-mean heat flux."""

    def test_cowie_mckee_eq14_exact_at_phi_1_1(self) -> None:
        t = 1.0e7
        ne = 1.0e-3
        expected = 0.4 * math.sqrt(2.0 * KB_ERG_K * t / (math.pi * ME_G)) * ne * KB_ERG_K * t
        actual = saturated_heat_flux_cgs(t, ne, phi_sat=PHI_SAT_COWIE_MCKEE)
        assert actual == pytest.approx(expected, rel=1e-12)

    def test_consistency_with_5_phi_rho_ciso3(self) -> None:
        # Cosmic fully ionized gas: n_He/n_H = 0.1 -> n_tot/n_e = 2.3/1.2, mu = 1.4/2.3
        t = 1.0e7
        ne = 1.0e-3
        phi_s = 0.3
        mu = 1.4 / 2.3
        n_tot = ne * (2.3 / 1.2)
        rho = n_tot * mu * MP_G
        c_iso = math.sqrt(KB_ERG_K * t / (mu * MP_G))
        q_5phi = 5.0 * phi_s * rho * (c_iso**3)
        q_func = saturated_heat_flux_cgs(t, ne, phi_sat=phi_s)
        # Cowie & McKee (1977) eqs. (14) & (16) match to ~1.3% for cosmic abundances.
        assert q_func == pytest.approx(q_5phi, rel=0.02)

    def test_saturated_flux_scaling_laws(self) -> None:
        q0 = saturated_heat_flux_cgs(1.0e6, 1.0e-3, phi_sat=0.3)
        # T^(3/2): 4^(3/2) = 8
        assert saturated_heat_flux_cgs(4.0e6, 1.0e-3, phi_sat=0.3) / q0 == pytest.approx(8.0, rel=1e-12)
        # Linear in n_e and phi_sat
        assert saturated_heat_flux_cgs(1.0e6, 5.0e-3, phi_sat=0.3) / q0 == pytest.approx(5.0, rel=1e-12)
        assert saturated_heat_flux_cgs(1.0e6, 1.0e-3, phi_sat=0.6) / q0 == pytest.approx(2.0, rel=1e-12)

    def test_effective_flux_classical_limit(self) -> None:
        t = 1.0e6
        ne = 1.0e-2
        grad_t = 1.0e-20  # Extremely shallow gradient -> deep classical regime
        q_class = spitzer_conductivity_cgs(t) * grad_t
        q_eff = effective_heat_flux_cgs(t, grad_t, ne)
        assert q_eff == pytest.approx(q_class, rel=1e-6)
        assert q_eff < q_class

    def test_effective_flux_saturated_limit(self) -> None:
        t = 1.0e7
        ne = 1.0e-4
        grad_t = 1.0e-5  # Very steep gradient -> deep saturated regime
        q_sat = saturated_heat_flux_cgs(t, ne)
        q_eff = effective_heat_flux_cgs(t, grad_t, ne)
        assert q_eff == pytest.approx(q_sat, rel=1e-6)
        assert q_eff < q_sat

    def test_effective_flux_exact_midpoint(self) -> None:
        t = 1.0e6
        ne = 1.0e-3
        kappa = spitzer_conductivity_cgs(t)
        q_sat = saturated_heat_flux_cgs(t, ne)
        grad_t_eq = q_sat / kappa  # q_class == q_sat
        q_eff = effective_heat_flux_cgs(t, grad_t_eq, ne)
        assert q_eff == pytest.approx(0.5 * q_sat, rel=1e-12)

    def test_effective_flux_zero_gradient(self) -> None:
        assert effective_heat_flux_cgs(1.0e6, 0.0, 1.0e-3) == 0.0


class TestFieldLength:
    """Tests for Begelman & McKee (1990) Field length."""

    def test_cgm_reference_value(self) -> None:
        t = 1.0e6
        n_h = 1.0e-3
        cooling_lambda = 1.0e-22
        kappa = spitzer_conductivity_cgs(t, ln_lambda=30.0, f_spitzer=1.0)
        expected_pc = math.sqrt((kappa * t) / (n_h * n_h * cooling_lambda)) / PC_CM
        actual_pc = field_length_pc(t, n_h, cooling_lambda)
        assert actual_pc == pytest.approx(expected_pc, rel=1e-12)
        assert 750.0 < actual_pc < 850.0

    def test_scaling_laws(self) -> None:
        lam0 = field_length_pc(1.0e6, 1.0e-3, 1.0e-22, ln_lambda=30.0, f_spitzer=1.0)
        # lambda_F ~ T^(7/4): 16^(7/4) = 128
        assert field_length_pc(1.6e7, 1.0e-3, 1.0e-22) / lam0 == pytest.approx(128.0, rel=1e-12)
        # lambda_F ~ n_H^(-1)
        assert field_length_pc(1.0e6, 2.0e-3, 1.0e-22) / lam0 == pytest.approx(0.5, rel=1e-12)
        # lambda_F ~ Lambda^(-1/2)
        assert field_length_pc(1.0e6, 1.0e-3, 4.0e-22) / lam0 == pytest.approx(0.5, rel=1e-12)
        # lambda_F ~ f_S^(1/2)
        assert field_length_pc(1.0e6, 1.0e-3, 1.0e-22, f_spitzer=0.25) / lam0 == pytest.approx(0.5, rel=1e-12)


class TestCloudEvaporation:
    """Tests for Cowie & McKee (1977) cloud evaporation rate and timescale."""

    def test_cowie_mckee_eq22_benchmark(self) -> None:
        # Cowie & McKee (1977) eq. (22): Mdot = 2.75e4 * T^(5/2) * R_pc g s^-1 (ln Lambda = 30)
        t_hot = 1.0e6
        r_pc = 1.0
        mdot_msun_yr = classical_evaporation_rate_msun_yr(r_pc, t_hot, ln_lambda=30.0, mu=0.6)
        mdot_cgs = mdot_msun_yr * (MSUN_G / JULIAN_YEAR_S)
        expected_cm77_cgs = 2.75e4 * (t_hot**2.5) * r_pc
        assert mdot_cgs == pytest.approx(expected_cm77_cgs, rel=0.01)

    def test_evaporation_rate_scaling_laws(self) -> None:
        m0 = classical_evaporation_rate_msun_yr(10.0, 1.0e6)
        assert classical_evaporation_rate_msun_yr(20.0, 1.0e6) / m0 == pytest.approx(2.0, rel=1e-12)
        assert classical_evaporation_rate_msun_yr(10.0, 4.0e6) / m0 == pytest.approx(32.0, rel=1e-12)
        assert classical_evaporation_rate_msun_yr(10.0, 1.0e6, f_spitzer=0.1) / m0 == pytest.approx(0.1, rel=1e-12)
        assert classical_evaporation_rate_msun_yr(10.0, 1.0e6, mu=1.2) / m0 == pytest.approx(2.0, rel=1e-12)

    def test_evaporation_time_identity_and_scaling(self) -> None:
        mass_msun = 1.0e3
        r_pc = 10.0
        t_hot = 1.0e6
        mdot = classical_evaporation_rate_msun_yr(r_pc, t_hot)
        t_evap = cloud_evaporation_time_myr(mass_msun, r_pc, t_hot)
        assert t_evap == pytest.approx((mass_msun / mdot) / 1.0e6, rel=1e-12)

        # Uniform-density cloud: M_c ~ R_c^3 -> t_evap ~ R_c^2
        t_evap_2r = cloud_evaporation_time_myr(8.0 * mass_msun, 2.0 * r_pc, t_hot)
        assert t_evap_2r / t_evap == pytest.approx(4.0, rel=1e-12)

        # Magnetic suppression extends lifetime inversely with f_S
        t_evap_mag = cloud_evaporation_time_myr(mass_msun, r_pc, t_hot, f_spitzer=0.2)
        assert t_evap_mag / t_evap == pytest.approx(5.0, rel=1e-12)


class TestFrozenDataclassesAndEvaluators:
    """Tests for ThermalConductionState and CloudEvaporationSummary bundles."""

    def test_evaluate_thermal_conduction_regimes_and_auto_ln_lambda(self) -> None:
        # Classical regime with automatic ln_lambda
        state_c = evaluate_thermal_conduction(1.0e6, 1.0e-18, 1.0e-3)
        assert isinstance(state_c, ThermalConductionState)
        assert state_c.ln_lambda == pytest.approx(coulomb_logarithm_electron(1.0e6, 1.0e-3), rel=1e-12)
        assert state_c.regime == "classical"
        assert state_c.saturation_parameter < 0.1

        # Transitional regime (q_class == q_sat -> sigma = 1)
        kappa = spitzer_conductivity_cgs(1.0e6, ln_lambda=30.0)
        q_sat = saturated_heat_flux_cgs(1.0e6, 1.0e-3)
        state_t = evaluate_thermal_conduction(1.0e6, q_sat / kappa, 1.0e-3, ln_lambda=30.0)
        assert state_t.regime == "transitional"
        assert state_t.saturation_parameter == pytest.approx(1.0, rel=1e-12)
        assert state_t.effective_flux_cgs == pytest.approx(0.5 * q_sat, rel=1e-12)

        # Saturated regime
        state_s = evaluate_thermal_conduction(1.0e7, 1.0e-5, 1.0e-4, ln_lambda=30.0)
        assert state_s.regime == "saturated"
        assert state_s.saturation_parameter > 10.0

    def test_thermal_conduction_state_is_frozen(self) -> None:
        state = evaluate_thermal_conduction(1.0e6, 1.0e-16, 1.0e-3, ln_lambda=30.0)
        with pytest.raises(FrozenInstanceError):
            state.regime = "saturated"  # type: ignore[misc]

    def test_evaluate_cloud_evaporation_regimes(self) -> None:
        # Field length at T=1e6, n_H=1e-3, Lambda=1e-22 is ~802.6 pc
        small_cloud = evaluate_cloud_evaporation(1.0e3, 100.0, 1.0e6, 1.0e-3, 1.0e-22)
        assert isinstance(small_cloud, CloudEvaporationSummary)
        assert small_cloud.regime == "evaporating"
        assert small_cloud.radius_to_field_length < 1.0

        large_cloud = evaluate_cloud_evaporation(1.0e7, 2000.0, 1.0e6, 1.0e-3, 1.0e-22)
        assert large_cloud.regime == "condensing"
        assert large_cloud.radius_to_field_length > 1.0

    def test_cloud_evaporation_summary_is_frozen(self) -> None:
        summary = evaluate_cloud_evaporation(1.0e3, 100.0, 1.0e6, 1.0e-3, 1.0e-22)
        with pytest.raises(FrozenInstanceError):
            summary.regime = "condensing"  # type: ignore[misc]

    def test_dataclass_post_init_rejects_invalid_regime(self) -> None:
        with pytest.raises(ValueError, match="regime"):
            ThermalConductionState(
                temp_k=1.0e6,
                n_e_cm3=1.0e-3,
                grad_t_k_cm=1.0e-16,
                ln_lambda=30.0,
                f_spitzer=1.0,
                phi_sat=0.3,
                kappa_spitzer_cgs=1.0e8,
                classical_flux_cgs=1.0e-8,
                saturated_flux_cgs=1.0e-5,
                effective_flux_cgs=1.0e-8,
                saturation_parameter=1.0e-3,
                regime="invalid",
            )
        with pytest.raises(ValueError, match="regime"):
            CloudEvaporationSummary(
                cloud_mass_msun=1.0e3,
                cloud_radius_pc=10.0,
                temp_hot_k=1.0e6,
                n_h_cm3=1.0e-3,
                cooling_lambda_cgs=1.0e-22,
                ln_lambda=30.0,
                f_spitzer=1.0,
                mu=0.6,
                kappa_spitzer_cgs=1.0e8,
                field_length_pc=800.0,
                radius_to_field_length=0.0125,
                evaporation_rate_msun_yr=1.0e-6,
                evaporation_time_myr=1.0e3,
                regime="invalid",
            )


class TestInputValidationAndExports:
    """Tests for strict input validation (booleans, NaN, inf, non-positive) and __all__."""

    @pytest.mark.parametrize(
        "bad",
        [0.0, -1.0, float("nan"), float("inf"), float("-inf"), True, False, None, "10"],
    )
    def test_positive_inputs_rejected(self, bad: Any) -> None:
        with pytest.raises(ValueError):
            coulomb_logarithm_electron(bad, 1.0e-3)
        with pytest.raises(ValueError):
            coulomb_logarithm_electron(1.0e6, bad)
        with pytest.raises(ValueError):
            spitzer_conductivity_cgs(bad)
        with pytest.raises(ValueError):
            spitzer_conductivity_cgs(1.0e6, ln_lambda=bad)
        with pytest.raises(ValueError):
            saturated_heat_flux_cgs(bad, 1.0e-3)
        with pytest.raises(ValueError):
            saturated_heat_flux_cgs(1.0e6, bad)
        with pytest.raises(ValueError):
            saturated_heat_flux_cgs(1.0e6, 1.0e-3, phi_sat=bad)
        with pytest.raises(ValueError):
            field_length_pc(bad, 1.0e-3, 1.0e-22)
        with pytest.raises(ValueError):
            field_length_pc(1.0e6, bad, 1.0e-22)
        with pytest.raises(ValueError):
            field_length_pc(1.0e6, 1.0e-3, bad)
        with pytest.raises(ValueError):
            classical_evaporation_rate_msun_yr(bad, 1.0e6)
        with pytest.raises(ValueError):
            classical_evaporation_rate_msun_yr(10.0, bad)
        with pytest.raises(ValueError):
            classical_evaporation_rate_msun_yr(10.0, 1.0e6, mu=bad)
        with pytest.raises(ValueError):
            cloud_evaporation_time_myr(bad, 10.0, 1.0e6)

    @pytest.mark.parametrize(
        "bad_grad",
        [-1.0e-18, float("nan"), float("inf"), float("-inf"), True, False, None, "0"],
    )
    def test_effective_flux_bad_gradient_rejected(self, bad_grad: Any) -> None:
        with pytest.raises(ValueError):
            effective_heat_flux_cgs(1.0e6, bad_grad, 1.0e-3)

    @pytest.mark.parametrize("bad_bool", [True, False])
    def test_f_spitzer_rejects_booleans(self, bad_bool: bool) -> None:
        with pytest.raises(ValueError):
            spitzer_conductivity_cgs(1.0e6, f_spitzer=bad_bool)

    def test_all_exports_exist(self) -> None:
        for name in tc.__all__:
            assert hasattr(tc, name)
