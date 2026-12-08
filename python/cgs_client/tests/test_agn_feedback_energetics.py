"""Unit tests for pure-Python X-ray cavity AGN feedback energetics utilities."""

from __future__ import annotations

from dataclasses import FrozenInstanceError
import math
from typing import Any

import pytest

from cgs_client import agn_feedback_energetics
from cgs_client.agn_feedback_energetics import (
    AU_CM,
    CAVAGNOLO10_INTERCEPT,
    CAVAGNOLO10_P_CAV_PIVOT_ERG_S,
    CAVAGNOLO10_P_RADIO_PIVOT_ERG_S,
    CAVAGNOLO10_SLOPE,
    DEFAULT_CAVITY_GAMMA_AD,
    DEFAULT_DRAG_CD,
    DEFAULT_ICM_GAMMA_GAS,
    DEFAULT_ICM_MU,
    EV_ERG,
    JULIAN_YEAR_S,
    KEV_ERG,
    KPC_CM,
    MP_G,
    MYR_S,
    PC_CM,
    THERMAL_GAS_GAMMA_AD,
    CavityEnergeticsSummary,
    CavityGeometry,
    cavagnolo10_p_cav_from_radio_erg_s,
    cavity_buoyancy_time_myr,
    cavity_enthalpy_erg,
    cavity_jet_power_erg_s,
    cavity_sound_crossing_time_myr,
    cooling_balance_ratio,
    ellipsoid_cavity_volume_cm3,
    summarize_cavity_energetics,
)


class _FakeNumpyBool:
    """Mimics ``numpy.bool_`` for bool-like guard testing without numpy."""


_FakeNumpyBool.__name__ = "bool_"


INVALID_POSITIVE_VALUES: tuple[Any, ...] = (
    0.0,
    -1.0,
    -1.0e-30,
    math.nan,
    math.inf,
    -math.inf,
    True,
    False,
    _FakeNumpyBool(),
    "10.0",
    None,
)


class TestConstantsAndExports:
    """Sanity checks for physical constants and module exports."""

    def test_constants_consistency(self) -> None:
        assert PC_CM == pytest.approx((648_000.0 / math.pi) * AU_CM, rel=1e-15)
        assert KPC_CM == pytest.approx(1.0e3 * PC_CM, rel=1e-15)
        assert MYR_S == pytest.approx(1.0e6 * JULIAN_YEAR_S, rel=1e-15)
        assert KEV_ERG == pytest.approx(1.0e3 * EV_ERG, rel=1e-15)
        assert DEFAULT_CAVITY_GAMMA_AD == pytest.approx(4.0 / 3.0, rel=1e-15)
        assert THERMAL_GAS_GAMMA_AD == pytest.approx(5.0 / 3.0, rel=1e-15)
        assert DEFAULT_DRAG_CD == 0.75
        assert DEFAULT_ICM_MU == 0.59
        assert DEFAULT_ICM_GAMMA_GAS == pytest.approx(5.0 / 3.0, rel=1e-15)
        assert CAVAGNOLO10_SLOPE == 0.75
        assert CAVAGNOLO10_INTERCEPT == 1.91
        assert CAVAGNOLO10_P_CAV_PIVOT_ERG_S == 1.0e42
        assert CAVAGNOLO10_P_RADIO_PIVOT_ERG_S == 1.0e40

    def test_all_exports_exist(self) -> None:
        for name in agn_feedback_energetics.__all__:
            assert hasattr(agn_feedback_energetics, name)


class TestEllipsoidCavityVolume:
    """Tests for ``ellipsoid_cavity_volume_cm3``."""

    def test_prolate_default_and_explicit_match(self) -> None:
        a_kpc, b_kpc = 12.0, 8.0
        vol_default = ellipsoid_cavity_volume_cm3(a_kpc, b_kpc)
        vol_explicit = ellipsoid_cavity_volume_cm3(a_kpc, b_kpc, semi_depth_kpc=b_kpc)
        expected = (4.0 / 3.0) * math.pi * a_kpc * b_kpc * b_kpc * (KPC_CM**3)

        assert vol_default == vol_explicit
        assert vol_default == pytest.approx(expected, rel=1e-15)

    def test_oblate_spherical_and_triaxial(self) -> None:
        r = 10.0
        v_sphere = ellipsoid_cavity_volume_cm3(r, r)
        assert v_sphere == pytest.approx((4.0 / 3.0) * math.pi * (r * KPC_CM) ** 3, rel=1e-15)

        v_oblate = ellipsoid_cavity_volume_cm3(12.0, 8.0, semi_depth_kpc=12.0)
        assert v_oblate == pytest.approx(
            (4.0 / 3.0) * math.pi * 12.0 * 8.0 * 12.0 * (KPC_CM**3), rel=1e-15
        )

        v_triaxial = ellipsoid_cavity_volume_cm3(12.0, 8.0, semi_depth_kpc=5.0)
        assert v_triaxial == pytest.approx(
            (4.0 / 3.0) * math.pi * 12.0 * 8.0 * 5.0 * (KPC_CM**3), rel=1e-15
        )

    def test_cubic_scaling_and_integer_inputs(self) -> None:
        v1 = ellipsoid_cavity_volume_cm3(2, 1)
        v2 = ellipsoid_cavity_volume_cm3(4, 2)
        assert v2 == pytest.approx(8.0 * v1, rel=1e-15)

    @pytest.mark.parametrize("bad", INVALID_POSITIVE_VALUES)
    def test_rejects_invalid_semi_major(self, bad: Any) -> None:
        with pytest.raises(ValueError, match="semi_major_kpc"):
            ellipsoid_cavity_volume_cm3(bad, 5.0)

    @pytest.mark.parametrize("bad", INVALID_POSITIVE_VALUES)
    def test_rejects_invalid_semi_minor(self, bad: Any) -> None:
        with pytest.raises(ValueError, match="semi_minor_kpc"):
            ellipsoid_cavity_volume_cm3(10.0, bad)

    @pytest.mark.parametrize("bad", [v for v in INVALID_POSITIVE_VALUES if v is not None])
    def test_rejects_invalid_semi_depth(self, bad: Any) -> None:
        with pytest.raises(ValueError, match="semi_depth_kpc"):
            ellipsoid_cavity_volume_cm3(10.0, 5.0, semi_depth_kpc=bad)


class TestCavityEnthalpy:
    """Tests for ``cavity_enthalpy_erg``."""

    def test_exact_relativistic_4pv_and_thermal_2p5pv(self) -> None:
        p = 1.0e-10
        v = 2.0e68

        # Exact 4 PV for gamma = 4/3 (default)
        e_rel = cavity_enthalpy_erg(p, v)
        assert e_rel == 4.0 * p * v

        # Exact 2.5 PV for monatomic thermal gas gamma = 5/3
        e_therm = cavity_enthalpy_erg(p, v, gamma_ad=5.0 / 3.0)
        assert e_therm == 2.5 * p * v

        # General gamma = 2 -> gamma / (gamma - 1) = 2
        e_mag = cavity_enthalpy_erg(p, v, gamma_ad=2.0)
        assert e_mag == pytest.approx(2.0 * p * v, rel=1e-15)

    def test_linearity_and_monotonicity_in_gamma(self) -> None:
        p, v = 3.5e-11, 1.2e67
        e_base = cavity_enthalpy_erg(p, v)
        assert cavity_enthalpy_erg(2.0 * p, v) == pytest.approx(2.0 * e_base, rel=1e-15)
        assert cavity_enthalpy_erg(p, 3.0 * v) == pytest.approx(3.0 * e_base, rel=1e-15)

        gammas = [1.1, 4.0 / 3.0, 1.5, 5.0 / 3.0, 2.0]
        enthalpies = [cavity_enthalpy_erg(p, v, gamma_ad=g) for g in gammas]
        assert all(enthalpies[i] > enthalpies[i + 1] for i in range(len(enthalpies) - 1))

    @pytest.mark.parametrize("bad", INVALID_POSITIVE_VALUES)
    def test_rejects_invalid_pressure_and_volume(self, bad: Any) -> None:
        with pytest.raises(ValueError, match="pressure_cgs"):
            cavity_enthalpy_erg(bad, 1.0e67)
        with pytest.raises(ValueError, match="volume_cm3"):
            cavity_enthalpy_erg(1.0e-10, bad)

    @pytest.mark.parametrize(
        "bad_gamma",
        (1.0, 0.999999, 0.0, -4.0 / 3.0, math.nan, math.inf, -math.inf, True, False, _FakeNumpyBool(), "4/3", None),
    )
    def test_rejects_invalid_gamma_ad(self, bad_gamma: Any) -> None:
        with pytest.raises(ValueError, match="gamma_ad"):
            cavity_enthalpy_erg(1.0e-10, 1.0e67, gamma_ad=bad_gamma)


class TestCavityBuoyancyTime:
    """Tests for ``cavity_buoyancy_time_myr``."""

    def test_exact_formula_and_cluster_benchmark(self) -> None:
        # Spherical cavity r = 10 kpc at R = 20 kpc in g = 2.9e-8 cm s^-2
        r_kpc = 20.0
        radius_kpc = 10.0
        s_kpc2 = math.pi * radius_kpc**2
        v_kpc3 = (4.0 / 3.0) * math.pi * radius_kpc**3
        g_cgs = 2.9e-8

        t_myr = cavity_buoyancy_time_myr(r_kpc, s_kpc2, v_kpc3, g_cgs)

        # Direct CGS computation
        r_cm = r_kpc * KPC_CM
        s_cm2 = s_kpc2 * (KPC_CM**2)
        v_cm3 = v_kpc3 * (KPC_CM**3)
        expected_myr = (r_cm * math.sqrt((s_cm2 * 0.75) / (2.0 * g_cgs * v_cm3))) / MYR_S

        assert t_myr == pytest.approx(expected_myr, rel=1e-14)
        # Typical Birzan+04 cluster buoyancy age is ~34.7 Myr for these parameters
        assert t_myr == pytest.approx(34.7, rel=1e-2)

    def test_scaling_laws(self) -> None:
        t0 = cavity_buoyancy_time_myr(20.0, 300.0, 4000.0, 3.0e-8, drag_cd=0.75)
        assert cavity_buoyancy_time_myr(40.0, 300.0, 4000.0, 3.0e-8) == pytest.approx(
            2.0 * t0, rel=1e-15
        )
        assert cavity_buoyancy_time_myr(20.0, 1200.0, 4000.0, 3.0e-8) == pytest.approx(
            2.0 * t0, rel=1e-15
        )
        assert cavity_buoyancy_time_myr(20.0, 300.0, 16000.0, 3.0e-8) == pytest.approx(
            0.5 * t0, rel=1e-15
        )
        assert cavity_buoyancy_time_myr(20.0, 300.0, 4000.0, 1.2e-7) == pytest.approx(
            0.5 * t0, rel=1e-15
        )
        assert cavity_buoyancy_time_myr(20.0, 300.0, 4000.0, 3.0e-8, drag_cd=3.0) == pytest.approx(
            2.0 * t0, rel=1e-15
        )

    @pytest.mark.parametrize("bad", INVALID_POSITIVE_VALUES)
    def test_rejects_invalid_inputs(self, bad: Any) -> None:
        with pytest.raises(ValueError, match="distance_kpc"):
            cavity_buoyancy_time_myr(bad, 300.0, 4000.0, 3.0e-8)
        with pytest.raises(ValueError, match="cross_section_kpc2"):
            cavity_buoyancy_time_myr(20.0, bad, 4000.0, 3.0e-8)
        with pytest.raises(ValueError, match="volume_kpc3"):
            cavity_buoyancy_time_myr(20.0, 300.0, bad, 3.0e-8)
        with pytest.raises(ValueError, match="g_accel_cm_s2"):
            cavity_buoyancy_time_myr(20.0, 300.0, 4000.0, bad)
        with pytest.raises(ValueError, match="drag_cd"):
            cavity_buoyancy_time_myr(20.0, 300.0, 4000.0, 3.0e-8, drag_cd=bad)


class TestCavitySoundCrossingTime:
    """Tests for ``cavity_sound_crossing_time_myr``."""

    def test_exact_formula_and_cluster_benchmark(self) -> None:
        r_kpc = 20.0
        temp_kev = 4.0
        t_cs = cavity_sound_crossing_time_myr(r_kpc, temp_kev)

        c_s = math.sqrt(((5.0 / 3.0) * temp_kev * KEV_ERG) / (0.59 * MP_G))
        expected = (r_kpc * KPC_CM) / (c_s * MYR_S)

        assert t_cs == pytest.approx(expected, rel=1e-15)
        # c_s ~ 1040 km/s -> 20 kpc / c_s ~ 18.8 Myr
        assert t_cs == pytest.approx(18.8, rel=1e-2)

    def test_scaling_laws(self) -> None:
        t0 = cavity_sound_crossing_time_myr(20.0, 4.0, mu=0.59, gamma_gas=5.0 / 3.0)
        assert cavity_sound_crossing_time_myr(60.0, 4.0) == pytest.approx(3.0 * t0, rel=1e-15)
        assert cavity_sound_crossing_time_myr(20.0, 16.0) == pytest.approx(0.5 * t0, rel=1e-15)
        assert cavity_sound_crossing_time_myr(20.0, 4.0, mu=4.0 * 0.59) == pytest.approx(
            2.0 * t0, rel=1e-15
        )
        assert cavity_sound_crossing_time_myr(
            20.0, 4.0, gamma_gas=4.0 * (5.0 / 3.0)
        ) == pytest.approx(0.5 * t0, rel=1e-15)

    @pytest.mark.parametrize("bad", INVALID_POSITIVE_VALUES)
    def test_rejects_invalid_inputs(self, bad: Any) -> None:
        with pytest.raises(ValueError, match="distance_kpc"):
            cavity_sound_crossing_time_myr(bad, 4.0)
        with pytest.raises(ValueError, match="temp_kev"):
            cavity_sound_crossing_time_myr(20.0, bad)
        with pytest.raises(ValueError, match="mu"):
            cavity_sound_crossing_time_myr(20.0, 4.0, mu=bad)
        with pytest.raises(ValueError, match="gamma_gas"):
            cavity_sound_crossing_time_myr(20.0, 4.0, gamma_gas=bad)


class TestJetPowerAndCoolingBalance:
    """Tests for ``cavity_jet_power_erg_s`` and ``cooling_balance_ratio``."""

    def test_jet_power_exact_and_scaling(self) -> None:
        e_erg = 1.0e59
        age_myr = 25.0
        p_cav = cavity_jet_power_erg_s(e_erg, age_myr)
        assert p_cav == pytest.approx(e_erg / (age_myr * MYR_S), rel=1e-15)
        assert cavity_jet_power_erg_s(2.0 * e_erg, age_myr) == pytest.approx(
            2.0 * p_cav, rel=1e-15
        )
        assert cavity_jet_power_erg_s(e_erg, 2.0 * age_myr) == pytest.approx(
            0.5 * p_cav, rel=1e-15
        )

    def test_cooling_balance_ratio(self) -> None:
        assert cooling_balance_ratio(5.0e44, 5.0e44) == pytest.approx(1.0, rel=1e-15)
        assert cooling_balance_ratio(2.5e45, 5.0e44) == pytest.approx(5.0, rel=1e-15)
        assert cooling_balance_ratio(1.0e44, 5.0e44) == pytest.approx(0.2, rel=1e-15)

    @pytest.mark.parametrize("bad", INVALID_POSITIVE_VALUES)
    def test_rejects_invalid_inputs(self, bad: Any) -> None:
        with pytest.raises(ValueError, match="enthalpy_erg"):
            cavity_jet_power_erg_s(bad, 20.0)
        with pytest.raises(ValueError, match="age_myr"):
            cavity_jet_power_erg_s(1.0e59, bad)
        with pytest.raises(ValueError, match="p_cav_erg_s"):
            cooling_balance_ratio(bad, 1.0e44)
        with pytest.raises(ValueError, match="l_cool_erg_s"):
            cooling_balance_ratio(1.0e44, bad)


class TestCavagnolo10RadioScaling:
    """Tests for ``cavagnolo10_p_cav_from_radio_erg_s``."""

    def test_exact_pivot_and_power_law_slope(self) -> None:
        # At P_1.4 = 10^40 erg/s -> log10(P_cav / 10^42) = 1.91 -> P_cav = 10^43.91 erg/s
        p_pivot = cavagnolo10_p_cav_from_radio_erg_s(1.0e40)
        assert p_pivot == pytest.approx(10.0**43.91, rel=1e-14)

        # Increasing P_1.4 by 1 dex increases P_cav by 0.75 dex
        p_high = cavagnolo10_p_cav_from_radio_erg_s(1.0e41)
        assert math.log10(p_high / p_pivot) == pytest.approx(0.75, rel=1e-14)

        # Decreasing P_1.4 by 2 dex decreases P_cav by 1.50 dex
        p_low = cavagnolo10_p_cav_from_radio_erg_s(1.0e38)
        assert math.log10(p_low / p_pivot) == pytest.approx(-1.50, rel=1e-14)

    @pytest.mark.parametrize("bad", INVALID_POSITIVE_VALUES)
    def test_rejects_invalid_radio_power(self, bad: Any) -> None:
        with pytest.raises(ValueError, match="p_1p4ghz_erg_s"):
            cavagnolo10_p_cav_from_radio_erg_s(bad)


class TestSummarizeCavityEnergetics:
    """Tests for ``CavityGeometry``, ``CavityEnergeticsSummary``, and ``summarize_cavity_energetics``."""

    def test_full_summary_consistency_and_immutability(self) -> None:
        summary = summarize_cavity_energetics(
            semi_major_kpc=15.0,
            semi_minor_kpc=10.0,
            distance_kpc=25.0,
            pressure_cgs=1.5e-10,
            temp_kev=4.0,
            g_accel_cm_s2=3.0e-8,
            l_cool_erg_s=2.0e44,
            p_1p4ghz_erg_s=1.0e41,
        )

        assert isinstance(summary, CavityEnergeticsSummary)
        assert isinstance(summary.geometry, CavityGeometry)

        # Prolate default: semi_depth_kpc == semi_minor_kpc
        assert summary.geometry.semi_depth_kpc == 10.0
        assert summary.geometry.cross_section_kpc2 == pytest.approx(
            math.pi * 10.0 * 10.0, rel=1e-15
        )
        assert summary.geometry.volume_cm3 == pytest.approx(
            ellipsoid_cavity_volume_cm3(15.0, 10.0), rel=1e-15
        )
        assert summary.enthalpy_erg == pytest.approx(
            cavity_enthalpy_erg(1.5e-10, summary.geometry.volume_cm3), rel=1e-15
        )
        assert summary.buoyancy_time_myr == pytest.approx(
            cavity_buoyancy_time_myr(
                25.0,
                summary.geometry.cross_section_kpc2,
                summary.geometry.volume_kpc3,
                3.0e-8,
            ),
            rel=1e-15,
        )
        assert summary.sound_crossing_time_myr == pytest.approx(
            cavity_sound_crossing_time_myr(25.0, 4.0), rel=1e-15
        )
        assert summary.p_cav_buoy_erg_s == pytest.approx(
            cavity_jet_power_erg_s(summary.enthalpy_erg, summary.buoyancy_time_myr),
            rel=1e-15,
        )
        assert summary.p_cav_sound_erg_s == pytest.approx(
            cavity_jet_power_erg_s(summary.enthalpy_erg, summary.sound_crossing_time_myr),
            rel=1e-15,
        )
        assert summary.cooling_balance_buoy == pytest.approx(
            cooling_balance_ratio(summary.p_cav_buoy_erg_s, 2.0e44), rel=1e-15
        )
        assert summary.cooling_balance_sound == pytest.approx(
            cooling_balance_ratio(summary.p_cav_sound_erg_s, 2.0e44), rel=1e-15
        )
        assert summary.radio_inferred_p_cav_erg_s == pytest.approx(
            cavagnolo10_p_cav_from_radio_erg_s(1.0e41), rel=1e-15
        )

        # Frozen dataclasses reject mutation
        with pytest.raises(FrozenInstanceError):
            summary.enthalpy_erg = 0.0  # type: ignore[misc]
        with pytest.raises(FrozenInstanceError):
            summary.geometry.semi_major_kpc = 0.0  # type: ignore[misc]

    def test_optional_arguments_default_none_and_custom_overrides(self) -> None:
        summary = summarize_cavity_energetics(
            semi_major_kpc=12.0,
            semi_minor_kpc=8.0,
            distance_kpc=20.0,
            pressure_cgs=1.0e-10,
            temp_kev=3.5,
            g_accel_cm_s2=2.5e-8,
            semi_depth_kpc=6.0,
            cross_section_kpc2=200.0,
            gamma_ad=5.0 / 3.0,
            drag_cd=0.5,
            mu=0.61,
            gamma_gas=5.0 / 3.0,
        )
        assert summary.geometry.semi_depth_kpc == 6.0
        assert summary.geometry.cross_section_kpc2 == 200.0
        assert summary.cooling_balance_buoy is None
        assert summary.cooling_balance_sound is None
        assert summary.radio_inferred_p_cav_erg_s is None
        assert summary.enthalpy_erg == pytest.approx(
            2.5 * 1.0e-10 * summary.geometry.volume_cm3, rel=1e-15
        )

    def test_rejects_invalid_optional_parameters(self) -> None:
        with pytest.raises(ValueError, match="cross_section_kpc2"):
            summarize_cavity_energetics(
                10.0, 5.0, 20.0, 1.0e-10, 4.0, 3.0e-8, cross_section_kpc2=-1.0
            )
        with pytest.raises(ValueError, match="l_cool_erg_s"):
            summarize_cavity_energetics(
                10.0, 5.0, 20.0, 1.0e-10, 4.0, 3.0e-8, l_cool_erg_s=0.0
            )
        with pytest.raises(ValueError, match="p_1p4ghz_erg_s"):
            summarize_cavity_energetics(
                10.0, 5.0, 20.0, 1.0e-10, 4.0, 3.0e-8, p_1p4ghz_erg_s=-1.0e40
            )
