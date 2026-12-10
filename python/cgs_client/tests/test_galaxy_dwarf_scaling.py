"""Unit tests for pure-Python dwarf galaxy dynamics, MZR, and surface brightness."""

from __future__ import annotations

from dataclasses import FrozenInstanceError
import math
from typing import Any

import pytest

from cgs_client import cosmology_utils, galaxy_dwarf_scaling
from cgs_client.galaxy_dwarf_scaling import (
    G_PC_KMS2_MSUN,
    KIRBY13_INTRINSIC_SCATTER_DEX,
    KIRBY13_PIVOT_MSUN,
    KIRBY13_SLOPE,
    KIRBY13_ZERO_POINT,
    SOLAR_V_ABS_MAG,
    SURFACE_BRIGHTNESS_ZP_OFFSET,
    WOLF10_DEPROJECTION_FACTOR,
    DwarfDynamicsSummary,
    DwarfGalaxyProperties,
    deprojected_half_light_radius_pc,
    dynamical_mass_to_light_half_msun_lsun,
    half_light_circular_velocity_kms,
    kirby13_dwarf_fe_h,
    mean_enclosed_dm_density_msun_pc3,
    mean_surface_brightness_lsun_pc2,
    summarize_dwarf_dynamics,
    surface_brightness_mag_arcsec2_from_lsun_pc2,
    walker09_half_light_mass_msun,
    wolf10_half_light_mass_msun,
)


class _FakeNumpyBool(int):
    """Minimal stand-in mimicking ``numpy.bool_`` without requiring NumPy."""


_FakeNumpyBool.__name__ = "bool_"

_BAD_POSITIVE_VALUES: list[Any] = [
    0.0,
    -1.0,
    -1e-12,
    math.nan,
    math.inf,
    -math.inf,
    True,
    False,
    _FakeNumpyBool(1),
    "10.0",
    None,
]

_BAD_FINITE_VALUES: list[Any] = [
    math.nan,
    math.inf,
    -math.inf,
    True,
    False,
    _FakeNumpyBool(1),
    "0.3",
    None,
]


# ---------------------------------------------------------------------------
# Constants & exports
# ---------------------------------------------------------------------------


class TestConstantsAndExports:
    def test_gravitational_constant_matches_cosmology_utils(self) -> None:
        assert G_PC_KMS2_MSUN == pytest.approx(1000.0 * cosmology_utils.G_KPC_KMS2_MSUN, rel=1e-15)

    def test_wolf10_prefactor_near_930(self) -> None:
        prefactor = 4.0 / G_PC_KMS2_MSUN
        assert prefactor == pytest.approx(930.0341655, rel=1e-6)

    def test_surface_brightness_offset_near_21_572(self) -> None:
        assert SURFACE_BRIGHTNESS_ZP_OFFSET == pytest.approx(21.57212567, rel=1e-7)

    def test_default_kirby13_constants(self) -> None:
        assert KIRBY13_ZERO_POINT == -1.69
        assert KIRBY13_SLOPE == 0.30
        assert KIRBY13_PIVOT_MSUN == 1.0e6
        assert KIRBY13_INTRINSIC_SCATTER_DEX == 0.17
        assert WOLF10_DEPROJECTION_FACTOR == pytest.approx(4.0 / 3.0, rel=1e-15)
        assert SOLAR_V_ABS_MAG == 4.83

    def test_all_exports_exist(self) -> None:
        for name in galaxy_dwarf_scaling.__all__:
            assert hasattr(galaxy_dwarf_scaling, name)


# ---------------------------------------------------------------------------
# Wolf et al. (2010) & Walker et al. (2009) half-light mass estimators
# ---------------------------------------------------------------------------


class TestHalfLightMassEstimators:
    def test_wolf10_canonical_benchmark(self) -> None:
        # sigma_los = 10 km/s, R_e = 100 pc -> M_{1/2} ~ 9.30e6 Msun
        m_half = wolf10_half_light_mass_msun(10.0, 100.0)
        expected = (4.0 * 10.0**2 * 100.0) / G_PC_KMS2_MSUN
        assert m_half == pytest.approx(expected, rel=1e-15)
        assert m_half == pytest.approx(9.30e6, rel=5e-4)

    def test_wolf10_scalings(self) -> None:
        m_base = wolf10_half_light_mass_msun(8.0, 200.0)
        # Quadratic in sigma_los
        assert wolf10_half_light_mass_msun(16.0, 200.0) == pytest.approx(4.0 * m_base, rel=1e-15)
        # Linear in R_e
        assert wolf10_half_light_mass_msun(8.0, 600.0) == pytest.approx(3.0 * m_base, rel=1e-15)

    def test_walker09_benchmark_and_exact_ratio_to_wolf10(self) -> None:
        m_walker = walker09_half_light_mass_msun(10.0, 100.0)
        expected = (2.5 * 10.0**2 * 100.0) / G_PC_KMS2_MSUN
        assert m_walker == pytest.approx(expected, rel=1e-15)
        assert m_walker == pytest.approx(5.813e6, rel=5e-4)

    @pytest.mark.parametrize(
        ("sigma", "r_eff"),
        [
            (3.3, 25.0),
            (9.1, 221.0),
            (11.7, 710.0),
            (25.0, 1500.0),
        ],
    )
    def test_walker_to_wolf_exact_five_eighths_ratio(self, sigma: float, r_eff: float) -> None:
        m_wolf = wolf10_half_light_mass_msun(sigma, r_eff)
        m_walker = walker09_half_light_mass_msun(sigma, r_eff)
        assert (m_walker / m_wolf) == pytest.approx(5.0 / 8.0, rel=1e-15)

    @pytest.mark.parametrize("bad_val", _BAD_POSITIVE_VALUES)
    def test_wolf10_invalid_inputs_raise(self, bad_val: Any) -> None:
        with pytest.raises(ValueError):
            wolf10_half_light_mass_msun(bad_val, 100.0)
        with pytest.raises(ValueError):
            wolf10_half_light_mass_msun(10.0, bad_val)

    @pytest.mark.parametrize("bad_val", _BAD_POSITIVE_VALUES)
    def test_walker09_invalid_inputs_raise(self, bad_val: Any) -> None:
        with pytest.raises(ValueError):
            walker09_half_light_mass_msun(bad_val, 100.0)
        with pytest.raises(ValueError):
            walker09_half_light_mass_msun(10.0, bad_val)


# ---------------------------------------------------------------------------
# Half-light circular velocity & deprojected radius
# ---------------------------------------------------------------------------


class TestCircularVelocityAndDeprojection:
    def test_deprojected_half_light_radius(self) -> None:
        assert deprojected_half_light_radius_pc(300.0) == pytest.approx(400.0, rel=1e-15)

    @pytest.mark.parametrize(
        ("sigma", "r_eff"),
        [
            (4.5, 45.0),
            (10.0, 100.0),
            (9.2, 283.0),
            (18.5, 950.0),
        ],
    )
    def test_circular_velocity_matches_sqrt_gm_over_rhalf(self, sigma: float, r_eff: float) -> None:
        v_direct = half_light_circular_velocity_kms(sigma)
        m_half = wolf10_half_light_mass_msun(sigma, r_eff)
        r_half_3d = deprojected_half_light_radius_pc(r_eff)
        v_from_mass = math.sqrt(G_PC_KMS2_MSUN * m_half / r_half_3d)
        assert v_direct == pytest.approx(math.sqrt(3.0) * sigma, rel=1e-15)
        assert v_direct == pytest.approx(v_from_mass, rel=1e-13)

    @pytest.mark.parametrize("bad_val", _BAD_POSITIVE_VALUES)
    def test_invalid_inputs_raise(self, bad_val: Any) -> None:
        with pytest.raises(ValueError):
            half_light_circular_velocity_kms(bad_val)
        with pytest.raises(ValueError):
            deprojected_half_light_radius_pc(bad_val)


# ---------------------------------------------------------------------------
# Kirby et al. (2013) dwarf stellar MZR
# ---------------------------------------------------------------------------


class TestKirby13MZR:
    def test_exact_zero_point_at_pivot(self) -> None:
        assert kirby13_dwarf_fe_h(1.0e6) == pytest.approx(-1.69, abs=1e-15)

    @pytest.mark.parametrize(
        ("m_star", "expected_fe_h"),
        [
            (1.0e4, -2.29),
            (1.0e5, -1.99),
            (1.0e6, -1.69),
            (1.0e7, -1.39),
            (1.0e8, -1.09),
        ],
    )
    def test_decade_scaling(self, m_star: float, expected_fe_h: float) -> None:
        assert kirby13_dwarf_fe_h(m_star) == pytest.approx(expected_fe_h, abs=1e-14)

    def test_custom_parameters(self) -> None:
        val = kirby13_dwarf_fe_h(
            1.0e7,
            zero_point=-1.50,
            slope=0.35,
            pivot_msun=1.0e5,
        )
        assert val == pytest.approx(-1.50 + 0.35 * 2.0, abs=1e-14)

    @pytest.mark.parametrize("bad_val", _BAD_POSITIVE_VALUES)
    def test_invalid_mass_or_pivot_raises(self, bad_val: Any) -> None:
        with pytest.raises(ValueError):
            kirby13_dwarf_fe_h(bad_val)
        with pytest.raises(ValueError):
            kirby13_dwarf_fe_h(1.0e6, pivot_msun=bad_val)

    @pytest.mark.parametrize("bad_val", _BAD_FINITE_VALUES)
    def test_invalid_zero_point_or_slope_raises(self, bad_val: Any) -> None:
        with pytest.raises(ValueError):
            kirby13_dwarf_fe_h(1.0e6, zero_point=bad_val)
        with pytest.raises(ValueError):
            kirby13_dwarf_fe_h(1.0e6, slope=bad_val)


# ---------------------------------------------------------------------------
# Mass-to-light ratio, enclosed DM density, and surface brightness
# ---------------------------------------------------------------------------


class TestMassToLightDensityAndSurfaceBrightness:
    def test_mass_to_light_exact_factor_of_two(self) -> None:
        m_half = 1.0e7
        l_tot = 2.0e5
        ml_half = dynamical_mass_to_light_half_msun_lsun(m_half, l_tot)
        # L(< r_{1/2}) = 0.5 * L_tot -> (M/L)_{1/2} = 2 * M_{1/2} / L_tot = 100
        assert ml_half == pytest.approx(100.0, rel=1e-15)
        assert ml_half == pytest.approx(2.0 * (m_half / l_tot), rel=1e-15)

    def test_mean_enclosed_dm_density_exact(self) -> None:
        m_half = 9.30e6
        r_eff = 100.0
        r_half_3d = (4.0 / 3.0) * r_eff
        expected_rho = m_half / ((4.0 / 3.0) * math.pi * r_half_3d**3)
        assert mean_enclosed_dm_density_msun_pc3(m_half, r_eff) == pytest.approx(expected_rho, rel=1e-15)

    def test_mean_enclosed_dm_density_scaling_with_radius(self) -> None:
        # At fixed M_{1/2}, rho scales as R_e^-3
        rho1 = mean_enclosed_dm_density_msun_pc3(1.0e7, 100.0)
        rho2 = mean_enclosed_dm_density_msun_pc3(1.0e7, 200.0)
        assert rho1 / rho2 == pytest.approx(8.0, rel=1e-15)

        # At fixed sigma_los, M_{1/2} ~ R_e so rho scales as R_e^-2
        m1 = wolf10_half_light_mass_msun(10.0, 100.0)
        m2 = wolf10_half_light_mass_msun(10.0, 200.0)
        assert mean_enclosed_dm_density_msun_pc3(m1, 100.0) / mean_enclosed_dm_density_msun_pc3(
            m2, 200.0
        ) == pytest.approx(4.0, rel=1e-15)

    def test_mean_surface_brightness_and_mag_conversion(self) -> None:
        l_tot = 2.0e6
        r_eff = 200.0
        sb_phys = mean_surface_brightness_lsun_pc2(l_tot, r_eff)
        assert sb_phys == pytest.approx(l_tot / (2.0 * math.pi * r_eff**2), rel=1e-15)

        # Factor of 10 brighter in Lsun/pc^2 -> 2.5 mag/arcsec^2 brighter (smaller mu)
        mu1 = surface_brightness_mag_arcsec2_from_lsun_pc2(1.0)
        mu10 = surface_brightness_mag_arcsec2_from_lsun_pc2(10.0)
        assert mu1 == pytest.approx(SOLAR_V_ABS_MAG + SURFACE_BRIGHTNESS_ZP_OFFSET, abs=1e-14)
        assert (mu1 - mu10) == pytest.approx(2.5, abs=1e-14)

    @pytest.mark.parametrize("bad_val", _BAD_POSITIVE_VALUES)
    def test_invalid_inputs_raise(self, bad_val: Any) -> None:
        with pytest.raises(ValueError):
            dynamical_mass_to_light_half_msun_lsun(bad_val, 1.0e5)
        with pytest.raises(ValueError):
            dynamical_mass_to_light_half_msun_lsun(1.0e7, bad_val)
        with pytest.raises(ValueError):
            mean_enclosed_dm_density_msun_pc3(bad_val, 100.0)
        with pytest.raises(ValueError):
            mean_enclosed_dm_density_msun_pc3(1.0e7, bad_val)
        with pytest.raises(ValueError):
            mean_surface_brightness_lsun_pc2(bad_val, 100.0)
        with pytest.raises(ValueError):
            mean_surface_brightness_lsun_pc2(1.0e6, bad_val)
        with pytest.raises(ValueError):
            surface_brightness_mag_arcsec2_from_lsun_pc2(bad_val)

    @pytest.mark.parametrize("bad_val", _BAD_FINITE_VALUES)
    def test_invalid_solar_mag_raises(self, bad_val: Any) -> None:
        with pytest.raises(ValueError):
            surface_brightness_mag_arcsec2_from_lsun_pc2(1.0, m_sun=bad_val)


# ---------------------------------------------------------------------------
# Frozen dataclasses & end-to-end summary (Sculptor-like dSph benchmark)
# ---------------------------------------------------------------------------


class TestDataclassesAndSummary:
    def test_sculptor_like_dsph_summary(self) -> None:
        # Representative Sculptor dSph parameters (McConnachie 2012; Wolf+10)
        props = DwarfGalaxyProperties(
            sigma_los_kms=9.2,
            r_eff_2d_pc=283.0,
            total_luminosity_lsun=2.3e6,
            stellar_mass_msun=2.3e6,
        )
        summary = summarize_dwarf_dynamics(props)

        assert isinstance(summary, DwarfDynamicsSummary)
        assert summary.r_half_3d_pc == pytest.approx(deprojected_half_light_radius_pc(283.0), rel=1e-15)
        assert summary.m_half_wolf10_msun == pytest.approx(wolf10_half_light_mass_msun(9.2, 283.0), rel=1e-15)
        assert summary.m_half_walker09_msun == pytest.approx(walker09_half_light_mass_msun(9.2, 283.0), rel=1e-15)
        assert summary.v_circ_half_kms == pytest.approx(half_light_circular_velocity_kms(9.2), rel=1e-15)
        assert summary.mass_to_light_half_msun_lsun == pytest.approx(
            dynamical_mass_to_light_half_msun_lsun(summary.m_half_wolf10_msun, 2.3e6),
            rel=1e-15,
        )
        assert summary.mean_density_half_msun_pc3 == pytest.approx(
            mean_enclosed_dm_density_msun_pc3(summary.m_half_wolf10_msun, 283.0),
            rel=1e-15,
        )
        assert summary.mean_surface_brightness_lsun_pc2 == pytest.approx(
            mean_surface_brightness_lsun_pc2(2.3e6, 283.0), rel=1e-15
        )
        assert summary.mean_surface_brightness_v_mag_arcsec2 == pytest.approx(
            surface_brightness_mag_arcsec2_from_lsun_pc2(summary.mean_surface_brightness_lsun_pc2),
            rel=1e-15,
        )
        assert summary.expected_fe_h_kirby13 == pytest.approx(kirby13_dwarf_fe_h(2.3e6), rel=1e-15)
        # Physical sanity checks for a classical Milky Way dSph
        assert 1.5e7 < summary.m_half_wolf10_msun < 3.0e7
        assert 10.0 < summary.mass_to_light_half_msun_lsun < 40.0
        assert 22.0 < summary.mean_surface_brightness_v_mag_arcsec2 < 26.0
        assert -2.0 < summary.expected_fe_h_kirby13 < -1.4

    def test_dataclasses_are_frozen(self) -> None:
        props = DwarfGalaxyProperties(
            sigma_los_kms=10.0,
            r_eff_2d_pc=100.0,
            total_luminosity_lsun=1.0e5,
            stellar_mass_msun=1.0e5,
        )
        summary = summarize_dwarf_dynamics(props)
        with pytest.raises(FrozenInstanceError):
            props.sigma_los_kms = 12.0  # type: ignore[misc]
        with pytest.raises(FrozenInstanceError):
            summary.v_circ_half_kms = 20.0  # type: ignore[misc]

    @pytest.mark.parametrize("bad_val", _BAD_POSITIVE_VALUES)
    def test_properties_validation(self, bad_val: Any) -> None:
        with pytest.raises(ValueError):
            DwarfGalaxyProperties(bad_val, 100.0, 1.0e5, 1.0e5)
        with pytest.raises(ValueError):
            DwarfGalaxyProperties(10.0, bad_val, 1.0e5, 1.0e5)
        with pytest.raises(ValueError):
            DwarfGalaxyProperties(10.0, 100.0, bad_val, 1.0e5)
        with pytest.raises(ValueError):
            DwarfGalaxyProperties(10.0, 100.0, 1.0e5, bad_val)

    def test_summarize_rejects_wrong_type(self) -> None:
        with pytest.raises(ValueError):
            summarize_dwarf_dynamics("not-props")  # type: ignore[arg-type]
