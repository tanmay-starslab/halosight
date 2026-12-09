"""Unit tests for ``cgs_client.galaxy_stellar_feedback_energetics``."""

from __future__ import annotations

from dataclasses import FrozenInstanceError
import math

import pytest

from cgs_client.galaxy_stellar_feedback_energetics import (
    C_LIGHT_CM_S,
    DEFAULT_E_SN_ERG,
    DEFAULT_E_SN_PER_MSUN_ERG,
    DEFAULT_ETA_E,
    DEFAULT_M_PER_SN_MSUN,
    DEFAULT_MU_H,
    DEFAULT_P_SN_MSUN_KMS,
    DEFAULT_P_STAR_OVER_M_STAR_KMS,
    JULIAN_YEAR_S,
    K_BOLTZMANN_ERG_K,
    KM_CM,
    KPC_CM,
    M_PROTON_G,
    MACLOW_MCCRAY88_BREAKOUT_THRESHOLD_D,
    MSUN_G,
    MYR_S,
    PC_CM,
    StellarFeedbackBudget,
    SuperbubbleBreakoutAssessment,
    assess_superbubble_breakout,
    direct_radiation_momentum_rate_dyn,
    feedback_mass_loading_energy_limit,
    maclow_mccray88_breakout_parameter_d,
    ostriker_shetty11_equilibrium_sigma_sfr,
    sn_momentum_per_star_formed_kms,
    stellar_feedback_budget,
    superbubble_luminosity_erg_s,
)

BAD_POSITIVE_VALUES: list[object] = [
    0.0,
    -1.0,
    -1.0e-12,
    math.nan,
    math.inf,
    -math.inf,
    True,
    False,
    "1.0",
]

BAD_NON_NEGATIVE_VALUES: list[object] = [
    -1.0e-12,
    -5.0,
    math.nan,
    math.inf,
    -math.inf,
    True,
    False,
    "0.0",
]


class TestDirectRadiationMomentumRate:
    """Tests for direct and IR-boosted radiation-pressure momentum injection."""

    def test_single_scattering_exact_l_over_c(self) -> None:
        l_bol = 3.828e33 * 1.0e10  # 10^10 L_sun in erg/s
        expected = l_bol / C_LIGHT_CM_S
        assert direct_radiation_momentum_rate_dyn(l_bol) == pytest.approx(expected, rel=1e-14)
        assert direct_radiation_momentum_rate_dyn(l_bol, tau_ir=0.0) == pytest.approx(
            expected, rel=1e-14
        )

    def test_ir_multiscattering_boost_and_linearity(self) -> None:
        l_bol = 1.0e43
        p_single = direct_radiation_momentum_rate_dyn(l_bol, tau_ir=0.0)
        p_tau5 = direct_radiation_momentum_rate_dyn(l_bol, tau_ir=5.0)
        assert p_tau5 == pytest.approx(6.0 * p_single, rel=1e-14)
        assert direct_radiation_momentum_rate_dyn(3.0 * l_bol, tau_ir=5.0) == pytest.approx(
            3.0 * p_tau5, rel=1e-14
        )

    @pytest.mark.parametrize("bad_l", BAD_POSITIVE_VALUES)
    def test_invalid_luminosity_raises(self, bad_l: object) -> None:
        with pytest.raises(ValueError):
            direct_radiation_momentum_rate_dyn(bad_l)  # type: ignore[arg-type]

    @pytest.mark.parametrize("bad_tau", BAD_NON_NEGATIVE_VALUES)
    def test_invalid_tau_ir_raises(self, bad_tau: object) -> None:
        with pytest.raises(ValueError):
            direct_radiation_momentum_rate_dyn(1.0e42, tau_ir=bad_tau)  # type: ignore[arg-type]


class TestSuperbubbleLuminosity:
    """Tests for clustered supernova superbubble mechanical luminosity."""

    def test_exact_formula_and_canonical_cluster(self) -> None:
        l_sb = superbubble_luminosity_erg_s(100.0, 40.0)
        expected = (100.0 * DEFAULT_E_SN_ERG) / (40.0 * MYR_S)
        assert l_sb == pytest.approx(expected, rel=1e-14)
        assert 7.0e37 < l_sb < 9.0e37

    def test_scaling_relations(self) -> None:
        base = superbubble_luminosity_erg_s(50.0, 20.0, e_sn_erg=1.0e51)
        assert superbubble_luminosity_erg_s(100.0, 20.0, e_sn_erg=1.0e51) == pytest.approx(
            2.0 * base, rel=1e-14
        )
        assert superbubble_luminosity_erg_s(50.0, 40.0, e_sn_erg=1.0e51) == pytest.approx(
            0.5 * base, rel=1e-14
        )
        assert superbubble_luminosity_erg_s(50.0, 20.0, e_sn_erg=2.0e51) == pytest.approx(
            2.0 * base, rel=1e-14
        )

    @pytest.mark.parametrize("bad_val", BAD_POSITIVE_VALUES)
    def test_invalid_inputs_raise(self, bad_val: object) -> None:
        with pytest.raises(ValueError):
            superbubble_luminosity_erg_s(bad_val, 30.0)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            superbubble_luminosity_erg_s(100.0, bad_val)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            superbubble_luminosity_erg_s(100.0, 30.0, e_sn_erg=bad_val)  # type: ignore[arg-type]


class TestMacLowMcCray88BreakoutParameter:
    """Tests for Mac Low & McCray (1988) dimensionless breakout parameter D."""

    def test_exact_formula_and_blowout_vs_confined(self) -> None:
        # Typical Milky Way disk: H = 100 pc, P_ISM = 1e-12 dyn cm^-2, n_H = 1 cm^-3.
        l_strong = 1.0e38
        h_pc = 100.0
        p_ism = 1.0e-12
        n_h = 1.0
        rho_0 = DEFAULT_MU_H * M_PROTON_G * n_h
        h_cm = h_pc * PC_CM
        expected = l_strong * math.sqrt(rho_0) / ((p_ism ** 1.5) * (h_cm ** 2))

        d_strong = maclow_mccray88_breakout_parameter_d(l_strong, h_pc, p_ism, n_h)
        assert d_strong == pytest.approx(expected, rel=1e-12)
        assert d_strong > MACLOW_MCCRAY88_BREAKOUT_THRESHOLD_D  # predicts blowout

        d_weak = maclow_mccray88_breakout_parameter_d(1.0e36, h_pc, p_ism, n_h)
        assert d_weak == pytest.approx(0.01 * d_strong, rel=1e-12)
        assert d_weak < MACLOW_MCCRAY88_BREAKOUT_THRESHOLD_D  # remains confined

    def test_exact_power_law_exponents(self) -> None:
        d0 = maclow_mccray88_breakout_parameter_d(1.0e38, 100.0, 1.0e-12, 1.0, mu_h=1.4)
        # D ~ L^1 * n_H^(1/2) * mu_H^(1/2) * P^(-3/2) * H^(-2)
        assert maclow_mccray88_breakout_parameter_d(2.0e38, 100.0, 1.0e-12, 1.0, mu_h=1.4) == (
            pytest.approx(2.0 * d0, rel=1e-12)
        )
        assert maclow_mccray88_breakout_parameter_d(1.0e38, 100.0, 1.0e-12, 4.0, mu_h=1.4) == (
            pytest.approx(2.0 * d0, rel=1e-12)
        )
        assert maclow_mccray88_breakout_parameter_d(1.0e38, 100.0, 1.0e-12, 1.0, mu_h=5.6) == (
            pytest.approx(2.0 * d0, rel=1e-12)
        )
        assert maclow_mccray88_breakout_parameter_d(1.0e38, 100.0, 4.0e-12, 1.0, mu_h=1.4) == (
            pytest.approx(d0 / 8.0, rel=1e-12)
        )
        assert maclow_mccray88_breakout_parameter_d(1.0e38, 200.0, 1.0e-12, 1.0, mu_h=1.4) == (
            pytest.approx(d0 / 4.0, rel=1e-12)
        )

    @pytest.mark.parametrize("bad_val", BAD_POSITIVE_VALUES)
    def test_invalid_inputs_raise(self, bad_val: object) -> None:
        with pytest.raises(ValueError):
            maclow_mccray88_breakout_parameter_d(bad_val, 100.0, 1.0e-12, 1.0)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            maclow_mccray88_breakout_parameter_d(1.0e38, bad_val, 1.0e-12, 1.0)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            maclow_mccray88_breakout_parameter_d(1.0e38, 100.0, bad_val, 1.0)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            maclow_mccray88_breakout_parameter_d(1.0e38, 100.0, 1.0e-12, bad_val)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            maclow_mccray88_breakout_parameter_d(1.0e38, 100.0, 1.0e-12, 1.0, mu_h=bad_val)  # type: ignore[arg-type]


class TestSNMomentumPerStarFormed:
    """Tests for specific supernova momentum <p*/m*>."""

    def test_canonical_value_is_3000_kms(self) -> None:
        assert sn_momentum_per_star_formed_kms() == pytest.approx(3000.0, rel=1e-14)
        assert sn_momentum_per_star_formed_kms(
            DEFAULT_P_SN_MSUN_KMS, m_per_sn_msun=DEFAULT_M_PER_SN_MSUN
        ) == pytest.approx(DEFAULT_P_STAR_OVER_M_STAR_KMS, rel=1e-14)

    def test_custom_values(self) -> None:
        assert sn_momentum_per_star_formed_kms(2.5e5, m_per_sn_msun=125.0) == pytest.approx(
            2000.0, rel=1e-14
        )

    @pytest.mark.parametrize("bad_val", BAD_POSITIVE_VALUES)
    def test_invalid_inputs_raise(self, bad_val: object) -> None:
        with pytest.raises(ValueError):
            sn_momentum_per_star_formed_kms(bad_val)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            sn_momentum_per_star_formed_kms(3.0e5, m_per_sn_msun=bad_val)  # type: ignore[arg-type]


class TestOstrikerShetty11EquilibriumSigmaSFR:
    """Tests for Ostriker & Shetty (2011, Eq. 13) equilibrium Sigma_SFR."""

    def test_exact_unit_conversion_and_solar_neighborhood(self) -> None:
        p_k_cm3 = 1.0e4
        p_over_m_kms = 3000.0
        sigma_cgs = (4.0 * p_k_cm3 * K_BOLTZMANN_ERG_K) / (p_over_m_kms * KM_CM)
        expected = sigma_cgs * (KPC_CM ** 2) * JULIAN_YEAR_S / MSUN_G

        sigma_sfr = ostriker_shetty11_equilibrium_sigma_sfr(p_k_cm3)
        assert sigma_sfr == pytest.approx(expected, rel=1e-13)
        # Solar-neighborhood benchmark: ~2.78e-3 Msun yr^-1 kpc^-2 at P/k_B = 10^4 K cm^-3.
        assert 2.5e-3 < sigma_sfr < 3.0e-3

    def test_exact_linear_pressure_and_inverse_momentum_scaling(self) -> None:
        s1 = ostriker_shetty11_equilibrium_sigma_sfr(1.0e4, p_star_over_m_star_kms=3000.0)
        s10 = ostriker_shetty11_equilibrium_sigma_sfr(1.0e5, p_star_over_m_star_kms=3000.0)
        s_half = ostriker_shetty11_equilibrium_sigma_sfr(1.0e4, p_star_over_m_star_kms=6000.0)
        assert s10 == pytest.approx(10.0 * s1, rel=1e-13)
        assert s_half == pytest.approx(0.5 * s1, rel=1e-13)

    @pytest.mark.parametrize("bad_val", BAD_POSITIVE_VALUES)
    def test_invalid_inputs_raise(self, bad_val: object) -> None:
        with pytest.raises(ValueError):
            ostriker_shetty11_equilibrium_sigma_sfr(bad_val)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            ostriker_shetty11_equilibrium_sigma_sfr(
                1.0e4, p_star_over_m_star_kms=bad_val  # type: ignore[arg-type]
            )


class TestFeedbackMassLoadingEnergyLimit:
    """Tests for energy-conserving maximum wind mass-loading factor."""

    def test_exact_energy_balance_and_inverse_square_scaling(self) -> None:
        v_kms = 500.0
        eta_m = feedback_mass_loading_energy_limit(v_kms)
        # Verify exact energy balance: 0.5 * eta_m * M_sun * v_out^2 == eta_E * E_SN_per_Msun
        v_cms = v_kms * KM_CM
        kinetic_erg_per_msun = 0.5 * eta_m * MSUN_G * (v_cms ** 2)
        assert kinetic_erg_per_msun == pytest.approx(
            DEFAULT_ETA_E * DEFAULT_E_SN_PER_MSUN_ERG, rel=1e-13
        )
        assert 1.9 < eta_m < 2.1

        # Exact v_out^-2 scaling: doubling v_out quarters eta_M,max
        eta_m_2v = feedback_mass_loading_energy_limit(2.0 * v_kms)
        assert eta_m_2v == pytest.approx(0.25 * eta_m, rel=1e-13)

        # Boundary eta_e == 1.0 allowed and doubles eta_M,max relative to eta_e == 0.5
        eta_m_full = feedback_mass_loading_energy_limit(v_kms, eta_e=1.0)
        assert eta_m_full == pytest.approx(2.0 * eta_m, rel=1e-13)

    @pytest.mark.parametrize("bad_v", BAD_POSITIVE_VALUES)
    def test_invalid_velocity_and_energy_raise(self, bad_v: object) -> None:
        with pytest.raises(ValueError):
            feedback_mass_loading_energy_limit(bad_v)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            feedback_mass_loading_energy_limit(
                500.0, e_sn_per_msun_erg=bad_v  # type: ignore[arg-type]
            )

    @pytest.mark.parametrize(
        "bad_eta", [0.0, -0.1, 1.0001, 2.0, math.nan, math.inf, True, False, "0.5"]
    )
    def test_invalid_eta_e_raises(self, bad_eta: object) -> None:
        with pytest.raises(ValueError):
            feedback_mass_loading_energy_limit(500.0, eta_e=bad_eta)  # type: ignore[arg-type]


class TestFrozenDataclassesAndSummaries:
    """Tests for SuperbubbleBreakoutAssessment and StellarFeedbackBudget."""

    def test_assess_superbubble_breakout_blowout_and_confined(self) -> None:
        blowout = assess_superbubble_breakout(
            n_sn=150.0,
            duration_myr=30.0,
            scale_height_pc=100.0,
            p_ism_cgs=1.0e-12,
            n_h_cm3=1.0,
        )
        assert isinstance(blowout, SuperbubbleBreakoutAssessment)
        assert blowout.breaks_out is True
        assert blowout.breakout_parameter_d >= MACLOW_MCCRAY88_BREAKOUT_THRESHOLD_D
        assert blowout.l_sb_erg_s == pytest.approx(
            superbubble_luminosity_erg_s(150.0, 30.0), rel=1e-14
        )

        confined = assess_superbubble_breakout(
            n_sn=5.0,
            duration_myr=40.0,
            scale_height_pc=200.0,
            p_ism_cgs=5.0e-12,
            n_h_cm3=1.0,
        )
        assert confined.breaks_out is False
        assert confined.breakout_parameter_d < MACLOW_MCCRAY88_BREAKOUT_THRESHOLD_D

        with pytest.raises(FrozenInstanceError):
            blowout.breaks_out = False  # type: ignore[misc]

    def test_stellar_feedback_budget_consistency_and_immutability(self) -> None:
        budget = stellar_feedback_budget(
            l_bol_erg_s=1.0e43,
            p_midplane_k_cm3=2.0e4,
            v_out_kms=400.0,
            tau_ir=3.0,
            p_sn_msun_kms=3.0e5,
            m_per_sn_msun=100.0,
            eta_e=0.6,
        )
        assert isinstance(budget, StellarFeedbackBudget)
        assert budget.p_dot_rad_dyn == pytest.approx(
            direct_radiation_momentum_rate_dyn(1.0e43, tau_ir=3.0), rel=1e-14
        )
        assert budget.p_star_over_m_star_kms == pytest.approx(3000.0, rel=1e-14)
        assert budget.equilibrium_sigma_sfr_msun_yr_kpc2 == pytest.approx(
            ostriker_shetty11_equilibrium_sigma_sfr(2.0e4, p_star_over_m_star_kms=3000.0),
            rel=1e-14,
        )
        assert budget.mass_loading_energy_limit == pytest.approx(
            feedback_mass_loading_energy_limit(400.0, eta_e=0.6), rel=1e-14
        )

        with pytest.raises(FrozenInstanceError):
            budget.tau_ir = 0.0  # type: ignore[misc]

    def test_dataclass_post_init_validation(self) -> None:
        with pytest.raises(ValueError):
            SuperbubbleBreakoutAssessment(
                n_sn=100.0,
                duration_myr=40.0,
                e_sn_erg=1.0e51,
                l_sb_erg_s=1.0e38,
                scale_height_pc=100.0,
                p_ism_cgs=1.0e-12,
                n_h_cm3=1.0,
                mu_h=1.4,
                breakout_parameter_d=1000.0,
                breaks_out="yes",  # type: ignore[arg-type]
            )
        with pytest.raises(ValueError):
            StellarFeedbackBudget(
                l_bol_erg_s=1.0e43,
                tau_ir=-1.0,
                p_dot_rad_dyn=1.0e33,
                p_star_over_m_star_kms=3000.0,
                p_midplane_k_cm3=1.0e4,
                equilibrium_sigma_sfr_msun_yr_kpc2=2.8e-3,
                v_out_kms=500.0,
                eta_e=0.5,
                mass_loading_energy_limit=2.0,
            )
