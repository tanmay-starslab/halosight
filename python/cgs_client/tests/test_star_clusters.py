"""Unit tests for pure-Python star-cluster relaxation and Plummer-sphere dynamics."""

from __future__ import annotations

import math
from typing import Any

import pytest

from cgs_client import cosmology_utils, orbital_dynamics, star_clusters, units
from cgs_client.star_clusters import (
    DEFAULT_GAMMA_COULOMB,
    DEFAULT_MEAN_STAR_MASS_MSUN,
    G_PC_KMS2_MSUN,
    MIN_RELAXATION_N_STARS,
    PC_PER_KMS_TO_GYR,
    PC_PER_KMS_TO_MYR,
    PLUMMER_HALF_MASS_RATIO,
    SPITZER87_PREFACTOR,
    cluster_crossing_time_myr,
    plummer_1d_velocity_dispersion_kms,
    plummer_density_msun_pc3,
    plummer_enclosed_mass_msun,
    spitzer87_half_mass_relaxation_gyr,
)


class _FakeNumpyBool(int):
    """Minimal stand-in mimicking ``numpy.bool_`` without requiring NumPy."""


_FakeNumpyBool.__name__ = "bool_"


def _simpson_integrate_plummer_mass(
    r_max_pc: float,
    m_total_msun: float,
    a_pc: float,
    n_intervals: int = 2000,
) -> float:
    """Composite Simpson integration of 4 * pi * r^2 * rho(r) from 0 to r_max."""
    h = r_max_pc / float(n_intervals)
    total = 0.0
    for i in range(n_intervals + 1):
        r = i * h
        integrand = 4.0 * math.pi * r * r * plummer_density_msun_pc3(r, m_total_msun, a_pc)
        if i == 0 or i == n_intervals:
            weight = 1.0
        elif i % 2 == 1:
            weight = 4.0
        else:
            weight = 2.0
        total += weight * integrand
    return total * (h / 3.0)


# ---------------------------------------------------------------------------
# Constants & module API consistency
# ---------------------------------------------------------------------------


class TestConstantsAndExports:
    def test_constants_match_sibling_modules(self) -> None:
        assert G_PC_KMS2_MSUN == pytest.approx(1.0e3 * cosmology_utils.G_KPC_KMS2_MSUN, rel=1e-15)
        expected_pc_per_kms_to_gyr = units.PC_CM / (units.KM_CM * units.GYR_S)
        assert PC_PER_KMS_TO_GYR == pytest.approx(expected_pc_per_kms_to_gyr, rel=1e-14)
        assert PC_PER_KMS_TO_MYR == pytest.approx(1.0e3 * PC_PER_KMS_TO_GYR, rel=1e-15)
        assert PC_PER_KMS_TO_MYR == pytest.approx(orbital_dynamics.KPC_PER_KMS_TO_GYR, rel=1e-15)
        assert PLUMMER_HALF_MASS_RATIO == pytest.approx(1.3047660265041277, rel=1e-12)
        assert SPITZER87_PREFACTOR == 0.138
        assert DEFAULT_MEAN_STAR_MASS_MSUN == 0.5
        assert DEFAULT_GAMMA_COULOMB == 0.11
        assert MIN_RELAXATION_N_STARS == 10

    def test_all_exports_exist(self) -> None:
        for name in star_clusters.__all__:
            assert hasattr(star_clusters, name)


# ---------------------------------------------------------------------------
# Plummer density & enclosed mass
# ---------------------------------------------------------------------------


class TestPlummerDensityAndMass:
    def test_central_density_and_radial_profile(self) -> None:
        m_total = 1.0e5
        a_pc = 2.5
        rho_0 = plummer_density_msun_pc3(0.0, m_total, a_pc)
        expected_rho_0 = (3.0 * m_total) / (4.0 * math.pi * a_pc**3)
        assert isinstance(rho_0, float)
        assert rho_0 == pytest.approx(expected_rho_0, rel=1e-15)

        # At r = a: (1 + 1)^(-5/2) = 2^(-5/2)
        rho_a = plummer_density_msun_pc3(a_pc, m_total, a_pc)
        assert rho_a == pytest.approx(rho_0 * math.pow(2.0, -2.5), rel=1e-15)

        # Strictly decreasing with radius
        radii = (0.0, 0.5, 1.0, 2.5, 5.0, 20.0)
        densities = [plummer_density_msun_pc3(r, m_total, a_pc) for r in radii]
        assert all(x > y > 0.0 for x, y in zip(densities, densities[1:]))

        # Asymptotic r^-5 falloff for r >> a
        rho_far = plummer_density_msun_pc3(1000.0 * a_pc, m_total, a_pc)
        rho_far2 = plummer_density_msun_pc3(2000.0 * a_pc, m_total, a_pc)
        assert rho_far / rho_far2 == pytest.approx(32.0, rel=1e-5)

    @pytest.mark.parametrize("r_over_a", [0.25, 0.5, 1.0, PLUMMER_HALF_MASS_RATIO, 3.0, 10.0])
    def test_numerical_volume_integral_matches_enclosed_mass(self, r_over_a: float) -> None:
        m_total = 2.5e5
        a_pc = 2.0
        r_max = r_over_a * a_pc
        m_numeric = _simpson_integrate_plummer_mass(r_max, m_total, a_pc, n_intervals=2000)
        m_analytic = plummer_enclosed_mass_msun(r_max, m_total, a_pc)
        assert m_numeric == pytest.approx(m_analytic, rel=1e-8)

    def test_exact_plummer_half_mass_radius(self) -> None:
        m_total = 1.0e6
        a_pc = 3.2
        r_half = PLUMMER_HALF_MASS_RATIO * a_pc
        assert r_half / a_pc == pytest.approx(1.30477, rel=1e-5)
        m_half = plummer_enclosed_mass_msun(r_half, m_total, a_pc)
        assert isinstance(m_half, float)
        assert m_half == pytest.approx(0.5 * m_total, rel=1e-14)

    def test_enclosed_mass_limits_and_overflow_safety(self) -> None:
        m_total = 5.0e4
        a_pc = 1.5
        assert plummer_enclosed_mass_msun(0.0, m_total, a_pc) == 0.0
        assert plummer_enclosed_mass_msun(1.0e6 * a_pc, m_total, a_pc) == pytest.approx(
            m_total, rel=1e-11
        )
        # Very large r/a must not overflow r^3 or (r^2 + a^2)^(3/2)
        m_huge = plummer_enclosed_mass_msun(1.0e200, m_total, a_pc)
        assert math.isfinite(m_huge)
        assert m_huge == pytest.approx(m_total, rel=1e-15)

        rho_huge = plummer_density_msun_pc3(1.0e200, m_total, a_pc)
        assert math.isfinite(rho_huge)
        assert rho_huge == 0.0


# ---------------------------------------------------------------------------
# Isotropic Plummer 1D velocity dispersion
# ---------------------------------------------------------------------------


class TestPlummerVelocityDispersion:
    def test_central_dispersion_and_radial_scaling(self) -> None:
        m_total = 1.0e5
        a_pc = 2.0
        sigma_0 = plummer_1d_velocity_dispersion_kms(0.0, m_total, a_pc)
        expected_sigma_0 = math.sqrt(G_PC_KMS2_MSUN * m_total / (6.0 * a_pc))
        assert isinstance(sigma_0, float)
        assert sigma_0 == pytest.approx(expected_sigma_0, rel=1e-15)
        assert sigma_0 == pytest.approx(5.9867, rel=1e-4)

        # sigma_1d(r) / sigma_1d(0) = (1 + r^2 / a^2)^(-1/4)
        for r_over_a in (0.5, 1.0, 2.0, 5.0):
            sigma_r = plummer_1d_velocity_dispersion_kms(r_over_a * a_pc, m_total, a_pc)
            expected = sigma_0 * math.pow(1.0 + r_over_a * r_over_a, -0.25)
            assert sigma_r == pytest.approx(expected, rel=1e-15)

    def test_isotropic_jeans_equation_consistency(self) -> None:
        # Verify (1 / rho) * d(rho * sigma_1d^2) / dr == -G * M(r) / r^2
        m_total = 3.0e5
        a_pc = 2.5
        r = 3.0
        eps = 1.0e-5
        p_plus = (
            plummer_density_msun_pc3(r + eps, m_total, a_pc)
            * plummer_1d_velocity_dispersion_kms(r + eps, m_total, a_pc) ** 2
        )
        p_minus = (
            plummer_density_msun_pc3(r - eps, m_total, a_pc)
            * plummer_1d_velocity_dispersion_kms(r - eps, m_total, a_pc) ** 2
        )
        dp_dr = (p_plus - p_minus) / (2.0 * eps)
        lhs = dp_dr / plummer_density_msun_pc3(r, m_total, a_pc)
        rhs = -G_PC_KMS2_MSUN * plummer_enclosed_mass_msun(r, m_total, a_pc) / (r * r)
        assert lhs == pytest.approx(rhs, rel=1e-8)

    def test_mass_and_scale_radius_scaling(self) -> None:
        s0 = plummer_1d_velocity_dispersion_kms(2.0, 1.0e5, 2.0)
        # 4x mass => 2x dispersion
        assert plummer_1d_velocity_dispersion_kms(2.0, 4.0e5, 2.0) == pytest.approx(
            2.0 * s0, rel=1e-15
        )
        # 4x radius and scale radius => 0.5x dispersion
        assert plummer_1d_velocity_dispersion_kms(8.0, 1.0e5, 8.0) == pytest.approx(
            0.5 * s0, rel=1e-15
        )


# ---------------------------------------------------------------------------
# Spitzer (1987) half-mass relaxation time & cluster crossing time
# ---------------------------------------------------------------------------


class TestSpitzer87RelaxationAndCrossingTime:
    def test_canonical_globular_cluster_benchmark(self) -> None:
        # Typical globular cluster: N = 1e5, r_h = 3 pc, m_bar = 0.5 Msun => ~0.514 Gyr
        t_rh = spitzer87_half_mass_relaxation_gyr(100_000, 3.0, 0.5)
        assert isinstance(t_rh, float)
        assert 0.4 < t_rh < 0.6
        assert t_rh == pytest.approx(0.5138, rel=1e-3)

        # Default arguments match explicit defaults
        assert spitzer87_half_mass_relaxation_gyr(100_000, 3.0) == pytest.approx(t_rh, rel=1e-15)
        assert spitzer87_half_mass_relaxation_gyr(
            100_000,
            3.0,
            DEFAULT_MEAN_STAR_MASS_MSUN,
            gamma_coulomb=DEFAULT_GAMMA_COULOMB,
        ) == pytest.approx(t_rh, rel=1e-15)

    def test_spitzer87_scaling_laws(self) -> None:
        t0 = spitzer87_half_mass_relaxation_gyr(100_000, 3.0, 0.5, gamma_coulomb=0.11)
        # t_rh proportional to r_h^(3/2): 4x r_h => 8x t_rh
        assert spitzer87_half_mass_relaxation_gyr(100_000, 12.0, 0.5) == pytest.approx(
            8.0 * t0, rel=1e-15
        )
        # t_rh proportional to m_bar^(-1/2): 4x m_bar => 0.5x t_rh
        assert spitzer87_half_mass_relaxation_gyr(100_000, 3.0, 2.0) == pytest.approx(
            0.5 * t0, rel=1e-15
        )
        # t_rh proportional to 1 / ln(gamma * N)
        t_gamma04 = spitzer87_half_mass_relaxation_gyr(100_000, 3.0, 0.5, gamma_coulomb=0.4)
        expected_ratio = math.log(0.11 * 100_000) / math.log(0.4 * 100_000)
        assert t_gamma04 / t0 == pytest.approx(expected_ratio, rel=1e-15)

    def test_spitzer87_min_n_stars_and_keyword_only_gamma(self) -> None:
        t_min = spitzer87_half_mass_relaxation_gyr(MIN_RELAXATION_N_STARS, 1.0, 0.5)
        assert math.isfinite(t_min)
        assert t_min > 0.0

        with pytest.raises(TypeError):
            spitzer87_half_mass_relaxation_gyr(100_000, 3.0, 0.5, 0.11)  # type: ignore[misc]

    def test_cluster_crossing_time_benchmark_and_consistency(self) -> None:
        assert cluster_crossing_time_myr(1.0, 1.0) == pytest.approx(PC_PER_KMS_TO_MYR, rel=1e-15)

        t_cr = cluster_crossing_time_myr(3.0, 6.0)
        assert isinstance(t_cr, float)
        assert t_cr == pytest.approx(0.488896, rel=1e-5)

        # Scaling: linear in r_half, inverse in sigma_1d
        assert cluster_crossing_time_myr(6.0, 6.0) == pytest.approx(2.0 * t_cr, rel=1e-15)
        assert cluster_crossing_time_myr(3.0, 12.0) == pytest.approx(0.5 * t_cr, rel=1e-15)

        # Consistent with orbital_dynamics.crossing_time_gyr (1 kpc = 1000 pc, 1 Gyr = 1000 Myr)
        assert t_cr == pytest.approx(
            1.0e3 * orbital_dynamics.crossing_time_gyr(3.0e-3, 6.0), rel=1e-15
        )

        # Relaxation time >> crossing time for a rich globular cluster
        t_rh_myr = 1.0e3 * spitzer87_half_mass_relaxation_gyr(100_000, 3.0, 0.5)
        assert t_rh_myr > 100.0 * t_cr


# ---------------------------------------------------------------------------
# Input validation & domain guards
# ---------------------------------------------------------------------------


_BAD_POSITIVE_VALUES: tuple[Any, ...] = (
    0.0,
    -0.0,
    -1.0,
    -1e-12,
    float("nan"),
    float("inf"),
    float("-inf"),
    True,
    False,
    _FakeNumpyBool(1),
    None,
    "3.0",
    1.0 + 0.0j,
)

_BAD_NON_NEGATIVE_VALUES: tuple[Any, ...] = (
    -1.0,
    -1e-12,
    float("nan"),
    float("inf"),
    float("-inf"),
    True,
    False,
    _FakeNumpyBool(1),
    None,
    "0.0",
    1.0 + 0.0j,
)

_BAD_N_STARS_VALUES: tuple[Any, ...] = (
    -100,
    0,
    1,
    9,
    10.0,
    100.5,
    float("nan"),
    float("inf"),
    True,
    False,
    _FakeNumpyBool(1),
    None,
    "1000",
    100 + 0j,
)


class TestValidationGuards:
    @pytest.mark.parametrize("bad", _BAD_NON_NEGATIVE_VALUES)
    def test_plummer_functions_reject_invalid_radius(self, bad: Any) -> None:
        with pytest.raises(ValueError):
            plummer_density_msun_pc3(bad, 1.0e5, 2.0)
        with pytest.raises(ValueError):
            plummer_enclosed_mass_msun(bad, 1.0e5, 2.0)
        with pytest.raises(ValueError):
            plummer_1d_velocity_dispersion_kms(bad, 1.0e5, 2.0)

    @pytest.mark.parametrize("bad", _BAD_POSITIVE_VALUES)
    def test_plummer_functions_reject_invalid_mass_and_scale(self, bad: Any) -> None:
        for fn in (
            plummer_density_msun_pc3,
            plummer_enclosed_mass_msun,
            plummer_1d_velocity_dispersion_kms,
        ):
            with pytest.raises(ValueError):
                fn(1.0, bad, 2.0)
            with pytest.raises(ValueError):
                fn(1.0, 1.0e5, bad)

    @pytest.mark.parametrize("bad_n", _BAD_N_STARS_VALUES)
    def test_spitzer87_rejects_invalid_n_stars(self, bad_n: Any) -> None:
        with pytest.raises(ValueError):
            spitzer87_half_mass_relaxation_gyr(bad_n, 3.0, 0.5)

    @pytest.mark.parametrize("bad", _BAD_POSITIVE_VALUES)
    def test_spitzer87_rejects_invalid_float_args(self, bad: Any) -> None:
        with pytest.raises(ValueError):
            spitzer87_half_mass_relaxation_gyr(100_000, bad, 0.5)
        with pytest.raises(ValueError):
            spitzer87_half_mass_relaxation_gyr(100_000, 3.0, bad)
        with pytest.raises(ValueError):
            spitzer87_half_mass_relaxation_gyr(100_000, 3.0, 0.5, gamma_coulomb=bad)

    def test_spitzer87_rejects_non_positive_coulomb_log(self) -> None:
        # gamma * N <= 1 => ln(gamma * N) <= 0
        with pytest.raises(ValueError, match="gamma_coulomb \\* n_stars"):
            spitzer87_half_mass_relaxation_gyr(10, 3.0, 0.5, gamma_coulomb=0.1)
        with pytest.raises(ValueError, match="gamma_coulomb \\* n_stars"):
            spitzer87_half_mass_relaxation_gyr(10, 3.0, 0.5, gamma_coulomb=0.05)

    @pytest.mark.parametrize("bad", _BAD_POSITIVE_VALUES)
    def test_cluster_crossing_time_rejects_invalid_inputs(self, bad: Any) -> None:
        with pytest.raises(ValueError):
            cluster_crossing_time_myr(bad, 6.0)
        with pytest.raises(ValueError):
            cluster_crossing_time_myr(3.0, bad)
