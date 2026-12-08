"""Unit tests for pure-Python supernova remnant (SNR) evolution utilities."""

from __future__ import annotations

import dataclasses
import math
from typing import Any

import pytest

from cgs_client.supernova_remnants import (
    DEFAULT_CS_ISM_KMS,
    DEFAULT_MU_H,
    DEFAULT_MU_IONIZED,
    DEFAULT_SEDOV_XI0,
    E51_ERG,
    KB_ERG_K,
    KM_CM,
    KO15_M_SF_REF_MSUN,
    KO15_P_TERM_REF_MSUN_KMS,
    KO15_R_SF_REF_PC,
    KO15_T_SF_REF_KYR,
    KYR_S,
    MP_G,
    PC_CM,
    SNOWPLOW_EXPONENT_MOMENTUM_CONSERVING,
    SNOWPLOW_EXPONENT_PRESSURE_DRIVEN,
    ShellFormationState,
    fade_away_time_myr,
    kim_ostriker15_shell_formation,
    sedov_taylor_postshock_temp_k,
    sedov_taylor_radius_pc,
    sedov_taylor_velocity_kms,
    snowplow_radius_pc,
)


def test_sedov_taylor_radius_reference_and_scalings() -> None:
    # Canonical case: t = 1 kyr, E_51 = 1, n_H = 1 cm^-3, mu_H = 1.4, xi_0 = 1.15167
    r_1kyr = sedov_taylor_radius_pc(1.0)
    expected_cm = (
        DEFAULT_SEDOV_XI0
        * math.pow(E51_ERG / (DEFAULT_MU_H * MP_G * 1.0), 0.2)
        * math.pow(KYR_S, 0.4)
    )
    assert r_1kyr == pytest.approx(expected_cm / PC_CM, rel=1e-15)
    assert r_1kyr == pytest.approx(4.9806, rel=1e-3)
    # Integer inputs must behave identically to floats.
    assert sedov_taylor_radius_pc(1, energy_1e51_erg=1, n_h_cm3=1) == pytest.approx(
        r_1kyr, rel=1e-15
    )

    # Power-law scalings: R ~ xi0 * E^(1/5) * (mu_H * n_H)^(-1/5) * t^(2/5).
    assert sedov_taylor_radius_pc(32.0) / r_1kyr == pytest.approx(32.0**0.4, rel=1e-14)
    assert sedov_taylor_radius_pc(1.0, energy_1e51_erg=32.0) / r_1kyr == pytest.approx(
        2.0, rel=1e-14
    )
    assert sedov_taylor_radius_pc(1.0, n_h_cm3=32.0) / r_1kyr == pytest.approx(0.5, rel=1e-14)
    assert sedov_taylor_radius_pc(1.0, mu_h=2.0 * DEFAULT_MU_H) / r_1kyr == pytest.approx(
        2.0**-0.2, rel=1e-14
    )
    assert sedov_taylor_radius_pc(1.0, xi0=2.0 * DEFAULT_SEDOV_XI0) / r_1kyr == pytest.approx(
        2.0, rel=1e-14
    )


def test_sedov_taylor_velocity_exact_derivative_and_scalings() -> None:
    t_kyr = 2.5
    e51 = 1.5
    n_h = 0.4
    r_pc = sedov_taylor_radius_pc(t_kyr, energy_1e51_erg=e51, n_h_cm3=n_h)
    v_kms = sedov_taylor_velocity_kms(t_kyr, energy_1e51_erg=e51, n_h_cm3=n_h)

    # Exact identity v_s = (2/5) * R / t.
    expected_v = 0.4 * (r_pc * PC_CM) / (t_kyr * KYR_S * KM_CM)
    assert v_kms == pytest.approx(expected_v, rel=1e-15)

    # Central finite-difference verification of dR/dt.
    dt = 1.0e-5 * t_kyr
    r_plus = sedov_taylor_radius_pc(t_kyr + dt, energy_1e51_erg=e51, n_h_cm3=n_h)
    r_minus = sedov_taylor_radius_pc(t_kyr - dt, energy_1e51_erg=e51, n_h_cm3=n_h)
    dr_dt_kms = ((r_plus - r_minus) * PC_CM) / (2.0 * dt * KYR_S * KM_CM)
    assert v_kms == pytest.approx(dr_dt_kms, rel=1e-9)

    # Canonical t = 1 kyr, E51 = 1, nH = 1 -> v_s ~ 1948 km/s.
    v_1kyr = sedov_taylor_velocity_kms(1.0)
    assert 1940.0 < v_1kyr < 1955.0

    # Scaling laws: v_s ~ E^(1/5) * n_H^(-1/5) * t^(-3/5).
    assert sedov_taylor_velocity_kms(10.0) / v_1kyr == pytest.approx(10.0**-0.6, rel=1e-14)
    assert sedov_taylor_velocity_kms(1.0, energy_1e51_erg=32.0) / v_1kyr == pytest.approx(
        2.0, rel=1e-14
    )
    assert sedov_taylor_velocity_kms(1.0, n_h_cm3=32.0) / v_1kyr == pytest.approx(0.5, rel=1e-14)


def test_sedov_taylor_postshock_temp_k() -> None:
    # v_s = 1000 km/s, mu = 0.61 -> T_s = (3/16) * (mu * m_p / k_B) * v_s^2 ~ 1.386e7 K.
    t_1000 = sedov_taylor_postshock_temp_k(1000.0)
    expected = (3.0 / 16.0) * (DEFAULT_MU_IONIZED * MP_G / KB_ERG_K) * (1000.0 * KM_CM) ** 2
    assert t_1000 == pytest.approx(expected, rel=1e-15)
    assert 1.38e7 < t_1000 < 1.39e7

    # Quadratic in shock velocity, linear in mean molecular weight.
    assert sedov_taylor_postshock_temp_k(2000.0) / t_1000 == pytest.approx(4.0, rel=1e-14)
    assert sedov_taylor_postshock_temp_k(500.0) / t_1000 == pytest.approx(0.25, rel=1e-14)
    assert sedov_taylor_postshock_temp_k(1000.0, mu=1.22) / t_1000 == pytest.approx(2.0, rel=1e-14)


def test_kim_ostriker15_shell_formation_reference_and_scalings() -> None:
    state = kim_ostriker15_shell_formation(1.0)
    assert isinstance(state, ShellFormationState)
    assert state.n_h_cm3 == 1.0
    assert state.energy_1e51_erg == 1.0
    assert state.z_solar == 1.0
    assert state.t_sf_kyr == pytest.approx(KO15_T_SF_REF_KYR, rel=1e-15)
    assert state.t_sf_yr == pytest.approx(4.4e4, rel=1e-15)
    assert state.r_sf_pc == pytest.approx(KO15_R_SF_REF_PC, rel=1e-15)
    assert state.m_sf_msun == pytest.approx(KO15_M_SF_REF_MSUN, rel=1e-15)
    assert state.p_term_msun_kms == pytest.approx(KO15_P_TERM_REF_MSUN_KMS, rel=1e-15)

    # Frozen dataclass must reject attribute mutation.
    with pytest.raises(dataclasses.FrozenInstanceError):
        state.r_sf_pc = 99.0  # type: ignore[misc]

    # Power-law scalings in E_51, n_H, and Z / Z_sun.
    scaled = kim_ostriker15_shell_formation(10.0, energy_1e51_erg=2.0, z_solar=0.1)
    assert scaled.t_sf_kyr == pytest.approx(44.0 * (2.0**0.22) * (10.0**-0.55), rel=1e-14)
    assert scaled.r_sf_pc == pytest.approx(22.6 * (2.0**0.29) * (10.0**-0.42), rel=1e-14)
    assert scaled.m_sf_msun == pytest.approx(1680.0 * (2.0**0.87) * (10.0**-0.26), rel=1e-14)
    assert scaled.p_term_msun_kms == pytest.approx(
        2.95e5 * (2.0 ** (16.0 / 17.0)) * (10.0 ** (-2.0 / 17.0)) * (0.1**-0.14),
        rel=1e-14,
    )

    # Lower metallicity yields weaker cooling -> higher terminal radial momentum.
    low_z = kim_ostriker15_shell_formation(1.0, z_solar=0.1)
    high_z = kim_ostriker15_shell_formation(1.0, z_solar=2.0)
    assert low_z.p_term_msun_kms > state.p_term_msun_kms > high_z.p_term_msun_kms

    # Physical consistency: Sedov-Taylor radius evaluated at t_sf is within ~2% of R_sf.
    r_st_at_tsf = sedov_taylor_radius_pc(state.t_sf_kyr)
    assert r_st_at_tsf == pytest.approx(state.r_sf_pc, rel=0.02)


def test_snowplow_radius_continuity_regimes_and_ordering() -> None:
    sf = kim_ostriker15_shell_formation(1.0)

    # Continuity at t = t_sf for both modes.
    assert snowplow_radius_pc(sf.t_sf_kyr, sf.t_sf_kyr, sf.r_sf_pc) == pytest.approx(
        sf.r_sf_pc, rel=1e-15
    )
    assert snowplow_radius_pc(
        sf.t_sf_kyr, sf.t_sf_kyr, sf.r_sf_pc, mode="momentum_conserving"
    ) == pytest.approx(sf.r_sf_pc, rel=1e-15)

    # Exact power-law slopes: alpha = 2/7 (PDS) and alpha = 1/4 (MCS).
    t_later = 8.0 * sf.t_sf_kyr
    r_pds = snowplow_radius_pc(t_later, sf.t_sf_kyr, sf.r_sf_pc, mode="pressure_driven")
    r_mcs = snowplow_radius_pc(t_later, sf.t_sf_kyr, sf.r_sf_pc, mode="momentum_conserving")
    assert r_pds / sf.r_sf_pc == pytest.approx(
        8.0**SNOWPLOW_EXPONENT_PRESSURE_DRIVEN, rel=1e-14
    )
    assert r_mcs / sf.r_sf_pc == pytest.approx(
        8.0**SNOWPLOW_EXPONENT_MOMENTUM_CONSERVING, rel=1e-14
    )

    # Ordering for t > t_sf: Sedov-Taylor (2/5) > PDS (2/7) > MCS (1/4) > R_sf.
    r_st_later = sedov_taylor_radius_pc(t_later)
    assert r_st_later > r_pds > r_mcs > sf.r_sf_pc


def test_snowplow_radius_domain_and_mode_validation() -> None:
    with pytest.raises(ValueError, match="time_kyr"):
        snowplow_radius_pc(10.0, 44.0, 22.6)

    for bad_mode in ("adiabatic", "PRESSURE_DRIVEN", "", 123, None):
        with pytest.raises(ValueError, match="mode"):
            snowplow_radius_pc(100.0, 44.0, 22.6, mode=bad_mode)  # type: ignore[arg-type]


def test_fade_away_time_myr_reference_and_scalings() -> None:
    t_fade_ref = fade_away_time_myr()
    assert t_fade_ref == pytest.approx(1.87, rel=1e-15)
    assert fade_away_time_myr(1.0, 1.0, DEFAULT_CS_ISM_KMS) == pytest.approx(1.87, rel=1e-15)

    # Power-law scalings: E51^0.32 * n_H^-0.37 * (c_s / 10)^(-7/5).
    assert fade_away_time_myr(energy_1e51_erg=2.0) / t_fade_ref == pytest.approx(
        2.0**0.32, rel=1e-14
    )
    assert fade_away_time_myr(n_h_cm3=10.0) / t_fade_ref == pytest.approx(10.0**-0.37, rel=1e-14)
    assert fade_away_time_myr(c_s_ism_kms=20.0) / t_fade_ref == pytest.approx(
        2.0**-1.4, rel=1e-14
    )

    # Physical ordering: fade-away time is always much longer than shell-formation time.
    for n_h in (0.01, 0.1, 1.0, 10.0, 100.0):
        t_sf_myr = kim_ostriker15_shell_formation(n_h).t_sf_kyr * 1.0e-3
        assert fade_away_time_myr(n_h_cm3=n_h) > 10.0 * t_sf_myr


@pytest.mark.parametrize(
    "bad_val",
    [0.0, -1.0, math.nan, math.inf, -math.inf, True, False, None, "1.0", 1.0 + 0.0j],
)
def test_strict_positive_input_validation_all_functions(bad_val: Any) -> None:
    with pytest.raises(ValueError):
        sedov_taylor_radius_pc(bad_val)
    with pytest.raises(ValueError):
        sedov_taylor_radius_pc(1.0, energy_1e51_erg=bad_val)
    with pytest.raises(ValueError):
        sedov_taylor_radius_pc(1.0, n_h_cm3=bad_val)
    with pytest.raises(ValueError):
        sedov_taylor_radius_pc(1.0, mu_h=bad_val)
    with pytest.raises(ValueError):
        sedov_taylor_radius_pc(1.0, xi0=bad_val)

    with pytest.raises(ValueError):
        sedov_taylor_velocity_kms(bad_val)
    with pytest.raises(ValueError):
        sedov_taylor_velocity_kms(1.0, energy_1e51_erg=bad_val)
    with pytest.raises(ValueError):
        sedov_taylor_velocity_kms(1.0, n_h_cm3=bad_val)
    with pytest.raises(ValueError):
        sedov_taylor_velocity_kms(1.0, mu_h=bad_val)
    with pytest.raises(ValueError):
        sedov_taylor_velocity_kms(1.0, xi0=bad_val)

    with pytest.raises(ValueError):
        sedov_taylor_postshock_temp_k(bad_val)
    with pytest.raises(ValueError):
        sedov_taylor_postshock_temp_k(1000.0, mu=bad_val)

    with pytest.raises(ValueError):
        kim_ostriker15_shell_formation(bad_val)
    with pytest.raises(ValueError):
        kim_ostriker15_shell_formation(1.0, energy_1e51_erg=bad_val)
    with pytest.raises(ValueError):
        kim_ostriker15_shell_formation(1.0, z_solar=bad_val)

    with pytest.raises(ValueError):
        snowplow_radius_pc(bad_val, 44.0, 22.6)
    with pytest.raises(ValueError):
        snowplow_radius_pc(100.0, bad_val, 22.6)
    with pytest.raises(ValueError):
        snowplow_radius_pc(100.0, 44.0, bad_val)

    with pytest.raises(ValueError):
        fade_away_time_myr(energy_1e51_erg=bad_val)
    with pytest.raises(ValueError):
        fade_away_time_myr(n_h_cm3=bad_val)
    with pytest.raises(ValueError):
        fade_away_time_myr(c_s_ism_kms=bad_val)
