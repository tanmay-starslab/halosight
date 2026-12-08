"""Unit tests for pure-Python AB photometry, flux-density, and luminosity conversions."""

from __future__ import annotations

import math
from typing import Any

import pytest

import cgs_client.photometry as photometry
from cgs_client.photometry import (
    AB_ZERO_POINT_CGS,
    AB_ZERO_POINT_JY,
    ANGSTROM_CM,
    AU_CM,
    C_ANGSTROM_S,
    C_CM_S,
    FOUR_PI_TEN_PC_CM2,
    IMF_SCALE_CHABRIER,
    IMF_SCALE_KROUPA,
    IMF_SCALE_SALPETER,
    JY_TO_CGS,
    K_UV_SALPETER_MD14,
    MPC_CM,
    PC_CM,
    TEN_PC_CM,
    ab_mag_to_flux_jy,
    apparent_to_absolute_mag,
    distance_modulus,
    flam_to_fnu_cgs,
    flux_jy_to_ab_mag,
    fnu_to_flam_cgs,
    m_uv_to_sfr_msun_yr,
    monochromatic_luminosity_erg_s_hz,
    powerlaw_k_correction_mag,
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


def test_photometry_constants() -> None:
    assert C_CM_S == pytest.approx(2.99792458e10, rel=1e-15)
    assert ANGSTROM_CM == 1.0e-8
    assert C_ANGSTROM_S == pytest.approx(2.99792458e18, rel=1e-15)
    assert JY_TO_CGS == 1.0e-23
    assert AB_ZERO_POINT_JY == 3631.0
    assert AB_ZERO_POINT_CGS == pytest.approx(3.631e-20, rel=1e-15)
    assert AU_CM == pytest.approx(1.495978707e13, rel=1e-15)
    assert PC_CM == pytest.approx(3.0856775814913673e18, rel=1e-12)
    assert MPC_CM == pytest.approx(1.0e6 * PC_CM, rel=1e-15)
    assert TEN_PC_CM == pytest.approx(10.0 * PC_CM, rel=1e-15)
    assert FOUR_PI_TEN_PC_CM2 == pytest.approx(4.0 * math.pi * TEN_PC_CM**2, rel=1e-15)
    assert K_UV_SALPETER_MD14 == pytest.approx(1.15e-28, rel=1e-15)
    assert IMF_SCALE_SALPETER == 1.0
    assert IMF_SCALE_CHABRIER == pytest.approx(0.63, rel=1e-15)
    assert IMF_SCALE_KROUPA == pytest.approx(0.67, rel=1e-15)


def test_ab_mag_canonical_zero_points() -> None:
    # Exact 3631 Jy <-> 0.0 AB mag (and non-negative zero).
    m0 = flux_jy_to_ab_mag(3631.0)
    assert m0 == 0.0
    assert math.copysign(1.0, m0) > 0.0
    assert ab_mag_to_flux_jy(0.0) == pytest.approx(3631.0, rel=1e-15)

    # Exact SDSS / LSST zero-point: 3.631e-6 Jy <-> 22.5 AB mag.
    assert flux_jy_to_ab_mag(3.631e-6) == pytest.approx(22.5, rel=0.0, abs=1e-14)
    assert ab_mag_to_flux_jy(22.5) == pytest.approx(3.631e-6, rel=1e-14)

    # 5-magnitude = factor of 100 flux steps.
    assert flux_jy_to_ab_mag(36.31) == pytest.approx(5.0, rel=0.0, abs=1e-14)
    assert flux_jy_to_ab_mag(363_100.0) == pytest.approx(-5.0, rel=0.0, abs=1e-14)
    assert ab_mag_to_flux_jy(5.0) == pytest.approx(36.31, rel=1e-14)
    assert ab_mag_to_flux_jy(-5.0) == pytest.approx(363_100.0, rel=1e-14)


@pytest.mark.parametrize("mag", [-25.0, -5.0, 0.0, 12.345, 22.5, 35.0])
def test_ab_mag_flux_jy_round_trip(mag: float) -> None:
    flux = ab_mag_to_flux_jy(mag)
    assert flux > 0.0
    assert flux_jy_to_ab_mag(flux) == pytest.approx(mag, rel=1e-13, abs=1e-13)


@pytest.mark.parametrize("flux_jy", [1.0e-12, 3.631e-6, 1.0, 3631.0, 1.0e6])
def test_flux_jy_ab_mag_round_trip(flux_jy: float) -> None:
    mag = flux_jy_to_ab_mag(flux_jy)
    assert ab_mag_to_flux_jy(mag) == pytest.approx(flux_jy, rel=1e-14)


def test_ab_mag_to_flux_jy_overflow_raises() -> None:
    with pytest.raises(ValueError, match="overflows"):
        ab_mag_to_flux_jy(-1000.0)


@pytest.mark.parametrize("wavelength_a", [912.0, 1500.0, 5000.0, 6562.8, 10_000.0, 1.0e6])
@pytest.mark.parametrize("f_lam", [-2.5e-17, 0.0, 1.0e-20, 4.354e-9, 1.0e-5])
def test_flam_fnu_round_trip_and_energy_conservation(f_lam: float, wavelength_a: float) -> None:
    f_nu = flam_to_fnu_cgs(f_lam, wavelength_a)
    assert fnu_to_flam_cgs(f_nu, wavelength_a) == pytest.approx(f_lam, rel=1e-14, abs=0.0)
    # Energy per logarithmic interval: lambda * f_lambda == nu * f_nu.
    nu_hz = C_ANGSTROM_S / wavelength_a
    assert wavelength_a * f_lam == pytest.approx(nu_hz * f_nu, rel=1e-14, abs=0.0)


def test_flam_fnu_known_5000a_ab_zero_point() -> None:
    # At 5000 A, m_AB = 0 (f_nu = 3.631e-20 erg s^-1 cm^-2 Hz^-1) corresponds to
    # f_lambda = 3.631e-20 * 2.99792458e18 / 5000^2 = 4.35418565992e-9 erg s^-1 cm^-2 A^-1.
    expected_flam = AB_ZERO_POINT_CGS * C_ANGSTROM_S / (5000.0 * 5000.0)
    assert fnu_to_flam_cgs(AB_ZERO_POINT_CGS, 5000.0) == pytest.approx(expected_flam, rel=1e-14)
    assert flam_to_fnu_cgs(expected_flam, 5000.0) == pytest.approx(AB_ZERO_POINT_CGS, rel=1e-14)
    assert expected_flam == pytest.approx(4.35418565992e-9, rel=1e-11)


def test_flam_fnu_overflow_raises() -> None:
    with pytest.raises(ValueError, match="overflowed"):
        flam_to_fnu_cgs(1.0e300, 1.0e20)
    with pytest.raises(ValueError, match="overflowed"):
        fnu_to_flam_cgs(1.0e300, 1.0e-10)


def test_distance_modulus_exact_benchmarks() -> None:
    # 10 pc = 1e-5 Mpc -> exact 0.0 mag (non-negative zero).
    mu_10pc = distance_modulus(1.0e-5)
    assert mu_10pc == 0.0
    assert math.copysign(1.0, mu_10pc) > 0.0

    # 10 Mpc -> exact 30.0 mag.
    assert distance_modulus(10.0) == pytest.approx(30.0, rel=0.0, abs=1e-14)

    # Decade steps: each 10x in distance adds exactly 5.0 mag.
    assert distance_modulus(1.0e-4) == pytest.approx(5.0, rel=0.0, abs=1e-14)
    assert distance_modulus(1.0) == pytest.approx(25.0, rel=0.0, abs=1e-14)
    assert distance_modulus(1000.0) == pytest.approx(40.0, rel=0.0, abs=1e-14)


def test_apparent_to_absolute_mag() -> None:
    # At 10 pc with zero K-correction, M == m.
    assert apparent_to_absolute_mag(18.5, 1.0e-5) == pytest.approx(18.5, rel=0.0, abs=1e-14)
    # At 10 Mpc (mu = 30), m = 10 -> M = -20.
    assert apparent_to_absolute_mag(10.0, 10.0) == pytest.approx(-20.0, rel=0.0, abs=1e-14)
    # With K-correction: M = m - mu - K.
    assert apparent_to_absolute_mag(24.5, 1000.0, k_corr_mag=-0.5) == pytest.approx(-15.0, rel=0.0, abs=1e-14)
    assert apparent_to_absolute_mag(24.5, 1000.0, k_corr_mag=1.25) == pytest.approx(-16.75, rel=0.0, abs=1e-14)


def test_powerlaw_k_correction_benchmarks() -> None:
    # For alpha_nu = -1 (f_nu ~ nu^-1), K(z) == 0 identically for all z >= 0.
    for z in (0.0, 0.1, 0.5, 2.0, 10.0):
        k_val = powerlaw_k_correction_mag(z, -1.0)
        assert k_val == 0.0
        assert math.copysign(1.0, k_val) > 0.0

    # At z = 0, K(0) == 0 for any spectral index.
    for alpha in (-3.0, -1.0, 0.0, 2.5):
        k_val = powerlaw_k_correction_mag(0.0, alpha)
        assert k_val == 0.0
        assert math.copysign(1.0, k_val) > 0.0

    # Flat f_nu (alpha_nu = 0): K(z) = -2.5 log10(1 + z) -> at z = 9, K = -2.5.
    assert powerlaw_k_correction_mag(9.0, 0.0) == pytest.approx(-2.5, rel=0.0, abs=1e-14)
    # Flat f_lambda (alpha_nu = -2): K(z) = +2.5 log10(1 + z) -> at z = 9, K = +2.5.
    assert powerlaw_k_correction_mag(9.0, -2.0) == pytest.approx(2.5, rel=0.0, abs=1e-14)
    # Anti-symmetry around alpha_nu = -1.
    assert powerlaw_k_correction_mag(3.0, -0.3) == pytest.approx(
        -powerlaw_k_correction_mag(3.0, -1.7), rel=1e-14
    )


def test_monochromatic_luminosity_and_ab_consistency() -> None:
    # Zero flux -> zero luminosity.
    assert monochromatic_luminosity_erg_s_hz(0.0, 100.0, redshift=1.0) == 0.0

    # At 10 pc (1e-5 Mpc), z = 0, f_nu = 3631 Jy (m_AB = 0):
    l_nu_zero = monochromatic_luminosity_erg_s_hz(AB_ZERO_POINT_JY, 1.0e-5, redshift=0.0)
    assert l_nu_zero == pytest.approx(FOUR_PI_TEN_PC_CM2 * AB_ZERO_POINT_CGS, rel=1e-14)

    # Bandwidth compression (1 + z)^-1 and inverse-square d_L^2 scaling.
    l_z0 = monochromatic_luminosity_erg_s_hz(1.0e-3, 1000.0, redshift=0.0)
    l_z3 = monochromatic_luminosity_erg_s_hz(1.0e-3, 1000.0, redshift=3.0)
    assert l_z3 == pytest.approx(l_z0 / 4.0, rel=1e-14)

    l_2d = monochromatic_luminosity_erg_s_hz(1.0e-3, 2000.0, redshift=0.0)
    assert l_2d == pytest.approx(4.0 * l_z0, rel=1e-14)

    # Cross-check with apparent_to_absolute_mag + powerlaw_k_correction_mag for flat f_nu (alpha_nu = 0):
    # M = m - mu - K(z, alpha_nu=0) => 4 pi (10 pc)^2 f_nu0 10^(-0.4 M) == 4 pi d_L^2 f_nu / (1 + z).
    m_app = 24.0
    d_l_mpc = 15_000.0
    z = 2.0
    k_flat = powerlaw_k_correction_mag(z, 0.0)
    m_abs = apparent_to_absolute_mag(m_app, d_l_mpc, k_corr_mag=k_flat)
    l_from_m_abs = FOUR_PI_TEN_PC_CM2 * AB_ZERO_POINT_CGS * math.pow(10.0, -0.4 * m_abs)
    l_from_flux = monochromatic_luminosity_erg_s_hz(ab_mag_to_flux_jy(m_app), d_l_mpc, redshift=z)
    assert l_from_flux == pytest.approx(l_from_m_abs, rel=1e-13)


def test_monochromatic_luminosity_overflow_raises() -> None:
    with pytest.raises(ValueError, match="overflowed"):
        monochromatic_luminosity_erg_s_hz(1.0e200, 1.0e100, redshift=0.0)


def test_m_uv_to_sfr_calibrations_and_scaling() -> None:
    # L* galaxy at M_UV = -21.0:
    l_nu_m21 = FOUR_PI_TEN_PC_CM2 * AB_ZERO_POINT_CGS * math.pow(10.0, -0.4 * (-21.0))
    sfr_salp = m_uv_to_sfr_msun_yr(-21.0, imf="salpeter")
    sfr_chab = m_uv_to_sfr_msun_yr(-21.0, imf="chabrier")
    sfr_krou = m_uv_to_sfr_msun_yr(-21.0, imf="kroupa")

    assert sfr_salp == pytest.approx(K_UV_SALPETER_MD14 * l_nu_m21, rel=1e-14)
    assert sfr_salp == pytest.approx(12.5497, rel=1e-4)
    assert sfr_chab == pytest.approx(0.63 * sfr_salp, rel=1e-14)
    assert sfr_krou == pytest.approx(0.67 * sfr_salp, rel=1e-14)

    # Default IMF is Chabrier, and IMF argument is case/whitespace insensitive.
    assert m_uv_to_sfr_msun_yr(-21.0) == pytest.approx(sfr_chab, rel=1e-15)
    assert m_uv_to_sfr_msun_yr(-21.0, imf="  Chabrier ") == pytest.approx(sfr_chab, rel=1e-15)
    assert m_uv_to_sfr_msun_yr(-21.0, imf="KROUPA") == pytest.approx(sfr_krou, rel=1e-15)
    assert m_uv_to_sfr_msun_yr(-21.0, imf="Salpeter") == pytest.approx(sfr_salp, rel=1e-15)

    # Exact magnitude scaling: -2.5 mag -> 10x SFR, -5.0 mag -> 100x SFR.
    assert m_uv_to_sfr_msun_yr(-23.5) == pytest.approx(10.0 * sfr_chab, rel=1e-13)
    assert m_uv_to_sfr_msun_yr(-26.0) == pytest.approx(100.0 * sfr_chab, rel=1e-13)


def test_m_uv_to_sfr_invalid_imf_and_overflow() -> None:
    with pytest.raises(ValueError, match="unsupported imf"):
        m_uv_to_sfr_msun_yr(-20.0, imf="topheavy")
    with pytest.raises(ValueError, match="imf must be a string"):
        m_uv_to_sfr_msun_yr(-20.0, imf=123)  # type: ignore[arg-type]
    with pytest.raises(ValueError, match="overflows"):
        m_uv_to_sfr_msun_yr(-1000.0)


@pytest.mark.parametrize("bad", _BAD_SCALARS)
def test_strict_scalar_guards_reject_bad_inputs(bad: Any) -> None:
    with pytest.raises(ValueError):
        flux_jy_to_ab_mag(bad)
    with pytest.raises(ValueError):
        ab_mag_to_flux_jy(bad)
    with pytest.raises(ValueError):
        flam_to_fnu_cgs(bad, 5000.0)
    with pytest.raises(ValueError):
        flam_to_fnu_cgs(1.0e-17, bad)
    with pytest.raises(ValueError):
        fnu_to_flam_cgs(bad, 5000.0)
    with pytest.raises(ValueError):
        fnu_to_flam_cgs(1.0e-29, bad)
    with pytest.raises(ValueError):
        distance_modulus(bad)
    with pytest.raises(ValueError):
        apparent_to_absolute_mag(bad, 10.0)
    with pytest.raises(ValueError):
        apparent_to_absolute_mag(20.0, bad)
    with pytest.raises(ValueError):
        apparent_to_absolute_mag(20.0, 10.0, k_corr_mag=bad)
    with pytest.raises(ValueError):
        powerlaw_k_correction_mag(bad, -1.0)
    with pytest.raises(ValueError):
        powerlaw_k_correction_mag(1.0, bad)
    with pytest.raises(ValueError):
        monochromatic_luminosity_erg_s_hz(bad, 10.0)
    with pytest.raises(ValueError):
        monochromatic_luminosity_erg_s_hz(1.0, bad)
    with pytest.raises(ValueError):
        monochromatic_luminosity_erg_s_hz(1.0, 10.0, redshift=bad)
    with pytest.raises(ValueError):
        m_uv_to_sfr_msun_yr(bad)


def test_sign_domain_guards() -> None:
    # Strictly positive domains reject 0.0 and negative values.
    for non_pos in (0.0, -1.0, -1.0e-30):
        with pytest.raises(ValueError, match="strictly positive"):
            flux_jy_to_ab_mag(non_pos)
        with pytest.raises(ValueError, match="strictly positive"):
            flam_to_fnu_cgs(1.0e-17, non_pos)
        with pytest.raises(ValueError, match="strictly positive"):
            fnu_to_flam_cgs(1.0e-29, non_pos)
        with pytest.raises(ValueError, match="strictly positive"):
            distance_modulus(non_pos)
        with pytest.raises(ValueError, match="strictly positive"):
            apparent_to_absolute_mag(20.0, non_pos)
        with pytest.raises(ValueError, match="strictly positive"):
            monochromatic_luminosity_erg_s_hz(1.0, non_pos)

    # Non-negative domains reject negative values.
    for neg in (-1.0e-9, -1.0):
        with pytest.raises(ValueError, match="non-negative"):
            powerlaw_k_correction_mag(neg, 0.0)
        with pytest.raises(ValueError, match="non-negative"):
            monochromatic_luminosity_erg_s_hz(neg, 10.0)
        with pytest.raises(ValueError, match="non-negative"):
            monochromatic_luminosity_erg_s_hz(1.0, 10.0, redshift=neg)


def test_public_all_exports_complete() -> None:
    for name in photometry.__all__:
        assert hasattr(photometry, name)
