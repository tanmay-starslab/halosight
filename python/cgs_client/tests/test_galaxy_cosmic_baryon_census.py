"""Unit tests for cgs_client.galaxy_cosmic_baryon_census."""

from __future__ import annotations

import math
from dataclasses import FrozenInstanceError

import pytest

from cgs_client.galaxy_cosmic_baryon_census import (
    PLANCK18_COSMIC_FB,
    PLANCK18_H0_KMS_MPC,
    PLANCK18_OMEGA_B,
    PLANCK18_OMEGA_M,
    HaloBaryonBudget,
    comoving_density_from_omega_msun_mpc3,
    cosmic_baryon_fraction,
    critical_density_z0_msun_mpc3,
    gas_depletion_from_baryon_closure,
    halo_baryon_budget,
    omega_from_comoving_density,
    shull12_baryon_census_summary,
)


class TestCosmicBaryonFraction:
    """Tests for cosmic_baryon_fraction."""

    def test_planck18_default(self) -> None:
        fb = cosmic_baryon_fraction()
        assert fb == pytest.approx(PLANCK18_OMEGA_B / PLANCK18_OMEGA_M, rel=1e-12)
        assert fb == pytest.approx(0.1574, abs=1e-4)

    def test_custom_cosmology(self) -> None:
        assert cosmic_baryon_fraction(omega_b=0.045, omega_m=0.30) == pytest.approx(0.15, rel=1e-12)

    def test_all_baryon_boundary(self) -> None:
        assert cosmic_baryon_fraction(omega_b=0.3, omega_m=0.3) == pytest.approx(1.0, rel=1e-15)

    @pytest.mark.parametrize(
        ("omega_b", "omega_m"),
        [
            (0.0, 0.3111),
            (-0.05, 0.3111),
            (0.04897, 0.0),
            (0.04897, -0.3),
            (0.35, 0.3111),
            (math.nan, 0.3111),
            (0.04897, math.inf),
            (True, 0.3111),
            (0.04897, True),
        ],
    )
    def test_invalid_inputs(self, omega_b: float, omega_m: float) -> None:
        with pytest.raises(ValueError):
            cosmic_baryon_fraction(omega_b=omega_b, omega_m=omega_m)


class TestCriticalDensityAndOmegaConversions:
    """Tests for critical_density_z0_msun_mpc3 and density <-> Omega conversions."""

    def test_critical_density_planck18(self) -> None:
        rho_crit = critical_density_z0_msun_mpc3()
        assert rho_crit == pytest.approx(1.270528e11, rel=1e-5)

    def test_critical_density_h100_normalization(self) -> None:
        # Standard IAU 2015 value: 2.77536627e11 h^2 M_sun Mpc^-3
        rho_crit_100 = critical_density_z0_msun_mpc3(h0_kms_mpc=100.0)
        assert rho_crit_100 == pytest.approx(2.77536627e11, rel=1e-7)

    def test_critical_density_scales_as_h0_squared(self) -> None:
        rho_50 = critical_density_z0_msun_mpc3(h0_kms_mpc=50.0)
        rho_100 = critical_density_z0_msun_mpc3(h0_kms_mpc=100.0)
        assert rho_100 / rho_50 == pytest.approx(4.0, rel=1e-12)

    @pytest.mark.parametrize("h0", [0.0, -67.66, math.nan, math.inf, -math.inf, True, False, 1e200])
    def test_critical_density_invalid_h0(self, h0: float) -> None:
        with pytest.raises(ValueError):
            critical_density_z0_msun_mpc3(h0_kms_mpc=h0)

    @pytest.mark.parametrize("omega", [0.0, 1e-4, PLANCK18_OMEGA_B, PLANCK18_OMEGA_M, 1.0])
    @pytest.mark.parametrize("h0", [PLANCK18_H0_KMS_MPC, 70.0, 100.0])
    def test_omega_density_round_trip(self, omega: float, h0: float) -> None:
        rho = comoving_density_from_omega_msun_mpc3(omega, h0_kms_mpc=h0)
        recovered = omega_from_comoving_density(rho, h0_kms_mpc=h0)
        assert recovered == pytest.approx(omega, rel=1e-13, abs=1e-15)

    def test_planck18_baryon_comoving_density(self) -> None:
        rho_b = comoving_density_from_omega_msun_mpc3(PLANCK18_OMEGA_B)
        # ~6.22e9 M_sun Mpc^-3 for Planck 2018
        assert rho_b == pytest.approx(6.22178e9, rel=1e-4)

    def test_zero_density_gives_zero_omega(self) -> None:
        assert omega_from_comoving_density(0.0) == 0.0
        assert comoving_density_from_omega_msun_mpc3(0.0) == 0.0

    @pytest.mark.parametrize("bad_val", [-1.0, math.nan, math.inf, True, False])
    def test_conversions_reject_invalid_values(self, bad_val: float) -> None:
        with pytest.raises(ValueError):
            omega_from_comoving_density(bad_val)
        with pytest.raises(ValueError):
            comoving_density_from_omega_msun_mpc3(bad_val)


class TestHaloBaryonBudget:
    """Tests for halo_baryon_budget and HaloBaryonBudget."""

    def test_lstar_cos_halos_budget(self) -> None:
        # Representative L* galaxy halo (Werk et al. 2014; Tumlinson et al. 2017)
        m_halo = 1.6e12
        m_star = 5.0e10
        m_ism = 1.0e10
        m_cgm_cool = 6.5e10
        m_cgm_hot = 4.0e10

        budget = halo_baryon_budget(
            m_halo_msun=m_halo,
            m_star_msun=m_star,
            m_ism_msun=m_ism,
            m_cgm_cool_msun=m_cgm_cool,
            m_cgm_hot_msun=m_cgm_hot,
        )
        assert isinstance(budget, HaloBaryonBudget)
        assert budget.m_baryon_cosmic_msun == pytest.approx(m_halo * PLANCK18_COSMIC_FB, rel=1e-12)
        assert budget.m_baryon_observed_msun == pytest.approx(1.65e11, rel=1e-12)
        assert budget.m_baryon_missing_msun == pytest.approx(
            budget.m_baryon_cosmic_msun - budget.m_baryon_observed_msun,
            rel=1e-12,
        )
        # Exact algebraic invariants
        assert (
            budget.f_star + budget.f_ism + budget.f_cgm_cool + budget.f_cgm_hot == budget.f_retained
        )
        assert budget.f_retained + budget.f_missing == 1.0
        assert budget.f_b_halo == pytest.approx(1.65e11 / m_halo, rel=1e-12)
        assert 0.0 < budget.f_retained < 1.0
        assert 0.0 < budget.f_missing < 1.0

    def test_zero_observed_baryons(self) -> None:
        budget = halo_baryon_budget(1.0e11, 0.0, 0.0, 0.0, 0.0)
        assert budget.m_baryon_observed_msun == 0.0
        assert budget.m_baryon_missing_msun == budget.m_baryon_cosmic_msun
        assert budget.f_star == 0.0
        assert budget.f_ism == 0.0
        assert budget.f_cgm_cool == 0.0
        assert budget.f_cgm_hot == 0.0
        assert budget.f_retained == 0.0
        assert budget.f_missing == 1.0
        assert budget.f_b_halo == 0.0

    def test_exact_cosmic_closure(self) -> None:
        m_halo = 1.0e14
        fb = 0.16
        m_cos = m_halo * fb
        budget = halo_baryon_budget(
            m_halo,
            0.1 * m_cos,
            0.05 * m_cos,
            0.05 * m_cos,
            0.8 * m_cos,
            cosmic_fb=fb,
        )
        assert (
            budget.f_star + budget.f_ism + budget.f_cgm_cool + budget.f_cgm_hot == budget.f_retained
        )
        assert budget.f_retained == pytest.approx(1.0, rel=1e-15)
        assert budget.f_missing == pytest.approx(0.0, abs=1e-15)
        assert budget.f_b_halo == pytest.approx(fb, rel=1e-15)

    def test_super_cosmic_retention_yields_negative_missing(self) -> None:
        budget = halo_baryon_budget(1.0e12, 1.0e11, 5.0e10, 5.0e10, 5.0e10, cosmic_fb=0.15)
        assert budget.f_retained > 1.0
        assert budget.f_missing < 0.0
        assert budget.m_baryon_missing_msun < 0.0
        assert (
            budget.f_star + budget.f_ism + budget.f_cgm_cool + budget.f_cgm_hot == budget.f_retained
        )
        assert budget.f_retained + budget.f_missing == pytest.approx(1.0, abs=1e-15)

    def test_budget_is_frozen(self) -> None:
        budget = halo_baryon_budget(1.0e12, 5.0e10, 1.0e10, 3.0e10, 2.0e10)
        with pytest.raises(FrozenInstanceError):
            budget.f_retained = 0.5  # type: ignore[misc]

    @pytest.mark.parametrize(
        "kwargs",
        [
            {"m_halo_msun": 0.0},
            {"m_halo_msun": -1.0e12},
            {"m_halo_msun": math.nan},
            {"m_halo_msun": True},
            {"m_star_msun": -1.0},
            {"m_ism_msun": -1.0},
            {"m_cgm_cool_msun": -1.0},
            {"m_cgm_hot_msun": -1.0},
            {"m_star_msun": False},
            {"m_ism_msun": math.inf},
            {"cosmic_fb": 0.0},
            {"cosmic_fb": -0.15},
            {"cosmic_fb": 1.01},
            {"cosmic_fb": True},
        ],
    )
    def test_invalid_inputs(self, kwargs: dict[str, float]) -> None:
        params: dict[str, float] = {
            "m_halo_msun": 1.0e12,
            "m_star_msun": 1.0e10,
            "m_ism_msun": 1.0e10,
            "m_cgm_cool_msun": 1.0e10,
            "m_cgm_hot_msun": 1.0e10,
            "cosmic_fb": 0.1574,
        }
        params.update(kwargs)
        with pytest.raises(ValueError):
            halo_baryon_budget(
                params["m_halo_msun"],
                params["m_star_msun"],
                params["m_ism_msun"],
                params["m_cgm_cool_msun"],
                params["m_cgm_hot_msun"],
                cosmic_fb=params["cosmic_fb"],
            )


class TestShull12BaryonCensusSummary:
    """Tests for shull12_baryon_census_summary."""

    def test_expected_keys_and_exact_unit_sum(self) -> None:
        census = shull12_baryon_census_summary()
        expected_keys = {
            "diffuse_lya_forest",
            "whim_ovi_bl_a",
            "galaxies_stars_ism",
            "icm_clusters",
            "cgm_halos",
            "unaccounted_missing",
        }
        assert set(census.keys()) == expected_keys
        assert sum(census.values()) == 1.0
        for value in census.values():
            assert 0.0 < value < 1.0

    def test_canonical_values(self) -> None:
        census = shull12_baryon_census_summary()
        assert census["diffuse_lya_forest"] == 0.28
        assert census["whim_ovi_bl_a"] == 0.25
        assert census["galaxies_stars_ism"] == 0.09
        assert census["icm_clusters"] == 0.04
        assert census["cgm_halos"] == 0.05
        assert census["unaccounted_missing"] == 0.29

    def test_returns_fresh_copy(self) -> None:
        first = shull12_baryon_census_summary()
        first["diffuse_lya_forest"] = 0.0
        second = shull12_baryon_census_summary()
        assert second["diffuse_lya_forest"] == 0.28


class TestGasDepletionFromBaryonClosure:
    """Tests for gas_depletion_from_baryon_closure."""

    def test_consistent_with_halo_baryon_budget(self) -> None:
        budget = halo_baryon_budget(1.6e12, 5.0e10, 1.0e10, 6.5e10, 4.0e10)
        f_eject = gas_depletion_from_baryon_closure(
            budget.f_star,
            budget.f_ism,
            budget.f_cgm_cool + budget.f_cgm_hot,
        )
        assert f_eject == pytest.approx(budget.f_missing, rel=1e-14, abs=1e-15)

    def test_boundary_cases(self) -> None:
        assert gas_depletion_from_baryon_closure(0.0, 0.0, 0.0) == 1.0
        assert gas_depletion_from_baryon_closure(0.2, 0.1, 0.7) == pytest.approx(0.0, abs=1e-15)
        assert gas_depletion_from_baryon_closure(0.5, 0.3, 0.4) == pytest.approx(-0.2, rel=1e-15)

    @pytest.mark.parametrize(
        ("f_star", "f_ism", "f_cgm"),
        [
            (-0.1, 0.1, 0.1),
            (0.1, -0.1, 0.1),
            (0.1, 0.1, -0.1),
            (math.nan, 0.1, 0.1),
            (0.1, math.inf, 0.1),
            (True, 0.1, 0.1),
            (0.1, False, 0.1),
            (0.1, 0.1, True),
        ],
    )
    def test_invalid_inputs(self, f_star: float, f_ism: float, f_cgm: float) -> None:
        with pytest.raises(ValueError):
            gas_depletion_from_baryon_closure(f_star, f_ism, f_cgm)
