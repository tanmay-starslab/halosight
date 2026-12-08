"""Unit tests for pure-Python galactic orbital dynamics and dynamical-timescale utilities."""

from __future__ import annotations

import math
from typing import Any

import pytest

from cgs_client import cosmology_utils, orbital_dynamics, units
from cgs_client.orbital_dynamics import (
    DEFAULT_COULOMB_LN,
    DYNAMICAL_FRICTION_PREFACTOR,
    G_KPC_KMS2_MSUN,
    KPC_PER_KMS_TO_GYR,
    circular_orbital_period_gyr,
    crossing_time_gyr,
    dynamical_friction_time_gyr,
    epicyclic_frequency_kappa_kms_kpc,
    jacobi_tidal_radius_kpc,
    virial_mass_wolf10_msun,
)


class _FakeNumpyBool(int):
    """Minimal stand-in mimicking ``numpy.bool_`` without requiring NumPy."""


_FakeNumpyBool.__name__ = "bool_"


# ---------------------------------------------------------------------------
# Constants & module API consistency
# ---------------------------------------------------------------------------


class TestConstantsAndExports:
    def test_constants_match_sibling_modules(self) -> None:
        assert G_KPC_KMS2_MSUN == pytest.approx(cosmology_utils.G_KPC_KMS2_MSUN, rel=1e-15)
        expected_kpc_per_kms_to_gyr = units.KPC_CM / (units.KM_CM * units.GYR_S)
        assert KPC_PER_KMS_TO_GYR == pytest.approx(expected_kpc_per_kms_to_gyr, rel=1e-14)
        assert KPC_PER_KMS_TO_GYR == pytest.approx(0.977_792_22, rel=1e-7)
        assert DEFAULT_COULOMB_LN == 3.0
        assert DYNAMICAL_FRICTION_PREFACTOR == 1.17

    def test_all_exports_exist(self) -> None:
        for name in orbital_dynamics.__all__:
            assert hasattr(orbital_dynamics, name)


# ---------------------------------------------------------------------------
# Orbital period & crossing time
# ---------------------------------------------------------------------------


class TestOrbitalAndCrossingTimes:
    def test_milky_way_solar_orbital_period(self) -> None:
        # Milky Way Sun: r = 8.2 kpc, v_c = 230 km/s => T_orb ~ 0.219 Gyr (~0.22 Gyr)
        t_sun = circular_orbital_period_gyr(8.2, 230.0)
        assert isinstance(t_sun, float)
        assert t_sun == pytest.approx(0.219023, rel=1e-4)
        assert t_sun == pytest.approx(0.22, abs=2e-3)

    def test_orbital_period_is_two_pi_times_crossing_time(self) -> None:
        for r_kpc, v_kms in ((1.0, 100.0), (8.2, 230.0), (200.0, 180.0), (1000.0, 1200.0)):
            t_orb = circular_orbital_period_gyr(r_kpc, v_kms)
            t_cross = crossing_time_gyr(r_kpc, v_kms)
            assert t_orb == pytest.approx(2.0 * math.pi * t_cross, rel=1e-15)

    def test_crossing_time_unit_benchmark_and_scaling(self) -> None:
        assert crossing_time_gyr(1.0, 1.0) == pytest.approx(KPC_PER_KMS_TO_GYR, rel=1e-15)
        t0 = crossing_time_gyr(50.0, 200.0)
        assert crossing_time_gyr(150.0, 200.0) == pytest.approx(3.0 * t0, rel=1e-15)
        assert crossing_time_gyr(50.0, 400.0) == pytest.approx(0.5 * t0, rel=1e-15)

    def test_orbital_period_scaling_and_int_inputs(self) -> None:
        t0 = circular_orbital_period_gyr(10, 200)
        assert isinstance(t0, float)
        assert circular_orbital_period_gyr(20.0, 200.0) == pytest.approx(2.0 * t0, rel=1e-15)
        assert circular_orbital_period_gyr(10.0, 100.0) == pytest.approx(2.0 * t0, rel=1e-15)


# ---------------------------------------------------------------------------
# Jacobi tidal radius
# ---------------------------------------------------------------------------


class TestJacobiTidalRadius:
    def test_exact_formula_and_special_point(self) -> None:
        r_orbit = 50.0
        m_sat = 1.0e8
        m_host = 5.0e11
        expected = r_orbit * math.pow(m_sat / (3.0 * m_host), 1.0 / 3.0)
        r_t = jacobi_tidal_radius_kpc(r_orbit, m_sat, m_host)
        assert isinstance(r_t, float)
        assert r_t == pytest.approx(expected, rel=1e-15)
        assert r_t == pytest.approx(2.0274, rel=1e-4)

        # When m_sat = 3 * m_host, (m_sat / (3 * m_host))^(1/3) == 1 => r_t == r_orbit
        assert jacobi_tidal_radius_kpc(25.0, 3.0e10, 1.0e10) == pytest.approx(25.0, rel=1e-15)

    def test_scaling_laws(self) -> None:
        r0 = jacobi_tidal_radius_kpc(100.0, 1.0e8, 1.0e12)
        # r_t proportional to R
        assert jacobi_tidal_radius_kpc(250.0, 1.0e8, 1.0e12) == pytest.approx(2.5 * r0, rel=1e-15)
        # r_t proportional to m_sat^(1/3): 8x mass => 2x tidal radius
        assert jacobi_tidal_radius_kpc(100.0, 8.0e8, 1.0e12) == pytest.approx(2.0 * r0, rel=1e-15)
        # r_t proportional to M_host^(-1/3): 8x host mass => 0.5x tidal radius
        assert jacobi_tidal_radius_kpc(100.0, 1.0e8, 8.0e12) == pytest.approx(0.5 * r0, rel=1e-15)


# ---------------------------------------------------------------------------
# Chandrasekhar dynamical friction timescale
# ---------------------------------------------------------------------------


class TestDynamicalFrictionTime:
    def test_binney_tremaine_eq_8_13_benchmark(self) -> None:
        # Binney & Tremaine (2008, Eq. 8.13): for SIS (v_c = sqrt(2) * sigma),
        # sigma = 200 km/s, r_i = 5 kpc, M = 1e8 Msun, ln(Lambda) = 1 => ~19 Gyr (~18.81 Gyr).
        v_c = math.sqrt(2.0) * 200.0
        t_df = dynamical_friction_time_gyr(5.0, v_c, 1.0e8, coulomb_ln=1.0)
        assert isinstance(t_df, float)
        assert t_df == pytest.approx(18.81, rel=2e-3)

        # Default coulomb_ln equals DEFAULT_COULOMB_LN (3.0)
        assert dynamical_friction_time_gyr(10.0, 220.0, 1.0e9) == pytest.approx(
            dynamical_friction_time_gyr(10.0, 220.0, 1.0e9, coulomb_ln=DEFAULT_COULOMB_LN),
            rel=1e-15,
        )

    def test_scaling_laws(self) -> None:
        t0 = dynamical_friction_time_gyr(10.0, 200.0, 1.0e9, coulomb_ln=3.0)
        # t_df proportional to r^2
        assert dynamical_friction_time_gyr(20.0, 200.0, 1.0e9, coulomb_ln=3.0) == pytest.approx(
            4.0 * t0, rel=1e-15
        )
        # t_df proportional to v_c
        assert dynamical_friction_time_gyr(10.0, 400.0, 1.0e9, coulomb_ln=3.0) == pytest.approx(
            2.0 * t0, rel=1e-15
        )
        # t_df proportional to m_sat^-1
        assert dynamical_friction_time_gyr(10.0, 200.0, 2.0e9, coulomb_ln=3.0) == pytest.approx(
            0.5 * t0, rel=1e-15
        )
        # t_df proportional to (ln Lambda)^-1
        assert dynamical_friction_time_gyr(10.0, 200.0, 1.0e9, coulomb_ln=6.0) == pytest.approx(
            0.5 * t0, rel=1e-15
        )

    def test_coulomb_ln_is_keyword_only(self) -> None:
        with pytest.raises(TypeError):
            dynamical_friction_time_gyr(10.0, 200.0, 1.0e9, 3.0)  # type: ignore[misc]


# ---------------------------------------------------------------------------
# Wolf et al. (2010) half-light virial mass estimator
# ---------------------------------------------------------------------------


class TestVirialMassWolf10:
    def test_dsph_benchmark_and_exact_formula(self) -> None:
        # Typical Milky Way dSph: R_e = 0.5 kpc, sigma_los = 10 km/s => M_{1/2} ~ 4.65e7 Msun
        r_half = 0.5
        sigma = 10.0
        m_half = virial_mass_wolf10_msun(r_half, sigma)
        expected = 4.0 * sigma * sigma * r_half / G_KPC_KMS2_MSUN
        assert isinstance(m_half, float)
        assert m_half == pytest.approx(expected, rel=1e-15)
        assert m_half == pytest.approx(4.6502e7, rel=1e-4)

    def test_scaling_laws(self) -> None:
        m0 = virial_mass_wolf10_msun(0.5, 10.0)
        # M_{1/2} proportional to r_half
        assert virial_mass_wolf10_msun(1.5, 10.0) == pytest.approx(3.0 * m0, rel=1e-15)
        # M_{1/2} proportional to sigma_los^2
        assert virial_mass_wolf10_msun(0.5, 30.0) == pytest.approx(9.0 * m0, rel=1e-15)


# ---------------------------------------------------------------------------
# Epicyclic frequency kappa
# ---------------------------------------------------------------------------


class TestEpicyclicFrequency:
    @pytest.mark.parametrize(("r_kpc", "v_circ_kms"), [(8.2, 230.0), (1.0, 100.0), (25.0, 180.0)])
    def test_exact_canonical_limits(self, r_kpc: float, v_circ_kms: float) -> None:
        omega = v_circ_kms / r_kpc

        # Default (flat rotation curve, dlnv_dlnr = 0.0): kappa = sqrt(2) * Omega
        assert epicyclic_frequency_kappa_kms_kpc(r_kpc, v_circ_kms) == pytest.approx(
            math.sqrt(2.0) * omega, rel=1e-15
        )
        assert epicyclic_frequency_kappa_kms_kpc(
            r_kpc, v_circ_kms, dlnv_dlnr=0.0
        ) == pytest.approx(math.sqrt(2.0) * omega, rel=1e-15)

        # Keplerian (dlnv_dlnr = -0.5): kappa = Omega
        assert epicyclic_frequency_kappa_kms_kpc(
            r_kpc, v_circ_kms, dlnv_dlnr=-0.5
        ) == pytest.approx(omega, rel=1e-15)

        # Solid-body rotation (dlnv_dlnr = +1.0): kappa = 2 * Omega
        assert epicyclic_frequency_kappa_kms_kpc(
            r_kpc, v_circ_kms, dlnv_dlnr=1.0
        ) == pytest.approx(2.0 * omega, rel=1e-15)

        # Rayleigh marginal stability (dlnv_dlnr = -1.0): kappa = 0.0
        assert epicyclic_frequency_kappa_kms_kpc(r_kpc, v_circ_kms, dlnv_dlnr=-1.0) == 0.0

    def test_monotonic_in_slope_and_keyword_only(self) -> None:
        slopes = (-1.0, -0.75, -0.5, -0.25, 0.0, 0.5, 1.0, 2.0)
        kappas = [epicyclic_frequency_kappa_kms_kpc(8.2, 230.0, dlnv_dlnr=s) for s in slopes]
        assert all(a < b for a, b in zip(kappas, kappas[1:]))

        with pytest.raises(TypeError):
            epicyclic_frequency_kappa_kms_kpc(8.2, 230.0, 0.0)  # type: ignore[misc]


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
    "10.0",
    1.0 + 0.0j,
)

_BAD_REAL_VALUES: tuple[Any, ...] = (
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


class TestValidationGuards:
    @pytest.mark.parametrize("bad", _BAD_POSITIVE_VALUES)
    def test_circular_orbital_period_rejects_invalid_inputs(self, bad: Any) -> None:
        with pytest.raises(ValueError):
            circular_orbital_period_gyr(bad, 230.0)
        with pytest.raises(ValueError):
            circular_orbital_period_gyr(8.2, bad)

    @pytest.mark.parametrize("bad", _BAD_POSITIVE_VALUES)
    def test_crossing_time_rejects_invalid_inputs(self, bad: Any) -> None:
        with pytest.raises(ValueError):
            crossing_time_gyr(bad, 200.0)
        with pytest.raises(ValueError):
            crossing_time_gyr(10.0, bad)

    @pytest.mark.parametrize("bad", _BAD_POSITIVE_VALUES)
    def test_jacobi_tidal_radius_rejects_invalid_inputs(self, bad: Any) -> None:
        with pytest.raises(ValueError):
            jacobi_tidal_radius_kpc(bad, 1.0e8, 1.0e12)
        with pytest.raises(ValueError):
            jacobi_tidal_radius_kpc(50.0, bad, 1.0e12)
        with pytest.raises(ValueError):
            jacobi_tidal_radius_kpc(50.0, 1.0e8, bad)

    @pytest.mark.parametrize("bad", _BAD_POSITIVE_VALUES)
    def test_dynamical_friction_time_rejects_invalid_inputs(self, bad: Any) -> None:
        with pytest.raises(ValueError):
            dynamical_friction_time_gyr(bad, 200.0, 1.0e9)
        with pytest.raises(ValueError):
            dynamical_friction_time_gyr(10.0, bad, 1.0e9)
        with pytest.raises(ValueError):
            dynamical_friction_time_gyr(10.0, 200.0, bad)
        with pytest.raises(ValueError):
            dynamical_friction_time_gyr(10.0, 200.0, 1.0e9, coulomb_ln=bad)

    @pytest.mark.parametrize("bad", _BAD_POSITIVE_VALUES)
    def test_virial_mass_wolf10_rejects_invalid_inputs(self, bad: Any) -> None:
        with pytest.raises(ValueError):
            virial_mass_wolf10_msun(bad, 10.0)
        with pytest.raises(ValueError):
            virial_mass_wolf10_msun(0.5, bad)

    @pytest.mark.parametrize("bad", _BAD_POSITIVE_VALUES)
    def test_epicyclic_frequency_rejects_invalid_r_and_v(self, bad: Any) -> None:
        with pytest.raises(ValueError):
            epicyclic_frequency_kappa_kms_kpc(bad, 230.0)
        with pytest.raises(ValueError):
            epicyclic_frequency_kappa_kms_kpc(8.2, bad)

    @pytest.mark.parametrize("bad_slope", (*_BAD_REAL_VALUES, -1.0001, -1.5, -10.0))
    def test_epicyclic_frequency_rejects_invalid_or_unstable_slope(self, bad_slope: Any) -> None:
        with pytest.raises(ValueError):
            epicyclic_frequency_kappa_kms_kpc(8.2, 230.0, dlnv_dlnr=bad_slope)
