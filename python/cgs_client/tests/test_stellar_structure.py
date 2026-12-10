"""Unit tests for pure-Python stellar structure and compact-remnant scaling utilities."""

from __future__ import annotations

import math

import pytest

from cgs_client.stellar_structure import (
    CHANDRASEKHAR_COEFF_MSUN,
    GM_SUN_SI,
    L_SUN_W,
    M_SUN_KG,
    NAUENBERG_R0_RSUN,
    R_EARTH_M,
    R_SUN_M,
    SECONDS_PER_MYR,
    SIGMA_SB_SI,
    T_EFF_SUN_K,
    chandrasekhar_mass_msun,
    kelvin_helmholtz_time_myr,
    stefan_boltzmann_luminosity_lsun,
    stefan_boltzmann_radius_rsun,
    stellar_dynamical_time_s,
    surface_gravity_log_g,
    white_dwarf_radius_rearth,
)


def test_kelvin_helmholtz_solar_benchmark_and_scaling() -> None:
    # Sun: t_KH = G M_sun^2 / (R_sun L_sun) ~ 31.4 Myr.
    t_kh_sun = kelvin_helmholtz_time_myr(1.0, 1.0, 1.0)
    expected_sun = (GM_SUN_SI * M_SUN_KG) / (R_SUN_M * L_SUN_W * SECONDS_PER_MYR)
    assert t_kh_sun == pytest.approx(expected_sun, rel=1e-14)
    assert 31.3 < t_kh_sun < 31.5

    # Integer inputs are accepted and return float.
    t_kh_int = kelvin_helmholtz_time_myr(1, 1, 1)
    assert isinstance(t_kh_int, float)
    assert t_kh_int == pytest.approx(t_kh_sun, rel=1e-15)

    # Exact scaling: M^2 / (R * L).
    assert kelvin_helmholtz_time_myr(2.0, 1.0, 1.0) == pytest.approx(4.0 * t_kh_sun, rel=1e-14)
    assert kelvin_helmholtz_time_myr(1.0, 2.0, 1.0) == pytest.approx(0.5 * t_kh_sun, rel=1e-14)
    assert kelvin_helmholtz_time_myr(1.0, 1.0, 4.0) == pytest.approx(0.25 * t_kh_sun, rel=1e-14)

    # Massive O-star (M=20 M_sun, R=6 R_sun, L=5e4 L_sun) contracts rapidly (~0.04 Myr).
    t_kh_ostar = kelvin_helmholtz_time_myr(20.0, 6.0, 5.0e4)
    assert 0.03 < t_kh_ostar < 0.06


def test_stellar_dynamical_time_solar_benchmark_and_scaling() -> None:
    # Sun: t_dyn = sqrt(R_sun^3 / (G M_sun)) ~ 1593 s (~26.6 min).
    t_dyn_sun = stellar_dynamical_time_s(1.0, 1.0)
    expected_sun = math.sqrt((R_SUN_M**3) / GM_SUN_SI)
    assert t_dyn_sun == pytest.approx(expected_sun, rel=1e-14)
    assert 1590.0 < t_dyn_sun < 1596.0
    assert 26.4 < t_dyn_sun / 60.0 < 26.7

    # Exact scaling: R^(3/2) * M^(-1/2).
    assert stellar_dynamical_time_s(4.0, 1.0) == pytest.approx(0.5 * t_dyn_sun, rel=1e-14)
    assert stellar_dynamical_time_s(1.0, 4.0) == pytest.approx(8.0 * t_dyn_sun, rel=1e-14)

    # Compact white dwarf (0.6 M_sun, 0.0125 R_sun) has t_dyn ~ 2.9 s.
    t_dyn_wd = stellar_dynamical_time_s(0.6, 0.0125)
    assert 2.0 < t_dyn_wd < 4.0

    # Red giant (1 M_sun, 100 R_sun) has t_dyn ~ 1000 * t_dyn_sun (~18.4 days).
    t_dyn_rg = stellar_dynamical_time_s(1.0, 100.0)
    assert t_dyn_rg == pytest.approx(1000.0 * t_dyn_sun, rel=1e-14)


def test_stefan_boltzmann_solar_and_hr_diagram_round_trip() -> None:
    # Sun: R = 1 R_sun, T_eff = 5772 K -> L ~ 1.000 L_sun (within IAU 2015 4-sig-fig T_eff rounding).
    l_sun = stefan_boltzmann_luminosity_lsun(1.0, T_EFF_SUN_K)
    expected_l_sun = (4.0 * math.pi * (R_SUN_M**2) * SIGMA_SB_SI * (T_EFF_SUN_K**4)) / L_SUN_W
    assert l_sun == pytest.approx(expected_l_sun, rel=1e-14)
    assert l_sun == pytest.approx(1.0, rel=2e-4)

    r_sun = stefan_boltzmann_radius_rsun(1.0, T_EFF_SUN_K)
    assert r_sun == pytest.approx(1.0, rel=1e-4)

    # Exact L <-> R round-trip across the entire HR diagram.
    hr_samples = (
        (0.012, 25_000.0),  # Hot white dwarf
        (0.12, 2_560.0),  # Ultra-cool M-dwarf (TRAPPIST-1-like)
        (1.0, 5_772.0),  # Sun
        (8.5, 32_000.0),  # O-type main-sequence star
        (764.0, 3_600.0),  # Red supergiant (Betelgeuse-like)
    )
    for radius_rsun, t_eff_k in hr_samples:
        lum_lsun = stefan_boltzmann_luminosity_lsun(radius_rsun, t_eff_k)
        recovered_r = stefan_boltzmann_radius_rsun(lum_lsun, t_eff_k)
        assert recovered_r == pytest.approx(radius_rsun, rel=1e-14)

        recovered_l = stefan_boltzmann_luminosity_lsun(recovered_r, t_eff_k)
        assert recovered_l == pytest.approx(lum_lsun, rel=1e-14)

    # Exact scaling: L ~ R^2 T^4 and R ~ L^(1/2) T^(-2).
    assert stefan_boltzmann_luminosity_lsun(3.0, T_EFF_SUN_K) == pytest.approx(
        9.0 * l_sun, rel=1e-14
    )
    assert stefan_boltzmann_luminosity_lsun(1.0, 2.0 * T_EFF_SUN_K) == pytest.approx(
        16.0 * l_sun, rel=1e-14
    )
    assert stefan_boltzmann_radius_rsun(4.0, T_EFF_SUN_K) == pytest.approx(
        2.0 * r_sun, rel=1e-14
    )
    assert stefan_boltzmann_radius_rsun(1.0, 2.0 * T_EFF_SUN_K) == pytest.approx(
        0.25 * r_sun, rel=1e-14
    )


def test_chandrasekhar_mass_and_mu_e_scaling() -> None:
    # Default C/O white dwarf (mu_e = 2.0): M_Ch = 5.83 / 4 = 1.4575 M_sun (~1.458 M_sun).
    m_ch_co = chandrasekhar_mass_msun()
    assert m_ch_co == pytest.approx(CHANDRASEKHAR_COEFF_MSUN / 4.0, rel=1e-15)
    assert m_ch_co == pytest.approx(1.4575, rel=1e-15)

    # Pure hydrogen (mu_e = 1.0): 4x larger than mu_e = 2.0.
    m_ch_h = chandrasekhar_mass_msun(mu_e=1.0)
    assert m_ch_h == pytest.approx(4.0 * m_ch_co, rel=1e-15)

    # Iron-56 core (mu_e = 56/26 ~ 2.1538): M_Ch ~ 1.257 M_sun.
    mu_fe = 56.0 / 26.0
    m_ch_fe = chandrasekhar_mass_msun(mu_e=mu_fe)
    assert m_ch_fe == pytest.approx(CHANDRASEKHAR_COEFF_MSUN / (mu_fe * mu_fe), rel=1e-15)
    assert 1.25 < m_ch_fe < 1.27

    # General mu_e^(-2) scaling.
    assert chandrasekhar_mass_msun(mu_e=4.0) == pytest.approx(0.25 * m_ch_co, rel=1e-15)


def test_white_dwarf_radius_nauenberg_relation_and_limits() -> None:
    m_ch = chandrasekhar_mass_msun(mu_e=2.0)

    # Typical 0.6 M_sun C/O white dwarf: exact Nauenberg (1972) formula check (~1.37 R_earth),
    # and 0.8 M_sun white dwarf (~1.045 R_earth, right in the ~0.9-1.3 R_earth range).
    r_06 = white_dwarf_radius_rearth(0.6)
    x_06 = 0.6 / m_ch
    expected_06 = (
        NAUENBERG_R0_RSUN
        * math.sqrt(math.pow(x_06, -2.0 / 3.0) - math.pow(x_06, 2.0 / 3.0))
        * (R_SUN_M / R_EARTH_M)
    )
    assert r_06 == pytest.approx(expected_06, rel=1e-14)
    assert 1.25 < r_06 < 1.45

    r_08 = white_dwarf_radius_rearth(0.8)
    assert 0.9 < r_08 < 1.2

    # Strictly decreasing with mass all the way toward M_Ch.
    masses = (0.1, 0.3, 0.6, 0.8, 1.0, 1.2, 1.4, 0.99 * m_ch, 0.9999 * m_ch)
    radii = [white_dwarf_radius_rearth(m) for m in masses]
    assert all(r > 0.0 for r in radii)
    for prev_r, curr_r in zip(radii, radii[1:]):
        assert curr_r < prev_r

    # Vanishes as M -> M_Ch.
    assert white_dwarf_radius_rearth(0.999999 * m_ch) < 0.01

    # Low-mass non-relativistic degenerate limit: R_WD ~ M^(-1/3) for M << M_Ch.
    r_low_1 = white_dwarf_radius_rearth(1.0e-3)
    r_low_8 = white_dwarf_radius_rearth(8.0e-3)
    assert r_low_1 / r_low_8 == pytest.approx(2.0, rel=1e-3)

    # Composition scaling: at fixed M / M_Ch, R_WD scales inversely with mu_e.
    mu_alt = 2.5
    m_ch_alt = chandrasekhar_mass_msun(mu_e=mu_alt)
    frac = 0.5
    r_co_half = white_dwarf_radius_rearth(frac * m_ch, mu_e=2.0)
    r_alt_half = white_dwarf_radius_rearth(frac * m_ch_alt, mu_e=mu_alt)
    assert r_alt_half == pytest.approx(r_co_half * (2.0 / mu_alt), rel=1e-14)

    # Rejects M >= M_Ch for default and custom mu_e.
    with pytest.raises(ValueError, match="Chandrasekhar mass"):
        white_dwarf_radius_rearth(m_ch)
    with pytest.raises(ValueError, match="Chandrasekhar mass"):
        white_dwarf_radius_rearth(m_ch + 0.01)
    with pytest.raises(ValueError, match="Chandrasekhar mass"):
        white_dwarf_radius_rearth(1.3, mu_e=2.15)


def test_surface_gravity_log_g_benchmarks_and_scaling() -> None:
    # Sun: log10(g / cm s^-2) ~ 4.438.
    log_g_sun = surface_gravity_log_g(1.0, 1.0)
    expected_sun = math.log10((GM_SUN_SI / (R_SUN_M * R_SUN_M)) * 100.0)
    assert log_g_sun == pytest.approx(expected_sun, rel=1e-14)
    assert log_g_sun == pytest.approx(4.438, abs=1e-3)

    # Exact logarithmic scaling: +log10(M) - 2*log10(R).
    assert surface_gravity_log_g(10.0, 1.0) == pytest.approx(log_g_sun + 1.0, abs=1e-13)
    assert surface_gravity_log_g(1.0, 10.0) == pytest.approx(log_g_sun - 2.0, abs=1e-13)

    # Red giant (1 M_sun, 100 R_sun): log g ~ 0.438.
    assert surface_gravity_log_g(1.0, 100.0) == pytest.approx(log_g_sun - 4.0, abs=1e-13)

    # 0.6 M_sun white dwarf: R ~ 1.37 R_earth -> log g ~ 8.0.
    r_wd_rsun = white_dwarf_radius_rearth(0.6) * (R_EARTH_M / R_SUN_M)
    log_g_wd = surface_gravity_log_g(0.6, r_wd_rsun)
    assert 7.9 < log_g_wd < 8.1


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
            kelvin_helmholtz_time_myr(bad, 1.0, 1.0)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            kelvin_helmholtz_time_myr(1.0, bad, 1.0)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            kelvin_helmholtz_time_myr(1.0, 1.0, bad)  # type: ignore[arg-type]

        with pytest.raises(ValueError):
            stellar_dynamical_time_s(bad, 1.0)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            stellar_dynamical_time_s(1.0, bad)  # type: ignore[arg-type]

        with pytest.raises(ValueError):
            stefan_boltzmann_luminosity_lsun(bad, 5772.0)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            stefan_boltzmann_luminosity_lsun(1.0, bad)  # type: ignore[arg-type]

        with pytest.raises(ValueError):
            stefan_boltzmann_radius_rsun(bad, 5772.0)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            stefan_boltzmann_radius_rsun(1.0, bad)  # type: ignore[arg-type]

        with pytest.raises(ValueError):
            chandrasekhar_mass_msun(mu_e=bad)  # type: ignore[arg-type]

        with pytest.raises(ValueError):
            white_dwarf_radius_rearth(bad)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            white_dwarf_radius_rearth(0.6, mu_e=bad)  # type: ignore[arg-type]

        with pytest.raises(ValueError):
            surface_gravity_log_g(bad, 1.0)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            surface_gravity_log_g(1.0, bad)  # type: ignore[arg-type]

    # Sign and zero guards.
    for non_positive in (0.0, -1.0, -1.0e-12):
        with pytest.raises(ValueError):
            kelvin_helmholtz_time_myr(non_positive, 1.0, 1.0)
        with pytest.raises(ValueError):
            kelvin_helmholtz_time_myr(1.0, non_positive, 1.0)
        with pytest.raises(ValueError):
            kelvin_helmholtz_time_myr(1.0, 1.0, non_positive)

        with pytest.raises(ValueError):
            stellar_dynamical_time_s(non_positive, 1.0)
        with pytest.raises(ValueError):
            stellar_dynamical_time_s(1.0, non_positive)

        with pytest.raises(ValueError):
            stefan_boltzmann_luminosity_lsun(non_positive, 5772.0)
        with pytest.raises(ValueError):
            stefan_boltzmann_luminosity_lsun(1.0, non_positive)

        with pytest.raises(ValueError):
            stefan_boltzmann_radius_rsun(non_positive, 5772.0)
        with pytest.raises(ValueError):
            stefan_boltzmann_radius_rsun(1.0, non_positive)

        with pytest.raises(ValueError):
            chandrasekhar_mass_msun(mu_e=non_positive)

        with pytest.raises(ValueError):
            white_dwarf_radius_rearth(non_positive)
        with pytest.raises(ValueError):
            white_dwarf_radius_rearth(0.6, mu_e=non_positive)

        with pytest.raises(ValueError):
            surface_gravity_log_g(non_positive, 1.0)
        with pytest.raises(ValueError):
            surface_gravity_log_g(1.0, non_positive)
