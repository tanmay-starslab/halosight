"""Unit tests for pure-Python astrophysical units and CGM/ICM thermodynamics."""

from __future__ import annotations

import math
from typing import Any

import pytest

from cgs_client.units import (
    AU_CM,
    C_CM_S,
    DEFAULT_GAMMA_MONATOMIC,
    DEFAULT_MU_IONIZED,
    DEFAULT_X_H,
    DEFAULT_Y_HE,
    EV_ERG,
    G_CGS,
    GYR_S,
    JULIAN_YEAR_S,
    KB_ERG_K,
    KEV_ERG,
    KEV_TO_K,
    KM_CM,
    KPC_CM,
    MP_G,
    MPC_CM,
    MSUN_G,
    PC_CM,
    cm_to_kpc,
    cm_to_mpc,
    cooling_time_gyr,
    electron_density_cm3,
    freefall_time_gyr,
    g_to_msun,
    gas_entropy_kev_cm2,
    gyr_to_s,
    kelvin_to_kev,
    kev_to_kelvin,
    kpc_to_cm,
    mpc_to_cm,
    msun_to_g,
    number_density_h_cm3,
    s_to_gyr,
    sound_speed_kms,
    thermal_pressure_cgs,
    thermal_pressure_k_cm3,
)


class _FakeNumpyBool(int):
    """Minimal stand-in mimicking ``numpy.bool_`` without importing numpy."""


_FakeNumpyBool.__name__ = "bool_"


_BAD_SCALARS: tuple[Any, ...] = (
    math.nan,
    math.inf,
    -math.inf,
    True,
    False,
    _FakeNumpyBool(1),
    "1.0",
    None,
    [1.0],
    1.0 + 0.0j,
)


def test_codata_and_iau2015_constants() -> None:
    assert C_CM_S == pytest.approx(2.99792458e10, rel=1e-15)
    assert KB_ERG_K == pytest.approx(1.380649e-16, rel=1e-15)
    assert EV_ERG == pytest.approx(1.602176634e-12, rel=1e-15)
    assert KEV_ERG == pytest.approx(1.602176634e-9, rel=1e-15)
    assert KEV_TO_K == pytest.approx(1.1604518121550082e7, rel=1e-12)
    assert MP_G == pytest.approx(1.67262192369e-24, rel=1e-12)
    assert G_CGS == pytest.approx(6.67430e-8, rel=1e-12)
    assert AU_CM == pytest.approx(1.495978707e13, rel=1e-15)
    assert PC_CM == pytest.approx(3.0856775814913673e18, rel=1e-12)
    assert KPC_CM == pytest.approx(1.0e3 * PC_CM, rel=1e-15)
    assert MPC_CM == pytest.approx(1.0e6 * PC_CM, rel=1e-15)
    assert MSUN_G == pytest.approx(1.988409870698051e33, rel=1e-12)
    assert JULIAN_YEAR_S == pytest.approx(365.25 * 86400.0, rel=1e-15)
    assert GYR_S == pytest.approx(3.15576e16, rel=1e-15)
    assert KM_CM == 1.0e5
    assert DEFAULT_X_H == 0.76
    assert DEFAULT_Y_HE == 0.24
    assert DEFAULT_MU_IONIZED == 0.59
    assert DEFAULT_GAMMA_MONATOMIC == pytest.approx(5.0 / 3.0, rel=1e-15)


@pytest.mark.parametrize("val", [0.0, 1.0e-6, 1.0, 42.5, 1.0e12])
def test_exact_unit_round_trips(val: float) -> None:
    assert cm_to_kpc(kpc_to_cm(val)) == pytest.approx(val, rel=1e-14, abs=0.0)
    assert kpc_to_cm(cm_to_kpc(val)) == pytest.approx(val, rel=1e-14, abs=0.0)
    assert cm_to_mpc(mpc_to_cm(val)) == pytest.approx(val, rel=1e-14, abs=0.0)
    assert mpc_to_cm(cm_to_mpc(val)) == pytest.approx(val, rel=1e-14, abs=0.0)
    assert g_to_msun(msun_to_g(val)) == pytest.approx(val, rel=1e-14, abs=0.0)
    assert msun_to_g(g_to_msun(val)) == pytest.approx(val, rel=1e-14, abs=0.0)
    assert s_to_gyr(gyr_to_s(val)) == pytest.approx(val, rel=1e-14, abs=0.0)
    assert gyr_to_s(s_to_gyr(val)) == pytest.approx(val, rel=1e-14, abs=0.0)
    assert kelvin_to_kev(kev_to_kelvin(val)) == pytest.approx(val, rel=1e-14, abs=0.0)
    assert kev_to_kelvin(kelvin_to_kev(val)) == pytest.approx(val, rel=1e-14, abs=0.0)

    # Cross-scale consistency: 1 Mpc == 1000 kpc.
    assert mpc_to_cm(val) == pytest.approx(kpc_to_cm(1000.0 * val), rel=1e-14, abs=0.0)


def test_converter_exact_zero() -> None:
    assert kpc_to_cm(0.0) == 0.0
    assert cm_to_kpc(0.0) == 0.0
    assert mpc_to_cm(0.0) == 0.0
    assert cm_to_mpc(0.0) == 0.0
    assert msun_to_g(0.0) == 0.0
    assert g_to_msun(0.0) == 0.0
    assert gyr_to_s(0.0) == 0.0
    assert s_to_gyr(0.0) == 0.0
    assert kev_to_kelvin(0.0) == 0.0
    assert kelvin_to_kev(0.0) == 0.0


def test_literature_benchmark_kev_to_kelvin() -> None:
    # Standard X-ray astrophysics benchmark: 1 keV ~= 1.16045e7 K.
    temp_1kev = kev_to_kelvin(1.0)
    assert temp_1kev == pytest.approx(1.16045e7, rel=2e-6)
    assert kelvin_to_kev(temp_1kev) == pytest.approx(1.0, rel=1e-14)


def test_literature_benchmark_sound_speed() -> None:
    # Hot CGM benchmark: T = 10^6 K, mu = 0.59, gamma = 5/3 -> c_s ~= 152.7 km/s (~153 km/s).
    cs_1e6 = sound_speed_kms(1.0e6, mu=0.59, gamma=5.0 / 3.0)
    assert cs_1e6 == pytest.approx(152.7007, rel=1e-4)
    assert round(cs_1e6) == 153

    # Isothermal vs adiabatic ratio is exactly sqrt(5/3).
    cs_iso = sound_speed_kms(1.0e6, mu=0.59, gamma=1.0)
    assert cs_1e6 / cs_iso == pytest.approx(math.sqrt(5.0 / 3.0), rel=1e-14)

    # Scaling: c_s ~ sqrt(T / mu).
    assert sound_speed_kms(4.0e6) == pytest.approx(2.0 * sound_speed_kms(1.0e6), rel=1e-14)
    assert sound_speed_kms(1.0e6, mu=0.59 * 4.0) == pytest.approx(0.5 * cs_1e6, rel=1e-14)
    assert sound_speed_kms(0.0) == 0.0


def test_hydrogen_and_electron_number_densities() -> None:
    # rho = m_p / X_H gives exactly n_H = 1.0 cm^-3.
    rho_unit = MP_G / DEFAULT_X_H
    n_h = number_density_h_cm3(rho_unit)
    assert n_h == pytest.approx(1.0, rel=1e-14)

    # Fully ionized primordial H+He (X=0.76, Y=0.24): n_e / n_H = 1 + 0.24 / (2 * 0.76) ~= 1.157895.
    n_e = electron_density_cm3(n_h)
    assert n_e == pytest.approx(1.0 + 0.24 / 1.52, rel=1e-14)

    # Pure hydrogen limit: X_H = 1.0, Y_He = 0.0 -> n_e == n_H.
    assert electron_density_cm3(0.05, x_h=1.0, y_he=0.0) == pytest.approx(0.05, rel=1e-14)

    # Zero density edge case.
    assert number_density_h_cm3(0.0) == 0.0
    assert number_density_h_cm3(1.0e-24, x_h=0.0) == 0.0
    assert electron_density_cm3(0.0) == 0.0


def test_thermal_pressure_conversions() -> None:
    # Typical warm-hot CGM: n_tot = 1e-4 cm^-3, T = 1e6 K -> P/k_B = 100 K cm^-3.
    p_over_kb = thermal_pressure_k_cm3(1.0e-4, 1.0e6)
    p_cgs = thermal_pressure_cgs(1.0e-4, 1.0e6)
    assert p_over_kb == pytest.approx(100.0, rel=1e-14)
    assert p_cgs == pytest.approx(100.0 * KB_ERG_K, rel=1e-14)
    assert p_cgs / p_over_kb == pytest.approx(KB_ERG_K, rel=1e-14)
    assert thermal_pressure_k_cm3(0.0, 1.0e6) == 0.0
    assert thermal_pressure_cgs(1.0e-4, 0.0) == 0.0


def test_icm_cluster_core_entropy_and_voit_criterion() -> None:
    # Exact analytic check: k_B T = 5 keV, n_e = 1e-3 cm^-3 -> n_e^(2/3) = 1e-2 -> K = 500 keV cm^2.
    temp_5kev = kev_to_kelvin(5.0)
    assert gas_entropy_kev_cm2(temp_5kev, 1.0e-3) == pytest.approx(500.0, rel=1e-12)

    # Cool-core cluster benchmark (Cavagnolo et al. 2009):
    # k_B T = 2 keV, n_e = 0.03 cm^-3 -> K ~= 20.71 keV cm^2 (< 30 keV cm^2 cool-core threshold).
    temp_2kev = kev_to_kelvin(2.0)
    k_core = gas_entropy_kev_cm2(temp_2kev, 0.03)
    assert k_core == pytest.approx(2.0 / (0.03 ** (2.0 / 3.0)), rel=1e-12)
    assert 20.0 < k_core < 21.5
    assert gas_entropy_kev_cm2(0.0, 0.03) == 0.0

    # Voit et al. (2015) precipitation threshold: t_cool / t_ff ~= 10 in a cool-core ICM.
    # Gas properties at r ~ 10 kpc: n_H = 0.025 cm^-3, T = 2.5e7 K (~2.15 keV),
    # Lambda = 3e-23 erg cm^3 s^-1; total enclosed gravitating density rho_grav = 2e-24 g cm^-3.
    n_h = 0.025
    n_e = electron_density_cm3(n_h)
    n_he = n_h * (DEFAULT_Y_HE / (4.0 * DEFAULT_X_H))
    n_tot = n_h + n_he + n_e
    t_cool = cooling_time_gyr(n_tot, n_h, 2.5e7, 3.0e-23)
    t_ff = freefall_time_gyr(2.0e-24)

    assert 0.45 < t_cool < 0.55
    assert 0.04 < t_ff < 0.055
    ratio = t_cool / t_ff
    assert ratio == pytest.approx(10.0, rel=0.1)


def test_cooling_and_freefall_scaling_laws() -> None:
    t_cool_53 = cooling_time_gyr(2.0e-3, 1.0e-3, 1.0e6, 2.0e-23, gamma=5.0 / 3.0)
    t_cool_43 = cooling_time_gyr(2.0e-3, 1.0e-3, 1.0e6, 2.0e-23, gamma=4.0 / 3.0)
    # 1 / (4/3 - 1) = 3 vs 1 / (5/3 - 1) = 1.5 -> exact factor of 2.
    assert t_cool_43 == pytest.approx(2.0 * t_cool_53, rel=1e-14)

    # Free-fall time scales as rho^(-1/2).
    t_ff_1 = freefall_time_gyr(1.0e-24)
    t_ff_4 = freefall_time_gyr(4.0e-24)
    assert t_ff_1 == pytest.approx(2.0 * t_ff_4, rel=1e-14)


@pytest.mark.parametrize("bad", _BAD_SCALARS)
def test_non_finite_and_boolean_and_non_numeric_guards(bad: Any) -> None:
    for fn in (
        kpc_to_cm,
        cm_to_kpc,
        mpc_to_cm,
        cm_to_mpc,
        msun_to_g,
        g_to_msun,
        gyr_to_s,
        s_to_gyr,
        kev_to_kelvin,
        kelvin_to_kev,
        freefall_time_gyr,
    ):
        with pytest.raises(ValueError):
            fn(bad)

    with pytest.raises(ValueError):
        number_density_h_cm3(bad)
    with pytest.raises(ValueError):
        number_density_h_cm3(1.0e-24, x_h=bad)

    with pytest.raises(ValueError):
        electron_density_cm3(bad)
    with pytest.raises(ValueError):
        electron_density_cm3(1.0, x_h=bad)
    with pytest.raises(ValueError):
        electron_density_cm3(1.0, y_he=bad)

    with pytest.raises(ValueError):
        thermal_pressure_k_cm3(bad, 1.0e6)
    with pytest.raises(ValueError):
        thermal_pressure_k_cm3(1.0, bad)
    with pytest.raises(ValueError):
        thermal_pressure_cgs(bad, 1.0e6)
    with pytest.raises(ValueError):
        thermal_pressure_cgs(1.0, bad)

    with pytest.raises(ValueError):
        gas_entropy_kev_cm2(bad, 0.01)
    with pytest.raises(ValueError):
        gas_entropy_kev_cm2(1.0e7, bad)

    with pytest.raises(ValueError):
        sound_speed_kms(bad)
    with pytest.raises(ValueError):
        sound_speed_kms(1.0e6, mu=bad)
    with pytest.raises(ValueError):
        sound_speed_kms(1.0e6, gamma=bad)

    with pytest.raises(ValueError):
        cooling_time_gyr(bad, 1.0, 1.0e6, 1.0e-23)
    with pytest.raises(ValueError):
        cooling_time_gyr(2.0, bad, 1.0e6, 1.0e-23)
    with pytest.raises(ValueError):
        cooling_time_gyr(2.0, 1.0, bad, 1.0e-23)
    with pytest.raises(ValueError):
        cooling_time_gyr(2.0, 1.0, 1.0e6, bad)
    with pytest.raises(ValueError):
        cooling_time_gyr(2.0, 1.0, 1.0e6, 1.0e-23, gamma=bad)


def test_negative_and_domain_boundary_guards() -> None:
    for fn in (
        kpc_to_cm,
        cm_to_kpc,
        mpc_to_cm,
        cm_to_mpc,
        msun_to_g,
        g_to_msun,
        gyr_to_s,
        s_to_gyr,
        kev_to_kelvin,
        kelvin_to_kev,
    ):
        with pytest.raises(ValueError):
            fn(-1.0)

    # number_density_h_cm3
    with pytest.raises(ValueError):
        number_density_h_cm3(-1.0e-24)
    with pytest.raises(ValueError):
        number_density_h_cm3(1.0e-24, x_h=-0.1)
    with pytest.raises(ValueError):
        number_density_h_cm3(1.0e-24, x_h=1.01)

    # electron_density_cm3
    with pytest.raises(ValueError):
        electron_density_cm3(-0.1)
    with pytest.raises(ValueError):
        electron_density_cm3(1.0, x_h=0.0)
    with pytest.raises(ValueError):
        electron_density_cm3(1.0, x_h=-0.5)
    with pytest.raises(ValueError):
        electron_density_cm3(1.0, x_h=1.1, y_he=0.0)
    with pytest.raises(ValueError):
        electron_density_cm3(1.0, x_h=0.76, y_he=-0.01)
    with pytest.raises(ValueError):
        electron_density_cm3(1.0, x_h=0.76, y_he=0.30)

    # thermal_pressure_*
    with pytest.raises(ValueError):
        thermal_pressure_k_cm3(-1.0, 1.0e6)
    with pytest.raises(ValueError):
        thermal_pressure_k_cm3(1.0, -1.0)
    with pytest.raises(ValueError):
        thermal_pressure_cgs(-1.0, 1.0e6)
    with pytest.raises(ValueError):
        thermal_pressure_cgs(1.0, -1.0)

    # gas_entropy_kev_cm2
    with pytest.raises(ValueError):
        gas_entropy_kev_cm2(-1.0e6, 0.01)
    with pytest.raises(ValueError):
        gas_entropy_kev_cm2(1.0e7, 0.0)
    with pytest.raises(ValueError):
        gas_entropy_kev_cm2(1.0e7, -0.01)

    # sound_speed_kms
    with pytest.raises(ValueError):
        sound_speed_kms(-100.0)
    with pytest.raises(ValueError):
        sound_speed_kms(1.0e6, mu=0.0)
    with pytest.raises(ValueError):
        sound_speed_kms(1.0e6, mu=-0.59)
    with pytest.raises(ValueError):
        sound_speed_kms(1.0e6, gamma=0.0)
    with pytest.raises(ValueError):
        sound_speed_kms(1.0e6, gamma=-1.0)

    # cooling_time_gyr
    with pytest.raises(ValueError):
        cooling_time_gyr(0.0, 1.0, 1.0e6, 1.0e-23)
    with pytest.raises(ValueError):
        cooling_time_gyr(-1.0, 1.0, 1.0e6, 1.0e-23)
    with pytest.raises(ValueError):
        cooling_time_gyr(2.0, 0.0, 1.0e6, 1.0e-23)
    with pytest.raises(ValueError):
        cooling_time_gyr(2.0, -1.0, 1.0e6, 1.0e-23)
    with pytest.raises(ValueError):
        cooling_time_gyr(2.0, 1.0, 0.0, 1.0e-23)
    with pytest.raises(ValueError):
        cooling_time_gyr(2.0, 1.0, -1.0e6, 1.0e-23)
    with pytest.raises(ValueError):
        cooling_time_gyr(2.0, 1.0, 1.0e6, 0.0)
    with pytest.raises(ValueError):
        cooling_time_gyr(2.0, 1.0, 1.0e6, -1.0e-23)
    with pytest.raises(ValueError):
        cooling_time_gyr(2.0, 1.0, 1.0e6, 1.0e-23, gamma=1.0)
    with pytest.raises(ValueError):
        cooling_time_gyr(2.0, 1.0, 1.0e6, 1.0e-23, gamma=0.5)

    # freefall_time_gyr
    with pytest.raises(ValueError):
        freefall_time_gyr(0.0)
    with pytest.raises(ValueError):
        freefall_time_gyr(-1.0e-24)
