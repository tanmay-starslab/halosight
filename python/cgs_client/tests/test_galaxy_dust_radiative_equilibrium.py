"""Unit tests for dust radiative equilibrium and Scoville+16 / Schreiber+18 scaling utilities."""

from __future__ import annotations

import dataclasses
import math

import pytest

from cgs_client import galaxy_dust_radiative_equilibrium as dust_eq
from cgs_client.galaxy_dust_radiative_equilibrium import (
    DEFAULT_ALPHA_850_ERG_S_HZ_MSUN,
    DEFAULT_BETA,
    DEFAULT_P0_LSUN_MSUN,
    DEFAULT_SCOVILLE16_TDUST_K,
    DEFAULT_T0_K,
    GHZ_HZ,
    H_ERG_S,
    K_B_ERG_K,
    RAYLEIGH_JEANS_OVERFLOW_THRESHOLD,
    RAYLEIGH_JEANS_TAYLOR_THRESHOLD,
    SCHREIBER18_DELTA_MS_SLOPE_K,
    SCHREIBER18_T0_Z2_K,
    SCHREIBER18_Z_SLOPE_K,
    U_MMP83_ERG_CM3,
    DustRadiativeEquilibriumSummary,
    Scoville16IsmMassEstimate,
    dust_ir_luminosity_per_mass_lsun_msun,
    dust_radiative_equilibrium_summary,
    dust_temp_from_isrf_u_k,
    isrf_u_from_dust_temp,
    isrf_u_from_energy_density,
    rayleigh_jeans_correction_gamma_rj,
    schreiber18_main_sequence_tdust_k,
    scoville16_ism_mass_from_l850_msun,
    scoville16_ism_mass_summary,
)


def test_dust_temp_from_isrf_u_exact_reference_and_scaling() -> None:
    """Verify exact T0 at U=1 and T_d = T0 * U^(1 / (4 + beta)) power-law scaling."""
    assert dust_temp_from_isrf_u_k(1.0) == DEFAULT_T0_K
    assert dust_temp_from_isrf_u_k(1) == DEFAULT_T0_K
    assert dust_temp_from_isrf_u_k(1.0, t0_k=22.5, beta=1.5) == 22.5

    # Default beta=2.0 -> T_d = 18.0 * U^(1/6); at U = 2^6 = 64 -> T_d = 36.0 K.
    assert dust_temp_from_isrf_u_k(64.0) == pytest.approx(36.0, rel=1e-14)

    # Pure blackbody (beta=0.0) -> T_d = T0 * U^(1/4); at U = 16 -> T_d = 2 * T0.
    assert dust_temp_from_isrf_u_k(16.0, t0_k=20.0, beta=0.0) == pytest.approx(40.0, rel=1e-14)

    # Monotonic increase with U.
    temps = [dust_temp_from_isrf_u_k(u) for u in (0.1, 1.0, 10.0, 100.0, 1.0e4)]
    assert temps == sorted(temps)
    assert len(set(temps)) == len(temps)


@pytest.mark.parametrize("beta", [0.0, 1.0, 1.5, 2.0, 2.5])
@pytest.mark.parametrize("u_val", [1.0e-4, 0.25, 1.0, 3.7, 100.0, 1.0e5])
def test_dust_temp_and_isrf_u_exact_round_trip(beta: float, u_val: float) -> None:
    """Verify dust_temp_from_isrf_u_k and isrf_u_from_dust_temp are exact inverses."""
    t_d = dust_temp_from_isrf_u_k(u_val, t0_k=19.5, beta=beta)
    u_recovered = isrf_u_from_dust_temp(t_d, t0_k=19.5, beta=beta)
    assert u_recovered == pytest.approx(u_val, rel=1e-13)


def test_isrf_u_from_dust_temp_exact_unity_and_overflow() -> None:
    """Verify exact U=1 at T_d == T0 and clean ValueError on float64 overflow."""
    assert isrf_u_from_dust_temp(DEFAULT_T0_K) == 1.0
    assert isrf_u_from_dust_temp(25.0, t0_k=25.0, beta=1.8) == 1.0
    assert isrf_u_from_dust_temp(36.0) == pytest.approx(64.0, rel=1e-14)

    with pytest.raises(ValueError, match="overflowed"):
        isrf_u_from_dust_temp(1.0e60, t0_k=18.0, beta=2.0)


def test_dust_ir_luminosity_per_mass_linear_scaling() -> None:
    """Verify Draine & Li (2007) linear scaling <L_IR / M_dust> = P0 * U."""
    assert dust_ir_luminosity_per_mass_lsun_msun(1.0) == DEFAULT_P0_LSUN_MSUN
    assert dust_ir_luminosity_per_mass_lsun_msun(1) == 125.0
    assert dust_ir_luminosity_per_mass_lsun_msun(10.0) == pytest.approx(1250.0, rel=1e-15)
    assert dust_ir_luminosity_per_mass_lsun_msun(0.5, p0_lsun_msun=140.0) == pytest.approx(70.0, rel=1e-15)

    # Exact linearity check across scales.
    base = dust_ir_luminosity_per_mass_lsun_msun(3.2)
    for factor in (0.1, 2.0, 17.5, 1.0e4):
        assert dust_ir_luminosity_per_mass_lsun_msun(3.2 * factor) == pytest.approx(factor * base, rel=1e-14)

    with pytest.raises(ValueError, match="overflowed"):
        dust_ir_luminosity_per_mass_lsun_msun(1.0e308, p0_lsun_msun=125.0)


def test_scoville16_ism_mass_from_l850_benchmark_and_scaling() -> None:
    """Verify Scoville et al. (2016, Eq. 12) M_ISM = L_nu,850 / alpha_850."""
    # Benchmark: L_nu,850 = 6.7e29 erg s^-1 Hz^-1 -> M_ISM = 1e10 M_sun.
    m_ism = scoville16_ism_mass_from_l850_msun(6.7e29)
    assert m_ism == pytest.approx(1.0e10, rel=1e-15)

    # Linear in luminosity, inverse in alpha_850.
    assert scoville16_ism_mass_from_l850_msun(2.0 * 6.7e29) == pytest.approx(2.0 * m_ism, rel=1e-15)
    assert scoville16_ism_mass_from_l850_msun(
        6.7e29, alpha_850_erg_s_hz_msun=2.0 * DEFAULT_ALPHA_850_ERG_S_HZ_MSUN
    ) == pytest.approx(0.5 * m_ism, rel=1e-15)

    with pytest.raises(ValueError, match="overflowed"):
        scoville16_ism_mass_from_l850_msun(1.0e308, alpha_850_erg_s_hz_msun=1.0e-20)


def test_rayleigh_jeans_correction_gamma_rj_benchmark_and_limits() -> None:
    """Verify Scoville+16 Gamma_RJ benchmark, small-x Taylor series, and large-x limit."""
    # Benchmark: rest-frame 850 um (~352.7 GHz) at z=0, T_d=25 K -> x ~ 0.677, Gamma_RJ ~ 0.6993.
    nu_850_ghz = 352.7
    x_bench = (H_ERG_S * nu_850_ghz * GHZ_HZ) / (K_B_ERG_K * 25.0)
    expected = x_bench / math.expm1(x_bench)
    gamma = rayleigh_jeans_correction_gamma_rj(nu_850_ghz, 0.0, temp_dust_k=25.0)
    assert gamma == pytest.approx(expected, rel=1e-15)
    assert gamma == pytest.approx(0.6993, rel=1e-3)

    # Rest-frame invariance: nu_obs * (1 + z) constant -> identical Gamma_RJ.
    gamma_z2 = rayleigh_jeans_correction_gamma_rj(nu_850_ghz / 3.0, 2.0, temp_dust_k=25.0)
    assert gamma_z2 == pytest.approx(gamma, rel=1e-14)

    # Small-x Taylor regime: x < 1e-5.
    # Choose freq_obs such that x = 1e-7 at z=0, T_d=25 K.
    x_small = 1.0e-7
    freq_small_ghz = (x_small * K_B_ERG_K * 25.0) / (H_ERG_S * GHZ_HZ)
    gamma_small = rayleigh_jeans_correction_gamma_rj(freq_small_ghz, 0.0, temp_dust_k=25.0)
    expected_taylor = 1.0 - 0.5 * x_small + (x_small * x_small) / 12.0
    assert gamma_small == pytest.approx(expected_taylor, rel=1e-15)
    assert 0.999999 < gamma_small < 1.0

    # Continuity across x = RAYLEIGH_JEANS_TAYLOR_THRESHOLD (1e-5).
    freq_below = (0.999999 * RAYLEIGH_JEANS_TAYLOR_THRESHOLD * K_B_ERG_K * 25.0) / (H_ERG_S * GHZ_HZ)
    freq_above = (1.000001 * RAYLEIGH_JEANS_TAYLOR_THRESHOLD * K_B_ERG_K * 25.0) / (H_ERG_S * GHZ_HZ)
    g_below = rayleigh_jeans_correction_gamma_rj(freq_below, 0.0, temp_dust_k=25.0)
    g_above = rayleigh_jeans_correction_gamma_rj(freq_above, 0.0, temp_dust_k=25.0)
    assert g_below == pytest.approx(g_above, rel=1e-10)

    # Large-x Wien regime: x > 700 -> clean 0.0 without OverflowError.
    freq_huge = (750.0 * K_B_ERG_K * 25.0) / (H_ERG_S * GHZ_HZ)
    assert rayleigh_jeans_correction_gamma_rj(freq_huge, 0.0, temp_dust_k=25.0) == 0.0

    # Just below overflow threshold (x = 699) remains finite and positive.
    freq_near_limit = ((RAYLEIGH_JEANS_OVERFLOW_THRESHOLD - 1.0) * K_B_ERG_K * 25.0) / (H_ERG_S * GHZ_HZ)
    g_near = rayleigh_jeans_correction_gamma_rj(freq_near_limit, 0.0, temp_dust_k=25.0)
    assert math.isfinite(g_near) and g_near > 0.0


def test_rayleigh_jeans_correction_monotonicity() -> None:
    """Verify Gamma_RJ decreases with frequency and redshift, increases with T_d."""
    g_low_nu = rayleigh_jeans_correction_gamma_rj(100.0, 1.0, temp_dust_k=25.0)
    g_high_nu = rayleigh_jeans_correction_gamma_rj(300.0, 1.0, temp_dust_k=25.0)
    assert 0.0 < g_high_nu < g_low_nu < 1.0

    g_low_z = rayleigh_jeans_correction_gamma_rj(240.0, 0.5, temp_dust_k=25.0)
    g_high_z = rayleigh_jeans_correction_gamma_rj(240.0, 4.0, temp_dust_k=25.0)
    assert 0.0 < g_high_z < g_low_z < 1.0

    g_cold = rayleigh_jeans_correction_gamma_rj(240.0, 2.0, temp_dust_k=18.0)
    g_warm = rayleigh_jeans_correction_gamma_rj(240.0, 2.0, temp_dust_k=40.0)
    assert 0.0 < g_cold < g_warm < 1.0


def test_schreiber18_main_sequence_tdust_exact_and_offsets() -> None:
    """Verify Schreiber et al. (2018, Eq. 15) exact anchor at z=2 and slope behavior."""
    assert schreiber18_main_sequence_tdust_k(2.0) == SCHREIBER18_T0_Z2_K
    assert schreiber18_main_sequence_tdust_k(2, delta_ms_dex=0) == 32.9

    # z = 0 on MS: 32.9 - 2 * 4.60 = 23.7 K.
    assert schreiber18_main_sequence_tdust_k(0.0) == pytest.approx(23.7, rel=1e-15)

    # z = 4 on MS: 32.9 + 2 * 4.60 = 42.1 K.
    assert schreiber18_main_sequence_tdust_k(4.0) == pytest.approx(
        SCHREIBER18_T0_Z2_K + 2.0 * SCHREIBER18_Z_SLOPE_K, rel=1e-15
    )

    # Starburst (+0.5 dex) and below-MS (-0.5 dex) offsets.
    assert schreiber18_main_sequence_tdust_k(2.0, delta_ms_dex=0.5) == pytest.approx(
        SCHREIBER18_T0_Z2_K + 0.5 * SCHREIBER18_DELTA_MS_SLOPE_K, rel=1e-15
    )
    assert schreiber18_main_sequence_tdust_k(2.0, delta_ms_dex=-0.5) == pytest.approx(
        SCHREIBER18_T0_Z2_K - 0.5 * SCHREIBER18_DELTA_MS_SLOPE_K, rel=1e-15
    )

    # Reject extreme negative delta_ms_dex yielding T_d <= 0.
    with pytest.raises(ValueError, match="non-positive temperature"):
        schreiber18_main_sequence_tdust_k(0.0, delta_ms_dex=-5.0)


def test_isrf_u_from_energy_density_exact_and_scaling() -> None:
    """Verify MMP83 ISRF normalization U = u_rad / u_MMP83."""
    assert isrf_u_from_energy_density(U_MMP83_ERG_CM3) == 1.0
    assert isrf_u_from_energy_density(10.0 * U_MMP83_ERG_CM3) == pytest.approx(10.0, rel=1e-15)
    assert isrf_u_from_energy_density(4.0e-12, u_mmp83_erg_cm3=2.0e-12) == pytest.approx(2.0, rel=1e-15)

    with pytest.raises(ValueError, match="overflowed"):
        isrf_u_from_energy_density(1.0e308, u_mmp83_erg_cm3=1.0e-20)


def test_frozen_summary_dataclasses() -> None:
    """Verify DustRadiativeEquilibriumSummary and Scoville16IsmMassEstimate fields & immutability."""
    eq_summary = dust_radiative_equilibrium_summary(10.0)
    assert isinstance(eq_summary, DustRadiativeEquilibriumSummary)
    assert eq_summary.u_isrf == 10.0
    assert eq_summary.beta == DEFAULT_BETA
    assert eq_summary.u_rad_erg_cm3 == pytest.approx(10.0 * U_MMP83_ERG_CM3, rel=1e-15)
    assert isrf_u_from_energy_density(eq_summary.u_rad_erg_cm3) == pytest.approx(10.0, rel=1e-15)
    assert eq_summary.temp_dust_k == pytest.approx(dust_temp_from_isrf_u_k(10.0), rel=1e-15)
    assert eq_summary.l_ir_per_m_dust_lsun_msun == pytest.approx(dust_ir_luminosity_per_mass_lsun_msun(10.0), rel=1e-15)

    with pytest.raises(dataclasses.FrozenInstanceError):
        eq_summary.u_isrf = 20.0  # type: ignore[misc]

    ism_summary = scoville16_ism_mass_summary(6.7e29, freq_obs_ghz=117.5, redshift=2.0)
    assert isinstance(ism_summary, Scoville16IsmMassEstimate)
    assert ism_summary.m_ism_msun == pytest.approx(1.0e10, rel=1e-15)
    assert ism_summary.l_nu_850_erg_s_hz == 6.7e29
    assert ism_summary.alpha_850_erg_s_hz_msun == DEFAULT_ALPHA_850_ERG_S_HZ_MSUN
    assert ism_summary.temp_dust_k == DEFAULT_SCOVILLE16_TDUST_K
    assert ism_summary.freq_obs_ghz == 117.5
    assert ism_summary.freq_rest_ghz == pytest.approx(352.5, rel=1e-15)
    assert ism_summary.redshift == 2.0
    assert ism_summary.gamma_rj == pytest.approx(
        rayleigh_jeans_correction_gamma_rj(117.5, 2.0, temp_dust_k=DEFAULT_SCOVILLE16_TDUST_K),
        rel=1e-15,
    )

    with pytest.raises(dataclasses.FrozenInstanceError):
        ism_summary.m_ism_msun = 1.0  # type: ignore[misc]


@pytest.mark.parametrize("bad_val", [True, False, math.nan, math.inf, -math.inf, "1.0", None])
def test_validation_rejects_booleans_non_finite_and_non_numeric(bad_val: object) -> None:
    """Verify strict rejection of booleans, NaN, infinities, and non-numeric inputs."""
    with pytest.raises(ValueError):
        dust_temp_from_isrf_u_k(bad_val)  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        isrf_u_from_dust_temp(bad_val)  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        dust_ir_luminosity_per_mass_lsun_msun(bad_val)  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        scoville16_ism_mass_from_l850_msun(bad_val)  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        rayleigh_jeans_correction_gamma_rj(bad_val, 0.0)  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        rayleigh_jeans_correction_gamma_rj(300.0, bad_val)  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        schreiber18_main_sequence_tdust_k(bad_val)  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        schreiber18_main_sequence_tdust_k(2.0, delta_ms_dex=bad_val)  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        isrf_u_from_energy_density(bad_val)  # type: ignore[arg-type]


def test_validation_rejects_out_of_domain_values() -> None:
    """Verify domain checks for non-positive quantities, negative beta, and negative redshift."""
    for bad_pos in (0.0, -1.0, -1.0e-12):
        with pytest.raises(ValueError):
            dust_temp_from_isrf_u_k(bad_pos)
        with pytest.raises(ValueError):
            dust_temp_from_isrf_u_k(1.0, t0_k=bad_pos)
        with pytest.raises(ValueError):
            isrf_u_from_dust_temp(bad_pos)
        with pytest.raises(ValueError):
            isrf_u_from_dust_temp(18.0, t0_k=bad_pos)
        with pytest.raises(ValueError):
            dust_ir_luminosity_per_mass_lsun_msun(bad_pos)
        with pytest.raises(ValueError):
            dust_ir_luminosity_per_mass_lsun_msun(1.0, p0_lsun_msun=bad_pos)
        with pytest.raises(ValueError):
            scoville16_ism_mass_from_l850_msun(bad_pos)
        with pytest.raises(ValueError):
            scoville16_ism_mass_from_l850_msun(1.0e29, alpha_850_erg_s_hz_msun=bad_pos)
        with pytest.raises(ValueError):
            rayleigh_jeans_correction_gamma_rj(bad_pos, 0.0)
        with pytest.raises(ValueError):
            rayleigh_jeans_correction_gamma_rj(300.0, 0.0, temp_dust_k=bad_pos)
        with pytest.raises(ValueError):
            isrf_u_from_energy_density(bad_pos)
        with pytest.raises(ValueError):
            isrf_u_from_energy_density(U_MMP83_ERG_CM3, u_mmp83_erg_cm3=bad_pos)

    with pytest.raises(ValueError):
        dust_temp_from_isrf_u_k(1.0, beta=-0.1)
    with pytest.raises(ValueError):
        isrf_u_from_dust_temp(18.0, beta=-0.1)
    with pytest.raises(ValueError):
        rayleigh_jeans_correction_gamma_rj(300.0, -0.01)
    with pytest.raises(ValueError):
        schreiber18_main_sequence_tdust_k(-0.01)


def test_module_all_exports_exist() -> None:
    """Verify every symbol listed in __all__ is defined on the module."""
    for name in dust_eq.__all__:
        assert hasattr(dust_eq, name), f"Missing exported symbol: {name}"
