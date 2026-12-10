"""Unit tests for pure-Python binary Roche-lobe and SMBH TDE physics utilities."""

from __future__ import annotations

import math
from typing import Any

import pytest

from cgs_client import accretion_disks, binary_tde, exoplanet_transits, units
from cgs_client.binary_tde import (
    AU_CM,
    C_CM_S,
    DAY_S,
    DEFAULT_R_HORIZON_RG,
    EGGLETON83_ASYMPTOTIC_LIMIT,
    GM_SUN_CGS,
    KM_CM,
    R_G_SUN_AU,
    R_G_SUN_CM,
    R_SUN_AU,
    R_SUN_CM,
    TDE_FALLBACK_REF_DAYS,
    binary_mass_function_msun,
    eggleton83_roche_lobe_ratio,
    hills_mass_msun,
    kepler_orbital_period_days,
    tde_fallback_time_days,
    tde_tidal_radius_au,
)


class _FakeNumpyBool(int):
    """Minimal stand-in mimicking ``numpy.bool_`` without requiring NumPy."""


_FakeNumpyBool.__name__ = "bool_"


# ---------------------------------------------------------------------------
# Constants & module API consistency
# ---------------------------------------------------------------------------


class TestConstantsAndExports:
    def test_constants_match_sibling_modules(self) -> None:
        assert C_CM_S == units.C_CM_S
        assert AU_CM == units.AU_CM
        assert KM_CM == units.KM_CM
        assert GM_SUN_CGS == accretion_disks.GM_SUN_CGS
        assert R_SUN_CM == pytest.approx(exoplanet_transits.R_SUN_KM * KM_CM, rel=1e-15)
        assert R_G_SUN_CM == pytest.approx(accretion_disks.gravitational_radius_cm(1.0), rel=1e-15)
        assert R_SUN_AU == pytest.approx(R_SUN_CM / AU_CM, rel=1e-15)
        assert R_G_SUN_AU == pytest.approx(R_G_SUN_CM / AU_CM, rel=1e-15)
        assert DAY_S == 86_400.0
        assert DEFAULT_R_HORIZON_RG == 2.0
        assert EGGLETON83_ASYMPTOTIC_LIMIT == pytest.approx(0.49 / 0.6, rel=1e-15)
        assert TDE_FALLBACK_REF_DAYS == pytest.approx(40.9542, rel=1e-4)

    def test_all_exports_exist(self) -> None:
        for name in binary_tde.__all__:
            assert hasattr(binary_tde, name)


# ---------------------------------------------------------------------------
# Eggleton (1983) Roche-lobe radius ratio
# ---------------------------------------------------------------------------


class TestEggleton83RocheLobeRatio:
    def test_equal_mass_benchmark(self) -> None:
        ratio = eggleton83_roche_lobe_ratio(1.0)
        assert isinstance(ratio, float)
        expected = 0.49 / (0.6 + math.log(2.0))
        assert ratio == pytest.approx(expected, rel=1e-15)
        assert ratio == pytest.approx(0.3789, abs=1e-4)

    @pytest.mark.parametrize(
        ("q", "expected"),
        [
            (0.01, 0.1020),
            (0.1, 0.2070),
            (0.5, 0.3208),
            (1.0, 0.3789),
            (2.0, 0.4400),
            (10.0, 0.5782),
            (100.0, 0.7203),
        ],
    )
    def test_literature_values(self, q: float, expected: float) -> None:
        assert eggleton83_roche_lobe_ratio(q) == pytest.approx(expected, abs=5e-4)

    def test_strictly_increasing_and_bounded(self) -> None:
        qs = (1e-6, 1e-4, 1e-2, 0.1, 0.5, 1.0, 2.0, 10.0, 1e2, 1e4, 1e6)
        ratios = [eggleton83_roche_lobe_ratio(q) for q in qs]
        assert all(0.0 < r < EGGLETON83_ASYMPTOTIC_LIMIT for r in ratios)
        assert all(a < b for a, b in zip(ratios, ratios[1:]))

    def test_extreme_asymptotics_and_int_input(self) -> None:
        # Very small q: R_L / a ~ 0.49 * q^(1/3)
        r_small = eggleton83_roche_lobe_ratio(1e-18)
        assert r_small == pytest.approx(0.49 * 1e-6, rel=1e-5)
        assert r_small > 0.0

        # Very large q: approaches 0.49 / 0.6 from below without overflow
        r_large = eggleton83_roche_lobe_ratio(1e18)
        assert r_large < EGGLETON83_ASYMPTOTIC_LIMIT
        assert r_large == pytest.approx(EGGLETON83_ASYMPTOTIC_LIMIT, rel=1e-4)

        # Extreme float64 range remains finite and bounded
        assert 0.0 < eggleton83_roche_lobe_ratio(1e-300) < 1e-99
        assert eggleton83_roche_lobe_ratio(1e300) <= EGGLETON83_ASYMPTOTIC_LIMIT

        # Integer input returns float
        assert isinstance(eggleton83_roche_lobe_ratio(1), float)


# ---------------------------------------------------------------------------
# Kepler's third law orbital period
# ---------------------------------------------------------------------------


class TestKeplerOrbitalPeriod:
    def test_earth_sun_sidereal_year_benchmark(self) -> None:
        # Earth mass / Sun mass = 3.00348959632e-6 => sidereal year ~ 365.25636 days
        m_earth_msun = 3.003_489_596_32e-6
        p_days = kepler_orbital_period_days(1.0, 1.0, m_earth_msun)
        assert isinstance(p_days, float)
        assert p_days == pytest.approx(365.25636, abs=5e-4)

    def test_mass_symmetry_and_scaling_laws(self) -> None:
        p0 = kepler_orbital_period_days(2.0, 1.5, 0.5)
        # Symmetry in (m1, m2)
        assert kepler_orbital_period_days(2.0, 0.5, 1.5) == pytest.approx(p0, rel=1e-15)
        # P proportional to a^(3/2): 4x separation => 8x period
        assert kepler_orbital_period_days(8.0, 1.5, 0.5) == pytest.approx(8.0 * p0, rel=1e-15)
        # P proportional to (m1 + m2)^(-1/2): 4x total mass => 0.5x period
        assert kepler_orbital_period_days(2.0, 6.0, 2.0) == pytest.approx(0.5 * p0, rel=1e-15)
        # Integer inputs return float
        assert isinstance(kepler_orbital_period_days(1, 1, 1), float)


# ---------------------------------------------------------------------------
# Spectroscopic binary mass function
# ---------------------------------------------------------------------------


class TestBinaryMassFunction:
    def test_exact_edge_on_circular_kinematic_identity(self) -> None:
        # For a circular edge-on (sin i = 1) binary of masses (m1, m2) and separation a:
        #   K1 = (2 pi a / P) * (m2 / (m1 + m2))
        #   => f(M) == m2^3 / (m1 + m2)^2
        a_au = 0.25
        m1 = 1.4
        m2 = 10.0
        p_days = kepler_orbital_period_days(a_au, m1, m2)
        v_rel_kms = (2.0 * math.pi * a_au * AU_CM) / (p_days * DAY_S * KM_CM)
        k1_kms = v_rel_kms * (m2 / (m1 + m2))

        f_m = binary_mass_function_msun(p_days, k1_kms)
        expected = math.pow(m2, 3.0) / math.pow(m1 + m2, 2.0)
        assert isinstance(f_m, float)
        assert f_m == pytest.approx(expected, rel=1e-14)
        # Mass function is strictly a lower limit on companion mass m2
        assert f_m < m2

    def test_scaling_and_eccentricity_factor(self) -> None:
        f0 = binary_mass_function_msun(6.4714, 208.5)
        # V404 Cygni benchmark: P = 6.4714 d, K = 208.5 km/s => f(M) ~ 6.08 Msun
        assert f0 == pytest.approx(6.08, rel=2e-3)

        # Linear in P
        assert binary_mass_function_msun(2.0 * 6.4714, 208.5) == pytest.approx(2.0 * f0, rel=1e-15)
        # Cubic in K
        assert binary_mass_function_msun(6.4714, 2.0 * 208.5) == pytest.approx(8.0 * f0, rel=1e-15)
        # Eccentricity factor (1 - e^2)^(3/2)
        for ecc in (0.0, 0.2, 0.5, 0.8, 0.99):
            expected = f0 * math.pow(1.0 - ecc * ecc, 1.5)
            assert binary_mass_function_msun(6.4714, 208.5, eccentricity=ecc) == pytest.approx(
                expected, rel=1e-14
            )

    def test_eccentricity_is_keyword_only(self) -> None:
        with pytest.raises(TypeError):
            binary_mass_function_msun(5.0, 100.0, 0.2)  # type: ignore[misc]


# ---------------------------------------------------------------------------
# TDE tidal radius, fallback timescale, and Hills mass
# ---------------------------------------------------------------------------


class TestTDETidalRadius:
    def test_solar_star_1e6_smbh_benchmark(self) -> None:
        # M_BH = 10^6 Msun, R_* = R_sun, M_* = M_sun => R_t = 100 R_sun ~ 0.46505 AU
        r_t = tde_tidal_radius_au(1.0e6)
        assert isinstance(r_t, float)
        assert r_t == pytest.approx(100.0 * R_SUN_AU, rel=1e-15)
        assert r_t == pytest.approx(0.46505, rel=1e-4)

    def test_scaling_laws(self) -> None:
        r0 = tde_tidal_radius_au(1.0e6, 1.0, 1.0)
        # R_t proportional to M_BH^(1/3): 8x mass => 2x radius
        assert tde_tidal_radius_au(8.0e6, 1.0, 1.0) == pytest.approx(2.0 * r0, rel=1e-15)
        # R_t proportional to R_*
        assert tde_tidal_radius_au(1.0e6, 3.0, 1.0) == pytest.approx(3.0 * r0, rel=1e-15)
        # R_t proportional to M_*^(-1/3): 8x stellar mass => 0.5x radius
        assert tde_tidal_radius_au(1.0e6, 1.0, 8.0) == pytest.approx(0.5 * r0, rel=1e-15)


class TestTDEFallbackTime:
    def test_rees88_benchmark_and_keplerian_consistency(self) -> None:
        # Canonical 10^6 Msun SMBH + solar-type star => ~41 days (~40.954 days)
        t_fb = tde_fallback_time_days(1.0e6)
        assert isinstance(t_fb, float)
        assert t_fb == pytest.approx(TDE_FALLBACK_REF_DAYS, rel=1e-15)
        assert t_fb == pytest.approx(41.0, rel=2e-3)

        # Exact Keplerian consistency: a_min = R_t^2 / (2 R_*)
        r_t_au = tde_tidal_radius_au(1.0e6, 1.0, 1.0)
        a_min_au = (r_t_au * r_t_au) / (2.0 * R_SUN_AU)
        # In the test-particle limit (m_debris << M_BH), P(a_min, M_BH) == t_fb
        p_kepler = kepler_orbital_period_days(a_min_au, 1.0e6, 1.0e-12)
        assert t_fb == pytest.approx(p_kepler, rel=1e-14)

    def test_scaling_laws(self) -> None:
        t0 = tde_fallback_time_days(1.0e6, 1.0, 1.0)
        # t_fb proportional to M_BH^(1/2): 4x BH mass => 2x fallback time
        assert tde_fallback_time_days(4.0e6, 1.0, 1.0) == pytest.approx(2.0 * t0, rel=1e-15)
        # t_fb proportional to R_*^(3/2): 4x stellar radius => 8x fallback time
        assert tde_fallback_time_days(1.0e6, 4.0, 1.0) == pytest.approx(8.0 * t0, rel=1e-15)
        # t_fb proportional to M_*^(-1): 2x stellar mass => 0.5x fallback time
        assert tde_fallback_time_days(1.0e6, 1.0, 2.0) == pytest.approx(0.5 * t0, rel=1e-15)


class TestHillsMass:
    def test_solar_schwarzschild_and_kerr_benchmarks(self) -> None:
        # Schwarzschild (r_hor = 2 r_g) + solar-type star => ~1.14e8 Msun (~1.1e8 Msun)
        m_hills_schw = hills_mass_msun()
        assert isinstance(m_hills_schw, float)
        assert m_hills_schw == pytest.approx(1.1434e8, rel=1e-4)
        assert m_hills_schw == pytest.approx(1.1e8, rel=5e-2)

        # Maximally spinning Kerr (r_hor = 1 r_g): 2^(3/2) times larger
        m_hills_kerr = hills_mass_msun(r_horizon_rg=1.0)
        assert m_hills_kerr == pytest.approx(math.pow(2.0, 1.5) * m_hills_schw, rel=1e-15)

    @pytest.mark.parametrize(
        ("r_star", "m_star", "r_hor"),
        [
            (1.0, 1.0, 2.0),
            (1.0, 1.0, 1.0),
            (0.5, 0.5, 2.0),
            (10.0, 2.0, 2.0),
            (0.01, 0.6, 2.0),  # white dwarf
            (2.5, 1.8, 4.0),
        ],
    )
    def test_exact_hills_identity(self, r_star: float, m_star: float, r_hor: float) -> None:
        # Exact defining identity: R_t(M_Hills) == r_hor * r_g(M_Hills)
        m_hills = hills_mass_msun(r_star, m_star, r_horizon_rg=r_hor)
        r_t_au = tde_tidal_radius_au(m_hills, r_star, m_star)
        r_hor_au = r_hor * m_hills * R_G_SUN_AU
        assert r_t_au == pytest.approx(r_hor_au, rel=1e-14)

    def test_scaling_laws_and_keyword_only(self) -> None:
        m0 = hills_mass_msun(1.0, 1.0, r_horizon_rg=2.0)
        # M_Hills proportional to R_*^(3/2): 4x radius => 8x mass
        assert hills_mass_msun(4.0, 1.0, r_horizon_rg=2.0) == pytest.approx(8.0 * m0, rel=1e-15)
        # M_Hills proportional to M_*^(-1/2): 4x mass => 0.5x Hills mass
        assert hills_mass_msun(1.0, 4.0, r_horizon_rg=2.0) == pytest.approx(0.5 * m0, rel=1e-15)
        # M_Hills proportional to r_hor^(-3/2): 4x horizon => 1/8x Hills mass
        assert hills_mass_msun(1.0, 1.0, r_horizon_rg=8.0) == pytest.approx(0.125 * m0, rel=1e-15)

        with pytest.raises(TypeError):
            hills_mass_msun(1.0, 1.0, 2.0)  # type: ignore[misc]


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
    "1.0",
    1.0 + 0.0j,
)

_BAD_ECCENTRICITY_VALUES: tuple[Any, ...] = (
    -1e-12,
    -0.5,
    1.0,
    1.0001,
    2.5,
    float("nan"),
    float("inf"),
    float("-inf"),
    True,
    False,
    _FakeNumpyBool(0),
    None,
    "0.5",
    0.5 + 0.0j,
)


class TestValidationGuards:
    @pytest.mark.parametrize("bad", _BAD_POSITIVE_VALUES)
    def test_eggleton83_rejects_invalid_inputs(self, bad: Any) -> None:
        with pytest.raises(ValueError):
            eggleton83_roche_lobe_ratio(bad)

    @pytest.mark.parametrize("bad", _BAD_POSITIVE_VALUES)
    def test_kepler_orbital_period_rejects_invalid_inputs(self, bad: Any) -> None:
        with pytest.raises(ValueError):
            kepler_orbital_period_days(bad, 1.0, 1.0)
        with pytest.raises(ValueError):
            kepler_orbital_period_days(1.0, bad, 1.0)
        with pytest.raises(ValueError):
            kepler_orbital_period_days(1.0, 1.0, bad)

    @pytest.mark.parametrize("bad", _BAD_POSITIVE_VALUES)
    def test_binary_mass_function_rejects_invalid_period_and_k(self, bad: Any) -> None:
        with pytest.raises(ValueError):
            binary_mass_function_msun(bad, 100.0)
        with pytest.raises(ValueError):
            binary_mass_function_msun(5.0, bad)

    @pytest.mark.parametrize("bad_ecc", _BAD_ECCENTRICITY_VALUES)
    def test_binary_mass_function_rejects_invalid_eccentricity(self, bad_ecc: Any) -> None:
        with pytest.raises(ValueError):
            binary_mass_function_msun(5.0, 100.0, eccentricity=bad_ecc)

    @pytest.mark.parametrize("bad", _BAD_POSITIVE_VALUES)
    def test_tde_tidal_radius_rejects_invalid_inputs(self, bad: Any) -> None:
        with pytest.raises(ValueError):
            tde_tidal_radius_au(bad, 1.0, 1.0)
        with pytest.raises(ValueError):
            tde_tidal_radius_au(1.0e6, bad, 1.0)
        with pytest.raises(ValueError):
            tde_tidal_radius_au(1.0e6, 1.0, bad)

    @pytest.mark.parametrize("bad", _BAD_POSITIVE_VALUES)
    def test_tde_fallback_time_rejects_invalid_inputs(self, bad: Any) -> None:
        with pytest.raises(ValueError):
            tde_fallback_time_days(bad, 1.0, 1.0)
        with pytest.raises(ValueError):
            tde_fallback_time_days(1.0e6, bad, 1.0)
        with pytest.raises(ValueError):
            tde_fallback_time_days(1.0e6, 1.0, bad)

    @pytest.mark.parametrize("bad", _BAD_POSITIVE_VALUES)
    def test_hills_mass_rejects_invalid_inputs(self, bad: Any) -> None:
        with pytest.raises(ValueError):
            hills_mass_msun(bad, 1.0, r_horizon_rg=2.0)
        with pytest.raises(ValueError):
            hills_mass_msun(1.0, bad, r_horizon_rg=2.0)
        with pytest.raises(ValueError):
            hills_mass_msun(1.0, 1.0, r_horizon_rg=bad)
