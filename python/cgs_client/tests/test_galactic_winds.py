"""Unit tests for Chevalier-Clegg (1985) and Thompson+ (2016) galactic superwind physics."""

from __future__ import annotations

import math

import pytest

from cgs_client.galactic_winds import (
    DEFAULT_GAMMA_MONATOMIC,
    DEFAULT_MU_IONIZED,
    JULIAN_YEAR_S,
    KB_ERG_K,
    KM_CM,
    KPC_CM,
    MP_G,
    MSUN_G,
    THOMPSON16_ALPHA_EXP,
    THOMPSON16_BETA_EXP,
    THOMPSON16_OMEGA_EXP,
    THOMPSON16_R_COOL_NORM_KPC,
    THOMPSON16_R_STAR_EXP,
    THOMPSON16_R_STAR_REF_KPC,
    THOMPSON16_SFR_EXP,
    THOMPSON16_SFR_REF_MSUN_YR,
    cc85_asymptotic_velocity_kms,
    cc85_central_temperature_k,
    cc85_ram_pressure_cgs,
    cc85_supersonic_density_g_cm3,
    thompson16_wind_cooling_radius_kpc,
)


def test_m82_starburst_benchmark_velocity_and_temperature() -> None:
    """Verify M82-like starburst yields v_inf ~ 1000-2000 km/s and T_0 ~ 1e7-1e8 K."""
    # Canonical M82-like starburst: E_dot = 1e42 erg/s, M_dot = 1 Msun/yr.
    e_dot = 1.0e42
    m_dot = 1.0
    v_inf = cc85_asymptotic_velocity_kms(e_dot, m_dot)
    t0 = cc85_central_temperature_k(e_dot, m_dot)

    assert 1000.0 < v_inf < 2000.0
    assert v_inf == pytest.approx(1781.6, rel=1e-3)

    assert 1.0e7 < t0 < 1.0e8
    assert t0 == pytest.approx(4.54e7, rel=5e-3)

    # Exact closed-form checks against CGS constants.
    m_dot_cgs = m_dot * (MSUN_G / JULIAN_YEAR_S)
    expected_v_inf = math.sqrt((2.0 * e_dot) / m_dot_cgs) / KM_CM
    expected_t0 = (
        ((DEFAULT_GAMMA_MONATOMIC - 1.0) / DEFAULT_GAMMA_MONATOMIC)
        * ((DEFAULT_MU_IONIZED * MP_G) / KB_ERG_K)
        * (e_dot / m_dot_cgs)
    )
    assert v_inf == pytest.approx(expected_v_inf, rel=1e-15)
    assert t0 == pytest.approx(expected_t0, rel=1e-15)


def test_cc85_stagnation_enthalpy_velocity_temperature_identity() -> None:
    """Verify exact identity T_0 = ((gamma - 1) / (2 * gamma)) * (mu * m_p / k_B) * v_inf^2."""
    for gamma in (5.0 / 3.0, 7.0 / 5.0, 4.0 / 3.0):
        for mu in (0.59, 0.61, 1.0):
            e_dot = 3.0e42
            m_dot = 2.5
            v_inf_cm_s = cc85_asymptotic_velocity_kms(e_dot, m_dot) * KM_CM
            t0 = cc85_central_temperature_k(e_dot, m_dot, mu=mu, gamma=gamma)
            expected = ((gamma - 1.0) / (2.0 * gamma)) * ((mu * MP_G) / KB_ERG_K) * (v_inf_cm_s**2)
            assert t0 == pytest.approx(expected, rel=1e-14)


def test_cc85_velocity_and_temperature_scalings() -> None:
    """Verify v_inf ~ sqrt(E_dot / M_dot) and T_0 ~ E_dot / M_dot."""
    v0 = cc85_asymptotic_velocity_kms(1.0e42, 1.0)
    assert cc85_asymptotic_velocity_kms(4.0e42, 1.0) == pytest.approx(2.0 * v0, rel=1e-15)
    assert cc85_asymptotic_velocity_kms(1.0e42, 4.0) == pytest.approx(0.5 * v0, rel=1e-15)
    assert cc85_asymptotic_velocity_kms(3.0e42, 3.0) == pytest.approx(v0, rel=1e-15)

    t0 = cc85_central_temperature_k(1.0e42, 1.0)
    assert cc85_central_temperature_k(4.0e42, 1.0) == pytest.approx(4.0 * t0, rel=1e-15)
    assert cc85_central_temperature_k(1.0e42, 4.0) == pytest.approx(0.25 * t0, rel=1e-15)
    assert cc85_central_temperature_k(3.0e42, 3.0) == pytest.approx(t0, rel=1e-15)

    # Integer inputs accepted identically.
    assert cc85_asymptotic_velocity_kms(10**42, 1) == pytest.approx(v0, rel=1e-15)
    assert cc85_central_temperature_k(10**42, 1) == pytest.approx(t0, rel=1e-15)


def test_cc85_exact_mass_flux_conservation_and_inverse_square_density() -> None:
    """Verify exact mass flux conservation 4*pi*r^2*rho(r)*v_inf == M_dot."""
    m_dot_msun_yr = 5.0
    m_dot_cgs = m_dot_msun_yr * (MSUN_G / JULIAN_YEAR_S)
    v_inf_kms = 1500.0
    v_inf_cm_s = v_inf_kms * KM_CM

    radii_kpc = (0.5, 1.0, 2.5, 10.0, 50.0)
    densities = [cc85_supersonic_density_g_cm3(r, m_dot_msun_yr, v_inf_kms) for r in radii_kpc]

    for r_kpc, rho in zip(radii_kpc, densities):
        r_cm = r_kpc * KPC_CM
        reconstructed_m_dot = 4.0 * math.pi * r_cm * r_cm * rho * v_inf_cm_s
        assert reconstructed_m_dot == pytest.approx(m_dot_cgs, rel=1e-14)

    # Density scales strictly as r^-2.
    rho_1 = cc85_supersonic_density_g_cm3(1.0, m_dot_msun_yr, v_inf_kms)
    rho_5 = cc85_supersonic_density_g_cm3(5.0, m_dot_msun_yr, v_inf_kms)
    assert rho_5 == pytest.approx(rho_1 / 25.0, rel=1e-14)


def test_cc85_ram_pressure_identity_and_inverse_square_scaling() -> None:
    """Verify P_ram(r) == rho(r) * v_inf^2 and P_ram(r) ~ r^-2."""
    m_dot = 2.0
    v_inf_kms = 1200.0
    v_inf_cm_s = v_inf_kms * KM_CM

    for r_kpc in (0.3, 1.0, 3.0, 20.0):
        rho = cc85_supersonic_density_g_cm3(r_kpc, m_dot, v_inf_kms)
        p_ram = cc85_ram_pressure_cgs(r_kpc, m_dot, v_inf_kms)
        assert p_ram == pytest.approx(rho * v_inf_cm_s * v_inf_cm_s, rel=1e-14)

    p_1 = cc85_ram_pressure_cgs(1.0, m_dot, v_inf_kms)
    p_4 = cc85_ram_pressure_cgs(4.0, m_dot, v_inf_kms)
    assert p_4 == pytest.approx(p_1 / 16.0, rel=1e-14)

    # Linear scaling in M_dot and v_inf.
    assert cc85_ram_pressure_cgs(1.0, 2.0 * m_dot, v_inf_kms) == pytest.approx(2.0 * p_1, rel=1e-14)
    assert cc85_ram_pressure_cgs(1.0, m_dot, 2.0 * v_inf_kms) == pytest.approx(2.0 * p_1, rel=1e-14)


def test_thompson16_wind_cooling_radius_fiducial_and_scalings() -> None:
    """Verify Thompson et al. (2016, Eq. 6) fiducial normalization and power-law scalings."""
    # Fiducial parameters: SFR = 10 Msun/yr, alpha = 1, beta = 1, R_* = 0.3 kpc, Omega_4pi = 1.
    r_fid = thompson16_wind_cooling_radius_kpc(THOMPSON16_SFR_REF_MSUN_YR)
    assert r_fid == pytest.approx(THOMPSON16_R_COOL_NORM_KPC, rel=1e-15)

    # Higher mass loading beta dramatically shrinks r_cool (beta^-2.92).
    r_beta2 = thompson16_wind_cooling_radius_kpc(10.0, beta_mass_loading=2.0)
    assert r_beta2 == pytest.approx(r_fid * math.pow(2.0, -THOMPSON16_BETA_EXP), rel=1e-14)
    assert r_beta2 < 0.15 * r_fid  # 2^-2.92 ~ 0.132

    # Higher thermalization efficiency alpha strongly increases r_cool (alpha^2.13).
    r_alpha05 = thompson16_wind_cooling_radius_kpc(10.0, alpha_thermal=0.5)
    assert r_alpha05 == pytest.approx(r_fid * math.pow(0.5, THOMPSON16_ALPHA_EXP), rel=1e-14)

    # Larger starburst radius R_* increases r_cool (R_*^1.79).
    r_rstar06 = thompson16_wind_cooling_radius_kpc(
        10.0, r_star_kpc=2.0 * THOMPSON16_R_STAR_REF_KPC
    )
    assert r_rstar06 == pytest.approx(r_fid * math.pow(2.0, THOMPSON16_R_STAR_EXP), rel=1e-14)

    # Higher SFR shrinks r_cool (SFR^-0.79).
    r_sfr100 = thompson16_wind_cooling_radius_kpc(100.0)
    assert r_sfr100 == pytest.approx(r_fid * math.pow(10.0, THOMPSON16_SFR_EXP), rel=1e-14)
    assert r_sfr100 < r_fid

    # Collimated biconical outflow (smaller Omega_4pi) shrinks r_cool (Omega_4pi^0.79).
    r_biconical = thompson16_wind_cooling_radius_kpc(10.0, omega_4pi=0.25)
    assert r_biconical == pytest.approx(r_fid * math.pow(0.25, THOMPSON16_OMEGA_EXP), rel=1e-14)
    assert r_biconical < r_fid


@pytest.mark.parametrize("bad", [True, False, math.nan, math.inf, -math.inf, "1.0", None])
def test_rejects_booleans_non_finite_and_non_real_inputs(bad: object) -> None:
    """Every numerical parameter must reject booleans, NaN, inf, and non-real types."""
    with pytest.raises(ValueError):
        cc85_asymptotic_velocity_kms(bad, 1.0)  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        cc85_asymptotic_velocity_kms(1.0e42, bad)  # type: ignore[arg-type]

    with pytest.raises(ValueError):
        cc85_central_temperature_k(bad, 1.0)  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        cc85_central_temperature_k(1.0e42, bad)  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        cc85_central_temperature_k(1.0e42, 1.0, mu=bad)  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        cc85_central_temperature_k(1.0e42, 1.0, gamma=bad)  # type: ignore[arg-type]

    with pytest.raises(ValueError):
        cc85_supersonic_density_g_cm3(bad, 1.0, 1000.0)  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        cc85_supersonic_density_g_cm3(1.0, bad, 1000.0)  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        cc85_supersonic_density_g_cm3(1.0, 1.0, bad)  # type: ignore[arg-type]

    with pytest.raises(ValueError):
        cc85_ram_pressure_cgs(bad, 1.0, 1000.0)  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        cc85_ram_pressure_cgs(1.0, bad, 1000.0)  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        cc85_ram_pressure_cgs(1.0, 1.0, bad)  # type: ignore[arg-type]

    with pytest.raises(ValueError):
        thompson16_wind_cooling_radius_kpc(bad)  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        thompson16_wind_cooling_radius_kpc(10.0, alpha_thermal=bad)  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        thompson16_wind_cooling_radius_kpc(10.0, beta_mass_loading=bad)  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        thompson16_wind_cooling_radius_kpc(10.0, r_star_kpc=bad)  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        thompson16_wind_cooling_radius_kpc(10.0, omega_4pi=bad)  # type: ignore[arg-type]


def test_rejects_numpy_bool_if_installed() -> None:
    """Reject numpy.bool_ if numpy is available in the test environment."""
    np = pytest.importorskip("numpy")
    with pytest.raises(ValueError):
        cc85_asymptotic_velocity_kms(np.bool_(True), 1.0)
    with pytest.raises(ValueError):
        thompson16_wind_cooling_radius_kpc(np.bool_(True))


@pytest.mark.parametrize("bad_non_pos", [0.0, -1.0, -1.0e-12])
def test_rejects_non_positive_and_out_of_domain_parameters(bad_non_pos: float) -> None:
    """Reject zero/negative values for strictly positive parameters and invalid domains."""
    with pytest.raises(ValueError, match="e_dot_erg_s"):
        cc85_asymptotic_velocity_kms(bad_non_pos, 1.0)
    with pytest.raises(ValueError, match="m_dot_msun_yr"):
        cc85_asymptotic_velocity_kms(1.0e42, bad_non_pos)

    with pytest.raises(ValueError, match="e_dot_erg_s"):
        cc85_central_temperature_k(bad_non_pos, 1.0)
    with pytest.raises(ValueError, match="m_dot_msun_yr"):
        cc85_central_temperature_k(1.0e42, bad_non_pos)
    with pytest.raises(ValueError, match="mu"):
        cc85_central_temperature_k(1.0e42, 1.0, mu=bad_non_pos)

    with pytest.raises(ValueError, match="r_kpc"):
        cc85_supersonic_density_g_cm3(bad_non_pos, 1.0, 1000.0)
    with pytest.raises(ValueError, match="m_dot_msun_yr"):
        cc85_supersonic_density_g_cm3(1.0, bad_non_pos, 1000.0)
    with pytest.raises(ValueError, match="v_inf_kms"):
        cc85_supersonic_density_g_cm3(1.0, 1.0, bad_non_pos)

    with pytest.raises(ValueError, match="r_kpc"):
        cc85_ram_pressure_cgs(bad_non_pos, 1.0, 1000.0)
    with pytest.raises(ValueError, match="m_dot_msun_yr"):
        cc85_ram_pressure_cgs(1.0, bad_non_pos, 1000.0)
    with pytest.raises(ValueError, match="v_inf_kms"):
        cc85_ram_pressure_cgs(1.0, 1.0, bad_non_pos)

    with pytest.raises(ValueError, match="sfr_msun_yr"):
        thompson16_wind_cooling_radius_kpc(bad_non_pos)
    with pytest.raises(ValueError, match="alpha_thermal"):
        thompson16_wind_cooling_radius_kpc(10.0, alpha_thermal=bad_non_pos)
    with pytest.raises(ValueError, match="beta_mass_loading"):
        thompson16_wind_cooling_radius_kpc(10.0, beta_mass_loading=bad_non_pos)
    with pytest.raises(ValueError, match="r_star_kpc"):
        thompson16_wind_cooling_radius_kpc(10.0, r_star_kpc=bad_non_pos)
    with pytest.raises(ValueError, match="omega_4pi"):
        thompson16_wind_cooling_radius_kpc(10.0, omega_4pi=bad_non_pos)


def test_domain_guards_gamma_and_omega_4pi() -> None:
    """Enforce gamma > 1.0 and 0 < omega_4pi <= 1.0."""
    for bad_gamma in (-1.0, 0.0, 0.5, 1.0):
        with pytest.raises(ValueError, match="gamma"):
            cc85_central_temperature_k(1.0e42, 1.0, gamma=bad_gamma)

    for bad_omega in (1.0 + 1e-12, 1.5, 4.0 * math.pi):
        with pytest.raises(ValueError, match="omega_4pi"):
            thompson16_wind_cooling_radius_kpc(10.0, omega_4pi=bad_omega)
