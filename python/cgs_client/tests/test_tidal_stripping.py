"""Unit tests for ``cgs_client.tidal_stripping``."""

from __future__ import annotations

from dataclasses import FrozenInstanceError
import math
from typing import Any

import pytest

from cgs_client import orbital_dynamics, tidal_stripping, units
from cgs_client.tidal_stripping import (
    DEFAULT_ALPHA_GEOM,
    DEFAULT_COULOMB_LN,
    DEFAULT_MU_E,
    GM_SUN_CGS,
    G_CGS,
    G_KPC_KMS2_MSUN,
    KM_CM,
    KPC_CM,
    KPC_PER_KMS_TO_GYR,
    MP_G,
    MSUN_PER_PC2_TO_G_PER_CM2,
    StrippingResult,
    disk_restoring_pressure_cgs,
    dynamical_friction_timescale_gyr,
    gunn_gott_stripping_radius_kpc,
    halo_gas_stripping_radius_kpc,
    jacobi_tidal_radius_kpc,
    ram_pressure_cgs,
    ram_pressure_from_number_density,
)


# ---------------------------------------------------------------------------
# Constants & API surface
# ---------------------------------------------------------------------------


def test_all_exports_present() -> None:
    for name in tidal_stripping.__all__:
        assert hasattr(tidal_stripping, name), f"Missing exported symbol: {name}"


def test_constants_match_sdk_modules() -> None:
    assert G_CGS == pytest.approx(units.G_CGS, rel=1e-12)
    assert MP_G == pytest.approx(units.MP_G, rel=1e-12)
    assert KPC_CM == pytest.approx(units.KPC_CM, rel=1e-12)
    assert G_KPC_KMS2_MSUN == pytest.approx(orbital_dynamics.G_KPC_KMS2_MSUN, rel=1e-12)
    assert KPC_PER_KMS_TO_GYR == pytest.approx(orbital_dynamics.KPC_PER_KMS_TO_GYR, rel=1e-12)


# ---------------------------------------------------------------------------
# Ram pressure
# ---------------------------------------------------------------------------


def test_ram_pressure_cgs_virgo_benchmark() -> None:
    # rho = 1e-27 g cm^-3, v = 1000 km/s = 1e8 cm/s => P_ram = 1e-11 dyn cm^-2.
    p_ram = ram_pressure_cgs(1.0e-27, 1000.0)
    assert p_ram == pytest.approx(1.0e-11, rel=1e-12)


def test_ram_pressure_cgs_scaling() -> None:
    p0 = ram_pressure_cgs(2.0e-27, 500.0)
    assert ram_pressure_cgs(6.0e-27, 500.0) == pytest.approx(3.0 * p0, rel=1e-12)
    assert ram_pressure_cgs(2.0e-27, 1500.0) == pytest.approx(9.0 * p0, rel=1e-12)


def test_ram_pressure_from_number_density_matches_mass_density() -> None:
    n_e = 1.0e-3
    v_rel = 1200.0
    expected = ram_pressure_cgs(DEFAULT_MU_E * MP_G * n_e, v_rel)
    assert ram_pressure_from_number_density(n_e, v_rel) == pytest.approx(expected, rel=1e-12)

    custom_mu = 1.14
    expected_custom = ram_pressure_cgs(custom_mu * MP_G * n_e, v_rel)
    assert ram_pressure_from_number_density(n_e, v_rel, mu_e=custom_mu) == pytest.approx(
        expected_custom, rel=1e-12
    )


@pytest.mark.parametrize("bad", [0.0, -1.0, math.nan, math.inf, -math.inf, True, False, "1.0", None])
def test_ram_pressure_validation(bad: Any) -> None:
    with pytest.raises(ValueError):
        ram_pressure_cgs(bad, 1000.0)
    with pytest.raises(ValueError):
        ram_pressure_cgs(1.0e-27, bad)
    with pytest.raises(ValueError):
        ram_pressure_from_number_density(bad, 1000.0)
    with pytest.raises(ValueError):
        ram_pressure_from_number_density(1.0e-3, bad)
    with pytest.raises(ValueError):
        ram_pressure_from_number_density(1.0e-3, 1000.0, mu_e=bad)


# ---------------------------------------------------------------------------
# Gunn & Gott (1972) disk restoring pressure & stripping radius
# ---------------------------------------------------------------------------


def test_disk_restoring_pressure_solar_neighborhood() -> None:
    sigma_star = 35.0  # Msun pc^-2
    sigma_gas = 10.0  # Msun pc^-2
    expected = (
        2.0
        * math.pi
        * G_CGS
        * (sigma_star * MSUN_PER_PC2_TO_G_PER_CM2)
        * (sigma_gas * MSUN_PER_PC2_TO_G_PER_CM2)
    )
    p_rest = disk_restoring_pressure_cgs(sigma_star, sigma_gas)
    assert p_rest == pytest.approx(expected, rel=1e-12)
    # Canonical ~6.4e-12 dyn cm^-2 for solar neighborhood.
    assert 6.0e-12 < p_rest < 7.0e-12


def test_disk_restoring_pressure_bilinear_scaling() -> None:
    p0 = disk_restoring_pressure_cgs(50.0, 12.0)
    assert disk_restoring_pressure_cgs(150.0, 12.0) == pytest.approx(3.0 * p0, rel=1e-12)
    assert disk_restoring_pressure_cgs(50.0, 24.0) == pytest.approx(2.0 * p0, rel=1e-12)


def test_gunn_gott_stripping_radius_exact_balance_and_mass_fraction() -> None:
    sigma_star_0 = 800.0
    sigma_gas_0 = 50.0
    r_star = 3.0
    r_gas = 6.0
    p_ram = 1.0e-11

    res = gunn_gott_stripping_radius_kpc(sigma_star_0, sigma_gas_0, r_star, r_gas, p_ram)
    assert isinstance(res, StrippingResult)
    assert not res.completely_stripped
    assert res.r_strip_kpc > 0.0
    assert res.p_ram_cgs == pytest.approx(p_ram, rel=1e-12)
    assert res.central_restoring_pressure_cgs == pytest.approx(
        disk_restoring_pressure_cgs(sigma_star_0, sigma_gas_0), rel=1e-12
    )

    # Verify exact Gunn & Gott pressure balance at r = r_strip.
    sigma_star_r = sigma_star_0 * math.exp(-res.r_strip_kpc / r_star)
    sigma_gas_r = sigma_gas_0 * math.exp(-res.r_strip_kpc / r_gas)
    p_rest_r = disk_restoring_pressure_cgs(sigma_star_r, sigma_gas_r)
    assert p_rest_r == pytest.approx(p_ram, rel=1e-12)

    # Verify retained and stripped gas mass fractions.
    x = res.r_strip_kpc / r_gas
    expected_f_ret = 1.0 - (1.0 + x) * math.exp(-x)
    assert res.retained_gas_fraction == pytest.approx(expected_f_ret, rel=1e-12)
    assert res.retained_gas_fraction + res.stripped_gas_fraction == pytest.approx(1.0, abs=1e-15)


def test_gunn_gott_stripping_result_is_frozen() -> None:
    res = gunn_gott_stripping_radius_kpc(800.0, 50.0, 3.0, 6.0, 1.0e-11)
    with pytest.raises(FrozenInstanceError):
        res.r_strip_kpc = 1.0  # type: ignore[misc]


def test_gunn_gott_complete_stripping_and_boundary() -> None:
    p_rest_0 = disk_restoring_pressure_cgs(500.0, 20.0)

    # Strictly above central restoring pressure.
    res_high = gunn_gott_stripping_radius_kpc(500.0, 20.0, 3.0, 5.0, 2.0 * p_rest_0)
    assert res_high.completely_stripped is True
    assert res_high.r_strip_kpc == 0.0
    assert res_high.retained_gas_fraction == 0.0
    assert res_high.stripped_gas_fraction == 1.0

    # Exactly equal to central restoring pressure.
    res_eq = gunn_gott_stripping_radius_kpc(500.0, 20.0, 3.0, 5.0, p_rest_0)
    assert res_eq.completely_stripped is True
    assert res_eq.r_strip_kpc == 0.0
    assert res_eq.retained_gas_fraction == 0.0
    assert res_eq.stripped_gas_fraction == 1.0


def test_gunn_gott_near_complete_stripping_small_x_precision() -> None:
    # Exercise small-x Taylor branch (r_strip / R_gas < 1e-4) where naive
    # 1 - (1 + x) exp(-x) loses precision.
    p_rest_0 = disk_restoring_pressure_cgs(500.0, 20.0)
    p_ram = p_rest_0 * math.exp(-1.0e-5)
    res = gunn_gott_stripping_radius_kpc(500.0, 20.0, 3.0, 3.0, p_ram)
    assert not res.completely_stripped
    x = res.r_strip_kpc / 3.0
    assert x == pytest.approx(0.5e-5, rel=1e-9)
    assert res.retained_gas_fraction == pytest.approx(0.5 * x * x, rel=1e-4)
    assert res.retained_gas_fraction > 0.0
    assert res.retained_gas_fraction + res.stripped_gas_fraction == pytest.approx(1.0, abs=1e-15)


def test_gunn_gott_monotonic_with_ram_pressure() -> None:
    pressures = [1.0e-13, 1.0e-12, 1.0e-11, 1.0e-10]
    results = [gunn_gott_stripping_radius_kpc(1000.0, 60.0, 3.0, 5.0, p) for p in pressures]
    radii = [r.r_strip_kpc for r in results]
    fracs = [r.retained_gas_fraction for r in results]
    assert radii == sorted(radii, reverse=True)
    assert radii[0] > radii[1] > radii[2] > radii[3]
    assert fracs[0] > fracs[1] > fracs[2] > fracs[3]


@pytest.mark.parametrize("bad", [0.0, -5.0, math.nan, math.inf, True, "bad", None])
def test_gunn_gott_validation(bad: Any) -> None:
    with pytest.raises(ValueError):
        disk_restoring_pressure_cgs(bad, 10.0)
    with pytest.raises(ValueError):
        disk_restoring_pressure_cgs(50.0, bad)
    with pytest.raises(ValueError):
        gunn_gott_stripping_radius_kpc(bad, 20.0, 3.0, 5.0, 1.0e-11)
    with pytest.raises(ValueError):
        gunn_gott_stripping_radius_kpc(500.0, bad, 3.0, 5.0, 1.0e-11)
    with pytest.raises(ValueError):
        gunn_gott_stripping_radius_kpc(500.0, 20.0, bad, 5.0, 1.0e-11)
    with pytest.raises(ValueError):
        gunn_gott_stripping_radius_kpc(500.0, 20.0, 3.0, bad, 1.0e-11)
    with pytest.raises(ValueError):
        gunn_gott_stripping_radius_kpc(500.0, 20.0, 3.0, 5.0, bad)


# ---------------------------------------------------------------------------
# Jacobi / Hill tidal radius
# ---------------------------------------------------------------------------


def test_jacobi_tidal_radius_point_mass_and_isothermal() -> None:
    m_sat = 1.0e8
    m_host = 1.0e12
    r_orbit = 50.0

    r_t_pm = jacobi_tidal_radius_kpc(m_sat, m_host, r_orbit, potential="point_mass")
    r_t_iso = jacobi_tidal_radius_kpc(m_sat, m_host, r_orbit, potential="isothermal")

    assert r_t_pm == pytest.approx(r_orbit * (m_sat / (3.0 * m_host)) ** (1.0 / 3.0), rel=1e-12)
    assert r_t_iso == pytest.approx(r_orbit * (m_sat / (2.0 * m_host)) ** (1.0 / 3.0), rel=1e-12)
    assert r_t_iso / r_t_pm == pytest.approx((3.0 / 2.0) ** (1.0 / 3.0), rel=1e-12)
    # Default potential is point_mass.
    assert jacobi_tidal_radius_kpc(m_sat, m_host, r_orbit) == pytest.approx(r_t_pm, rel=1e-12)


def test_jacobi_tidal_radius_scaling() -> None:
    r0 = jacobi_tidal_radius_kpc(1.0e7, 1.0e11, 20.0, potential="point_mass")
    assert jacobi_tidal_radius_kpc(8.0e7, 1.0e11, 20.0) == pytest.approx(2.0 * r0, rel=1e-12)
    assert jacobi_tidal_radius_kpc(1.0e7, 8.0e11, 20.0) == pytest.approx(0.5 * r0, rel=1e-12)
    assert jacobi_tidal_radius_kpc(1.0e7, 1.0e11, 60.0) == pytest.approx(3.0 * r0, rel=1e-12)


@pytest.mark.parametrize("bad_pot", ["nfw", "kepler", "POINT_MASS", "", None, 123])
def test_jacobi_tidal_radius_invalid_potential(bad_pot: Any) -> None:
    with pytest.raises(ValueError, match="potential"):
        jacobi_tidal_radius_kpc(1.0e8, 1.0e12, 50.0, potential=bad_pot)


@pytest.mark.parametrize("bad", [0.0, -10.0, math.nan, math.inf, True, None])
def test_jacobi_tidal_radius_validation(bad: Any) -> None:
    with pytest.raises(ValueError):
        jacobi_tidal_radius_kpc(bad, 1.0e12, 50.0)
    with pytest.raises(ValueError):
        jacobi_tidal_radius_kpc(1.0e8, bad, 50.0)
    with pytest.raises(ValueError):
        jacobi_tidal_radius_kpc(1.0e8, 1.0e12, bad)


# ---------------------------------------------------------------------------
# Dynamical friction timescale
# ---------------------------------------------------------------------------


def test_dynamical_friction_binney_tremaine_benchmark() -> None:
    # Binney & Tremaine (2008) Eq. 8.13:
    # t_df ~ (19 Gyr / ln Lambda) * (r_i / 5 kpc)^2 * (sigma / 200 km/s) * (1e8 Msun / M)
    # with v_c = sqrt(2) * sigma = 282.8427 km/s and ln Lambda = 1 => ~18.80 Gyr.
    t_df = dynamical_friction_timescale_gyr(
        r_init_kpc=5.0,
        v_circ_km_s=200.0 * math.sqrt(2.0),
        m_sat_msun=1.0e8,
        coulomb_ln_lambda=1.0,
    )
    assert 18.5 < t_df < 19.2


def test_dynamical_friction_matches_orbital_dynamics_and_scaling() -> None:
    t0 = dynamical_friction_timescale_gyr(50.0, 220.0, 1.0e10, coulomb_ln_lambda=DEFAULT_COULOMB_LN)
    t_ref = orbital_dynamics.dynamical_friction_time_gyr(50.0, 220.0, 1.0e10, coulomb_ln=DEFAULT_COULOMB_LN)
    assert t0 == pytest.approx(t_ref, rel=1e-12)

    assert dynamical_friction_timescale_gyr(100.0, 220.0, 1.0e10) == pytest.approx(4.0 * t0, rel=1e-12)
    assert dynamical_friction_timescale_gyr(50.0, 440.0, 1.0e10) == pytest.approx(2.0 * t0, rel=1e-12)
    assert dynamical_friction_timescale_gyr(50.0, 220.0, 2.0e10) == pytest.approx(0.5 * t0, rel=1e-12)
    assert dynamical_friction_timescale_gyr(50.0, 220.0, 1.0e10, coulomb_ln_lambda=6.0) == pytest.approx(
        0.5 * t0, rel=1e-12
    )


@pytest.mark.parametrize("bad", [0.0, -2.0, math.nan, math.inf, False, "3.0", None])
def test_dynamical_friction_validation(bad: Any) -> None:
    with pytest.raises(ValueError):
        dynamical_friction_timescale_gyr(bad, 200.0, 1.0e9)
    with pytest.raises(ValueError):
        dynamical_friction_timescale_gyr(30.0, bad, 1.0e9)
    with pytest.raises(ValueError):
        dynamical_friction_timescale_gyr(30.0, 200.0, bad)
    with pytest.raises(ValueError):
        dynamical_friction_timescale_gyr(30.0, 200.0, 1.0e9, coulomb_ln_lambda=bad)


# ---------------------------------------------------------------------------
# McCarthy et al. (2008) spherical hot-halo ram-pressure stripping
# ---------------------------------------------------------------------------


def _halo_restoring_pressure_cgs(
    r_kpc: float,
    m_sat_msun: float,
    v_circ_km_s: float,
    rho_gas_0_g_cm3: float,
    r_core_kpc: float,
    alpha_geom: float = DEFAULT_ALPHA_GEOM,
) -> float:
    """Direct evaluation of alpha_geom * G * M(<r) * rho_gas(r) / r in CGS."""
    m_sis_msun = (v_circ_km_s * v_circ_km_s * r_kpc) / G_KPC_KMS2_MSUN
    m_enc_msun = min(m_sis_msun, m_sat_msun)
    rho_r = rho_gas_0_g_cm3 / (1.0 + (r_kpc / r_core_kpc) ** 2)
    return alpha_geom * (GM_SUN_CGS * m_enc_msun) * rho_r / (r_kpc * KPC_CM)


def test_halo_gas_stripping_inner_isothermal_regime() -> None:
    m_sat = 1.0e12
    v_c = 200.0
    rho_0 = 1.0e-26
    r_c = 10.0
    p_ram = 1.0e-12

    r_strip = halo_gas_stripping_radius_kpc(m_sat, v_c, rho_0, r_c, p_ram)
    # P_rest(0) = 2 * (2e7)^2 * 1e-26 = 8e-12 => r_strip = 10 * sqrt(8 - 1) = 10 * sqrt(7) kpc.
    assert r_strip == pytest.approx(10.0 * math.sqrt(7.0), rel=1e-12)
    assert _halo_restoring_pressure_cgs(r_strip, m_sat, v_c, rho_0, r_c) == pytest.approx(p_ram, rel=1e-12)


def test_halo_gas_stripping_outer_truncated_mass_regime() -> None:
    m_sat = 1.0e11
    v_c = 150.0
    rho_0 = 1.0e-26
    r_c = 5.0
    # r_trunc = G M_sat / v_c^2 ~ 19.1 kpc; pick weak P_ram so r_strip > r_trunc.
    r_trunc = (G_KPC_KMS2_MSUN * m_sat) / (v_c * v_c)
    p_ram = 1.0e-15

    r_strip = halo_gas_stripping_radius_kpc(m_sat, v_c, rho_0, r_c, p_ram)
    assert r_strip > r_trunc
    assert _halo_restoring_pressure_cgs(r_strip, m_sat, v_c, rho_0, r_c) == pytest.approx(p_ram, rel=1e-12)


def test_halo_gas_stripping_continuity_across_truncation_radius() -> None:
    m_sat = 5.0e11
    v_c = 180.0
    rho_0 = 2.0e-26
    r_c = 8.0
    r_trunc = (G_KPC_KMS2_MSUN * m_sat) / (v_c * v_c)
    p_trunc = _halo_restoring_pressure_cgs(r_trunc, m_sat, v_c, rho_0, r_c)

    r_at = halo_gas_stripping_radius_kpc(m_sat, v_c, rho_0, r_c, p_trunc)
    r_above = halo_gas_stripping_radius_kpc(m_sat, v_c, rho_0, r_c, p_trunc * (1.0 + 1.0e-8))
    r_below = halo_gas_stripping_radius_kpc(m_sat, v_c, rho_0, r_c, p_trunc * (1.0 - 1.0e-8))

    assert r_at == pytest.approx(r_trunc, rel=1e-12)
    assert r_above < r_at < r_below
    assert r_above == pytest.approx(r_trunc, rel=1e-6)
    assert r_below == pytest.approx(r_trunc, rel=1e-6)


def test_halo_gas_stripping_complete_stripping_and_monotonicity() -> None:
    m_sat = 1.0e12
    v_c = 200.0
    rho_0 = 1.0e-26
    r_c = 10.0
    p_rest_0 = DEFAULT_ALPHA_GEOM * ((v_c * KM_CM) ** 2) * rho_0

    assert halo_gas_stripping_radius_kpc(m_sat, v_c, rho_0, r_c, p_rest_0) == 0.0
    assert halo_gas_stripping_radius_kpc(m_sat, v_c, rho_0, r_c, 5.0 * p_rest_0) == 0.0

    # Strictly decreasing with ram pressure across both inner and outer regimes.
    pressures = [1.0e-16, 1.0e-14, 1.0e-13, 1.0e-12, 4.0e-12]
    radii = [halo_gas_stripping_radius_kpc(m_sat, v_c, rho_0, r_c, p) for p in pressures]
    assert radii[0] > radii[1] > radii[2] > radii[3] > radii[4] > 0.0


def test_halo_gas_stripping_alpha_geom_effect() -> None:
    # Larger alpha_geom means stronger restoring force => larger stripping radius.
    r_a1 = halo_gas_stripping_radius_kpc(1.0e12, 200.0, 1.0e-26, 10.0, 1.0e-12, alpha_geom=1.0)
    r_a2 = halo_gas_stripping_radius_kpc(1.0e12, 200.0, 1.0e-26, 10.0, 1.0e-12, alpha_geom=2.0)
    assert r_a2 > r_a1
    assert _halo_restoring_pressure_cgs(r_a1, 1.0e12, 200.0, 1.0e-26, 10.0, alpha_geom=1.0) == pytest.approx(
        1.0e-12, rel=1e-12
    )


@pytest.mark.parametrize("bad", [0.0, -1.0, math.nan, math.inf, True, "bad", None])
def test_halo_gas_stripping_validation(bad: Any) -> None:
    with pytest.raises(ValueError):
        halo_gas_stripping_radius_kpc(bad, 200.0, 1.0e-26, 10.0, 1.0e-12)
    with pytest.raises(ValueError):
        halo_gas_stripping_radius_kpc(1.0e12, bad, 1.0e-26, 10.0, 1.0e-12)
    with pytest.raises(ValueError):
        halo_gas_stripping_radius_kpc(1.0e12, 200.0, bad, 10.0, 1.0e-12)
    with pytest.raises(ValueError):
        halo_gas_stripping_radius_kpc(1.0e12, 200.0, 1.0e-26, bad, 1.0e-12)
    with pytest.raises(ValueError):
        halo_gas_stripping_radius_kpc(1.0e12, 200.0, 1.0e-26, 10.0, bad)
    with pytest.raises(ValueError):
        halo_gas_stripping_radius_kpc(1.0e12, 200.0, 1.0e-26, 10.0, 1.0e-12, alpha_geom=bad)
