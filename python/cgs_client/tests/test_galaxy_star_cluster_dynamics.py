"""Tests for star cluster internal dynamics (Spitzer+71, King+62, Ambartsumian+38)."""

from __future__ import annotations

import dataclasses
import math
from typing import Any

import pytest

import cgs_client.galaxy_star_cluster_dynamics as scd
from cgs_client.galaxy_star_cluster_dynamics import (
    DEFAULT_COULOMB_GAMMA,
    DEFAULT_CORE_COLLAPSE_RATIO,
    DEFAULT_EVAPORATION_FACTOR,
    DEFAULT_MEAN_STAR_MASS_MSUN,
    G_PC3_MSUN_MYR2,
    G_PC_MSUN_KMS2,
    SPITZER_RELAXATION_PREFACTOR,
    StarClusterDynamicsSummary,
    ambartsumian_evaporation_time_myr,
    cluster_escape_velocity_kms,
    cluster_virial_dispersion_kms,
    core_collapse_time_myr,
    king_concentration_c,
    mass_segregation_time_myr,
    spitzer_half_mass_relaxation_time_myr,
    summarize_star_cluster_dynamics,
)


class TestSpitzerHalfMassRelaxationTime:
    """Tests for spitzer_half_mass_relaxation_time_myr."""

    def test_canonical_globular_cluster_range(self) -> None:
        """A 1e5 M_sun, r_h = 3 pc globular cluster has t_rh ~ 100-1000 Myr."""
        t_rh = spitzer_half_mass_relaxation_time_myr(1e5, 3.0)
        assert 100.0 < t_rh < 1000.0
        # Exact analytical check: N = 2e5, ln(0.11 * 2e5) = ln(22000)
        n_stars = 1e5 / DEFAULT_MEAN_STAR_MASS_MSUN
        expected = (
            SPITZER_RELAXATION_PREFACTOR
            * n_stars
            / math.log(DEFAULT_COULOMB_GAMMA * n_stars)
            * math.sqrt(3.0**3 / (G_PC3_MSUN_MYR2 * 1e5))
        )
        assert t_rh == pytest.approx(expected, rel=1e-12)

    def test_radius_three_halves_scaling(self) -> None:
        """At fixed mass and IMF, t_rh scales strictly as r_h^(3/2)."""
        t1 = spitzer_half_mass_relaxation_time_myr(5e4, 2.0)
        t2 = spitzer_half_mass_relaxation_time_myr(5e4, 8.0)
        assert t2 / t1 == pytest.approx(4.0**1.5, rel=1e-12)

    def test_monotonic_in_mass_and_mean_star_mass(self) -> None:
        """More massive clusters relax slower; larger <m> accelerates relaxation."""
        t_low_m = spitzer_half_mass_relaxation_time_myr(1e4, 3.0)
        t_high_m = spitzer_half_mass_relaxation_time_myr(1e6, 3.0)
        assert t_high_m > t_low_m

        t_small_mean = spitzer_half_mass_relaxation_time_myr(1e5, 3.0, mean_star_mass_msun=0.3)
        t_large_mean = spitzer_half_mass_relaxation_time_myr(1e5, 3.0, mean_star_mass_msun=1.0)
        assert t_small_mean > t_large_mean

    def test_coulomb_gamma_variation(self) -> None:
        """Larger coulomb_gamma increases ln(gamma N), shortening t_rh."""
        t_g011 = spitzer_half_mass_relaxation_time_myr(1e5, 3.0, coulomb_gamma=0.11)
        t_g040 = spitzer_half_mass_relaxation_time_myr(1e5, 3.0, coulomb_gamma=0.4)
        assert t_g040 < t_g011

    @pytest.mark.parametrize(
        "kwargs",
        [
            {"m_cluster_msun": 1.0, "r_half_pc": 1.0, "mean_star_mass_msun": 0.5, "coulomb_gamma": 0.5},
            {"m_cluster_msun": 2.0, "r_half_pc": 1.0, "mean_star_mass_msun": 0.5, "coulomb_gamma": 0.11},
        ],
    )
    def test_rejects_non_positive_coulomb_log(self, kwargs: dict[str, float]) -> None:
        """Rejects gamma * N <= 1 (including exact equality gamma * N == 1)."""
        with pytest.raises(ValueError, match="must exceed 1.0"):
            spitzer_half_mass_relaxation_time_myr(**kwargs)

    @pytest.mark.parametrize("bad", [0.0, -10.0, float("nan"), float("inf"), float("-inf"), True, False, "1e5"])
    def test_rejects_invalid_inputs(self, bad: Any) -> None:
        with pytest.raises(ValueError):
            spitzer_half_mass_relaxation_time_myr(bad, 3.0)
        with pytest.raises(ValueError):
            spitzer_half_mass_relaxation_time_myr(1e5, bad)
        with pytest.raises(ValueError):
            spitzer_half_mass_relaxation_time_myr(1e5, 3.0, mean_star_mass_msun=bad)
        with pytest.raises(ValueError):
            spitzer_half_mass_relaxation_time_myr(1e5, 3.0, coulomb_gamma=bad)

    def test_overflow_raises_value_error(self) -> None:
        with pytest.raises(ValueError, match="overflowed or underflowed"):
            spitzer_half_mass_relaxation_time_myr(1e5, 1e250)


class TestCoreCollapseTime:
    """Tests for core_collapse_time_myr."""

    def test_default_multi_mass_and_equal_mass_ratios(self) -> None:
        t_rh = 500.0
        assert core_collapse_time_myr(t_rh) == pytest.approx(DEFAULT_CORE_COLLAPSE_RATIO * t_rh, rel=1e-12)
        assert core_collapse_time_myr(t_rh, ratio_cc=15.0) == pytest.approx(7500.0, rel=1e-12)

    @pytest.mark.parametrize("bad", [0.0, -1.0, float("nan"), float("inf"), True, False, None])
    def test_rejects_invalid_inputs(self, bad: Any) -> None:
        with pytest.raises(ValueError):
            core_collapse_time_myr(bad)
        with pytest.raises(ValueError):
            core_collapse_time_myr(100.0, ratio_cc=bad)


class TestMassSegregationTime:
    """Tests for mass_segregation_time_myr."""

    def test_massive_stars_sink_faster_than_t_rh(self) -> None:
        t_rh = 600.0
        t_seg_20msun = mass_segregation_time_myr(t_rh, 20.0)
        assert t_seg_20msun == pytest.approx((0.5 / 20.0) * t_rh, rel=1e-12)
        assert t_seg_20msun < t_rh

    def test_average_mass_star_equals_t_rh(self) -> None:
        t_rh = 420.0
        assert mass_segregation_time_myr(t_rh, 0.5, mean_star_mass_msun=0.5) == pytest.approx(t_rh, rel=1e-12)

    def test_inverse_mass_scaling(self) -> None:
        t_10 = mass_segregation_time_myr(500.0, 10.0)
        t_20 = mass_segregation_time_myr(500.0, 20.0)
        assert t_10 / t_20 == pytest.approx(2.0, rel=1e-12)

    @pytest.mark.parametrize("bad", [0.0, -0.5, float("nan"), float("inf"), True, False, "10"])
    def test_rejects_invalid_inputs(self, bad: Any) -> None:
        with pytest.raises(ValueError):
            mass_segregation_time_myr(bad, 10.0)
        with pytest.raises(ValueError):
            mass_segregation_time_myr(500.0, bad)
        with pytest.raises(ValueError):
            mass_segregation_time_myr(500.0, 10.0, mean_star_mass_msun=bad)


class TestKingConcentration:
    """Tests for king_concentration_c."""

    def test_typical_globular_cluster_concentration(self) -> None:
        c = king_concentration_c(30.0, 1.0)
        assert 0.5 < c < 2.5
        assert c == pytest.approx(math.log10(30.0), rel=1e-12)
        assert king_concentration_c(100.0, 1.0) == pytest.approx(2.0, rel=1e-12)

    def test_scale_invariance(self) -> None:
        assert king_concentration_c(45.0, 1.5) == pytest.approx(king_concentration_c(90.0, 3.0), rel=1e-12)

    def test_rejects_tidal_le_core(self) -> None:
        with pytest.raises(ValueError, match="strictly greater"):
            king_concentration_c(1.0, 1.0)
        with pytest.raises(ValueError, match="strictly greater"):
            king_concentration_c(0.5, 1.0)

    @pytest.mark.parametrize("bad", [0.0, -2.0, float("nan"), float("inf"), True, False])
    def test_rejects_invalid_inputs(self, bad: Any) -> None:
        with pytest.raises(ValueError):
            king_concentration_c(bad, 1.0)
        with pytest.raises(ValueError):
            king_concentration_c(30.0, bad)


class TestEscapeVelocityAndVirialDispersion:
    """Tests for cluster_escape_velocity_kms and cluster_virial_dispersion_kms."""

    @pytest.mark.parametrize(
        ("m_cl", "r_h"),
        [
            (1e3, 1.0),
            (1e5, 3.0),
            (1e6, 5.0),
            (5e6, 2.5),
        ],
    )
    def test_vesc_to_sigma_ratio_is_sqrt_15(self, m_cl: float, r_h: float) -> None:
        """v_esc / sigma_1D == sqrt(15) ~ 3.872983346 exactly across all clusters."""
        v_esc = cluster_escape_velocity_kms(m_cl, r_h)
        sigma_1d = cluster_virial_dispersion_kms(m_cl, r_h)
        assert v_esc == pytest.approx(math.sqrt(2.0 * G_PC_MSUN_KMS2 * m_cl / r_h), rel=1e-12)
        assert sigma_1d == pytest.approx(math.sqrt(G_PC_MSUN_KMS2 * m_cl / (7.5 * r_h)), rel=1e-12)
        assert v_esc / sigma_1d == pytest.approx(math.sqrt(15.0), rel=1e-12)

    def test_globular_cluster_velocities_physical_scale(self) -> None:
        """1e5 M_sun, r_h = 3 pc GC has sigma_1D ~ 4-5 km/s and v_esc ~ 16-18 km/s."""
        v_esc = cluster_escape_velocity_kms(1e5, 3.0)
        sigma_1d = cluster_virial_dispersion_kms(1e5, 3.0)
        assert 15.0 < v_esc < 20.0
        assert 4.0 < sigma_1d < 5.0

    @pytest.mark.parametrize("bad", [0.0, -5.0, float("nan"), float("inf"), True, False])
    def test_rejects_invalid_inputs(self, bad: Any) -> None:
        with pytest.raises(ValueError):
            cluster_escape_velocity_kms(bad, 3.0)
        with pytest.raises(ValueError):
            cluster_escape_velocity_kms(1e5, bad)
        with pytest.raises(ValueError):
            cluster_virial_dispersion_kms(bad, 3.0)
        with pytest.raises(ValueError):
            cluster_virial_dispersion_kms(1e5, bad)


class TestAmbartsumianEvaporationTime:
    """Tests for ambartsumian_evaporation_time_myr."""

    def test_default_and_custom_factor(self) -> None:
        t_rh = 500.0
        assert ambartsumian_evaporation_time_myr(t_rh) == pytest.approx(DEFAULT_EVAPORATION_FACTOR * t_rh, rel=1e-12)
        assert ambartsumian_evaporation_time_myr(t_rh, factor=100.0) == pytest.approx(50_000.0, rel=1e-12)

    @pytest.mark.parametrize("bad", [0.0, -10.0, float("nan"), float("inf"), True, False])
    def test_rejects_invalid_inputs(self, bad: Any) -> None:
        with pytest.raises(ValueError):
            ambartsumian_evaporation_time_myr(bad)
        with pytest.raises(ValueError):
            ambartsumian_evaporation_time_myr(500.0, factor=bad)


class TestSummarizeStarClusterDynamics:
    """Tests for StarClusterDynamicsSummary and summarize_star_cluster_dynamics."""

    def test_minimal_summary_and_immutability(self) -> None:
        summary = summarize_star_cluster_dynamics(1e5, 3.0)
        assert isinstance(summary, StarClusterDynamicsSummary)
        assert summary.n_stars == pytest.approx(2e5, rel=1e-12)
        assert summary.t_rh_myr == pytest.approx(spitzer_half_mass_relaxation_time_myr(1e5, 3.0), rel=1e-12)
        assert summary.t_cc_myr == pytest.approx(0.2 * summary.t_rh_myr, rel=1e-12)
        assert summary.t_evap_myr == pytest.approx(136.0 * summary.t_rh_myr, rel=1e-12)
        assert summary.v_esc_kms / summary.sigma_1d_kms == pytest.approx(math.sqrt(15.0), rel=1e-12)
        assert summary.t_seg_myr is None
        assert summary.king_concentration is None

        with pytest.raises(dataclasses.FrozenInstanceError):
            summary.t_rh_myr = 0.0  # type: ignore[misc]

    def test_full_summary_with_optional_diagnostics(self) -> None:
        summary = summarize_star_cluster_dynamics(
            1e5,
            3.0,
            tracer_star_mass_msun=10.0,
            r_tidal_pc=40.0,
            r_core_pc=1.0,
        )
        assert summary.t_seg_myr == pytest.approx(mass_segregation_time_myr(summary.t_rh_myr, 10.0), rel=1e-12)
        assert summary.king_concentration == pytest.approx(king_concentration_c(40.0, 1.0), rel=1e-12)

    def test_partial_king_radii_rejected(self) -> None:
        with pytest.raises(ValueError, match="both be provided or both be None"):
            summarize_star_cluster_dynamics(1e5, 3.0, r_tidal_pc=40.0)
        with pytest.raises(ValueError, match="both be provided or both be None"):
            summarize_star_cluster_dynamics(1e5, 3.0, r_core_pc=1.0)


def test_public_exports_complete() -> None:
    """Every symbol listed in __all__ exists on the module."""
    for name in scd.__all__:
        assert hasattr(scd, name), f"Missing exported symbol: {name}"
