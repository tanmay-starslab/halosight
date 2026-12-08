"""Unit tests for pure-Python SMBH & AGN feedback physics utilities."""

from __future__ import annotations

import math

import pytest

from cgs_client.agn_feedback import (
    AU_CM,
    C_CM_S,
    DEFAULT_BONDI_GAMMA,
    DEFAULT_CAVITY_ENTHALPY_FACTOR,
    DEFAULT_RAD_EFFICIENCY,
    G_CGS,
    GM_SUN_CGS,
    JULIAN_YEAR_S,
    KH13_M_BH_NORM_MSUN,
    KH13_SIGMA_PIVOT_KMS,
    KH13_SLOPE,
    KM_CM,
    KPC_CM,
    MP_G,
    MSUN_G,
    MYR_S,
    PC_CM,
    SIGMA_T_CM2,
    bondi_accretion_rate_msun_yr,
    bondi_lambda,
    bondi_radius_pc,
    eddington_accretion_rate_msun_yr,
    eddington_luminosity_erg_s,
    m_bh_from_sigma_kh13_msun,
    salpeter_time_myr,
    schwarzschild_radius_au,
    xray_cavity_power_erg_s,
)


def test_eddington_luminosity_reference_and_linearity() -> None:
    l_1e8 = eddington_luminosity_erg_s(1.0e8)
    expected_1e8 = (4.0 * math.pi * GM_SUN_CGS * 1.0e8 * MP_G * C_CM_S) / SIGMA_T_CM2

    assert l_1e8 == pytest.approx(expected_1e8, rel=1e-14)
    assert l_1e8 == pytest.approx(1.257e46, rel=1e-3)

    # Exact linearity in M_BH.
    assert eddington_luminosity_erg_s(1.0) == pytest.approx(l_1e8 * 1.0e-8, rel=1e-15)
    assert eddington_luminosity_erg_s(3.5e9) == pytest.approx(35.0 * l_1e8, rel=1e-14)


def test_eddington_accretion_rate_reference_and_scaling() -> None:
    m_bh = 1.0e8
    mdot = eddington_accretion_rate_msun_yr(m_bh)

    # Canonical ~2.22 Msun/yr for 10^8 Msun at epsilon = 0.1.
    assert mdot == pytest.approx(2.22, rel=1e-2)

    # Exact L_Edd / (eps * c^2) identity.
    l_edd = eddington_luminosity_erg_s(m_bh)
    expected = (l_edd / (DEFAULT_RAD_EFFICIENCY * C_CM_S * C_CM_S)) * (JULIAN_YEAR_S / MSUN_G)
    assert mdot == pytest.approx(expected, rel=1e-15)

    # Linear in M_BH, inversely proportional to rad_efficiency.
    assert eddington_accretion_rate_msun_yr(4.0 * m_bh) == pytest.approx(4.0 * mdot, rel=1e-15)
    assert eddington_accretion_rate_msun_yr(m_bh, rad_efficiency=0.2) == pytest.approx(0.5 * mdot, rel=1e-15)


def test_salpeter_time_exact_identity_and_monotonicity() -> None:
    t_salp_01 = salpeter_time_myr()
    t_edd_myr = ((SIGMA_T_CM2 * C_CM_S) / (4.0 * math.pi * G_CGS * MP_G)) / MYR_S

    # Exact Salpeter growth time: (eps / (1 - eps)) * t_Edd ~ 50.05 Myr at eps = 0.1.
    assert t_salp_01 == pytest.approx((0.1 / 0.9) * t_edd_myr, rel=1e-15)
    assert t_salp_01 == pytest.approx(50.05, rel=1e-3)

    # Small-epsilon limit omits (1 - eps) and equals ~45.05 Myr.
    assert t_salp_01 * (1.0 - DEFAULT_RAD_EFFICIENCY) == pytest.approx(45.05, rel=1e-3)

    # Exact consistency identity with eddington_accretion_rate_msun_yr:
    # t_Salp [Myr] = M_BH / ((1 - eps) * Mdot_Edd) * 1e-6.
    for eps in (0.05, 0.1, 0.2, 0.42):
        m_bh = 1.0e8
        mdot_edd = eddington_accretion_rate_msun_yr(m_bh, rad_efficiency=eps)
        t_from_mdot = (m_bh / ((1.0 - eps) * mdot_edd)) * 1.0e-6
        assert salpeter_time_myr(rad_efficiency=eps) == pytest.approx(t_from_mdot, rel=1e-14)

    # Strictly increasing with radiative efficiency in (0, 1).
    epsilons = (0.01, 0.05, 0.1, 0.2, 0.4, 0.9)
    times = [salpeter_time_myr(rad_efficiency=e) for e in epsilons]
    for prev, curr in zip(times, times[1:]):
        assert curr > prev


def test_schwarzschild_radius_au_reference_and_linearity() -> None:
    r_s_1msun_au = schwarzschild_radius_au(1.0)
    r_s_1msun_km = (r_s_1msun_au * AU_CM) / KM_CM

    # Canonical R_S(1 Msun) = 2.95325 km.
    assert r_s_1msun_km == pytest.approx(2.95325, rel=1e-4)
    assert r_s_1msun_au == pytest.approx((2.0 * GM_SUN_CGS) / (C_CM_S * C_CM_S * AU_CM), rel=1e-15)

    # Exact linearity in M_BH: 10^8 Msun ~ 1.974 AU.
    r_s_1e8_au = schwarzschild_radius_au(1.0e8)
    assert r_s_1e8_au == pytest.approx(1.0e8 * r_s_1msun_au, rel=1e-15)
    assert r_s_1e8_au == pytest.approx(1.9741, rel=1e-3)


def test_bondi_lambda_exact_limits_continuity_and_monotonicity() -> None:
    # Exact analytical endpoints and relativistic midpoint.
    assert bondi_lambda(1.0) == pytest.approx(0.25 * math.exp(1.5), rel=1e-15)
    assert bondi_lambda(4.0 / 3.0) == pytest.approx(1.0 / math.sqrt(2.0), rel=1e-15)
    assert bondi_lambda(5.0 / 3.0) == 0.25
    assert bondi_lambda() == 0.25

    # Continuity across the small-delta Taylor threshold near gamma = 1.
    lam_below = bondi_lambda(1.0 + 0.999999e-8)
    lam_above = bondi_lambda(1.0 + 1.000001e-8)
    assert lam_below == pytest.approx(lam_above, rel=1e-12)
    assert lam_below == pytest.approx(bondi_lambda(1.0), rel=1e-7)

    # Continuity approaching gamma -> 5/3 from below.
    lam_near_53 = bondi_lambda((5.0 / 3.0) - 1.0e-12)
    assert lam_near_53 == pytest.approx(0.25, rel=1e-9)

    # Strictly decreasing from gamma = 1 to gamma = 5/3.
    gammas = (1.0, 1.1, 1.2, 4.0 / 3.0, 1.4, 1.5, 1.6, 5.0 / 3.0)
    vals = [bondi_lambda(g) for g in gammas]
    for prev, curr in zip(vals, vals[1:]):
        assert curr < prev


def test_bondi_radius_pc_scaling_and_schwarzschild_identity() -> None:
    m_bh = 1.0e8
    cs_kms = 500.0
    r_b = bondi_radius_pc(m_bh, cs_kms)

    expected = (2.0 * GM_SUN_CGS * m_bh) / ((cs_kms * KM_CM) ** 2 * PC_CM)
    assert r_b == pytest.approx(expected, rel=1e-15)

    # Scaling: R_B ~ M_BH * c_s^-2.
    assert bondi_radius_pc(3.0 * m_bh, cs_kms) == pytest.approx(3.0 * r_b, rel=1e-15)
    assert bondi_radius_pc(m_bh, 2.0 * cs_kms) == pytest.approx(0.25 * r_b, rel=1e-15)

    # Exact identity when c_s = c: R_B(M, c) == R_S(M).
    c_kms = C_CM_S / KM_CM
    r_b_at_c_au = bondi_radius_pc(m_bh, c_kms) * (PC_CM / AU_CM)
    assert r_b_at_c_au == pytest.approx(schwarzschild_radius_au(m_bh), rel=1e-14)


def test_bondi_accretion_rate_scaling_and_geometric_identity() -> None:
    m_bh = 1.0e8
    rho = 1.0e-25  # g cm^-3
    cs_kms = 500.0

    mdot = bondi_accretion_rate_msun_yr(m_bh, rho, cs_kms)
    assert mdot > 0.0

    # Exact Bondi scaling: Mdot_B ~ M_BH^2 * rho * c_s^-3.
    assert bondi_accretion_rate_msun_yr(2.0 * m_bh, rho, cs_kms) == pytest.approx(4.0 * mdot, rel=1e-15)
    assert bondi_accretion_rate_msun_yr(m_bh, 3.0 * rho, cs_kms) == pytest.approx(3.0 * mdot, rel=1e-15)
    assert bondi_accretion_rate_msun_yr(m_bh, rho, 2.0 * cs_kms) == pytest.approx(mdot / 8.0, rel=1e-15)

    # Exact geometric identity: Mdot_B = pi * lambda(gamma) * R_B^2 * rho * c_s.
    r_b_cm = bondi_radius_pc(m_bh, cs_kms) * PC_CM
    for gamma in (1.0, 4.0 / 3.0, DEFAULT_BONDI_GAMMA):
        mdot_g = bondi_accretion_rate_msun_yr(m_bh, rho, cs_kms, gamma=gamma)
        expected_g_s = math.pi * bondi_lambda(gamma) * (r_b_cm ** 2) * rho * (cs_kms * KM_CM)
        expected_msun_yr = expected_g_s * (JULIAN_YEAR_S / MSUN_G)
        assert mdot_g == pytest.approx(expected_msun_yr, rel=1e-14)

    # Ratio between isothermal (gamma=1) and monatomic adiabatic (gamma=5/3) is e^(3/2).
    mdot_iso = bondi_accretion_rate_msun_yr(m_bh, rho, cs_kms, gamma=1.0)
    assert mdot_iso / mdot == pytest.approx(math.exp(1.5), rel=1e-15)

    # Zero density returns exact +0.0.
    zero_val = bondi_accretion_rate_msun_yr(m_bh, 0.0, cs_kms)
    assert zero_val == 0.0
    assert math.copysign(1.0, zero_val) == 1.0


def test_xray_cavity_power_reference_and_scaling() -> None:
    pressure = 1.0e-10  # erg cm^-3
    volume_kpc3 = (4.0 / 3.0) * math.pi * (10.0 ** 3)  # R = 10 kpc spherical cavity
    age_myr = 30.0

    p_cav = xray_cavity_power_erg_s(pressure, volume_kpc3, age_myr)
    expected = (
        DEFAULT_CAVITY_ENTHALPY_FACTOR
        * pressure
        * (volume_kpc3 * (KPC_CM ** 3))
        / (age_myr * MYR_S)
    )
    assert p_cav == pytest.approx(expected, rel=1e-15)
    assert 5.0e43 < p_cav < 5.5e43

    # Exact 4pV/t scaling in p, V, t, and enthalpy_factor.
    assert xray_cavity_power_erg_s(2.0 * pressure, volume_kpc3, age_myr) == pytest.approx(2.0 * p_cav, rel=1e-15)
    assert xray_cavity_power_erg_s(pressure, 3.0 * volume_kpc3, age_myr) == pytest.approx(3.0 * p_cav, rel=1e-15)
    assert xray_cavity_power_erg_s(pressure, volume_kpc3, 0.5 * age_myr) == pytest.approx(2.0 * p_cav, rel=1e-15)
    assert xray_cavity_power_erg_s(
        pressure, volume_kpc3, age_myr, enthalpy_factor=2.5
    ) == pytest.approx(0.625 * p_cav, rel=1e-15)

    # Zero pressure or volume returns exact +0.0.
    for args in ((0.0, volume_kpc3, age_myr), (pressure, 0.0, age_myr)):
        val = xray_cavity_power_erg_s(*args)
        assert val == 0.0
        assert math.copysign(1.0, val) == 1.0


def test_m_bh_from_sigma_kh13_reference_and_power_law() -> None:
    # Exact pivot value: sigma = 200 km/s -> 3.09e8 Msun (Kormendy & Ho 2013, Eq. 7).
    assert m_bh_from_sigma_kh13_msun(KH13_SIGMA_PIVOT_KMS) == pytest.approx(KH13_M_BH_NORM_MSUN, rel=1e-15)

    # Exact power-law scaling (sigma / 200)^4.38.
    m_100 = m_bh_from_sigma_kh13_msun(100.0)
    m_300 = m_bh_from_sigma_kh13_msun(300.0)
    assert m_100 == pytest.approx(KH13_M_BH_NORM_MSUN * (0.5 ** KH13_SLOPE), rel=1e-15)
    assert m_300 == pytest.approx(KH13_M_BH_NORM_MSUN * (1.5 ** KH13_SLOPE), rel=1e-15)
    assert m_300 / m_100 == pytest.approx(3.0 ** KH13_SLOPE, rel=1e-15)


def test_integer_inputs_accepted() -> None:
    assert eddington_luminosity_erg_s(1000) > 0.0
    assert eddington_accretion_rate_msun_yr(1000) > 0.0
    assert schwarzschild_radius_au(1000) > 0.0
    assert bondi_lambda(1) == pytest.approx(0.25 * math.exp(1.5), rel=1e-15)
    assert bondi_radius_pc(1000, 100) > 0.0
    assert bondi_accretion_rate_msun_yr(1000, 1, 100, gamma=1) > 0.0
    assert xray_cavity_power_erg_s(1, 1, 1, enthalpy_factor=4) > 0.0
    assert m_bh_from_sigma_kh13_msun(200) == pytest.approx(KH13_M_BH_NORM_MSUN, rel=1e-15)


def test_non_finite_domain_and_boolean_input_guards() -> None:
    non_finite = (float("nan"), float("inf"), float("-inf"))

    # Positive-mass functions
    for bad in (0.0, -1.0, *non_finite):
        with pytest.raises(ValueError, match="m_bh_msun"):
            eddington_luminosity_erg_s(bad)
        with pytest.raises(ValueError, match="m_bh_msun"):
            eddington_accretion_rate_msun_yr(bad)
        with pytest.raises(ValueError, match="m_bh_msun"):
            schwarzschild_radius_au(bad)
        with pytest.raises(ValueError, match="m_bh_msun"):
            bondi_radius_pc(bad, 500.0)
        with pytest.raises(ValueError, match="m_bh_msun"):
            bondi_accretion_rate_msun_yr(bad, 1.0e-25, 500.0)

    # Radiative efficiency strictly in (0, 1)
    for bad_eps in (0.0, -0.1, 1.0, 1.2, *non_finite):
        with pytest.raises(ValueError, match="rad_efficiency"):
            eddington_accretion_rate_msun_yr(1.0e8, rad_efficiency=bad_eps)
        with pytest.raises(ValueError, match="rad_efficiency"):
            salpeter_time_myr(rad_efficiency=bad_eps)

    # Bondi sound speed (> 0), density (>= 0), and gamma in [1, 5/3]
    for bad_cs in (0.0, -10.0, *non_finite):
        with pytest.raises(ValueError, match="sound_speed_kms"):
            bondi_radius_pc(1.0e8, bad_cs)
        with pytest.raises(ValueError, match="sound_speed_kms"):
            bondi_accretion_rate_msun_yr(1.0e8, 1.0e-25, bad_cs)
    for bad_rho in (-1.0e-26, *non_finite):
        with pytest.raises(ValueError, match="rho_g_cm3"):
            bondi_accretion_rate_msun_yr(1.0e8, bad_rho, 500.0)
    for bad_gamma in (0.99, 0.0, -1.0, 1.67, 2.0, *non_finite):
        with pytest.raises(ValueError, match="gamma"):
            bondi_lambda(bad_gamma)
        with pytest.raises(ValueError, match="gamma"):
            bondi_accretion_rate_msun_yr(1.0e8, 1.0e-25, 500.0, gamma=bad_gamma)

    # X-ray cavity power guards
    for bad_nonneg in (-1.0, *non_finite):
        with pytest.raises(ValueError, match="pressure_erg_cm3"):
            xray_cavity_power_erg_s(bad_nonneg, 100.0, 10.0)
        with pytest.raises(ValueError, match="volume_kpc3"):
            xray_cavity_power_erg_s(1.0e-10, bad_nonneg, 10.0)
    for bad_pos in (0.0, -1.0, *non_finite):
        with pytest.raises(ValueError, match="age_myr"):
            xray_cavity_power_erg_s(1.0e-10, 100.0, bad_pos)
        with pytest.raises(ValueError, match="enthalpy_factor"):
            xray_cavity_power_erg_s(1.0e-10, 100.0, 10.0, enthalpy_factor=bad_pos)

    # Kormendy & Ho (2013) sigma_kms (> 0)
    for bad_sigma in (0.0, -200.0, *non_finite):
        with pytest.raises(ValueError, match="sigma_kms"):
            m_bh_from_sigma_kh13_msun(bad_sigma)

    # Boolean and non-real type rejection across all public functions.
    for bad_type in (True, False, "1.0", None, 1 + 2j):
        with pytest.raises(ValueError, match="m_bh_msun"):
            eddington_luminosity_erg_s(bad_type)  # type: ignore[arg-type]
        with pytest.raises(ValueError, match="rad_efficiency"):
            eddington_accretion_rate_msun_yr(1.0e8, rad_efficiency=bad_type)  # type: ignore[arg-type]
        with pytest.raises(ValueError, match="rad_efficiency"):
            salpeter_time_myr(rad_efficiency=bad_type)  # type: ignore[arg-type]
        with pytest.raises(ValueError, match="m_bh_msun"):
            schwarzschild_radius_au(bad_type)  # type: ignore[arg-type]
        with pytest.raises(ValueError, match="gamma"):
            bondi_lambda(bad_type)  # type: ignore[arg-type]
        with pytest.raises(ValueError, match="sound_speed_kms"):
            bondi_radius_pc(1.0e8, bad_type)  # type: ignore[arg-type]
        with pytest.raises(ValueError, match="rho_g_cm3"):
            bondi_accretion_rate_msun_yr(1.0e8, bad_type, 500.0)  # type: ignore[arg-type]
        with pytest.raises(ValueError, match="age_myr"):
            xray_cavity_power_erg_s(1.0e-10, 100.0, bad_type)  # type: ignore[arg-type]
        with pytest.raises(ValueError, match="sigma_kms"):
            m_bh_from_sigma_kh13_msun(bad_type)  # type: ignore[arg-type]
