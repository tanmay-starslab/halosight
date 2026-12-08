"""Unit tests for pure-Python CGM/ICM dust sputtering and submm dust mass utilities."""

from __future__ import annotations

import math

import pytest

from cgs_client.dust_sputtering import (
    C_CM_S,
    DEFAULT_BETA_DUST,
    DEFAULT_DTG_SOLAR,
    DEFAULT_KAPPA_REF_CM2_G,
    DEFAULT_REF_FREQ_GHZ,
    GHZ_TO_HZ,
    H_PLANCK_ERG_S,
    KB_ERG_K,
    MJY_TO_CGS,
    MPC_CM,
    MSUN_G,
    SPUTTERING_REF_NH_CM3,
    SPUTTERING_REF_RADIUS_UM,
    SPUTTERING_T0_K,
    SPUTTERING_TAU0_GYR,
    SPUTTERING_TEMP_INDEX,
    dust_mass_from_submm_flux_msun,
    dust_opacity_kappa_cm2_g,
    dust_to_gas_ratio_from_metallicity,
    thermal_sputtering_time_gyr,
)


class _FakeNumpyBool(int):
    """Minimal stand-in mimicking numpy.bool_ without requiring NumPy."""


_FakeNumpyBool.__name__ = "bool_"


def test_thermal_sputtering_reference_and_scalings() -> None:
    # At T = T_0 = 2e6 K, a = 0.1 um, n_H = 1e-3 cm^-3: tau = 0.17 * (1 + 1) = 0.34 Gyr.
    tau_ref = thermal_sputtering_time_gyr(
        SPUTTERING_REF_RADIUS_UM,
        SPUTTERING_REF_NH_CM3,
        SPUTTERING_T0_K,
    )
    assert tau_ref == pytest.approx(2.0 * SPUTTERING_TAU0_GYR, rel=1e-15)

    # Linear scaling with grain radius: tau proportional to a.
    tau_big_grain = thermal_sputtering_time_gyr(0.5, SPUTTERING_REF_NH_CM3, SPUTTERING_T0_K)
    assert tau_big_grain == pytest.approx(5.0 * tau_ref, rel=1e-15)

    # Inverse scaling with ambient hydrogen density: tau proportional to 1 / n_H.
    tau_dense = thermal_sputtering_time_gyr(SPUTTERING_REF_RADIUS_UM, 1.0e-2, SPUTTERING_T0_K)
    assert tau_dense == pytest.approx(0.1 * tau_ref, rel=1e-15)


def test_thermal_sputtering_icm_plateau_and_cool_cgm_protection() -> None:
    # Hot ICM (T = 1e7 K and 1e8 K): approaches the 0.17 Gyr plateau (rapid destruction).
    tau_1e7 = thermal_sputtering_time_gyr(0.1, 1.0e-3, 1.0e7)
    tau_1e8 = thermal_sputtering_time_gyr(0.1, 1.0e-3, 1.0e8)
    expected_1e7 = SPUTTERING_TAU0_GYR * (1.0 + math.pow(0.2, SPUTTERING_TEMP_INDEX))
    assert tau_1e7 == pytest.approx(expected_1e7, rel=1e-15)
    assert 0.17 < tau_1e7 < 0.18
    assert tau_1e8 == pytest.approx(SPUTTERING_TAU0_GYR, rel=1e-4)

    # Cool CGM (T = 1e4 K): steep T^-2.5 protection gives survival >> Hubble time (~9.6e4 Gyr).
    tau_1e4 = thermal_sputtering_time_gyr(0.1, 1.0e-3, 1.0e4)
    expected_1e4 = SPUTTERING_TAU0_GYR * (1.0 + math.pow(200.0, SPUTTERING_TEMP_INDEX))
    assert tau_1e4 == pytest.approx(expected_1e4, rel=1e-15)
    assert tau_1e4 > 9.0e4

    # Steep T^-2.5 scaling between T = 1e4 K and T = 1e5 K (factor of 10^2.5 ~ 316.23).
    tau_1e5 = thermal_sputtering_time_gyr(0.1, 1.0e-3, 1.0e5)
    assert tau_1e4 / tau_1e5 == pytest.approx(math.pow(10.0, 2.5), rel=1e-3)

    # Strictly monotonically decreasing with gas temperature.
    temps = (1.0e4, 1.0e5, 5.0e5, 2.0e6, 1.0e7, 1.0e8)
    taus = [thermal_sputtering_time_gyr(0.1, 1.0e-3, t) for t in temps]
    for cooler, hotter in zip(taus, taus[1:]):
        assert hotter < cooler


def test_dust_opacity_kappa_power_law_and_defaults() -> None:
    # Exact anchor at 850 um (~352.7 GHz).
    assert dust_opacity_kappa_cm2_g(DEFAULT_REF_FREQ_GHZ) == pytest.approx(
        DEFAULT_KAPPA_REF_CM2_G,
        rel=1e-15,
    )

    # Power-law scaling: kappa(nu) proportional to nu^beta.
    k1 = dust_opacity_kappa_cm2_g(200.0)
    k2 = dust_opacity_kappa_cm2_g(400.0)
    assert k2 / k1 == pytest.approx(math.pow(2.0, DEFAULT_BETA_DUST), rel=1e-15)

    # Greybody/blackbody limit beta = 0 is frequency-independent.
    assert dust_opacity_kappa_cm2_g(100.0, beta_dust=0.0) == pytest.approx(
        DEFAULT_KAPPA_REF_CM2_G,
        rel=1e-15,
    )
    assert dust_opacity_kappa_cm2_g(1000.0, beta_dust=0.0) == pytest.approx(
        DEFAULT_KAPPA_REF_CM2_G,
        rel=1e-15,
    )

    # Custom reference opacity, frequency, and spectral index.
    k_custom = dust_opacity_kappa_cm2_g(
        500.0,
        kappa_ref=1.5,
        ref_freq_ghz=250.0,
        beta_dust=2.0,
    )
    assert k_custom == pytest.approx(1.5 * 4.0, rel=1e-15)


def test_dust_mass_from_submm_flux_benchmark_and_scalings() -> None:
    # Local 10 mJy 850 um source at D_L = 100 Mpc, T_d = 25 K, z = 0.
    flux_mjy = 10.0
    freq_ghz = DEFAULT_REF_FREQ_GHZ
    temp_k = 25.0
    d_l_mpc = 100.0

    m_dust = dust_mass_from_submm_flux_msun(flux_mjy, freq_ghz, temp_k, d_l_mpc)

    # Independent direct CGS evaluation of Hildebrand (1983).
    nu_hz = freq_ghz * GHZ_TO_HZ
    x = (H_PLANCK_ERG_S * nu_hz) / (KB_ERG_K * temp_k)
    b_nu = (2.0 * H_PLANCK_ERG_S * nu_hz**3 / (C_CM_S**2)) / math.expm1(x)
    expected_msun = (
        (flux_mjy * MJY_TO_CGS) * (d_l_mpc * MPC_CM) ** 2
    ) / (DEFAULT_KAPPA_REF_CM2_G * b_nu * MSUN_G)
    assert m_dust == pytest.approx(expected_msun, rel=1e-13)
    assert 9.0e6 < m_dust < 1.0e7

    # Exact linear scaling with flux density: M_d proportional to S_nu.
    m_3x_flux = dust_mass_from_submm_flux_msun(3.0 * flux_mjy, freq_ghz, temp_k, d_l_mpc)
    assert m_3x_flux == pytest.approx(3.0 * m_dust, rel=1e-13)

    # Exact quadratic scaling with luminosity distance: M_d proportional to D_L^2.
    m_2x_dist = dust_mass_from_submm_flux_msun(flux_mjy, freq_ghz, temp_k, 2.0 * d_l_mpc)
    assert m_2x_dist == pytest.approx(4.0 * m_dust, rel=1e-13)

    # Zero flux or zero luminosity distance yields exact 0.0.
    assert dust_mass_from_submm_flux_msun(0.0, freq_ghz, temp_k, d_l_mpc) == 0.0
    assert dust_mass_from_submm_flux_msun(flux_mjy, freq_ghz, temp_k, 0.0) == 0.0

    # Hotter dust emits more per unit mass, so inferred M_dust decreases with T_d.
    m_hot = dust_mass_from_submm_flux_msun(flux_mjy, freq_ghz, 50.0, d_l_mpc)
    m_cold = dust_mass_from_submm_flux_msun(flux_mjy, freq_ghz, 15.0, d_l_mpc)
    assert m_hot < m_dust < m_cold


def test_dust_mass_redshift_and_rayleigh_jeans_limit() -> None:
    # Verify cosmological (1 + z) bandwidth and rest-frame frequency shift.
    z = 2.0
    freq_obs = 150.0
    temp_k = 35.0
    d_l_mpc = 15_000.0
    flux_mjy = 2.5

    m_z = dust_mass_from_submm_flux_msun(
        flux_mjy,
        freq_obs,
        temp_k,
        d_l_mpc,
        redshift=z,
    )
    # Same rest-frame frequency at z=0 with identical D_L differs by exactly 1/(1+z).
    m_rest_equiv = dust_mass_from_submm_flux_msun(
        flux_mjy,
        freq_obs * (1.0 + z),
        temp_k,
        d_l_mpc,
        redshift=0.0,
    )
    assert m_z == pytest.approx(m_rest_equiv / (1.0 + z), rel=1e-13)

    # Rayleigh-Jeans regime (h*nu << k_B*T_d): B_nu ~ 2*nu^2*k_B*T_d/c^2 => M_d ~ 1/T_d.
    m_rj_100 = dust_mass_from_submm_flux_msun(1.0, 1.0, 100.0, 10.0)
    m_rj_200 = dust_mass_from_submm_flux_msun(1.0, 1.0, 200.0, 10.0)
    assert m_rj_100 / m_rj_200 == pytest.approx(2.0, rel=1e-3)

    # Extreme Rayleigh-Jeans where x = h*nu / (k_B*T_d) underflows to 0.0 in float64.
    m_extreme_rj = dust_mass_from_submm_flux_msun(1.0, 1.0, 1.0e308, 10.0)
    assert math.isfinite(m_extreme_rj) and m_extreme_rj >= 0.0


def test_dust_mass_planck_wien_overflow_safety() -> None:
    # Check smooth continuity across the x = 700 switchover boundary.
    temp_k = 10.0
    freq_x699_ghz = (699.0 * KB_ERG_K * temp_k) / (H_PLANCK_ERG_S * GHZ_TO_HZ)
    freq_x701_ghz = (701.0 * KB_ERG_K * temp_k) / (H_PLANCK_ERG_S * GHZ_TO_HZ)

    # Use tiny flux (1e-300 mJy, where flux * MJY_TO_CGS would underflow float64
    # if multiplied directly) so both sides remain positive and continuous.
    flux_tiny = 1.0e-300
    m_699 = dust_mass_from_submm_flux_msun(flux_tiny, freq_x699_ghz, temp_k, 1.0)
    m_701 = dust_mass_from_submm_flux_msun(flux_tiny, freq_x701_ghz, temp_k, 1.0)
    assert math.isfinite(m_699) and m_699 > 0.0
    assert math.isfinite(m_701) and m_701 > 0.0

    # Expected ratio between x=701 and x=699:
    # (kappa_699/kappa_701) * (nu_699/nu_701)^3 * exp(2)
    ratio_expected = math.pow(699.0 / 701.0, 3.0 + DEFAULT_BETA_DUST) * math.exp(2.0)
    assert (m_701 / m_699) == pytest.approx(ratio_expected, rel=1e-12)

    # Deep Wien tail (x = 800 > 709.78): naive expm1(800) would overflow, but
    # log-space evaluation succeeds cleanly when the resulting mass is representable.
    freq_x800_ghz = (800.0 * KB_ERG_K * temp_k) / (H_PLANCK_ERG_S * GHZ_TO_HZ)
    m_800 = dust_mass_from_submm_flux_msun(1.0e-300, freq_x800_ghz, temp_k, 1.0e-30)
    assert math.isfinite(m_800) and m_800 > 0.0

    # Extreme Wien tail where the final mass itself exceeds float64 max raises ValueError.
    with pytest.raises(ValueError, match="overflowed"):
        dust_mass_from_submm_flux_msun(10.0, freq_x800_ghz, temp_k, 100.0)


def test_dust_to_gas_ratio_from_metallicity() -> None:
    assert dust_to_gas_ratio_from_metallicity(0.0) == 0.0
    assert dust_to_gas_ratio_from_metallicity(1.0) == pytest.approx(DEFAULT_DTG_SOLAR, rel=1e-15)
    assert dust_to_gas_ratio_from_metallicity(0.25) == pytest.approx(
        0.25 * DEFAULT_DTG_SOLAR,
        rel=1e-15,
    )
    assert dust_to_gas_ratio_from_metallicity(2.0, dtg_solar=0.01) == pytest.approx(0.02, rel=1e-15)


def test_strict_boolean_nonfinite_and_domain_guards() -> None:
    bad_types: tuple[object, ...] = (
        True,
        False,
        _FakeNumpyBool(1),
        "1.0",
        None,
        [1.0],
        1.0 + 0.0j,
    )
    non_finite = (math.nan, math.inf, -math.inf)

    for bad in (*bad_types, *non_finite):
        with pytest.raises(ValueError):
            thermal_sputtering_time_gyr(bad, 1.0e-3, 1.0e6)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            thermal_sputtering_time_gyr(0.1, bad, 1.0e6)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            thermal_sputtering_time_gyr(0.1, 1.0e-3, bad)  # type: ignore[arg-type]

        with pytest.raises(ValueError):
            dust_opacity_kappa_cm2_g(bad)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            dust_opacity_kappa_cm2_g(352.7, kappa_ref=bad)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            dust_opacity_kappa_cm2_g(352.7, ref_freq_ghz=bad)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            dust_opacity_kappa_cm2_g(352.7, beta_dust=bad)  # type: ignore[arg-type]

        with pytest.raises(ValueError):
            dust_mass_from_submm_flux_msun(bad, 352.7, 25.0, 100.0)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            dust_mass_from_submm_flux_msun(10.0, bad, 25.0, 100.0)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            dust_mass_from_submm_flux_msun(10.0, 352.7, bad, 100.0)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            dust_mass_from_submm_flux_msun(10.0, 352.7, 25.0, bad)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            dust_mass_from_submm_flux_msun(10.0, 352.7, 25.0, 100.0, redshift=bad)  # type: ignore[arg-type]

        with pytest.raises(ValueError):
            dust_to_gas_ratio_from_metallicity(bad)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            dust_to_gas_ratio_from_metallicity(1.0, dtg_solar=bad)  # type: ignore[arg-type]

    # Sign / domain violations: strictly positive parameters reject 0 and negatives.
    for non_pos in (0.0, -1.0):
        with pytest.raises(ValueError):
            thermal_sputtering_time_gyr(non_pos, 1.0e-3, 1.0e6)
        with pytest.raises(ValueError):
            thermal_sputtering_time_gyr(0.1, non_pos, 1.0e6)
        with pytest.raises(ValueError):
            thermal_sputtering_time_gyr(0.1, 1.0e-3, non_pos)

        with pytest.raises(ValueError):
            dust_opacity_kappa_cm2_g(non_pos)
        with pytest.raises(ValueError):
            dust_opacity_kappa_cm2_g(352.7, kappa_ref=non_pos)
        with pytest.raises(ValueError):
            dust_opacity_kappa_cm2_g(352.7, ref_freq_ghz=non_pos)

        with pytest.raises(ValueError):
            dust_mass_from_submm_flux_msun(10.0, non_pos, 25.0, 100.0)
        with pytest.raises(ValueError):
            dust_mass_from_submm_flux_msun(10.0, 352.7, non_pos, 100.0)

        with pytest.raises(ValueError):
            dust_to_gas_ratio_from_metallicity(1.0, dtg_solar=non_pos)

    # Non-negative parameters reject negatives.
    with pytest.raises(ValueError):
        dust_opacity_kappa_cm2_g(352.7, beta_dust=-0.1)
    with pytest.raises(ValueError):
        dust_mass_from_submm_flux_msun(-1.0, 352.7, 25.0, 100.0)
    with pytest.raises(ValueError):
        dust_mass_from_submm_flux_msun(10.0, 352.7, 25.0, -1.0)
    with pytest.raises(ValueError):
        dust_mass_from_submm_flux_msun(10.0, 352.7, 25.0, 100.0, redshift=-0.01)
    with pytest.raises(ValueError):
        dust_to_gas_ratio_from_metallicity(-0.1)

    # Extreme overflow guards raise ValueError cleanly.
    with pytest.raises(ValueError, match="overflowed"):
        thermal_sputtering_time_gyr(0.1, 1.0e-3, 1.0e-200)
    with pytest.raises(ValueError, match="overflowed"):
        dust_opacity_kappa_cm2_g(1.0e5, ref_freq_ghz=1.0, beta_dust=100.0)
    with pytest.raises(ValueError, match="overflowed"):
        dust_to_gas_ratio_from_metallicity(1.0e308, dtg_solar=100.0)
