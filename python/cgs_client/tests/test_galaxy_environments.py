"""Unit tests for cgs_client.galaxy_environments."""

from __future__ import annotations

from dataclasses import FrozenInstanceError
import math
import random
from typing import Any

import pytest

from cgs_client.galaxy_environments import (
    ABELL_RICHNESS_THRESHOLDS,
    G_MPC_KMS2_MSUN,
    MPC_PER_KMS_TO_GYR,
    EnvironmentDensitySummary,
    GroupDynamicsSummary,
    abell_richness_class,
    crossing_time_group_gyr,
    gapper_velocity_dispersion_kms,
    nth_neighbor_surface_density_mpc2,
    overdensity_delta,
    projected_harmonic_radius_mpc,
    virial_group_mass_msun,
)


# ---------------------------------------------------------------------------
# nth_neighbor_surface_density_mpc2
# ---------------------------------------------------------------------------


class TestNthNeighborSurfaceDensity:
    def test_default_fifth_neighbor(self) -> None:
        d5 = 1.0
        assert nth_neighbor_surface_density_mpc2(d5) == pytest.approx(5.0 / math.pi, rel=1e-12)

    @pytest.mark.parametrize("n_neighbors", [1, 3, 5, 10])
    def test_exact_formula_and_scaling(self, n_neighbors: int) -> None:
        d_n = 0.75
        expected = n_neighbors / (math.pi * d_n * d_n)
        assert nth_neighbor_surface_density_mpc2(d_n, n_neighbors=n_neighbors) == pytest.approx(
            expected, rel=1e-12
        )
        # Doubling d_N quarters Sigma_N.
        sigma_double = nth_neighbor_surface_density_mpc2(2.0 * d_n, n_neighbors=n_neighbors)
        assert sigma_double == pytest.approx(0.25 * expected, rel=1e-12)

    @pytest.mark.parametrize(
        "bad_d",
        [0.0, -0.5, math.nan, math.inf, -math.inf, True, False, "1.0"],
    )
    def test_invalid_distance_rejected(self, bad_d: Any) -> None:
        with pytest.raises(ValueError):
            nth_neighbor_surface_density_mpc2(bad_d)

    @pytest.mark.parametrize("bad_n", [0, -1, 2.5, True, False, "5"])
    def test_invalid_n_neighbors_rejected(self, bad_n: Any) -> None:
        with pytest.raises(ValueError):
            nth_neighbor_surface_density_mpc2(1.0, n_neighbors=bad_n)


# ---------------------------------------------------------------------------
# overdensity_delta
# ---------------------------------------------------------------------------


class TestOverdensityDelta:
    def test_empty_void_and_mean_density(self) -> None:
        assert overdensity_delta(0.0, 2.5) == -1.0
        assert overdensity_delta(2.5, 2.5) == 0.0

    def test_overdense_and_underdense(self) -> None:
        assert overdensity_delta(5.0, 2.5) == pytest.approx(1.0, rel=1e-12)
        assert overdensity_delta(0.625, 2.5) == pytest.approx(-0.75, rel=1e-12)
        assert overdensity_delta(250.0, 2.5) == pytest.approx(99.0, rel=1e-12)

    def test_scale_invariance(self) -> None:
        base = overdensity_delta(7.2, 1.8)
        scaled = overdensity_delta(7.2 * 1e4, 1.8 * 1e4)
        assert scaled == pytest.approx(base, rel=1e-12)

    @pytest.mark.parametrize("bad_local", [-1e-9, -5.0, math.nan, math.inf, True, False])
    def test_invalid_local_density(self, bad_local: Any) -> None:
        with pytest.raises(ValueError):
            overdensity_delta(bad_local, 1.0)

    @pytest.mark.parametrize("bad_mean", [0.0, -1.0, math.nan, math.inf, True, False])
    def test_invalid_mean_density(self, bad_mean: Any) -> None:
        with pytest.raises(ValueError):
            overdensity_delta(1.0, bad_mean)


# ---------------------------------------------------------------------------
# gapper_velocity_dispersion_kms
# ---------------------------------------------------------------------------


class TestGapperVelocityDispersion:
    def test_two_galaxies_exact(self) -> None:
        # For n=2: w_1 = 1, n(n-1) = 2 => sigma_G = sqrt(pi)/2 * |v2 - v1|
        sigma = gapper_velocity_dispersion_kms([1200.0, 1000.0])
        assert sigma == pytest.approx(0.5 * math.sqrt(math.pi) * 200.0, rel=1e-12)

    def test_four_galaxies_hand_calculated(self) -> None:
        # Sorted: [100, 150, 250, 400] -> gaps = [50, 100, 150], weights = [3, 4, 3]
        # sum(w_i g_i) = 3*50 + 4*100 + 3*150 = 150 + 400 + 450 = 1000
        # sigma_G = sqrt(pi) / (4*3) * 1000
        vels = [250.0, 100.0, 400.0, 150.0]
        expected = math.sqrt(math.pi) * 1000.0 / 12.0
        assert gapper_velocity_dispersion_kms(vels) == pytest.approx(expected, rel=1e-12)

    def test_identical_velocities_returns_zero(self) -> None:
        assert gapper_velocity_dispersion_kms([500.0, 500.0, 500.0, 500.0]) == 0.0

    def test_permutation_and_shift_invariance(self) -> None:
        vels = [105.0, -42.0, 310.0, 18.0, 220.0, -110.0]
        base = gapper_velocity_dispersion_kms(vels)
        assert gapper_velocity_dispersion_kms(list(reversed(vels))) == pytest.approx(base, rel=1e-12)
        for offset in (-5000.0, 123.45, 30_000.0):
            shifted = [v + offset for v in vels]
            assert gapper_velocity_dispersion_kms(shifted) == pytest.approx(base, rel=1e-11)

    @pytest.mark.parametrize("scale", [0.25, 3.5, -2.0, -0.5])
    def test_linear_scale_invariance(self, scale: float) -> None:
        vels = [12.0, -85.0, 190.0, 40.0, -15.0]
        base = gapper_velocity_dispersion_kms(vels)
        scaled = [scale * v for v in vels]
        assert gapper_velocity_dispersion_kms(scaled) == pytest.approx(abs(scale) * base, rel=1e-12)

    def test_gaussian_sample_convergence(self) -> None:
        rng = random.Random(1990)
        true_sigma = 350.0
        sample = [rng.gauss(15_000.0, true_sigma) for _ in range(2_500)]
        est = gapper_velocity_dispersion_kms(sample)
        assert est == pytest.approx(true_sigma, rel=0.03)

    @pytest.mark.parametrize(
        "bad_vels",
        [
            [],
            [100.0],
            "1234",
            b"1234",
            42,
            [100.0, math.nan],
            [100.0, math.inf],
            [100.0, -math.inf],
            [100.0, True],
            [False, 200.0],
        ],
    )
    def test_invalid_velocities_rejected(self, bad_vels: Any) -> None:
        with pytest.raises(ValueError):
            gapper_velocity_dispersion_kms(bad_vels)


# ---------------------------------------------------------------------------
# projected_harmonic_radius_mpc
# ---------------------------------------------------------------------------


class TestProjectedHarmonicRadius:
    def test_equal_separations(self) -> None:
        assert projected_harmonic_radius_mpc([0.4, 0.4, 0.4]) == pytest.approx(0.4, rel=1e-12)

    def test_exact_harmonic_mean_and_inequality(self) -> None:
        seps = [1.0, 2.0, 4.0]
        r_h = projected_harmonic_radius_mpc(seps)
        assert r_h == pytest.approx(12.0 / 7.0, rel=1e-12)
        geom_mean = (1.0 * 2.0 * 4.0) ** (1.0 / 3.0)
        arith_mean = sum(seps) / len(seps)
        assert r_h < geom_mean < arith_mean

    def test_linear_scaling(self) -> None:
        seps = [0.15, 0.35, 0.80, 1.20]
        r_h = projected_harmonic_radius_mpc(seps)
        assert projected_harmonic_radius_mpc([2.5 * r for r in seps]) == pytest.approx(
            2.5 * r_h, rel=1e-12
        )

    @pytest.mark.parametrize(
        "bad_seps",
        [
            [],
            "0.5",
            b"0.5",
            1.0,
            [0.0],
            [0.5, -0.2],
            [0.5, math.nan],
            [0.5, math.inf],
            [0.5, True],
        ],
    )
    def test_invalid_separations_rejected(self, bad_seps: Any) -> None:
        with pytest.raises(ValueError):
            projected_harmonic_radius_mpc(bad_seps)


# ---------------------------------------------------------------------------
# virial_group_mass_msun
# ---------------------------------------------------------------------------


class TestVirialGroupMass:
    def test_exact_formula_and_cluster_benchmark(self) -> None:
        sigma_v = 1000.0
        r_h = 1.0
        expected = (1.5 * math.pi) * (sigma_v**2 * r_h) / G_MPC_KMS2_MSUN
        m_vir = virial_group_mass_msun(sigma_v, r_h)
        assert m_vir == pytest.approx(expected, rel=1e-12)
        # Rich cluster: ~1.1e15 Msun
        assert 1.0e15 < m_vir < 1.2e15

    def test_poor_group_regime_and_scaling(self) -> None:
        m_group = virial_group_mass_msun(200.0, 0.3)
        assert 1.0e13 < m_group < 2.0e13
        # Quadratic in sigma_v, linear in R_H
        assert virial_group_mass_msun(400.0, 0.3) == pytest.approx(4.0 * m_group, rel=1e-12)
        assert virial_group_mass_msun(200.0, 0.6) == pytest.approx(2.0 * m_group, rel=1e-12)

    def test_zero_dispersion_gives_zero_mass(self) -> None:
        assert virial_group_mass_msun(0.0, 0.5) == 0.0

    @pytest.mark.parametrize("bad_sigma", [-1.0, math.nan, math.inf, True, False])
    def test_invalid_sigma_rejected(self, bad_sigma: Any) -> None:
        with pytest.raises(ValueError):
            virial_group_mass_msun(bad_sigma, 0.5)

    @pytest.mark.parametrize("bad_r", [0.0, -0.5, math.nan, math.inf, True, False])
    def test_invalid_radius_rejected(self, bad_r: Any) -> None:
        with pytest.raises(ValueError):
            virial_group_mass_msun(250.0, bad_r)


# ---------------------------------------------------------------------------
# crossing_time_group_gyr
# ---------------------------------------------------------------------------


class TestCrossingTimeGroupGyr:
    def test_canonical_benchmark(self) -> None:
        t_c = crossing_time_group_gyr(1.0, 1000.0)
        assert t_c == pytest.approx(0.97779222168, rel=1e-6)
        assert t_c == pytest.approx(0.978, abs=1e-3)
        assert t_c == pytest.approx(MPC_PER_KMS_TO_GYR / 1000.0, rel=1e-12)

    def test_scaling(self) -> None:
        base = crossing_time_group_gyr(0.5, 250.0)
        assert crossing_time_group_gyr(1.0, 250.0) == pytest.approx(2.0 * base, rel=1e-12)
        assert crossing_time_group_gyr(0.5, 500.0) == pytest.approx(0.5 * base, rel=1e-12)

    @pytest.mark.parametrize("bad_val", [0.0, -1.0, math.nan, math.inf, True, False])
    def test_invalid_inputs_rejected(self, bad_val: Any) -> None:
        with pytest.raises(ValueError):
            crossing_time_group_gyr(bad_val, 300.0)
        with pytest.raises(ValueError):
            crossing_time_group_gyr(0.5, bad_val)


# ---------------------------------------------------------------------------
# abell_richness_class
# ---------------------------------------------------------------------------


class TestAbellRichnessClass:
    @pytest.mark.parametrize(
        ("n_gal", "expected_class"),
        [
            (0, -1),
            (1, -1),
            (29, -1),
            (30, 0),
            (49, 0),
            (50, 1),
            (79, 1),
            (80, 2),
            (129, 2),
            (130, 3),
            (199, 3),
            (200, 4),
            (299, 4),
            (300, 5),
            (1000, 5),
        ],
    )
    def test_all_boundaries(self, n_gal: int, expected_class: int) -> None:
        assert abell_richness_class(n_gal) == expected_class

    def test_thresholds_constant_consistent(self) -> None:
        for threshold, expected in ABELL_RICHNESS_THRESHOLDS:
            assert abell_richness_class(threshold) == expected
            assert abell_richness_class(threshold - 1) == expected - 1

    @pytest.mark.parametrize("bad_n", [-1, -30, 30.0, 49.5, True, False, "50"])
    def test_invalid_galaxy_count_rejected(self, bad_n: Any) -> None:
        with pytest.raises(ValueError):
            abell_richness_class(bad_n)


# ---------------------------------------------------------------------------
# Frozen summary dataclasses
# ---------------------------------------------------------------------------


class TestSummaryDataclasses:
    def test_environment_density_summary_without_mean(self) -> None:
        summary = EnvironmentDensitySummary.from_neighbor_distance(0.5, n_neighbors=5)
        assert summary.n_neighbors == 5
        assert summary.d_n_mpc == 0.5
        assert summary.sigma_n_mpc2 == pytest.approx(5.0 / (math.pi * 0.25), rel=1e-12)
        assert summary.mean_density_mpc2 is None
        assert summary.overdensity_delta is None
        with pytest.raises(FrozenInstanceError):
            summary.d_n_mpc = 1.0  # type: ignore[misc]

    def test_environment_density_summary_with_mean(self) -> None:
        summary = EnvironmentDensitySummary.from_neighbor_distance(
            1.0,
            n_neighbors=5,
            mean_density_mpc2=5.0 / math.pi,
        )
        assert summary.overdensity_delta == pytest.approx(0.0, abs=1e-12)

    def test_environment_density_summary_validation(self) -> None:
        with pytest.raises(ValueError):
            EnvironmentDensitySummary(
                n_neighbors=5,
                d_n_mpc=1.0,
                sigma_n_mpc2=1.0,
                mean_density_mpc2=None,
                overdensity_delta=0.5,
            )
        with pytest.raises(ValueError):
            EnvironmentDensitySummary(
                n_neighbors=5,
                d_n_mpc=1.0,
                sigma_n_mpc2=1.0,
                mean_density_mpc2=1.0,
                overdensity_delta=None,
            )
        with pytest.raises(ValueError):
            EnvironmentDensitySummary(
                n_neighbors=5,
                d_n_mpc=1.0,
                sigma_n_mpc2=1.0,
                mean_density_mpc2=1.0,
                overdensity_delta=-1.5,
            )

    def test_group_dynamics_summary_factory(self) -> None:
        vels = [1000.0, 1180.0, 890.0, 1320.0, 950.0]
        seps = [0.2, 0.35, 0.45, 0.5, 0.6]
        summary = GroupDynamicsSummary.from_group_observables(vels, seps, n_richness_galaxies=65)
        assert summary.n_members == 5
        assert summary.sigma_v_kms == pytest.approx(gapper_velocity_dispersion_kms(vels), rel=1e-12)
        assert summary.r_harmonic_mpc == pytest.approx(projected_harmonic_radius_mpc(seps), rel=1e-12)
        assert summary.virial_mass_msun == pytest.approx(
            virial_group_mass_msun(summary.sigma_v_kms, summary.r_harmonic_mpc),
            rel=1e-12,
        )
        assert summary.crossing_time_gyr == pytest.approx(
            crossing_time_group_gyr(summary.r_harmonic_mpc, summary.sigma_v_kms),
            rel=1e-12,
        )
        assert summary.abell_richness == 1
        with pytest.raises(FrozenInstanceError):
            summary.abell_richness = 2  # type: ignore[misc]

    def test_group_dynamics_summary_zero_dispersion(self) -> None:
        summary = GroupDynamicsSummary.from_group_observables([500.0, 500.0, 500.0], [0.3, 0.6])
        assert summary.sigma_v_kms == 0.0
        assert summary.virial_mass_msun == 0.0
        assert summary.crossing_time_gyr is None
        assert summary.abell_richness == -1

    def test_group_dynamics_summary_validation(self) -> None:
        with pytest.raises(ValueError):
            GroupDynamicsSummary(
                n_members=3,
                sigma_v_kms=0.0,
                r_harmonic_mpc=0.5,
                virial_mass_msun=0.0,
                crossing_time_gyr=1.0,
                abell_richness=-1,
            )
        with pytest.raises(ValueError):
            GroupDynamicsSummary(
                n_members=3,
                sigma_v_kms=200.0,
                r_harmonic_mpc=0.5,
                virial_mass_msun=1e13,
                crossing_time_gyr=None,
                abell_richness=-1,
            )
        with pytest.raises(ValueError):
            GroupDynamicsSummary(
                n_members=3,
                sigma_v_kms=200.0,
                r_harmonic_mpc=0.5,
                virial_mass_msun=1e13,
                crossing_time_gyr=2.0,
                abell_richness=6,
            )
