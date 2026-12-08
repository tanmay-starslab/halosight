"""Unit tests for pure-Python gravitational dynamics, instability, relaxation, and accretion."""

from __future__ import annotations

import dataclasses
import math
from typing import Any

import pytest

from cgs_client import cloud_survival, gravitational_dynamics, units
from cgs_client.gravitational_dynamics import (
    BONDI_LAMBDA_ADIABATIC_5_3,
    BONDI_LAMBDA_ISOTHERMAL,
    DEFAULT_COULOMB_GAMMA,
    G_CGS,
    GM_SUN_CGS,
    JULIAN_YEAR_S,
    KM_CM,
    KPC_CM,
    MSUN_G,
    MSUN_PC2_TO_G_CM2,
    MYR_S,
    PC_CM,
    TOOMRE_STELLAR_FACTOR,
    BondiHoyleState,
    JeansAnalysis,
    ToomreStability,
    analyze_bondi_hoyle_accretion,
    analyze_jeans_instability,
    assess_toomre_gas_stability,
    assess_toomre_stellar_stability,
    bondi_hoyle_accretion_rate_msun_yr,
    bondi_hoyle_radius_pc,
    free_fall_time_myr,
    jeans_length_pc,
    jeans_mass_msun,
    toomre_q_gas,
    toomre_q_stars,
    two_body_relaxation_time_gyr,
)


class _FakeNumpyBool(int):
    """Minimal stand-in mimicking ``numpy.bool_`` without requiring NumPy."""


_FakeNumpyBool.__name__ = "bool_"


# ---------------------------------------------------------------------------
# Constants & API surface
# ---------------------------------------------------------------------------


class TestConstantsAndExports:
    def test_constants_match_sibling_modules(self) -> None:
        assert G_CGS == pytest.approx(units.G_CGS, rel=1e-15)
        assert MSUN_G == pytest.approx(units.MSUN_G, rel=1e-15)
        assert PC_CM == pytest.approx(units.PC_CM, rel=1e-15)
        assert KPC_CM == pytest.approx(units.KPC_CM, rel=1e-15)
        assert KM_CM == pytest.approx(units.KM_CM, rel=1e-15)
        assert JULIAN_YEAR_S == pytest.approx(units.JULIAN_YEAR_S, rel=1e-15)
        assert MSUN_PC2_TO_G_CM2 == pytest.approx(cloud_survival.MSUN_PC2_TO_G_CM2, rel=1e-15)
        assert G_CGS * MSUN_G == pytest.approx(GM_SUN_CGS, rel=1e-15)
        assert TOOMRE_STELLAR_FACTOR == 3.36
        assert DEFAULT_COULOMB_GAMMA == 0.11
        assert BONDI_LAMBDA_ISOTHERMAL == pytest.approx(math.exp(1.5) / 4.0, rel=1e-15)
        assert BONDI_LAMBDA_ISOTHERMAL == pytest.approx(1.1204222675845161, rel=1e-12)
        assert BONDI_LAMBDA_ADIABATIC_5_3 == 0.25

    def test_all_exports_exist(self) -> None:
        for name in gravitational_dynamics.__all__:
            assert hasattr(gravitational_dynamics, name)


# ---------------------------------------------------------------------------
# Jeans instability & free-fall collapse
# ---------------------------------------------------------------------------


class TestJeansAndFreeFall:
    def test_exact_jeans_mass_length_relation(self) -> None:
        cases = [
            (0.2, 3.8e-20),  # cold molecular cloud core
            (1.0, 1.0e-22),  # diffuse molecular cloud
            (10.0, 1.0e-24),  # warm ionized ISM
            (150.0, 1.0e-27),  # hot CGM halo gas
        ]
        for cs_kms, rho in cases:
            lam_pc = jeans_length_pc(cs_kms, rho)
            m_j = jeans_mass_msun(cs_kms, rho)
            lam_cm = lam_pc * PC_CM
            expected_m_j = (math.pi / 6.0) * rho * (lam_cm**3) / MSUN_G
            assert m_j == pytest.approx(expected_m_j, rel=1e-14)

    def test_molecular_cloud_core_benchmark(self) -> None:
        # T ~ 10 K molecular core: c_s = 0.2 km/s, rho = 3.8e-20 g/cm^3
        cs = 0.2
        rho = 3.8e-20
        lam_pc = jeans_length_pc(cs, rho)
        m_j = jeans_mass_msun(cs, rho)
        t_ff = free_fall_time_myr(rho)

        expected_lam_pc = (cs * KM_CM) * math.sqrt(math.pi / (G_CGS * rho)) / PC_CM
        expected_t_ff = math.sqrt(3.0 * math.pi / (32.0 * G_CGS * rho)) / MYR_S
        assert lam_pc == pytest.approx(expected_lam_pc, rel=1e-14)
        assert lam_pc == pytest.approx(0.2280, rel=1e-3)
        assert m_j == pytest.approx(3.49, rel=1e-2)
        assert t_ff == pytest.approx(expected_t_ff, rel=1e-14)
        assert t_ff == pytest.approx(0.3414, rel=1e-3)

    def test_jeans_and_free_fall_scaling_laws(self) -> None:
        lam0 = jeans_length_pc(1.0, 1.0e-21)
        m0 = jeans_mass_msun(1.0, 1.0e-21)
        t0 = free_fall_time_myr(1.0e-21)

        # lambda_J ~ c_s * rho^(-1/2)
        assert jeans_length_pc(2.0, 1.0e-21) == pytest.approx(2.0 * lam0, rel=1e-14)
        assert jeans_length_pc(1.0, 4.0e-21) == pytest.approx(0.5 * lam0, rel=1e-14)

        # M_J ~ c_s^3 * rho^(-1/2)
        assert jeans_mass_msun(2.0, 1.0e-21) == pytest.approx(8.0 * m0, rel=1e-14)
        assert jeans_mass_msun(1.0, 4.0e-21) == pytest.approx(0.5 * m0, rel=1e-14)

        # t_ff ~ rho^(-1/2)
        assert free_fall_time_myr(4.0e-21) == pytest.approx(0.5 * t0, rel=1e-14)

    def test_free_fall_matches_units_module(self) -> None:
        for rho in (1.0e-27, 1.0e-24, 1.0e-20, 1.0e-15):
            assert free_fall_time_myr(rho) == pytest.approx(units.freefall_time_gyr(rho) * 1000.0, rel=1e-14)

    def test_analyze_jeans_instability_dataclass(self) -> None:
        analysis = analyze_jeans_instability(0.5, 1.0e-21)
        assert isinstance(analysis, JeansAnalysis)
        assert analysis.sound_speed_km_s == 0.5
        assert analysis.rho_g_cm3 == 1.0e-21
        assert analysis.jeans_length_pc == pytest.approx(jeans_length_pc(0.5, 1.0e-21), rel=1e-15)
        assert analysis.jeans_mass_msun == pytest.approx(jeans_mass_msun(0.5, 1.0e-21), rel=1e-15)
        assert analysis.free_fall_time_myr == pytest.approx(free_fall_time_myr(1.0e-21), rel=1e-15)
        with pytest.raises(dataclasses.FrozenInstanceError):
            analysis.jeans_length_pc = 1.0  # type: ignore[misc]


# ---------------------------------------------------------------------------
# Toomre disk stability
# ---------------------------------------------------------------------------


class TestToomreStability:
    def test_toomre_q_gas_matches_cloud_survival(self) -> None:
        for cs, kappa, sigma in ((10.0, 37.0, 10.0), (5.0, 25.0, 50.0), (30.0, 100.0, 200.0)):
            q_here = toomre_q_gas(cs, kappa, sigma)
            q_sibling = cloud_survival.toomre_q_gas(cs, kappa, sigma)
            assert q_here == pytest.approx(q_sibling, rel=1e-14)

    def test_toomre_q_stars_exact_ratio_to_gas(self) -> None:
        q_gas = toomre_q_gas(35.0, 37.0, 50.0)
        q_star = toomre_q_stars(35.0, 37.0, 50.0)
        assert q_star == pytest.approx(q_gas * (math.pi / TOOMRE_STELLAR_FACTOR), rel=1e-14)
        # Solar neighborhood: sigma_r = 35 km/s, kappa = 37 km/s/kpc, Sigma_* = 50 Msun/pc^2 => Q_* ~ 1.79
        assert q_star == pytest.approx(1.793, rel=1e-3)

    def test_toomre_scaling_laws(self) -> None:
        q0 = toomre_q_gas(10.0, 40.0, 20.0)
        assert toomre_q_gas(20.0, 40.0, 20.0) == pytest.approx(2.0 * q0, rel=1e-14)
        assert toomre_q_gas(10.0, 80.0, 20.0) == pytest.approx(2.0 * q0, rel=1e-14)
        assert toomre_q_gas(10.0, 40.0, 40.0) == pytest.approx(0.5 * q0, rel=1e-14)

        qs0 = toomre_q_stars(30.0, 40.0, 50.0)
        assert toomre_q_stars(60.0, 40.0, 50.0) == pytest.approx(2.0 * qs0, rel=1e-14)
        assert toomre_q_stars(30.0, 40.0, 100.0) == pytest.approx(0.5 * qs0, rel=1e-14)

    def test_assess_toomre_stability_dataclasses(self) -> None:
        # Unstable dense gas disk (Q < 1)
        unstable_gas = assess_toomre_gas_stability(5.0, 30.0, 50.0)
        assert isinstance(unstable_gas, ToomreStability)
        assert unstable_gas.component == "gas"
        assert unstable_gas.q_value < 1.0
        assert unstable_gas.is_unstable is True

        # Stable stellar disk (Q > 1)
        stable_stars = assess_toomre_stellar_stability(35.0, 37.0, 50.0)
        assert stable_stars.component == "stars"
        assert stable_stars.q_value > 1.0
        assert stable_stars.is_unstable is False

        with pytest.raises(dataclasses.FrozenInstanceError):
            stable_stars.q_value = 0.5  # type: ignore[misc]


# ---------------------------------------------------------------------------
# Two-body relaxation time
# ---------------------------------------------------------------------------


class TestTwoBodyRelaxation:
    def test_globular_cluster_benchmark(self) -> None:
        # Globular cluster: N = 1e5, t_cross = 0.2 Myr, gamma = 0.11
        n = 100_000
        t_cross = 0.2
        t_relax = two_body_relaxation_time_gyr(n, t_cross)
        expected = (n / (8.0 * math.log(0.11 * n))) * (t_cross / 1000.0)
        assert t_relax == pytest.approx(expected, rel=1e-14)
        assert t_relax == pytest.approx(0.2686, rel=1e-3)

    def test_elliptical_galaxy_exceeds_hubble_time(self) -> None:
        # Elliptical galaxy: N = 1e11, t_cross = 100 Myr => t_relax >> 13.8 Gyr
        t_relax = two_body_relaxation_time_gyr(10**11, 100.0)
        assert t_relax > 1.0e7

    def test_coulomb_gamma_boundary_cases(self) -> None:
        # N = 2 with gamma = 1.0 => gamma * N = 2 > 1 (valid)
        t_relax = two_body_relaxation_time_gyr(2, 10.0, coulomb_gamma=1.0)
        expected = (2.0 / (8.0 * math.log(2.0))) * 0.01
        assert t_relax == pytest.approx(expected, rel=1e-14)

        # N = 10 with default gamma = 0.11 => gamma * N = 1.1 > 1 (valid)
        assert two_body_relaxation_time_gyr(10, 1.0) > 0.0

        # N = 9 with default gamma = 0.11 => gamma * N = 0.99 <= 1 (invalid)
        with pytest.raises(ValueError, match="strictly greater than 1.0"):
            two_body_relaxation_time_gyr(9, 1.0)

        # gamma * N == 1.0 exactly (ln(1) == 0) must raise
        with pytest.raises(ValueError, match="strictly greater than 1.0"):
            two_body_relaxation_time_gyr(10, 1.0, coulomb_gamma=0.1)


# ---------------------------------------------------------------------------
# Bondi-Hoyle-Lyttleton accretion
# ---------------------------------------------------------------------------


class TestBondiHoyleAccretion:
    def test_smbh_bondi_radius_benchmark(self) -> None:
        # M = 1e8 Msun, c_s = 300 km/s, v_rel = 0 => R_B = 2 GM / c_s^2 ~ 9.558 pc
        r_b = bondi_hoyle_radius_pc(1.0e8, 300.0)
        expected = (2.0 * 1.0e8 * GM_SUN_CGS) / ((300.0 * KM_CM) ** 2) / PC_CM
        assert r_b == pytest.approx(expected, rel=1e-14)
        assert r_b == pytest.approx(9.5576, rel=1e-4)

    def test_exact_accretion_rate_radius_relation(self) -> None:
        # Mdot_BHL = pi * lambda_B * R_BHL^2 * rho * sqrt(c_s^2 + v_rel^2)
        cases = [
            (1.0, 1.0e-24, 10.0, 0.0, BONDI_LAMBDA_ISOTHERMAL),
            (1.0e6, 1.0e-22, 100.0, 50.0, BONDI_LAMBDA_ISOTHERMAL),
            (1.0e8, 1.0e-25, 300.0, 400.0, BONDI_LAMBDA_ADIABATIC_5_3),
            (10.0, 1.0e-20, 1.0, 20.0, 1.12),
        ]
        for mass, rho, cs, v_rel, lam in cases:
            r_bhl_cm = bondi_hoyle_radius_pc(mass, cs, v_rel) * PC_CM
            v_eff_cm_s = math.hypot(cs, v_rel) * KM_CM
            expected_mdot = math.pi * lam * (r_bhl_cm**2) * rho * v_eff_cm_s * (JULIAN_YEAR_S / MSUN_G)
            mdot = bondi_hoyle_accretion_rate_msun_yr(mass, rho, cs, v_rel, lam)
            assert mdot == pytest.approx(expected_mdot, rel=1e-14)

    def test_relative_velocity_suppression_and_scalings(self) -> None:
        r0 = bondi_hoyle_radius_pc(1.0e6, 100.0, 0.0)
        m0 = bondi_hoyle_accretion_rate_msun_yr(1.0e6, 1.0e-23, 100.0, 0.0)

        # v_rel == c_s => v_eff^2 = 2 c_s^2 => R_BHL / 2, Mdot / 2^(3/2)
        assert bondi_hoyle_radius_pc(1.0e6, 100.0, 100.0) == pytest.approx(0.5 * r0, rel=1e-14)
        assert bondi_hoyle_accretion_rate_msun_yr(1.0e6, 1.0e-23, 100.0, 100.0) == pytest.approx(
            m0 / (2.0**1.5), rel=1e-14
        )

        # Mass and density scalings
        assert bondi_hoyle_radius_pc(2.0e6, 100.0, 0.0) == pytest.approx(2.0 * r0, rel=1e-14)
        assert bondi_hoyle_accretion_rate_msun_yr(2.0e6, 1.0e-23, 100.0, 0.0) == pytest.approx(4.0 * m0, rel=1e-14)
        assert bondi_hoyle_accretion_rate_msun_yr(1.0e6, 3.0e-23, 100.0, 0.0) == pytest.approx(3.0 * m0, rel=1e-14)

    def test_analyze_bondi_hoyle_accretion_dataclass(self) -> None:
        state = analyze_bondi_hoyle_accretion(1.0e8, 1.0e-25, 300.0, 100.0, 1.12)
        assert isinstance(state, BondiHoyleState)
        assert state.mass_msun == 1.0e8
        assert state.v_rel_km_s == 100.0
        assert state.lambda_bondi == 1.12
        assert state.bondi_hoyle_radius_pc == pytest.approx(bondi_hoyle_radius_pc(1.0e8, 300.0, 100.0), rel=1e-15)
        assert state.accretion_rate_msun_yr == pytest.approx(
            bondi_hoyle_accretion_rate_msun_yr(1.0e8, 1.0e-25, 300.0, 100.0, 1.12), rel=1e-15
        )
        with pytest.raises(dataclasses.FrozenInstanceError):
            state.mass_msun = 2.0e8  # type: ignore[misc]


# ---------------------------------------------------------------------------
# Input & dataclass validation
# ---------------------------------------------------------------------------


_BAD_POSITIVE: tuple[Any, ...] = (
    0.0,
    -1.0,
    math.nan,
    math.inf,
    -math.inf,
    True,
    False,
    _FakeNumpyBool(1),
    "1.0",
    None,
)


class TestInputValidation:
    @pytest.mark.parametrize("bad", _BAD_POSITIVE)
    def test_jeans_and_free_fall_reject_invalid(self, bad: Any) -> None:
        with pytest.raises(ValueError):
            jeans_length_pc(bad, 1.0e-21)
        with pytest.raises(ValueError):
            jeans_length_pc(1.0, bad)
        with pytest.raises(ValueError):
            jeans_mass_msun(bad, 1.0e-21)
        with pytest.raises(ValueError):
            jeans_mass_msun(1.0, bad)
        with pytest.raises(ValueError):
            free_fall_time_myr(bad)

    @pytest.mark.parametrize("bad", _BAD_POSITIVE)
    def test_toomre_rejects_invalid(self, bad: Any) -> None:
        with pytest.raises(ValueError):
            toomre_q_gas(bad, 30.0, 10.0)
        with pytest.raises(ValueError):
            toomre_q_gas(10.0, bad, 10.0)
        with pytest.raises(ValueError):
            toomre_q_gas(10.0, 30.0, bad)
        with pytest.raises(ValueError):
            toomre_q_stars(bad, 30.0, 10.0)
        with pytest.raises(ValueError):
            toomre_q_stars(30.0, bad, 10.0)
        with pytest.raises(ValueError):
            toomre_q_stars(30.0, 30.0, bad)

    @pytest.mark.parametrize(
        "bad_n",
        (0, 1, -10, 100.0, 10.5, math.nan, math.inf, True, False, _FakeNumpyBool(1), "100", None),
    )
    def test_two_body_relaxation_rejects_invalid_n_stars(self, bad_n: Any) -> None:
        with pytest.raises(ValueError):
            two_body_relaxation_time_gyr(bad_n, 1.0, coulomb_gamma=1.0)

    @pytest.mark.parametrize("bad", _BAD_POSITIVE)
    def test_two_body_relaxation_rejects_invalid_floats(self, bad: Any) -> None:
        with pytest.raises(ValueError):
            two_body_relaxation_time_gyr(1000, bad)
        with pytest.raises(ValueError):
            two_body_relaxation_time_gyr(1000, 1.0, coulomb_gamma=bad)

    @pytest.mark.parametrize("bad", _BAD_POSITIVE)
    def test_bondi_hoyle_rejects_invalid_positive(self, bad: Any) -> None:
        with pytest.raises(ValueError):
            bondi_hoyle_radius_pc(bad, 10.0, 0.0)
        with pytest.raises(ValueError):
            bondi_hoyle_radius_pc(10.0, bad, 0.0)
        with pytest.raises(ValueError):
            bondi_hoyle_accretion_rate_msun_yr(bad, 1.0e-24, 10.0)
        with pytest.raises(ValueError):
            bondi_hoyle_accretion_rate_msun_yr(10.0, bad, 10.0)
        with pytest.raises(ValueError):
            bondi_hoyle_accretion_rate_msun_yr(10.0, 1.0e-24, bad)
        with pytest.raises(ValueError):
            bondi_hoyle_accretion_rate_msun_yr(10.0, 1.0e-24, 10.0, lambda_bondi=bad)

    @pytest.mark.parametrize(
        "bad_vrel", (-1.0, math.nan, math.inf, -math.inf, True, False, _FakeNumpyBool(0), "0", None)
    )
    def test_bondi_hoyle_rejects_invalid_v_rel(self, bad_vrel: Any) -> None:
        with pytest.raises(ValueError):
            bondi_hoyle_radius_pc(10.0, 10.0, bad_vrel)
        with pytest.raises(ValueError):
            bondi_hoyle_accretion_rate_msun_yr(10.0, 1.0e-24, 10.0, bad_vrel)

    def test_dataclass_direct_validation(self) -> None:
        with pytest.raises(ValueError):
            JeansAnalysis(-1.0, 1.0e-20, 1.0, 1.0, 1.0)
        with pytest.raises(ValueError):
            ToomreStability(1.5, "dark_matter", False)
        with pytest.raises(ValueError):
            ToomreStability(1.5, "gas", 1)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            BondiHoyleState(1.0, 1.0e-24, 10.0, -5.0, 1.12, 1.0, 1.0)
