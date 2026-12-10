"""Unit tests for pure-Python protoplanetary disk and snow-line physics utilities."""

from __future__ import annotations

import math
from typing import Any

import pytest

from cgs_client import planetary_disks, units
from cgs_client.planetary_disks import (
    AU_CM,
    DEFAULT_DISK_MU,
    DEFAULT_WATER_ICE_TEMP_K,
    GM_EARTH_CGS,
    GM_SUN_CGS,
    HAYASHI_SNOW_LINE_1LSUN_AU,
    JULIAN_YEAR_S,
    KB_ERG_K,
    MEARTH_OVER_MSUN,
    MP_G,
    MYR_S,
    disk_scale_height_au,
    epstein_stokes_number,
    hill_radius_au,
    keplerian_omega_rad_s,
    viscous_timescale_myr,
    water_snow_line_au,
)


class _FakeNumpyBool(int):
    """Minimal stand-in mimicking ``numpy.bool_`` without requiring NumPy."""


_FakeNumpyBool.__name__ = "bool_"


# ---------------------------------------------------------------------------
# Constants & module API consistency
# ---------------------------------------------------------------------------


class TestConstantsAndExports:
    def test_constants_match_sibling_units(self) -> None:
        assert AU_CM == pytest.approx(units.AU_CM, rel=1e-15)
        assert KB_ERG_K == pytest.approx(units.KB_ERG_K, rel=1e-15)
        assert MP_G == pytest.approx(units.MP_G, rel=1e-15)
        assert JULIAN_YEAR_S == pytest.approx(units.JULIAN_YEAR_S, rel=1e-15)
        assert MYR_S == pytest.approx(1.0e-3 * units.GYR_S, rel=1e-15)
        assert GM_SUN_CGS == pytest.approx(units.G_CGS * units.MSUN_G, rel=1e-15)
        assert MEARTH_OVER_MSUN == pytest.approx(GM_EARTH_CGS / GM_SUN_CGS, rel=1e-15)
        assert DEFAULT_DISK_MU == 2.33
        assert DEFAULT_WATER_ICE_TEMP_K == 170.0
        assert HAYASHI_SNOW_LINE_1LSUN_AU == 2.7

    def test_all_exports_exist(self) -> None:
        for name in planetary_disks.__all__:
            assert hasattr(planetary_disks, name)


# ---------------------------------------------------------------------------
# Keplerian angular velocity
# ---------------------------------------------------------------------------


class TestKeplerianOmega:
    def test_earth_one_year_period(self) -> None:
        omega_earth = keplerian_omega_rad_s(1.0)
        assert isinstance(omega_earth, float)
        period_yr = (2.0 * math.pi / omega_earth) / JULIAN_YEAR_S
        # Sidereal year (365.25636 d) vs Julian year (365.25 d) => ~1.0000174 yr
        assert period_yr == pytest.approx(1.0, rel=5e-5)
        assert omega_earth == pytest.approx(1.9909866e-7, rel=1e-6)

    def test_scaling_laws_and_int_inputs(self) -> None:
        omega0 = keplerian_omega_rad_s(1, 1)
        assert isinstance(omega0, float)
        # Default m_star_msun == 1.0
        assert omega0 == pytest.approx(keplerian_omega_rad_s(1.0), rel=1e-15)
        # Omega_K proportional to r^(-3/2): 4x radius => 1/8x Omega_K
        assert keplerian_omega_rad_s(4.0, 1.0) == pytest.approx(omega0 / 8.0, rel=1e-15)
        # Omega_K proportional to M_*^(1/2): 4x stellar mass => 2x Omega_K
        assert keplerian_omega_rad_s(1.0, 4.0) == pytest.approx(2.0 * omega0, rel=1e-15)


# ---------------------------------------------------------------------------
# Isothermal vertical disk scale height
# ---------------------------------------------------------------------------


class TestDiskScaleHeight:
    def test_solar_nebula_1au_aspect_ratio(self) -> None:
        # At r = 1 AU, T = 280 K, mu = 2.33: H/r ~ 0.0334 (typical 0.03-0.05 range)
        h_au = disk_scale_height_au(1.0, 280.0)
        assert isinstance(h_au, float)
        assert 0.03 < h_au < 0.05
        assert h_au == pytest.approx(0.033439, rel=1e-4)

        # Hotter inner disk at 1 AU, T = 500 K: H/r ~ 0.0447 (still in 0.03-0.05)
        h_hot = disk_scale_height_au(1.0, 500.0)
        assert 0.03 < h_hot < 0.05

    def test_scaling_laws_and_keyword_only_mu(self) -> None:
        h0 = disk_scale_height_au(1.0, 280.0, 1.0, mu=2.33)
        # H proportional to r^(3/2): 4x radius => 8x H
        assert disk_scale_height_au(4.0, 280.0, 1.0) == pytest.approx(8.0 * h0, rel=1e-15)
        # H proportional to T^(1/2): 4x temperature => 2x H
        assert disk_scale_height_au(1.0, 1120.0, 1.0) == pytest.approx(2.0 * h0, rel=1e-15)
        # H proportional to M_*^(-1/2): 4x stellar mass => 0.5x H
        assert disk_scale_height_au(1.0, 280.0, 4.0) == pytest.approx(0.5 * h0, rel=1e-15)
        # H proportional to mu^(-1/2): 4x mu => 0.5x H
        assert disk_scale_height_au(1.0, 280.0, 1.0, mu=4.0 * 2.33) == pytest.approx(
            0.5 * h0, rel=1e-15
        )

        with pytest.raises(TypeError):
            disk_scale_height_au(1.0, 280.0, 1.0, 2.33)  # type: ignore[misc]


# ---------------------------------------------------------------------------
# Planetary Hill radius
# ---------------------------------------------------------------------------


class TestHillRadius:
    def test_earth_and_jupiter_benchmarks(self) -> None:
        # Earth at 1 AU around 1 Msun => R_H ~ 0.0100 AU
        r_h_earth = hill_radius_au(1.0, 1.0)
        assert isinstance(r_h_earth, float)
        assert r_h_earth == pytest.approx(0.010004, rel=1e-3)

        # Jupiter (~317.83 M_earth) at 5.2 AU around 1 Msun => R_H ~ 0.355 AU
        r_h_jupiter = hill_radius_au(5.2, 317.8284)
        assert isinstance(r_h_jupiter, float)
        assert r_h_jupiter == pytest.approx(0.3550, rel=1e-3)

    def test_scaling_laws(self) -> None:
        r0 = hill_radius_au(1.0, 1.0, 1.0)
        # R_H proportional to a
        assert hill_radius_au(5.0, 1.0, 1.0) == pytest.approx(5.0 * r0, rel=1e-15)
        # R_H proportional to m_p^(1/3): 8x mass => 2x Hill radius
        assert hill_radius_au(1.0, 8.0, 1.0) == pytest.approx(2.0 * r0, rel=1e-15)
        # R_H proportional to M_*^(-1/3): 8x stellar mass => 0.5x Hill radius
        assert hill_radius_au(1.0, 1.0, 8.0) == pytest.approx(0.5 * r0, rel=1e-15)


# ---------------------------------------------------------------------------
# Optically thin water snow line (Hayashi 1981)
# ---------------------------------------------------------------------------


class TestWaterSnowLine:
    def test_hayashi_1981_solar_benchmark(self) -> None:
        r_snow = water_snow_line_au(1.0)
        assert isinstance(r_snow, float)
        assert r_snow == pytest.approx(2.7, rel=1e-15)
        assert water_snow_line_au(1.0, t_ice_k=170.0) == pytest.approx(2.7, rel=1e-15)

    def test_scaling_laws_and_keyword_only_t_ice(self) -> None:
        r0 = water_snow_line_au(1.0)
        # R_snow proportional to L_*^(1/2): 4x luminosity => 2x radius
        assert water_snow_line_au(4.0) == pytest.approx(2.0 * r0, rel=1e-15)
        # R_snow proportional to T_ice^(-2): 0.5x T_ice => 4x radius
        assert water_snow_line_au(1.0, t_ice_k=85.0) == pytest.approx(4.0 * r0, rel=1e-15)
        # 2x T_ice => 0.25x radius
        assert water_snow_line_au(1.0, t_ice_k=340.0) == pytest.approx(0.25 * r0, rel=1e-15)

        with pytest.raises(TypeError):
            water_snow_line_au(1.0, 170.0)  # type: ignore[misc]


# ---------------------------------------------------------------------------
# Midplane Epstein-regime Stokes number (Birnstiel et al. 2012)
# ---------------------------------------------------------------------------


class TestEpsteinStokesNumber:
    def test_exact_formula_and_mmsn_benchmark(self) -> None:
        # 1 mm (0.1 cm) silicate grain (3 g/cm^3) in MMSN at 1 AU (Sigma = 1700 g/cm^2)
        st = epstein_stokes_number(0.1, 3.0, 1700.0)
        expected = (math.pi * 3.0 * 0.1) / (2.0 * 1700.0)
        assert isinstance(st, float)
        assert st == pytest.approx(expected, rel=1e-15)
        assert st == pytest.approx(2.77199e-4, rel=1e-4)

    def test_linear_scaling_laws(self) -> None:
        st0 = epstein_stokes_number(0.1, 2.0, 100.0)
        # St proportional to grain radius a
        assert epstein_stokes_number(0.5, 2.0, 100.0) == pytest.approx(5.0 * st0, rel=1e-15)
        # St proportional to grain material density rho_s
        assert epstein_stokes_number(0.1, 6.0, 100.0) == pytest.approx(3.0 * st0, rel=1e-15)
        # St proportional to Sigma_gas^(-1)
        assert epstein_stokes_number(0.1, 2.0, 400.0) == pytest.approx(0.25 * st0, rel=1e-15)


# ---------------------------------------------------------------------------
# Shakura-Sunyaev viscous timescale
# ---------------------------------------------------------------------------


class TestViscousTimescale:
    def test_typical_disk_benchmark(self) -> None:
        # r = 10 AU, H/r = 0.05, alpha = 1e-3, M_* = 1 Msun => t_nu ~ 2.01 Myr
        t_nu = viscous_timescale_myr(10.0, 0.05, 1.0e-3)
        assert isinstance(t_nu, float)
        assert t_nu == pytest.approx(2.0132, rel=1e-3)

        # Direct consistency with keplerian_omega_rad_s
        omega = keplerian_omega_rad_s(10.0, 1.0)
        expected = 1.0 / (1.0e-3 * 0.05 * 0.05 * omega * MYR_S)
        assert t_nu == pytest.approx(expected, rel=1e-15)

    def test_scaling_laws(self) -> None:
        t0 = viscous_timescale_myr(10.0, 0.05, 1.0e-3, 1.0)
        # t_nu proportional to alpha^(-1): 2x alpha => 0.5x t_nu
        assert viscous_timescale_myr(10.0, 0.05, 2.0e-3, 1.0) == pytest.approx(
            0.5 * t0, rel=1e-15
        )
        # t_nu proportional to (H/r)^(-2): 2x (H/r) => 0.25x t_nu
        assert viscous_timescale_myr(10.0, 0.10, 1.0e-3, 1.0) == pytest.approx(
            0.25 * t0, rel=1e-15
        )
        # t_nu proportional to r^(3/2): 4x radius => 8x t_nu
        assert viscous_timescale_myr(40.0, 0.05, 1.0e-3, 1.0) == pytest.approx(
            8.0 * t0, rel=1e-15
        )
        # t_nu proportional to M_*^(-1/2): 4x stellar mass => 0.5x t_nu
        assert viscous_timescale_myr(10.0, 0.05, 1.0e-3, 4.0) == pytest.approx(
            0.5 * t0, rel=1e-15
        )


# ---------------------------------------------------------------------------
# Strict input validation & domain guards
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


class TestValidationGuards:
    @pytest.mark.parametrize("bad", _BAD_POSITIVE_VALUES)
    def test_keplerian_omega_rejects_invalid_inputs(self, bad: Any) -> None:
        with pytest.raises(ValueError):
            keplerian_omega_rad_s(bad)
        with pytest.raises(ValueError):
            keplerian_omega_rad_s(1.0, bad)

    @pytest.mark.parametrize("bad", _BAD_POSITIVE_VALUES)
    def test_disk_scale_height_rejects_invalid_inputs(self, bad: Any) -> None:
        with pytest.raises(ValueError):
            disk_scale_height_au(bad, 280.0)
        with pytest.raises(ValueError):
            disk_scale_height_au(1.0, bad)
        with pytest.raises(ValueError):
            disk_scale_height_au(1.0, 280.0, bad)
        with pytest.raises(ValueError):
            disk_scale_height_au(1.0, 280.0, 1.0, mu=bad)

    @pytest.mark.parametrize("bad", _BAD_POSITIVE_VALUES)
    def test_hill_radius_rejects_invalid_inputs(self, bad: Any) -> None:
        with pytest.raises(ValueError):
            hill_radius_au(bad, 1.0)
        with pytest.raises(ValueError):
            hill_radius_au(1.0, bad)
        with pytest.raises(ValueError):
            hill_radius_au(1.0, 1.0, bad)

    @pytest.mark.parametrize("bad", _BAD_POSITIVE_VALUES)
    def test_water_snow_line_rejects_invalid_inputs(self, bad: Any) -> None:
        with pytest.raises(ValueError):
            water_snow_line_au(bad)
        with pytest.raises(ValueError):
            water_snow_line_au(1.0, t_ice_k=bad)

    @pytest.mark.parametrize("bad", _BAD_POSITIVE_VALUES)
    def test_epstein_stokes_number_rejects_invalid_inputs(self, bad: Any) -> None:
        with pytest.raises(ValueError):
            epstein_stokes_number(bad, 3.0, 1700.0)
        with pytest.raises(ValueError):
            epstein_stokes_number(0.1, bad, 1700.0)
        with pytest.raises(ValueError):
            epstein_stokes_number(0.1, 3.0, bad)

    @pytest.mark.parametrize("bad", _BAD_POSITIVE_VALUES)
    def test_viscous_timescale_rejects_invalid_inputs(self, bad: Any) -> None:
        with pytest.raises(ValueError):
            viscous_timescale_myr(bad, 0.05, 1.0e-3)
        with pytest.raises(ValueError):
            viscous_timescale_myr(10.0, bad, 1.0e-3)
        with pytest.raises(ValueError):
            viscous_timescale_myr(10.0, 0.05, bad)
        with pytest.raises(ValueError):
            viscous_timescale_myr(10.0, 0.05, 1.0e-3, bad)
