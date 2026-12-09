"""Unit tests for cgs_client.galaxy_cgm_ionization."""

from __future__ import annotations

import dataclasses
import math
from typing import Any

import pytest

from cgs_client.galaxy_cgm_ionization import (
    BOLTZMANN_ERG_K,
    DEFAULT_MU_COOL,
    DEFAULT_MU_HOT,
    KM_TO_CM,
    KMS_MYR_TO_PC,
    MYR_TO_S,
    PC_TO_CM,
    SPEED_OF_LIGHT_CM_S,
    CGMCloudIonizationState,
    cgm_cloud_thickness_pc,
    cgm_total_nh_from_nhi_cm2,
    cloud_sound_crossing_time_myr,
    gronke_oh18_survival_ratio,
    hydrogen_density_from_u_cm3,
    ionization_parameter_u,
    isobaric_cool_cloud_density_cm3,
    mccourt18_shattering_length_pc,
    shattering_regime_ratio,
    summarize_cgm_cloud_ionization,
    thermal_pressure_k_cm3,
)

INVALID_POSITIVE_INPUTS: list[Any] = [
    0,
    0.0,
    -1.0,
    -1e-30,
    math.nan,
    math.inf,
    -math.inf,
    True,
    False,
    "1.0",
    None,
]


def test_physical_constants_sanity() -> None:
    assert math.isclose(SPEED_OF_LIGHT_CM_S, 2.99792458e10, rel_tol=1e-15)
    assert math.isclose(PC_TO_CM, 3.0856775814913673e18, rel_tol=1e-15)
    assert math.isclose(KM_TO_CM, 1.0e5, rel_tol=1e-15)
    assert math.isclose(MYR_TO_S, 3.15576e13, rel_tol=1e-15)
    assert math.isclose(KMS_MYR_TO_PC, 1.022712165045695, rel_tol=1e-12)
    assert math.isclose(BOLTZMANN_ERG_K, 1.380649e-16, rel_tol=1e-15)
    assert DEFAULT_MU_HOT == pytest.approx(0.59)
    assert DEFAULT_MU_COOL == pytest.approx(0.62)


def test_ionization_parameter_cos_halos_benchmark() -> None:
    # Typical low-z Haardt & Madau (2012) ionizing flux Phi_H ~ 1e4 cm^-2 s^-1
    # and cool CGM density n_H = 1e-3 cm^-3 -> U ~ 3.336e-4 (log U ~ -3.48)
    phi = 1.0e4
    n_h = 1.0e-3
    u_val = ionization_parameter_u(phi, n_h)
    expected = phi / (n_h * SPEED_OF_LIGHT_CM_S)
    assert math.isclose(u_val, expected, rel_tol=1e-14)
    assert -3.6 < math.log10(u_val) < -3.4


@pytest.mark.parametrize(
    ("phi", "n_h"),
    [
        (1.0e3, 1.0e-4),
        (1.0e4, 1.0e-3),
        (1.0e5, 1.0e-2),
        (2.5e6, 5.0e-1),
    ],
)
def test_ionization_parameter_exact_round_trip(phi: float, n_h: float) -> None:
    u_val = ionization_parameter_u(phi, n_h)
    n_h_recovered = hydrogen_density_from_u_cm3(phi, u_val)
    assert math.isclose(n_h_recovered, n_h, rel_tol=1e-13)

    u_recovered = ionization_parameter_u(phi, n_h_recovered)
    assert math.isclose(u_recovered, u_val, rel_tol=1e-13)


def test_ionization_parameter_scaling() -> None:
    u_base = ionization_parameter_u(1.0e4, 1.0e-3)
    assert math.isclose(ionization_parameter_u(2.0e4, 1.0e-3), 2.0 * u_base, rel_tol=1e-14)
    assert math.isclose(ionization_parameter_u(1.0e4, 2.0e-3), 0.5 * u_base, rel_tol=1e-14)


def test_cgm_total_nh_and_cloud_thickness_benchmark() -> None:
    # COS-Halos LLS: N_HI = 1e17 cm^-2, x_HI = 1e-2 -> N_H = 1e19 cm^-2
    # At n_H = 1e-3 cm^-3 -> L_cloud = 1e22 cm ~ 3240.8 pc (~3.24 kpc)
    n_h_col = cgm_total_nh_from_nhi_cm2(1.0e17, 1.0e-2)
    assert math.isclose(n_h_col, 1.0e19, rel_tol=1e-14)

    thickness_pc = cgm_cloud_thickness_pc(n_h_col, 1.0e-3)
    assert math.isclose(thickness_pc, 1.0e22 / PC_TO_CM, rel_tol=1e-14)
    assert 3000.0 < thickness_pc < 3500.0


def test_cgm_total_nh_fully_neutral_boundary() -> None:
    assert math.isclose(cgm_total_nh_from_nhi_cm2(1.0e20, 1.0), 1.0e20, rel_tol=1e-15)


@pytest.mark.parametrize("bad_xhi", [0.0, -0.1, 1.0001, 2.0, math.nan, math.inf, True, False, "0.5"])
def test_cgm_total_nh_invalid_xhi(bad_xhi: Any) -> None:
    with pytest.raises(ValueError):
        cgm_total_nh_from_nhi_cm2(1.0e17, bad_xhi)


@pytest.mark.parametrize(
    ("n_hot", "t_hot", "t_cool"),
    [
        (1.0e-4, 2.0e6, 1.0e4),
        (5.0e-5, 1.5e6, 1.2e4),
        (3.0e-4, 5.0e6, 2.0e4),
        (1.0e-3, 1.0e7, 1.0e4),
    ],
)
def test_isobaric_cool_cloud_pressure_equilibrium(
    n_hot: float,
    t_hot: float,
    t_cool: float,
) -> None:
    n_cool = isobaric_cool_cloud_density_cm3(n_hot, t_hot, t_cool)
    p_hot_k = thermal_pressure_k_cm3(n_hot, t_hot)
    p_cool_k = thermal_pressure_k_cm3(n_cool, t_cool)
    assert math.isclose(p_cool_k, p_hot_k, rel_tol=1e-13)

    p_hot_erg = n_hot * BOLTZMANN_ERG_K * t_hot
    p_cool_erg = n_cool * BOLTZMANN_ERG_K * t_cool
    assert math.isclose(p_cool_erg, p_hot_erg, rel_tol=1e-13)


def test_isobaric_cool_cloud_density_exact_value() -> None:
    n_cool = isobaric_cool_cloud_density_cm3(1.0e-4, 2.0e6, 1.0e4, mu_hot=0.59, mu_cool=0.62)
    assert math.isclose(n_cool, 2.0e-2, rel_tol=1e-14)


def test_mccourt18_shattering_length_benchmark() -> None:
    # Cool CGM: c_s ~ 15 km/s, t_cool ~ 0.1 Myr -> l_shatter ~ 1.534 pc (in 0.1 - 10 pc)
    l_shatter = mccourt18_shattering_length_pc(15.0, 0.1)
    assert 0.1 <= l_shatter <= 10.0
    assert math.isclose(l_shatter, 15.0 * 0.1 * KMS_MYR_TO_PC, rel_tol=1e-14)


@pytest.mark.parametrize(
    ("c_s", "t_cool"),
    [
        (10.0, 0.05),
        (15.0, 0.1),
        (20.0, 1.0),
        (12.5, 0.25),
    ],
)
def test_shattering_length_and_sound_crossing_round_trip(c_s: float, t_cool: float) -> None:
    l_shatter = mccourt18_shattering_length_pc(c_s, t_cool)
    t_sc = cloud_sound_crossing_time_myr(l_shatter, c_s)
    assert math.isclose(t_sc, t_cool, rel_tol=1e-13)


def test_shattering_regime_ratio_classification() -> None:
    ratio_unstable, regime_unstable = shattering_regime_ratio(100.0, 1.5)
    assert math.isclose(ratio_unstable, 100.0 / 1.5, rel_tol=1e-14)
    assert regime_unstable == "shattering_unstable"

    ratio_boundary, regime_boundary = shattering_regime_ratio(2.0, 2.0)
    assert math.isclose(ratio_boundary, 1.0, rel_tol=1e-15)
    assert regime_boundary == "coherently_cooling"

    ratio_coherent, regime_coherent = shattering_regime_ratio(0.5, 2.0)
    assert math.isclose(ratio_coherent, 0.25, rel_tol=1e-14)
    assert regime_coherent == "coherently_cooling"


def test_gronke_oh18_survival_ratio() -> None:
    ratio_grow, survives_grow = gronke_oh18_survival_ratio(0.4, 2.0)
    assert math.isclose(ratio_grow, 0.2, rel_tol=1e-14)
    assert survives_grow is True

    ratio_edge, survives_edge = gronke_oh18_survival_ratio(1.5, 1.5)
    assert math.isclose(ratio_edge, 1.0, rel_tol=1e-15)
    assert survives_edge is False

    ratio_destroy, survives_destroy = gronke_oh18_survival_ratio(3.0, 1.0)
    assert math.isclose(ratio_destroy, 3.0, rel_tol=1e-14)
    assert survives_destroy is False


def test_summarize_cgm_cloud_ionization_minimal_and_full() -> None:
    minimal = summarize_cgm_cloud_ionization(1.0e4, 1.0e-3)
    assert isinstance(minimal, CGMCloudIonizationState)
    assert math.isclose(minimal.ionization_u, ionization_parameter_u(1.0e4, 1.0e-3), rel_tol=1e-14)
    assert minimal.n_hi_cm2 is None
    assert minimal.cloud_thickness_pc is None
    assert minimal.n_cool_isobaric_cm3 is None
    assert minimal.l_shatter_pc is None
    assert minimal.t_sc_myr is None
    assert minimal.shattering_ratio is None
    assert minimal.shattering_regime is None
    assert minimal.survival_ratio is None
    assert minimal.survives_and_grows is None

    full = summarize_cgm_cloud_ionization(
        phi_ionizing_cm2_s=1.0e4,
        n_h_cm3=1.0e-3,
        n_hi_cm2=1.0e17,
        neutral_fraction_xhi=1.0e-2,
        n_hot_cm3=1.0e-4,
        t_hot_k=2.0e6,
        t_cool_k=1.0e4,
        sound_speed_cool_kms=15.0,
        t_cool_myr=0.1,
        cloud_radius_pc=50.0,
        t_cool_mix_myr=0.5,
        t_cc_myr=2.0,
    )
    assert full.n_h_col_cm2 == pytest.approx(1.0e19, rel=1e-13)
    assert full.cloud_thickness_pc == pytest.approx(cgm_cloud_thickness_pc(1.0e19, 1.0e-3), rel=1e-13)
    assert full.n_cool_isobaric_cm3 == pytest.approx(2.0e-2, rel=1e-13)
    assert full.l_shatter_pc == pytest.approx(mccourt18_shattering_length_pc(15.0, 0.1), rel=1e-13)
    assert full.t_sc_myr == pytest.approx(cloud_sound_crossing_time_myr(50.0, 15.0), rel=1e-13)
    assert full.shattering_regime == "shattering_unstable"
    assert full.shattering_ratio is not None and full.shattering_ratio > 1.0
    assert full.survival_ratio == pytest.approx(0.25, rel=1e-13)
    assert full.survives_and_grows is True

    with pytest.raises(dataclasses.FrozenInstanceError):
        full.ionization_u = 0.0  # type: ignore[misc]


def test_summarize_cgm_cloud_ionization_mismatched_optional_args() -> None:
    with pytest.raises(ValueError, match="n_hi_cm2"):
        summarize_cgm_cloud_ionization(1.0e4, 1.0e-3, n_hi_cm2=1.0e17)
    with pytest.raises(ValueError, match="n_hi_cm2"):
        summarize_cgm_cloud_ionization(1.0e4, 1.0e-3, neutral_fraction_xhi=0.1)
    with pytest.raises(ValueError, match="n_hot_cm3"):
        summarize_cgm_cloud_ionization(1.0e4, 1.0e-3, n_hot_cm3=1.0e-4, t_hot_k=1.0e6)
    with pytest.raises(ValueError, match="sound_speed_cool_kms"):
        summarize_cgm_cloud_ionization(1.0e4, 1.0e-3, t_cool_myr=0.1)
    with pytest.raises(ValueError, match="t_cool_mix_myr"):
        summarize_cgm_cloud_ionization(1.0e4, 1.0e-3, t_cool_mix_myr=0.5)
    with pytest.raises(ValueError, match="t_cool_mix_myr"):
        summarize_cgm_cloud_ionization(1.0e4, 1.0e-3, t_cc_myr=2.0)


@pytest.mark.parametrize("bad", INVALID_POSITIVE_INPUTS)
def test_strict_input_validation_all_functions(bad: Any) -> None:
    with pytest.raises(ValueError):
        ionization_parameter_u(bad, 1.0e-3)
    with pytest.raises(ValueError):
        ionization_parameter_u(1.0e4, bad)
    with pytest.raises(ValueError):
        hydrogen_density_from_u_cm3(bad, 1.0e-3)
    with pytest.raises(ValueError):
        hydrogen_density_from_u_cm3(1.0e4, bad)
    with pytest.raises(ValueError):
        cgm_total_nh_from_nhi_cm2(bad, 0.1)
    with pytest.raises(ValueError):
        cgm_cloud_thickness_pc(bad, 1.0e-3)
    with pytest.raises(ValueError):
        cgm_cloud_thickness_pc(1.0e19, bad)
    with pytest.raises(ValueError):
        thermal_pressure_k_cm3(bad, 1.0e4)
    with pytest.raises(ValueError):
        thermal_pressure_k_cm3(1.0e-2, bad)
    with pytest.raises(ValueError):
        isobaric_cool_cloud_density_cm3(bad, 1.0e6, 1.0e4)
    with pytest.raises(ValueError):
        isobaric_cool_cloud_density_cm3(1.0e-4, bad, 1.0e4)
    with pytest.raises(ValueError):
        isobaric_cool_cloud_density_cm3(1.0e-4, 1.0e6, bad)
    with pytest.raises(ValueError):
        isobaric_cool_cloud_density_cm3(1.0e-4, 1.0e6, 1.0e4, mu_hot=bad)
    with pytest.raises(ValueError):
        isobaric_cool_cloud_density_cm3(1.0e-4, 1.0e6, 1.0e4, mu_cool=bad)
    with pytest.raises(ValueError):
        mccourt18_shattering_length_pc(bad, 0.1)
    with pytest.raises(ValueError):
        mccourt18_shattering_length_pc(15.0, bad)
    with pytest.raises(ValueError):
        cloud_sound_crossing_time_myr(bad, 15.0)
    with pytest.raises(ValueError):
        cloud_sound_crossing_time_myr(10.0, bad)
    with pytest.raises(ValueError):
        shattering_regime_ratio(bad, 1.0)
    with pytest.raises(ValueError):
        shattering_regime_ratio(10.0, bad)
    with pytest.raises(ValueError):
        gronke_oh18_survival_ratio(bad, 1.0)
    with pytest.raises(ValueError):
        gronke_oh18_survival_ratio(1.0, bad)


def test_overflow_and_underflow_guards() -> None:
    with pytest.raises(ValueError, match="overflowed or underflowed"):
        ionization_parameter_u(1e308, 1e-300)
    with pytest.raises(ValueError, match="overflowed or underflowed"):
        ionization_parameter_u(1e-308, 1e300)
    with pytest.raises(ValueError, match="overflowed or underflowed"):
        isobaric_cool_cloud_density_cm3(1e300, 1e300, 1e-100)
    with pytest.raises(ValueError, match="overflowed or underflowed"):
        mccourt18_shattering_length_pc(1e300, 1e300)
