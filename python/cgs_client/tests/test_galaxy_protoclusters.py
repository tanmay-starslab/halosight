"""Unit tests for ``cgs_client.galaxy_protoclusters``."""

from __future__ import annotations

import dataclasses
import math

import pytest

from cgs_client.galaxy_protoclusters import (
    COMA_MASS_THRESHOLD_MSUN,
    DEFAULT_RHO_M0_MSUN_MPC3,
    FORNAX_MASS_THRESHOLD_MSUN,
    GROWTH_INDEX_GAMMA,
    VIRGO_MASS_THRESHOLD_MSUN,
    SphericalCollapseConstants,
    classify_protocluster_descendant,
    matter_overdensity_from_galaxy,
    protocluster_enclosed_mass_msun,
    protocluster_lagrangian_radius_cmpc,
    spherical_collapse_constants,
    steidel98_rsd_compression_c,
)


class TestSphericalCollapseConstants:
    """Exact Einstein-de Sitter spherical top-hat collapse invariants."""

    def test_canonical_values(self) -> None:
        c = spherical_collapse_constants()
        assert isinstance(c, SphericalCollapseConstants)
        assert c.delta_lin_turnaround == pytest.approx(1.06240965, rel=1e-7)
        assert c.delta_nl_turnaround == pytest.approx(5.55165248, rel=1e-7)
        assert c.delta_c == pytest.approx(1.68647020, rel=1e-7)
        assert c.delta_vir == pytest.approx(177.65287922, rel=1e-7)

    def test_exact_analytic_identities(self) -> None:
        c = spherical_collapse_constants()
        # Alternative closed form: delta_c = 3 * (12 * pi)^(2/3) / 20
        alt_delta_c = 3.0 * ((12.0 * math.pi) ** (2.0 / 3.0)) / 20.0
        assert c.delta_c == pytest.approx(alt_delta_c, rel=1e-14)
        # EdS linear growth from turnaround to collapse: t_coll = 2 t_ta => D ~ t^(2/3)
        assert c.delta_c / c.delta_lin_turnaround == pytest.approx(2.0 ** (2.0 / 3.0), rel=1e-14)
        # Virial radius R_vir = R_ta / 2 (8x density) and rho_bar drops by 4x => ratio = 32
        assert c.delta_vir / c.delta_nl_turnaround == pytest.approx(32.0, rel=1e-14)

    def test_frozen_dataclass(self) -> None:
        c = spherical_collapse_constants()
        with pytest.raises(dataclasses.FrozenInstanceError):
            c.delta_c = 2.0  # type: ignore[misc]


class TestMatterOverdensityFromGalaxy:
    """Steidel et al. (1998, Eq. 3) galaxy-to-matter overdensity conversion."""

    def test_uncompressed_exact_linear_bias(self) -> None:
        assert matter_overdensity_from_galaxy(3.6, 4.0) == pytest.approx(0.9, rel=1e-15)
        assert matter_overdensity_from_galaxy(0.0, 2.5, rsd_compression_c=1.0) == 0.0
        # No catastrophic cancellation for very small overdensities when C == 1.0
        tiny = 1.0e-14
        assert matter_overdensity_from_galaxy(tiny, 2.0, rsd_compression_c=1.0) == pytest.approx(tiny / 2.0, rel=1e-15)

    def test_rsd_compression_steidel98_benchmark(self) -> None:
        # 1 + b * delta_m = C * (1 + delta_gal)
        delta_gal = 3.6
        bias = 4.0
        c_rsd = 0.70
        delta_m = matter_overdensity_from_galaxy(delta_gal, bias, rsd_compression_c=c_rsd)
        expected = (c_rsd * (1.0 + delta_gal) - 1.0) / bias
        assert delta_m == pytest.approx(expected, rel=1e-15)
        assert delta_m < matter_overdensity_from_galaxy(delta_gal, bias, rsd_compression_c=1.0)

    def test_underdensity_allowed(self) -> None:
        assert matter_overdensity_from_galaxy(-0.5, 2.0) == pytest.approx(-0.25, rel=1e-15)

    @pytest.mark.parametrize(
        ("delta_gal", "linear_bias", "c_rsd"),
        [
            (-1.0, 2.0, 1.0),
            (-1.5, 2.0, 1.0),
            (1.0, 0.0, 1.0),
            (1.0, -2.0, 1.0),
            (1.0, 2.0, 0.0),
            (1.0, 2.0, -0.5),
            (1.0, 2.0, 1.01),
            (math.nan, 2.0, 1.0),
            (math.inf, 2.0, 1.0),
            (1.0, math.nan, 1.0),
            (1.0, 2.0, math.inf),
            (True, 2.0, 1.0),
            (1.0, True, 1.0),
            (1.0, 2.0, True),
            ("1.0", 2.0, 1.0),  # type: ignore[arg-type]
        ],
    )
    def test_invalid_inputs_raise(self, delta_gal: float, linear_bias: float, c_rsd: float) -> None:
        with pytest.raises(ValueError):
            matter_overdensity_from_galaxy(delta_gal, linear_bias, rsd_compression_c=c_rsd)


class TestSteidel98RsdCompression:
    """Steidel et al. (1998, Eq. 5) spherical-infall RSD volume compression."""

    def test_exact_unity_at_mean_density(self) -> None:
        for omega_m in (0.1, 0.3, 0.95, 1.0):
            assert steidel98_rsd_compression_c(0.0, omega_m) == 1.0

    def test_overdensity_compression_and_monotonicity(self) -> None:
        c_low = steidel98_rsd_compression_c(0.5, 0.98)
        c_high = steidel98_rsd_compression_c(2.0, 0.98)
        assert 0.0 < c_high < c_low < 1.0

        # Exact formula check
        om = 0.95
        dm = 1.2
        expected = 1.0 + (om**GROWTH_INDEX_GAMMA) * (1.0 - (1.0 + dm) ** (1.0 / 3.0))
        assert steidel98_rsd_compression_c(dm, om) == pytest.approx(expected, rel=1e-15)

        # Higher Omega_m(z) => stronger growth rate f => stronger compression (smaller C)
        assert steidel98_rsd_compression_c(1.0, 1.0) < steidel98_rsd_compression_c(1.0, 0.3)

    def test_underdensity_expansion(self) -> None:
        # Peculiar outflow expands apparent volume (C > 1)
        assert steidel98_rsd_compression_c(-0.5, 0.95) > 1.0

    def test_beyond_shell_crossing_raises(self) -> None:
        # At Omega_m = 1, f = 1, C = 2 - (1 + delta_m)^(1/3) <= 0 for delta_m >= 7
        with pytest.raises(ValueError, match="non-positive compression factor"):
            steidel98_rsd_compression_c(7.0, 1.0)
        with pytest.raises(ValueError, match="non-positive compression factor"):
            steidel98_rsd_compression_c(10.0, 1.0)

    @pytest.mark.parametrize(
        ("delta_m", "omega_m_z"),
        [
            (-1.0, 0.9),
            (-2.0, 0.9),
            (1.0, 0.0),
            (1.0, -0.3),
            (1.0, 1.05),
            (math.nan, 0.9),
            (math.inf, 0.9),
            (1.0, math.nan),
            (False, 0.9),
            (1.0, True),
            ("0.5", 0.9),  # type: ignore[arg-type]
        ],
    )
    def test_invalid_inputs_raise(self, delta_m: float, omega_m_z: float) -> None:
        with pytest.raises(ValueError):
            steidel98_rsd_compression_c(delta_m, omega_m_z)


class TestProtoclusterMassAndRadius:
    """Enclosed comoving mass and Lagrangian radius consistency."""

    def test_enclosed_mass_formula(self) -> None:
        vol = 1.5e4
        delta_m = 0.8
        mass = protocluster_enclosed_mass_msun(vol, delta_m)
        assert mass == pytest.approx(DEFAULT_RHO_M0_MSUN_MPC3 * vol * 1.8, rel=1e-15)

    def test_enclosed_mass_custom_rho_m0(self) -> None:
        m1 = protocluster_enclosed_mass_msun(1.0e4, 1.0, rho_m0_msun_mpc3=4.0e10)
        assert m1 == pytest.approx(8.0e14, rel=1e-15)

    def test_lagrangian_radius_cluster_scale(self) -> None:
        # Chiang et al. (2013) / Muldrew et al. (2015): ~8.5-18.2 cMpc for 1e14-1e15 Msun
        r_fornax = protocluster_lagrangian_radius_cmpc(1.0e14)
        r_virgo = protocluster_lagrangian_radius_cmpc(3.0e14)
        r_coma = protocluster_lagrangian_radius_cmpc(1.0e15)

        assert 8.0 < r_fornax < 9.0
        assert 11.5 < r_virgo < 13.0
        assert 17.5 < r_coma < 19.0
        # R_L scales as M^(1/3)
        assert r_coma / r_fornax == pytest.approx(10.0 ** (1.0 / 3.0), rel=1e-14)

    def test_mass_radius_roundtrip(self) -> None:
        mass = 5.0e14
        r_l = protocluster_lagrangian_radius_cmpc(mass)
        sphere_vol = (4.0 / 3.0) * math.pi * (r_l**3)
        recovered_mass = protocluster_enclosed_mass_msun(sphere_vol, 0.0)
        assert recovered_mass == pytest.approx(mass, rel=1e-14)

    @pytest.mark.parametrize(
        ("vol", "delta_m", "rho_m0"),
        [
            (0.0, 1.0, DEFAULT_RHO_M0_MSUN_MPC3),
            (-100.0, 1.0, DEFAULT_RHO_M0_MSUN_MPC3),
            (1000.0, -1.0, DEFAULT_RHO_M0_MSUN_MPC3),
            (1000.0, -1.2, DEFAULT_RHO_M0_MSUN_MPC3),
            (1000.0, 1.0, 0.0),
            (1000.0, 1.0, -1.0e10),
            (math.nan, 1.0, DEFAULT_RHO_M0_MSUN_MPC3),
            (1000.0, math.inf, DEFAULT_RHO_M0_MSUN_MPC3),
            (True, 1.0, DEFAULT_RHO_M0_MSUN_MPC3),
            (1000.0, False, DEFAULT_RHO_M0_MSUN_MPC3),
            (1000.0, 1.0, True),
        ],
    )
    def test_enclosed_mass_invalid_inputs_raise(self, vol: float, delta_m: float, rho_m0: float) -> None:
        with pytest.raises(ValueError):
            protocluster_enclosed_mass_msun(vol, delta_m, rho_m0_msun_mpc3=rho_m0)

    @pytest.mark.parametrize(
        ("mass", "rho_m0"),
        [
            (0.0, DEFAULT_RHO_M0_MSUN_MPC3),
            (-1.0e14, DEFAULT_RHO_M0_MSUN_MPC3),
            (1.0e14, 0.0),
            (1.0e14, -3.95e10),
            (math.nan, DEFAULT_RHO_M0_MSUN_MPC3),
            (math.inf, DEFAULT_RHO_M0_MSUN_MPC3),
            (True, DEFAULT_RHO_M0_MSUN_MPC3),
            (1.0e14, True),
        ],
    )
    def test_lagrangian_radius_invalid_inputs_raise(self, mass: float, rho_m0: float) -> None:
        with pytest.raises(ValueError):
            protocluster_lagrangian_radius_cmpc(mass, rho_m0_msun_mpc3=rho_m0)


class TestClassifyProtoclusterDescendant:
    """Chiang, Overzier & Gebhardt (2013) z=0 descendant mass classes."""

    @pytest.mark.parametrize(
        ("mass_msun", "expected_class"),
        [
            (5.0e13, "group"),
            (FORNAX_MASS_THRESHOLD_MSUN * (1.0 - 1e-12), "group"),
            (FORNAX_MASS_THRESHOLD_MSUN, "fornax_like"),
            (2.0e14, "fornax_like"),
            (VIRGO_MASS_THRESHOLD_MSUN * (1.0 - 1e-12), "fornax_like"),
            (VIRGO_MASS_THRESHOLD_MSUN, "virgo_like"),
            (6.0e14, "virgo_like"),
            (COMA_MASS_THRESHOLD_MSUN * (1.0 - 1e-12), "virgo_like"),
            (COMA_MASS_THRESHOLD_MSUN, "coma_like"),
            (2.5e15, "coma_like"),
        ],
    )
    def test_mass_boundaries(self, mass_msun: float, expected_class: str) -> None:
        assert classify_protocluster_descendant(mass_msun) == expected_class

    @pytest.mark.parametrize("bad_mass", [0.0, -1.0e14, math.nan, math.inf, True, False, "1e15"])
    def test_invalid_mass_raises(self, bad_mass: object) -> None:
        with pytest.raises(ValueError):
            classify_protocluster_descendant(bad_mass)  # type: ignore[arg-type]


class TestEndToEndProtoclusterPipeline:
    """Integrated SSA22-like z ~ 3.1 protocluster mass & class estimation."""

    def test_ssa22_like_protocluster(self) -> None:
        # High-z matter density parameter at z ~ 3.1: Omega_m(z) ~ 0.97
        omega_m_z = 0.97
        delta_gal = 3.6
        linear_bias = 4.0
        v_apparent_cmpc3 = 1.5e4

        # Fixed-point iteration for coupled (delta_m, C) in Steidel et al. (1998)
        c_rsd = 1.0
        delta_m = 0.0
        for _ in range(20):
            delta_m = matter_overdensity_from_galaxy(delta_gal, linear_bias, rsd_compression_c=c_rsd)
            c_rsd = steidel98_rsd_compression_c(delta_m, omega_m_z)

        assert 0.5 < c_rsd < 1.0
        assert 0.5 < delta_m < 1.0
        # True comoving volume V_true = V_app / C
        v_true_cmpc3 = v_apparent_cmpc3 / c_rsd
        m_desc = protocluster_enclosed_mass_msun(v_true_cmpc3, delta_m)
        r_l = protocluster_lagrangian_radius_cmpc(m_desc)
        desc_class = classify_protocluster_descendant(m_desc)

        assert m_desc > 1.0e15
        assert 18.0 < r_l < 25.0
        assert desc_class == "coma_like"
