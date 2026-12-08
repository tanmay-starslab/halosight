"""Unit tests for pure-Python UV luminosity function, cosmic SFRD, IRX-beta, and ionizing emissivity utilities."""

from __future__ import annotations

from dataclasses import FrozenInstanceError
import math
from typing import Any

import pytest

from cgs_client.uv_luminosity import (
    AB_ZERO_POINT_JY,
    BOUWENS15_Z4,
    BOUWENS15_Z6,
    BOUWENS15_Z8,
    IMF_CONVERSION_FACTORS,
    IRXBetaRelation,
    JY_TO_ERG_S_CM2_HZ,
    KAPPA_FUV_SALPETER,
    L_NU_M_AB_0_ERG_S_HZ,
    MADAU14_A,
    MADAU14_B,
    MADAU14_C,
    MADAU14_D,
    MEURER99_INTERCEPT,
    MEURER99_IRX_BETA,
    MEURER99_SLOPE,
    PARSEC_CM,
    SMC_INTERCEPT,
    SMC_IRX_BETA,
    SMC_SLOPE,
    SchechterUVLF,
    ionizing_emissivity,
    l_nu_to_m_ab,
    m_ab_to_l_nu,
    madau_dickinson_sfrd,
    meurer_irx_beta,
    sfrd_peak_redshift,
    smc_irx_beta,
    uv_to_sfr,
)


class _FakeBool_:
    """Minimal stand-in mimicking numpy.bool_ when numpy is not installed."""


_FakeBool_.__name__ = "bool_"


def test_ab_magnitude_zero_point_and_round_trip() -> None:
    expected_l0 = 4.0 * math.pi * ((10.0 * PARSEC_CM) ** 2) * (AB_ZERO_POINT_JY * JY_TO_ERG_S_CM2_HZ)
    assert L_NU_M_AB_0_ERG_S_HZ == pytest.approx(expected_l0, rel=1e-15)
    assert m_ab_to_l_nu(0.0) == pytest.approx(expected_l0, rel=1e-15)
    assert l_nu_to_m_ab(expected_l0) == pytest.approx(0.0, abs=1e-15)

    # 5 magnitudes corresponds to an exact factor of 100 in luminosity.
    assert m_ab_to_l_nu(-5.0) == pytest.approx(100.0 * expected_l0, rel=1e-15)
    assert m_ab_to_l_nu(5.0) == pytest.approx(0.01 * expected_l0, rel=1e-15)

    # Exact round-trip across astrophysical absolute magnitudes.
    for m in (-35.0, -25.0, -21.0, -17.5, -10.0, 0.0, 12.3, 35.0):
        l_nu = m_ab_to_l_nu(m)
        assert l_nu > 0.0
        assert l_nu_to_m_ab(l_nu) == pytest.approx(m, abs=1e-13)

    # Typical L* UV galaxy at M_UV = -21 has L_nu ~ 1.09e29 erg s^-1 Hz^-1.
    l_star = m_ab_to_l_nu(-21.0)
    assert 1.0e29 < l_star < 1.2e29


def test_ab_magnitude_extremes_and_validation() -> None:
    # Extreme faint magnitude underflows cleanly to 0.0.
    assert m_ab_to_l_nu(1000.0) == 0.0

    # Extreme bright magnitude raises OverflowError instead of returning inf.
    with pytest.raises(OverflowError):
        m_ab_to_l_nu(-800.0)

    bad_reals: tuple[Any, ...] = (math.nan, math.inf, -math.inf, True, False, _FakeBool_(), "bad", None)
    for bad in bad_reals:
        with pytest.raises(ValueError):
            m_ab_to_l_nu(bad)
        with pytest.raises(ValueError):
            l_nu_to_m_ab(bad)

    for non_pos in (0.0, -1.0, -1e28):
        with pytest.raises(ValueError):
            l_nu_to_m_ab(non_pos)


def test_schechter_uvlf_pointwise_and_overflow_safety() -> None:
    lf = SchechterUVLF(phi_star=1.0e-3, m_star=-21.0, alpha=-1.7)

    # Frozen dataclass immutability.
    with pytest.raises(FrozenInstanceError):
        lf.alpha = -1.5  # type: ignore[misc]

    # Exact value at M = M*: phi(M*) = 0.4 * ln(10) * phi* * exp(-1).
    expected_knee = 0.4 * math.log(10.0) * lf.phi_star * math.exp(-1.0)
    assert lf.phi(lf.m_star) == pytest.approx(expected_knee, rel=1e-15)
    assert lf.l_nu_star == pytest.approx(m_ab_to_l_nu(-21.0), rel=1e-15)

    # Faint-end power-law slope: for M >> M*, phi(M2) / phi(M1) -> 10^(0.4*(alpha+1)*(M1 - M2)).
    m1, m2 = -12.0, -10.0
    ratio = lf.phi(m2) / lf.phi(m1)
    expected_ratio = math.pow(10.0, 0.4 * (lf.alpha + 1.0) * (m1 - m2))
    assert ratio == pytest.approx(expected_ratio, rel=1e-3)

    # Bright-end exponential cutoff: extreme bright magnitudes underflow cleanly to 0.0.
    for m_extreme in (-30.0, -50.0, -1000.0, -1.0e6):
        assert lf.phi(m_extreme) == 0.0

    # Extreme faint magnitude with alpha < -1 overflows cleanly with OverflowError.
    with pytest.raises(OverflowError):
        lf.phi(2000.0)


def test_schechter_uvlf_quadrature_exact_gamma_identities() -> None:
    # Case 1: alpha = 0 -> n(< M_lim) = phi* * exp(-x_lim) and
    # rho_UV(< M_lim) = L_nu* * phi* * (1 + x_lim) * exp(-x_lim) exactly.
    lf0 = SchechterUVLF(phi_star=2.5e-3, m_star=-20.5, alpha=0.0)
    for m_lim in (-22.0, -20.5, -18.0, -14.0):
        x_lim = math.pow(10.0, 0.4 * (lf0.m_star - m_lim))
        expected_n = lf0.phi_star * math.exp(-x_lim)
        expected_rho = lf0.l_nu_star * lf0.phi_star * (1.0 + x_lim) * math.exp(-x_lim)
        assert lf0.cumulative_number_density(m_lim) == pytest.approx(expected_n, rel=1e-12)
        assert lf0.luminosity_density(m_lim) == pytest.approx(expected_rho, rel=1e-12)

    # Case 2: alpha = -1 -> rho_UV(< M_lim) = L_nu* * phi* * exp(-x_lim) exactly.
    lf_m1 = SchechterUVLF(phi_star=1.2e-3, m_star=-21.0, alpha=-1.0)
    for m_lim in (-22.5, -21.0, -17.0, -12.0):
        x_lim = math.pow(10.0, 0.4 * (lf_m1.m_star - m_lim))
        expected_rho = lf_m1.l_nu_star * lf_m1.phi_star * math.exp(-x_lim)
        assert lf_m1.luminosity_density(m_lim) == pytest.approx(expected_rho, rel=1e-12)

    # Case 3: Complete Gamma asymptotes as M_lim -> +inf (x_lim -> 0).
    # For alpha = -1.5, total rho_UV -> L_nu* * phi* * Gamma(0.5) = L_nu* * phi* * sqrt(pi).
    # At M_lim = 20.0 (x_lim = 1e-16), the omitted faint tail is ~2*sqrt(x_lim)/sqrt(pi) ~= 1.1e-8.
    lf_m15 = SchechterUVLF(phi_star=1.0e-3, m_star=-20.0, alpha=-1.5)
    total_rho_exact = lf_m15.l_nu_star * lf_m15.phi_star * math.gamma(0.5)
    assert lf_m15.luminosity_density(20.0) == pytest.approx(total_rho_exact, rel=1e-7)

    # For alpha = -0.5, total n -> phi* * Gamma(0.5).
    lf_m05 = SchechterUVLF(phi_star=1.0e-3, m_star=-20.0, alpha=-0.5)
    total_n_exact = lf_m05.phi_star * math.gamma(0.5)
    assert lf_m05.cumulative_number_density(20.0) == pytest.approx(total_n_exact, rel=1e-7)


def test_schechter_uvlf_bin_additivity_and_bouwens15_presets() -> None:
    # Additivity over magnitude intervals and insensitivity to very bright m_bright.
    n_total = BOUWENS15_Z6.cumulative_number_density(-17.0)
    n_bright = BOUWENS15_Z6.cumulative_number_density(-20.0)
    n_faint = BOUWENS15_Z6.cumulative_number_density(-17.0, m_bright=-20.0)
    assert n_bright + n_faint == pytest.approx(n_total, rel=1e-12)
    assert BOUWENS15_Z6.cumulative_number_density(-17.0, m_bright=-1.0e6) == pytest.approx(
        n_total, rel=1e-12
    )

    rho_total = BOUWENS15_Z6.luminosity_density(-17.0)
    rho_bright = BOUWENS15_Z6.luminosity_density(-20.0)
    rho_faint = BOUWENS15_Z6.luminosity_density(-17.0, m_bright=-20.0)
    assert rho_bright + rho_faint == pytest.approx(rho_total, rel=1e-12)

    # Equal bounds and extreme bright limits return 0.0 cleanly.
    assert BOUWENS15_Z6.cumulative_number_density(-20.0, m_bright=-20.0) == 0.0
    assert BOUWENS15_Z6.luminosity_density(-20.0, m_bright=-20.0) == 0.0
    assert BOUWENS15_Z6.cumulative_number_density(-40.0) == 0.0
    assert BOUWENS15_Z6.luminosity_density(-40.0) == 0.0

    # Bouwens et al. (2015) cosmic UV luminosity density decreases from z ~ 4 to z ~ 8.
    rho_z4 = BOUWENS15_Z4.luminosity_density(-17.0)
    rho_z6 = BOUWENS15_Z6.luminosity_density(-17.0)
    rho_z8 = BOUWENS15_Z8.luminosity_density(-17.0)
    assert rho_z4 > rho_z6 > rho_z8 > 0.0
    assert 26.2 < math.log10(rho_z4) < 26.6
    assert 25.9 < math.log10(rho_z6) < 26.3
    assert 25.3 < math.log10(rho_z8) < 25.8


def test_schechter_uvlf_validation() -> None:
    with pytest.raises(ValueError):
        SchechterUVLF(phi_star=0.0, m_star=-21.0, alpha=-1.7)
    with pytest.raises(ValueError):
        SchechterUVLF(phi_star=-1e-3, m_star=-21.0, alpha=-1.7)
    with pytest.raises(ValueError):
        SchechterUVLF(phi_star=math.nan, m_star=-21.0, alpha=-1.7)
    with pytest.raises(ValueError):
        SchechterUVLF(phi_star=1e-3, m_star=math.inf, alpha=-1.7)
    with pytest.raises(ValueError):
        SchechterUVLF(phi_star=1e-3, m_star=-21.0, alpha=math.nan)
    with pytest.raises(ValueError):
        SchechterUVLF(phi_star=True, m_star=-21.0, alpha=-1.7)  # type: ignore[arg-type]

    # m_bright fainter (greater) than m_lim must raise ValueError.
    with pytest.raises(ValueError):
        BOUWENS15_Z6.cumulative_number_density(-20.0, m_bright=-18.0)
    with pytest.raises(ValueError):
        BOUWENS15_Z6.luminosity_density(-20.0, m_bright=-18.0)


def test_uv_to_sfr_imf_conversions_and_validation() -> None:
    l_nu = 1.0e28
    sfr_salp = uv_to_sfr(l_nu)
    sfr_chab = uv_to_sfr(l_nu, imf="chabrier")
    sfr_krou = uv_to_sfr(l_nu, imf="kroupa")

    assert sfr_salp == pytest.approx(KAPPA_FUV_SALPETER * l_nu, rel=1e-15)
    assert sfr_chab / sfr_salp == pytest.approx(IMF_CONVERSION_FACTORS["chabrier"], rel=1e-15)
    assert sfr_krou / sfr_salp == pytest.approx(IMF_CONVERSION_FACTORS["kroupa"], rel=1e-15)

    # Case-insensitive and whitespace-tolerant IMF names.
    assert uv_to_sfr(l_nu, imf="Chabrier") == pytest.approx(sfr_chab, rel=1e-15)
    assert uv_to_sfr(l_nu, imf=" KROUPA ") == pytest.approx(sfr_krou, rel=1e-15)
    assert uv_to_sfr(l_nu, imf="SALPETER") == pytest.approx(sfr_salp, rel=1e-15)

    # Linearity check.
    assert uv_to_sfr(3.5 * l_nu, imf="chabrier") == pytest.approx(3.5 * sfr_chab, rel=1e-15)

    for bad_l in (0.0, -1.0, math.nan, math.inf, True, _FakeBool_()):
        with pytest.raises(ValueError):
            uv_to_sfr(bad_l)  # type: ignore[arg-type]

    for bad_imf in ("topheavy", "", 123, None):
        with pytest.raises(ValueError):
            uv_to_sfr(l_nu, imf=bad_imf)  # type: ignore[arg-type]


def test_madau_dickinson_sfrd_and_peak_redshift() -> None:
    # Exact z = 0 evaluation.
    expected_z0 = MADAU14_A / (1.0 + math.pow(1.0 / MADAU14_C, MADAU14_D))
    assert madau_dickinson_sfrd(0.0) == pytest.approx(expected_z0, rel=1e-15)
    assert madau_dickinson_sfrd(0) == pytest.approx(expected_z0, rel=1e-15)

    # Analytic peak redshift matches d(psi)/dz = 0 (~1.8632).
    z_peak = sfrd_peak_redshift()
    assert z_peak == pytest.approx(1.86318, abs=1e-4)
    psi_peak = madau_dickinson_sfrd(z_peak)
    assert 0.130 < psi_peak < 0.135
    assert psi_peak > madau_dickinson_sfrd(z_peak - 0.01)
    assert psi_peak > madau_dickinson_sfrd(z_peak + 0.01)

    # Monotonic rise to cosmic noon and decline afterward.
    rising = [madau_dickinson_sfrd(z) for z in (0.0, 0.5, 1.0, 1.5, z_peak)]
    assert all(b > a for a, b in zip(rising, rising[1:]))
    falling = [madau_dickinson_sfrd(z) for z in (z_peak, 2.0, 3.0, 6.0, 10.0)]
    assert all(b < a for a, b in zip(falling, falling[1:]))

    # Continuity across high-z asymptotic switch and float64 overflow safety.
    assert madau_dickinson_sfrd(1.0e10 - 1.0e4) == pytest.approx(
        madau_dickinson_sfrd(1.0e10 + 1.0e4), rel=1e-5
    )
    z_huge = 1.0e50
    psi_huge = madau_dickinson_sfrd(z_huge)
    expected_huge = MADAU14_A * math.pow(MADAU14_C, MADAU14_D) * math.pow(1.0 + z_huge, MADAU14_B - MADAU14_D)
    assert math.isfinite(psi_huge)
    assert psi_huge == pytest.approx(expected_huge, rel=1e-14)

    for bad_z in (-0.01, -5.0, math.nan, math.inf, True, _FakeBool_()):
        with pytest.raises(ValueError):
            madau_dickinson_sfrd(bad_z)  # type: ignore[arg-type]


def test_meurer_and_smc_irx_beta_relations() -> None:
    # Exact Meurer+99 values at beta = -1.0 and beta = 0.0.
    a_m1, irx_m1 = meurer_irx_beta(-1.0)
    expected_a_m1 = MEURER99_INTERCEPT - MEURER99_SLOPE
    assert a_m1 == pytest.approx(expected_a_m1, rel=1e-15)
    assert irx_m1 == pytest.approx(math.pow(10.0, 0.4 * expected_a_m1) - 1.0, rel=1e-14)

    a_0, irx_0 = meurer_irx_beta(0.0)
    assert a_0 == pytest.approx(MEURER99_INTERCEPT, rel=1e-15)
    assert irx_0 == pytest.approx(math.pow(10.0, 0.4 * MEURER99_INTERCEPT) - 1.0, rel=1e-14)

    # Zero floor below intrinsic dust-free UV slope beta_0 = -intercept / slope.
    beta_zero = -MEURER99_INTERCEPT / MEURER99_SLOPE
    assert meurer_irx_beta(beta_zero) == (0.0, 0.0)
    assert meurer_irx_beta(-2.5) == (0.0, 0.0)
    assert meurer_irx_beta(-3.0) == (0.0, 0.0)

    # Preset dataclass parity and SMC comparison (SMC yields lower A_1600 and IRX at fixed beta).
    assert MEURER99_IRX_BETA.evaluate(-1.2) == pytest.approx(meurer_irx_beta(-1.2), rel=1e-15)
    a_smc, irx_smc = smc_irx_beta(-1.2)
    assert SMC_IRX_BETA.evaluate(-1.2) == pytest.approx((a_smc, irx_smc), rel=1e-15)
    expected_a_smc = SMC_SLOPE * (-1.2) + SMC_INTERCEPT
    assert a_smc == pytest.approx(expected_a_smc, rel=1e-15)
    assert irx_smc == pytest.approx(math.pow(10.0, 0.4 * expected_a_smc) - 1.0, rel=1e-14)

    a_m99, irx_m99 = meurer_irx_beta(-1.2)
    assert a_smc < a_m99
    assert irx_smc < irx_m99

    # Explicit bolometric correction scaling (e.g., Meurer+99 B ~= 1.19; Koprowski+18).
    a_bc, irx_bc = meurer_irx_beta(-1.0, bolometric_correction=1.19)
    assert a_bc == pytest.approx(a_m1, rel=1e-15)
    assert irx_bc == pytest.approx(1.19 * irx_m1, rel=1e-15)
    assert MEURER99_IRX_BETA.evaluate(-1.0, bolometric_correction=1.19) == pytest.approx(
        (a_bc, irx_bc), rel=1e-15
    )
    a_smc_bc, irx_smc_bc = smc_irx_beta(-1.2, bolometric_correction=1.19)
    assert a_smc_bc == pytest.approx(a_smc, rel=1e-15)
    assert irx_smc_bc == pytest.approx(1.19 * irx_smc, rel=1e-15)
    assert meurer_irx_beta(-2.5, bolometric_correction=1.19) == (0.0, 0.0)

    # Overflow protection for extremely red beta or extreme bolometric correction.
    with pytest.raises(OverflowError):
        meurer_irx_beta(1000.0)
    with pytest.raises(OverflowError):
        meurer_irx_beta(0.0, bolometric_correction=1.0e308)

    # Validation errors.
    with pytest.raises(ValueError):
        meurer_irx_beta(-1.0, slope=0.0)
    with pytest.raises(ValueError):
        meurer_irx_beta(-1.0, slope=-1.5)
    with pytest.raises(ValueError):
        meurer_irx_beta(-1.0, bolometric_correction=0.0)
    with pytest.raises(ValueError):
        meurer_irx_beta(-1.0, bolometric_correction=-1.0)
    with pytest.raises(ValueError):
        meurer_irx_beta(-1.0, bolometric_correction=math.nan)
    with pytest.raises(ValueError):
        meurer_irx_beta(math.nan)
    with pytest.raises(ValueError):
        meurer_irx_beta(True)  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        IRXBetaRelation(slope=-1.0, intercept=2.0)


def test_ionizing_emissivity_physics_and_validation() -> None:
    rho_uv = 1.0e26
    n_dot = ionizing_emissivity(rho_uv, log10_xi_ion=25.2, f_esc=0.1)
    expected = 0.1 * math.pow(10.0, 25.2) * rho_uv
    assert n_dot == pytest.approx(expected, rel=1e-15)

    # Boundary escape fractions.
    assert ionizing_emissivity(rho_uv, f_esc=0.0) == 0.0
    assert ionizing_emissivity(rho_uv, log10_xi_ion=25.2, f_esc=1.0) == pytest.approx(
        math.pow(10.0, 25.2) * rho_uv, rel=1e-15
    )

    # End-to-end reionization pipeline with Bouwens+15 z ~ 6 UV LF.
    rho_z6 = BOUWENS15_Z6.luminosity_density(-17.0)
    n_dot_z6 = ionizing_emissivity(rho_z6, log10_xi_ion=25.2, f_esc=0.1)
    assert 49.8 < math.log10(n_dot_z6) < 50.4

    # Underflow and overflow guards.
    assert ionizing_emissivity(1.0, log10_xi_ion=-400.0, f_esc=0.1) == 0.0
    with pytest.raises(OverflowError):
        ionizing_emissivity(1.0e26, log10_xi_ion=300.0, f_esc=0.5)

    # Validation errors.
    for bad_rho in (0.0, -1e25, math.nan, math.inf, True, _FakeBool_()):
        with pytest.raises(ValueError):
            ionizing_emissivity(bad_rho)  # type: ignore[arg-type]
    for bad_fesc in (-0.01, 1.01, math.nan, math.inf, True):
        with pytest.raises(ValueError):
            ionizing_emissivity(rho_uv, f_esc=bad_fesc)  # type: ignore[arg-type]
    for bad_xi in (math.nan, math.inf, -math.inf, False):
        with pytest.raises(ValueError):
            ionizing_emissivity(rho_uv, log10_xi_ion=bad_xi)  # type: ignore[arg-type]
