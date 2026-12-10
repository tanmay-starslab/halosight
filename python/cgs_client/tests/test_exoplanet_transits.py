"""Unit tests for pure-Python exoplanet transit and transmission spectroscopy utilities."""

from __future__ import annotations

import math

import pytest

from cgs_client.exoplanet_transits import (
    AMU_KG,
    AU_KM,
    G_EARTH_M_S2,
    HOURS_PER_DAY,
    KB_J_K,
    R_EARTH_KM,
    R_JUPITER_REARTH,
    R_SUN_KM,
    atmospheric_scale_height_km,
    equilibrium_temperature_k,
    surface_gravity_m_s2,
    transit_depth_ppm,
    transit_duration_hours,
    transmission_signal_ppm,
)


def test_transit_depth_earth_jupiter_and_scaling() -> None:
    # Earth transiting the Sun: ~84.05 ppm.
    earth_sun = transit_depth_ppm(1.0, 1.0)
    expected_earth = ((R_EARTH_KM / R_SUN_KM) ** 2) * 1.0e6
    assert earth_sun == pytest.approx(expected_earth, rel=1e-14)
    assert 83.5 < earth_sun < 84.5

    # Jupiter transiting the Sun: ~10,560 ppm (~1.056%).
    jup_sun = transit_depth_ppm(R_JUPITER_REARTH, 1.0)
    assert 10_500.0 < jup_sun < 10_600.0

    # Quadratic scaling in R_p and inverse-quadratic scaling in R_*.
    assert transit_depth_ppm(2.0, 1.0) == pytest.approx(4.0 * earth_sun, rel=1e-14)
    assert transit_depth_ppm(1.0, 2.0) == pytest.approx(0.25 * earth_sun, rel=1e-14)
    assert transit_depth_ppm(3.0, 3.0) == pytest.approx(earth_sun, rel=1e-14)


def test_surface_gravity_benchmarks_and_scaling() -> None:
    # Exact standard Earth gravity for (1 M_earth, 1 R_earth).
    assert surface_gravity_m_s2(1.0, 1.0) == pytest.approx(G_EARTH_M_S2, rel=1e-15)
    assert surface_gravity_m_s2(1, 1) == pytest.approx(9.80665, rel=1e-15)

    # Jupiter-like planet: ~317.8 M_earth, ~11.209 R_earth -> ~24.8 m/s^2.
    g_jup = surface_gravity_m_s2(317.8, R_JUPITER_REARTH)
    assert 24.5 < g_jup < 25.1

    # Linear in mass, inverse-square in radius.
    assert surface_gravity_m_s2(2.0, 1.0) == pytest.approx(2.0 * G_EARTH_M_S2, rel=1e-15)
    assert surface_gravity_m_s2(1.0, 2.0) == pytest.approx(0.25 * G_EARTH_M_S2, rel=1e-15)


def test_atmospheric_scale_height_earth_and_hot_jupiter() -> None:
    # Dry Earth atmosphere: T = 288 K, mu = 28.97 amu, g = 9.80665 m/s^2 -> ~8.43 km (~8.5 km).
    h_earth = atmospheric_scale_height_km(288.0, 28.97, G_EARTH_M_S2)
    expected_earth = (KB_J_K * 288.0) / (28.97 * AMU_KG * G_EARTH_M_S2) * 1.0e-3
    assert h_earth == pytest.approx(expected_earth, rel=1e-14)
    assert 8.3 < h_earth < 8.6

    # Hot Jupiter (H2/He mu = 2.3, T = 1450 K, g = 9.0 m/s^2) -> ~582 km.
    h_hj = atmospheric_scale_height_km(1450.0, 2.3, 9.0)
    assert 550.0 < h_hj < 610.0

    # Zero temperature yields exact zero scale height.
    assert atmospheric_scale_height_km(0.0, 28.97, G_EARTH_M_S2) == 0.0

    # Exact scaling: linear in T, inverse in mu and g.
    assert atmospheric_scale_height_km(576.0, 28.97, G_EARTH_M_S2) == pytest.approx(
        2.0 * h_earth, rel=1e-14
    )
    assert atmospheric_scale_height_km(288.0, 2.0 * 28.97, G_EARTH_M_S2) == pytest.approx(
        0.5 * h_earth, rel=1e-14
    )
    assert atmospheric_scale_height_km(288.0, 28.97, 2.0 * G_EARTH_M_S2) == pytest.approx(
        0.5 * h_earth, rel=1e-14
    )


def test_transmission_signal_hot_jupiter_and_mdwarf_scaling() -> None:
    # HD 209458b-like Hot Jupiter: R_p ~ 15.47 R_earth, R_* = 1.20 R_sun,
    # M_p ~ 219.3 M_earth, T ~ 1450 K, mu = 2.3 -> Delta_delta ~ 330 ppm (N_H = 2).
    r_p_hj = 15.47
    r_s_hj = 1.20
    g_hj = surface_gravity_m_s2(219.3, r_p_hj)
    h_hj = atmospheric_scale_height_km(1450.0, 2.3, g_hj)
    sig_hj = transmission_signal_ppm(r_p_hj, r_s_hj, h_hj)
    assert 300.0 < sig_hj < 360.0

    # Earth-Sun transmission signal is sub-ppm (~0.45 ppm for N_H = 2).
    h_earth = atmospheric_scale_height_km(288.0, 28.97, G_EARTH_M_S2)
    sig_earth_sun = transmission_signal_ppm(1.0, 1.0, h_earth)
    assert 0.4 < sig_earth_sun < 0.5

    # Earth around TRAPPIST-1 (R_* = 0.1192 R_sun) boosts signal by (1 / 0.1192)^2 (~70x).
    sig_trappist = transmission_signal_ppm(1.0, 0.1192, h_earth)
    assert sig_trappist == pytest.approx(sig_earth_sun / (0.1192**2), rel=1e-13)
    assert 28.0 < sig_trappist < 34.0

    # Linearity in R_p, H, and n_scale_heights; inverse-square in R_*.
    assert transmission_signal_ppm(2.0, 1.0, h_earth) == pytest.approx(
        2.0 * sig_earth_sun, rel=1e-14
    )
    assert transmission_signal_ppm(1.0, 1.0, 3.0 * h_earth) == pytest.approx(
        3.0 * sig_earth_sun, rel=1e-14
    )
    assert transmission_signal_ppm(1.0, 1.0, h_earth, n_scale_heights=5.0) == pytest.approx(
        2.5 * sig_earth_sun, rel=1e-14
    )
    assert transmission_signal_ppm(1.0, 2.0, h_earth) == pytest.approx(
        0.25 * sig_earth_sun, rel=1e-14
    )

    # Zero scale height or zero n_scale_heights gives exact 0.0.
    assert transmission_signal_ppm(1.0, 1.0, 0.0) == 0.0
    assert transmission_signal_ppm(1.0, 1.0, h_earth, n_scale_heights=0.0) == 0.0


def test_equilibrium_temperature_earth_and_redistribution() -> None:
    # Earth-Sun benchmark (T_* = 5772 K, R_* = 1 R_sun, a = 1 AU, A_B = 0.3, f = 0.25): ~254.6 K.
    t_eq_earth = equilibrium_temperature_k(5772.0, 1.0, 1.0)
    expected = 5772.0 * math.sqrt(R_SUN_KM / AU_KM) * math.pow(0.25 * 0.7, 0.25)
    assert t_eq_earth == pytest.approx(expected, rel=1e-14)
    assert 254.0 < t_eq_earth < 256.0

    # Perfect reflector (A_B = 1.0) gives 0.0 K.
    assert equilibrium_temperature_k(5772.0, 1.0, 1.0, bond_albedo=1.0) == 0.0

    # Zero-albedo blackbody (A_B = 0.0) gives ~278.4 K for Earth-Sun.
    t_eq_zero_albedo = equilibrium_temperature_k(5772.0, 1.0, 1.0, bond_albedo=0.0)
    assert 277.5 < t_eq_zero_albedo < 279.5

    # Dayside-only redistribution (f = 0.5) is 2^(1/4) warmer than full redistribution (f = 0.25).
    t_dayside = equilibrium_temperature_k(5772.0, 1.0, 1.0, redistribution_f=0.5)
    assert t_dayside == pytest.approx(t_eq_earth * math.pow(2.0, 0.25), rel=1e-14)

    # Substellar limit (f = 1.0) is 4^(1/4) = sqrt(2) warmer than f = 0.25.
    t_substellar = equilibrium_temperature_k(5772.0, 1.0, 1.0, redistribution_f=1.0)
    assert t_substellar == pytest.approx(t_eq_earth * math.sqrt(2.0), rel=1e-14)

    # Scaling: linear in T_*, sqrt in R_*, 1/sqrt in a.
    assert equilibrium_temperature_k(5772.0, 1.0, 4.0) == pytest.approx(
        0.5 * t_eq_earth, rel=1e-14
    )
    assert equilibrium_temperature_k(5772.0, 4.0, 1.0) == pytest.approx(
        2.0 * t_eq_earth, rel=1e-14
    )


def test_transit_duration_earth_and_grazing_limits() -> None:
    # Earth central transit: P = 365.25636 d, R_* = 1 R_sun, R_p = 1 R_earth, a = 1 AU -> ~13.1 hr.
    t14_earth = transit_duration_hours(365.25636, 1.0, 1.0, 1.0)
    expected = (
        (365.25636 * HOURS_PER_DAY / math.pi)
        * math.asin((R_SUN_KM + R_EARTH_KM) / AU_KM)
    )
    assert t14_earth == pytest.approx(expected, rel=1e-14)
    assert 12.9 < t14_earth < 13.2

    # Exact proportionality to orbital period.
    assert transit_duration_hours(2.0 * 365.25636, 1.0, 1.0, 1.0) == pytest.approx(
        2.0 * t14_earth, rel=1e-14
    )

    # Exact noncentral close-in benchmark (Winn 2010 Eq. 14 with sin(i) = sqrt(1 - (b R_*/a)^2)):
    # P = 0.33 d, R_p/R_* = 0.1, a/R_* = 2.0, b = 0.8 -> T_14 = 1.0702045 hr.
    r_p_usp = 0.1 * (R_SUN_KM / R_EARTH_KM)
    a_usp = 2.0 * (R_SUN_KM / AU_KM)
    t14_usp = transit_duration_hours(0.33, 1.0, r_p_usp, a_usp, impact_b=0.8)
    expected_usp = (
        (0.33 * HOURS_PER_DAY / math.pi)
        * math.asin(math.sqrt((1.1**2 - 0.8**2) / (2.0**2 - 0.8**2)))
    )
    assert t14_usp == pytest.approx(expected_usp, rel=1e-13)
    assert t14_usp == pytest.approx(1.0702045, rel=1e-6)

    # Monotonic decrease with impact parameter b up to grazing limit b_max = 1 + R_p / R_*.
    r_p_rearth = R_JUPITER_REARTH  # k ~ 0.1028 so grazing zone is well-resolved
    k = (r_p_rearth * R_EARTH_KM) / R_SUN_KM
    b_max = 1.0 + k
    b_values = (0.0, 0.25, 0.5, 0.8, 1.0, 1.0 + 0.5 * k, 1.0 + 0.99 * k)
    durations = [
        transit_duration_hours(3.5247, 1.0, r_p_rearth, 0.047, impact_b=b) for b in b_values
    ]
    assert all(d > 0.0 for d in durations)
    for prev, curr in zip(durations, durations[1:]):
        assert curr < prev

    # Grazing transit at b = 1.0 (planet center on stellar limb) is still strictly positive.
    t_limb = transit_duration_hours(3.5247, 1.0, r_p_rearth, 0.047, impact_b=1.0)
    assert t_limb > 0.0

    # Exact external tangency (b = 1 + k) and non-transiting (b > 1 + k) return 0.0.
    assert transit_duration_hours(3.5247, 1.0, r_p_rearth, 0.047, impact_b=b_max) == 0.0
    assert transit_duration_hours(3.5247, 1.0, r_p_rearth, 0.047, impact_b=b_max + 0.1) == 0.0
    assert transit_duration_hours(3.5247, 1.0, r_p_rearth, 0.047, impact_b=2.5) == 0.0


def test_validation_guards_booleans_nonfinite_and_domains() -> None:
    class _FakeNumpyBool(int):
        pass

    _FakeNumpyBool.__name__ = "bool_"
    fake_bool = _FakeNumpyBool(1)

    bad_reals: tuple[object, ...] = (
        True,
        False,
        fake_bool,
        float("nan"),
        float("inf"),
        float("-inf"),
        "1.0",
        None,
        1 + 0j,
    )

    for bad in bad_reals:
        with pytest.raises(ValueError):
            transit_depth_ppm(bad, 1.0)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            transit_depth_ppm(1.0, bad)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            surface_gravity_m_s2(bad, 1.0)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            surface_gravity_m_s2(1.0, bad)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            atmospheric_scale_height_km(bad, 28.97, 9.8)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            atmospheric_scale_height_km(288.0, bad, 9.8)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            atmospheric_scale_height_km(288.0, 28.97, bad)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            transmission_signal_ppm(bad, 1.0, 8.5)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            transmission_signal_ppm(1.0, bad, 8.5)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            transmission_signal_ppm(1.0, 1.0, bad)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            transmission_signal_ppm(1.0, 1.0, 8.5, n_scale_heights=bad)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            equilibrium_temperature_k(bad, 1.0, 1.0)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            equilibrium_temperature_k(5772.0, bad, 1.0)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            equilibrium_temperature_k(5772.0, 1.0, bad)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            equilibrium_temperature_k(5772.0, 1.0, 1.0, bond_albedo=bad)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            equilibrium_temperature_k(
                5772.0, 1.0, 1.0, redistribution_f=bad  # type: ignore[arg-type]
            )
        with pytest.raises(ValueError):
            transit_duration_hours(bad, 1.0, 1.0, 1.0)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            transit_duration_hours(365.0, bad, 1.0, 1.0)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            transit_duration_hours(365.0, 1.0, bad, 1.0)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            transit_duration_hours(365.0, 1.0, 1.0, bad)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            transit_duration_hours(365.0, 1.0, 1.0, 1.0, impact_b=bad)  # type: ignore[arg-type]

    # Sign and domain guards.
    with pytest.raises(ValueError):
        transit_depth_ppm(0.0, 1.0)
    with pytest.raises(ValueError):
        transit_depth_ppm(-1.0, 1.0)
    with pytest.raises(ValueError):
        transit_depth_ppm(1.0, 0.0)

    with pytest.raises(ValueError):
        surface_gravity_m_s2(0.0, 1.0)
    with pytest.raises(ValueError):
        surface_gravity_m_s2(-1.0, 1.0)
    with pytest.raises(ValueError):
        surface_gravity_m_s2(1.0, 0.0)

    with pytest.raises(ValueError):
        atmospheric_scale_height_km(-10.0, 28.97, 9.8)
    with pytest.raises(ValueError):
        atmospheric_scale_height_km(288.0, 0.0, 9.8)
    with pytest.raises(ValueError):
        atmospheric_scale_height_km(288.0, 28.97, 0.0)

    with pytest.raises(ValueError):
        transmission_signal_ppm(0.0, 1.0, 8.5)
    with pytest.raises(ValueError):
        transmission_signal_ppm(1.0, 0.0, 8.5)
    with pytest.raises(ValueError):
        transmission_signal_ppm(1.0, 1.0, -1.0)
    with pytest.raises(ValueError):
        transmission_signal_ppm(1.0, 1.0, 8.5, n_scale_heights=-0.5)

    with pytest.raises(ValueError):
        equilibrium_temperature_k(0.0, 1.0, 1.0)
    with pytest.raises(ValueError):
        equilibrium_temperature_k(5772.0, 0.0, 1.0)
    with pytest.raises(ValueError):
        equilibrium_temperature_k(5772.0, 1.0, 0.0)
    with pytest.raises(ValueError):
        equilibrium_temperature_k(5772.0, 1.0, 1.0, bond_albedo=-0.01)
    with pytest.raises(ValueError):
        equilibrium_temperature_k(5772.0, 1.0, 1.0, bond_albedo=1.01)
    with pytest.raises(ValueError):
        equilibrium_temperature_k(5772.0, 1.0, 1.0, redistribution_f=0.0)
    with pytest.raises(ValueError):
        equilibrium_temperature_k(5772.0, 1.0, 1.0, redistribution_f=-0.25)
    with pytest.raises(ValueError):
        equilibrium_temperature_k(5772.0, 1.0, 1.0, redistribution_f=1.01)

    with pytest.raises(ValueError):
        transit_duration_hours(0.0, 1.0, 1.0, 1.0)
    with pytest.raises(ValueError):
        transit_duration_hours(365.0, 0.0, 1.0, 1.0)
    with pytest.raises(ValueError):
        transit_duration_hours(365.0, 1.0, 0.0, 1.0)
    with pytest.raises(ValueError):
        transit_duration_hours(365.0, 1.0, 1.0, 0.0)
    with pytest.raises(ValueError):
        transit_duration_hours(365.0, 1.0, 1.0, 1.0, impact_b=-0.1)

    # Unphysical orbit inside R_* + R_p (~0.00469 AU for Earth + Sun).
    with pytest.raises(ValueError, match="a_au must exceed"):
        transit_duration_hours(1.0, 1.0, 1.0, 0.004)
