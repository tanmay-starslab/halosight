"""Unit tests for pure-Python observational planning and CCD exposure-time utilities."""

from __future__ import annotations

import math
from typing import Any

import pytest

from cgs_client.observational_planning import (
    AB_ZERO_POINT_JY,
    ARCSEC_PER_RAD,
    DEFAULT_SEEING_REF_WAVELENGTH_A,
    KOLMOGOROV_SEEING_EXPONENT,
    RAYLEIGH_DIFFRACTION_FACTOR,
    airmass_kasten_young89,
    ccd_signal_to_noise,
    diffraction_limit_arcsec,
    exposure_time_for_target_snr_s,
    seeing_fwhm_at_wavelength,
    sky_brightness_mag_to_flux_jy_arcsec2,
)


class _FakeNumpyBool:
    """Minimal stand-in mimicking ``numpy.bool_`` for zero-dependency guard tests."""


_FakeNumpyBool.__name__ = "bool_"


def test_airmass_kasten_young89_reference_altitudes() -> None:
    """Verify Kasten & Young (1989) airmass at 90 deg, 30 deg, 10 deg, and near horizon."""
    # Zenith: X(90 deg) ~ 1.000 (specifically ~0.99971 in KY89)
    x_90 = airmass_kasten_young89(90.0)
    assert x_90 == pytest.approx(0.9997117, rel=1e-5)
    assert x_90 == pytest.approx(1.0, abs=5e-4)

    # 30 deg altitude (sec z = 2.0): X(30 deg) ~ 1.9943 (~1.995)
    x_30 = airmass_kasten_young89(30.0)
    assert x_30 == pytest.approx(1.994305, rel=1e-5)
    assert x_30 == pytest.approx(1.995, abs=1e-3)

    # 10 deg altitude (sec z ~ 5.759): KY89 accounts for Earth curvature + refraction (~5.586)
    x_10 = airmass_kasten_young89(10.0)
    assert x_10 == pytest.approx(5.586036, rel=1e-5)
    assert x_10 < 1.0 / math.sin(math.radians(10.0))

    # Near horizon: remains finite without sec(z) blow-up (KY89 horizon limit ~37.92)
    x_near_horizon = airmass_kasten_young89(1.0e-4)
    assert math.isfinite(x_near_horizon)
    assert x_near_horizon == pytest.approx(37.919, rel=2e-3)


def test_airmass_kasten_young89_strictly_decreasing_with_altitude() -> None:
    """Airmass must decrease monotonically as altitude increases from horizon to zenith."""
    altitudes = [0.5, 2.0, 5.0, 10.0, 20.0, 30.0, 45.0, 60.0, 75.0, 90.0]
    airmasses = [airmass_kasten_young89(alt) for alt in altitudes]
    for lower, higher in zip(airmasses, airmasses[1:]):
        assert lower > higher


def test_diffraction_limit_arcsec_jwst_and_scaling() -> None:
    """Verify JWST 6.5 m diffraction limit at 2 um (~0.0774 arcsec) and lambda/D scaling."""
    jwst_2um = diffraction_limit_arcsec(2.0, 6.5)
    expected_jwst = RAYLEIGH_DIFFRACTION_FACTOR * (2.0e-6 / 6.5) * ARCSEC_PER_RAD
    assert jwst_2um == pytest.approx(expected_jwst, rel=1e-15)
    assert jwst_2um == pytest.approx(0.0774, abs=1e-4)

    # HST 2.4 m at 0.5 um (~0.0524 arcsec)
    hst_500nm = diffraction_limit_arcsec(0.5, 2.4)
    assert hst_500nm == pytest.approx(0.0524256, rel=1e-5)

    # Linear in wavelength, inverse in aperture diameter
    assert diffraction_limit_arcsec(4.0, 6.5) == pytest.approx(2.0 * jwst_2um, rel=1e-15)
    assert diffraction_limit_arcsec(2.0, 13.0) == pytest.approx(0.5 * jwst_2um, rel=1e-15)


def test_ccd_signal_to_noise_limiting_regimes_and_n_exp_scaling() -> None:
    """Verify photon-noise, sky-noise, read-noise regimes, zero-signal, and sqrt(n_exp) scaling."""
    # Pure photon-noise limit: S/N = sqrt(R_* * t)
    snr_photon = ccd_signal_to_noise(
        source_rate_e_s=25.0,
        sky_rate_e_s_pix=0.0,
        dark_rate_e_s_pix=0.0,
        read_noise_e=0.0,
        n_pix=4.0,
        exposure_s=100.0,
    )
    assert snr_photon == pytest.approx(50.0, rel=1e-15)

    # Sky-noise dominated limit: S/N -> R_* * sqrt(t) / sqrt(n_pix * R_sky)
    snr_sky = ccd_signal_to_noise(
        source_rate_e_s=1.0,
        sky_rate_e_s_pix=1.0e5,
        dark_rate_e_s_pix=0.0,
        read_noise_e=0.0,
        n_pix=10.0,
        exposure_s=100.0,
    )
    assert snr_sky == pytest.approx(10.0 / math.sqrt(1.0e6), rel=1e-4)

    # Read-noise dominated limit: S/N -> R_* * t / (sqrt(n_pix) * rn)
    snr_rn = ccd_signal_to_noise(
        source_rate_e_s=0.1,
        sky_rate_e_s_pix=0.0,
        dark_rate_e_s_pix=0.0,
        read_noise_e=100.0,
        n_pix=16.0,
        exposure_s=1.0,
    )
    assert snr_rn == pytest.approx(0.1 / 400.0, rel=1e-5)

    # Exact sqrt(N_exp) scaling for coadded identical exposures
    snr_1 = ccd_signal_to_noise(
        source_rate_e_s=12.5,
        sky_rate_e_s_pix=0.4,
        dark_rate_e_s_pix=0.01,
        read_noise_e=3.2,
        n_pix=9.0,
        exposure_s=600.0,
        n_exp=1,
    )
    for n_exp in (2, 4, 9, 16, 25):
        snr_n = ccd_signal_to_noise(
            source_rate_e_s=12.5,
            sky_rate_e_s_pix=0.4,
            dark_rate_e_s_pix=0.01,
            read_noise_e=3.2,
            n_pix=9.0,
            exposure_s=600.0,
            n_exp=n_exp,
        )
        assert snr_n == pytest.approx(math.sqrt(n_exp) * snr_1, rel=1e-14)

    # Zero source rate or zero exposure returns 0.0 cleanly (including zero-noise case)
    assert ccd_signal_to_noise(0.0, 0.0, 0.0, 0.0, 4.0, 100.0) == 0.0
    assert ccd_signal_to_noise(10.0, 0.0, 0.0, 0.0, 4.0, 0.0) == 0.0
    assert ccd_signal_to_noise(0.0, 1.0, 0.1, 3.0, 4.0, 100.0) == 0.0


@pytest.mark.parametrize(
    ("target_snr", "r_src", "r_sky", "r_dark", "rn", "n_pix"),
    [
        # Pure photon-noise limited
        (10.0, 5.0, 0.0, 0.0, 0.0, 1.0),
        (100.0, 250.0, 0.0, 0.0, 0.0, 9.0),
        # Sky-noise dominated (faint CGM absorber continuum)
        (15.0, 0.2, 5.0, 0.002, 2.5, 12.0),
        (30.0, 0.05, 20.0, 0.0, 0.0, 25.0),
        # Dark-current dominated (IR detector)
        (20.0, 0.5, 0.01, 2.0, 5.0, 6.0),
        # Read-noise dominated (short high-cadence exposure)
        (5.0, 2.0, 0.001, 0.0001, 50.0, 16.0),
        (3.0, 10.0, 0.0, 0.0, 120.0, 25.0),
        # Mixed balanced regime (COS/HIRES/NIRSpec-like)
        (25.0, 3.5, 0.4, 0.005, 4.2, 8.0),
        # High S/N large dynamic range
        (500.0, 1.0e4, 50.0, 0.1, 10.0, 100.0),
    ],
)
def test_exposure_time_round_trip_with_ccd_signal_to_noise(
    target_snr: float,
    r_src: float,
    r_sky: float,
    r_dark: float,
    rn: float,
    n_pix: float,
) -> None:
    """Verify exact round-trip S/N(exposure_time_for_target_snr_s(snr)) == snr."""
    t_req = exposure_time_for_target_snr_s(
        target_snr=target_snr,
        source_rate_e_s=r_src,
        sky_rate_e_s_pix=r_sky,
        dark_rate_e_s_pix=r_dark,
        read_noise_e=rn,
        n_pix=n_pix,
    )
    assert math.isfinite(t_req)
    assert t_req > 0.0

    recovered_snr = ccd_signal_to_noise(
        source_rate_e_s=r_src,
        sky_rate_e_s_pix=r_sky,
        dark_rate_e_s_pix=r_dark,
        read_noise_e=rn,
        n_pix=n_pix,
        exposure_s=t_req,
        n_exp=1,
    )
    assert recovered_snr == pytest.approx(target_snr, rel=1e-13)


def test_exposure_time_closed_form_analytic_limits() -> None:
    """Verify closed-form exposure time matches analytic photon-only and sky-only limits."""
    # Photon-noise only: t = (S/N)^2 / R_*
    t_photon = exposure_time_for_target_snr_s(20.0, 4.0, 0.0, 0.0, 0.0, 5.0)
    assert t_photon == pytest.approx(100.0, rel=1e-15)

    # Zero read noise: t = (S/N)^2 * (R_* + n_pix * (R_sky + R_dark)) / R_*^2
    t_no_rn = exposure_time_for_target_snr_s(10.0, 2.0, 1.5, 0.5, 0.0, 4.0)
    expected_no_rn = 100.0 * (2.0 + 4.0 * 2.0) / 4.0
    assert t_no_rn == pytest.approx(expected_no_rn, rel=1e-15)


def test_seeing_fwhm_at_wavelength_kolmogorov_scaling() -> None:
    """Verify Kolmogorov lambda^(-1/5) seeing improvement in NIR and degradation in UV."""
    assert DEFAULT_SEEING_REF_WAVELENGTH_A == 5000.0
    assert KOLMOGOROV_SEEING_EXPONENT == pytest.approx(-0.2, rel=1e-15)

    # Identity at reference wavelength
    assert seeing_fwhm_at_wavelength(0.85, 5000.0) == pytest.approx(0.85, rel=1e-15)

    # NIR improvement (K-band 20000 A vs 5000 A -> 4^(-1/5) ~ 0.75786)
    fwhm_nir = seeing_fwhm_at_wavelength(1.0, 20000.0)
    assert fwhm_nir == pytest.approx(math.pow(4.0, -0.2), rel=1e-15)
    assert fwhm_nir < 1.0

    # UV degradation (2500 A vs 5000 A -> 0.5^(-1/5) = 2^(1/5) ~ 1.14870)
    fwhm_uv = seeing_fwhm_at_wavelength(1.0, 2500.0)
    assert fwhm_uv == pytest.approx(math.pow(2.0, 0.2), rel=1e-15)
    assert fwhm_uv > 1.0

    # Custom reference wavelength and round-trip invertibility
    fwhm_j = seeing_fwhm_at_wavelength(0.7, 12500.0, ref_wavelength_a=6500.0)
    fwhm_back = seeing_fwhm_at_wavelength(fwhm_j, 6500.0, ref_wavelength_a=12500.0)
    assert fwhm_back == pytest.approx(0.7, rel=1e-15)


def test_sky_brightness_mag_to_flux_jy_arcsec2() -> None:
    """Verify AB surface brightness to Jy arcsec^-2 conversion."""
    assert AB_ZERO_POINT_JY == 3631.0
    assert sky_brightness_mag_to_flux_jy_arcsec2(0.0) == pytest.approx(3631.0, rel=1e-15)

    # +2.5 mag -> 1/10 flux; +5.0 mag -> 1/100 flux
    assert sky_brightness_mag_to_flux_jy_arcsec2(2.5) == pytest.approx(363.1, rel=1e-14)
    assert sky_brightness_mag_to_flux_jy_arcsec2(5.0) == pytest.approx(36.31, rel=1e-14)

    # Dark optical V-band sky (~21.8 mag arcsec^-2 -> ~6.92e-6 Jy arcsec^-2)
    f_dark = sky_brightness_mag_to_flux_jy_arcsec2(21.8)
    assert f_dark == pytest.approx(3631.0 * math.pow(10.0, -0.4 * 21.8), rel=1e-15)

    # Negative AB surface brightness (very bright extended source) is valid
    assert sky_brightness_mag_to_flux_jy_arcsec2(-2.5) == pytest.approx(36310.0, rel=1e-14)


@pytest.mark.parametrize(
    "bad",
    [
        True,
        False,
        _FakeNumpyBool(),
        "30.0",
        None,
        1 + 2j,
        math.nan,
        math.inf,
        -math.inf,
    ],
)
def test_boolean_type_and_non_finite_guards(bad: Any) -> None:
    """Every public function must reject booleans, non-reals, NaN, and infinities."""
    with pytest.raises(ValueError):
        airmass_kasten_young89(bad)
    with pytest.raises(ValueError):
        diffraction_limit_arcsec(bad, 6.5)
    with pytest.raises(ValueError):
        diffraction_limit_arcsec(2.0, bad)
    with pytest.raises(ValueError):
        ccd_signal_to_noise(bad, 0.1, 0.01, 3.0, 4.0, 100.0)
    with pytest.raises(ValueError):
        ccd_signal_to_noise(10.0, bad, 0.01, 3.0, 4.0, 100.0)
    with pytest.raises(ValueError):
        ccd_signal_to_noise(10.0, 0.1, bad, 3.0, 4.0, 100.0)
    with pytest.raises(ValueError):
        ccd_signal_to_noise(10.0, 0.1, 0.01, bad, 4.0, 100.0)
    with pytest.raises(ValueError):
        ccd_signal_to_noise(10.0, 0.1, 0.01, 3.0, bad, 100.0)
    with pytest.raises(ValueError):
        ccd_signal_to_noise(10.0, 0.1, 0.01, 3.0, 4.0, bad)
    with pytest.raises(ValueError):
        ccd_signal_to_noise(10.0, 0.1, 0.01, 3.0, 4.0, 100.0, n_exp=bad)
    with pytest.raises(ValueError):
        exposure_time_for_target_snr_s(bad, 10.0, 0.1, 0.01, 3.0, 4.0)
    with pytest.raises(ValueError):
        exposure_time_for_target_snr_s(10.0, bad, 0.1, 0.01, 3.0, 4.0)
    with pytest.raises(ValueError):
        exposure_time_for_target_snr_s(10.0, 10.0, bad, 0.01, 3.0, 4.0)
    with pytest.raises(ValueError):
        exposure_time_for_target_snr_s(10.0, 10.0, 0.1, bad, 3.0, 4.0)
    with pytest.raises(ValueError):
        exposure_time_for_target_snr_s(10.0, 10.0, 0.1, 0.01, bad, 4.0)
    with pytest.raises(ValueError):
        exposure_time_for_target_snr_s(10.0, 10.0, 0.1, 0.01, 3.0, bad)
    with pytest.raises(ValueError):
        seeing_fwhm_at_wavelength(bad, 5000.0)
    with pytest.raises(ValueError):
        seeing_fwhm_at_wavelength(1.0, bad)
    with pytest.raises(ValueError):
        seeing_fwhm_at_wavelength(1.0, 5000.0, ref_wavelength_a=bad)
    with pytest.raises(ValueError):
        sky_brightness_mag_to_flux_jy_arcsec2(bad)


def test_domain_and_sign_guards() -> None:
    """Verify strict physical domain and sign boundaries across all functions."""
    # airmass_kasten_young89: altitude_deg in (0, 90]
    for bad_alt in (-10.0, -1e-9, 0.0, 90.0001, 180.0):
        with pytest.raises(ValueError):
            airmass_kasten_young89(bad_alt)

    # diffraction_limit_arcsec: strictly positive wavelength and aperture
    for bad_val in (0.0, -1.0):
        with pytest.raises(ValueError):
            diffraction_limit_arcsec(bad_val, 6.5)
        with pytest.raises(ValueError):
            diffraction_limit_arcsec(2.0, bad_val)

    # ccd_signal_to_noise: non-negative rates/RN/exposure, positive n_pix, integer n_exp >= 1
    with pytest.raises(ValueError):
        ccd_signal_to_noise(-1.0, 0.1, 0.0, 3.0, 4.0, 100.0)
    with pytest.raises(ValueError):
        ccd_signal_to_noise(10.0, -0.1, 0.0, 3.0, 4.0, 100.0)
    with pytest.raises(ValueError):
        ccd_signal_to_noise(10.0, 0.1, -0.01, 3.0, 4.0, 100.0)
    with pytest.raises(ValueError):
        ccd_signal_to_noise(10.0, 0.1, 0.0, -3.0, 4.0, 100.0)
    with pytest.raises(ValueError):
        ccd_signal_to_noise(10.0, 0.1, 0.0, 3.0, 0.0, 100.0)
    with pytest.raises(ValueError):
        ccd_signal_to_noise(10.0, 0.1, 0.0, 3.0, -4.0, 100.0)
    with pytest.raises(ValueError):
        ccd_signal_to_noise(10.0, 0.1, 0.0, 3.0, 4.0, -10.0)
    bad_n_exp_values: tuple[Any, ...] = (0, -1, 1.0, 1.5)
    for bad_n_exp in bad_n_exp_values:
        with pytest.raises(ValueError):
            ccd_signal_to_noise(10.0, 0.1, 0.0, 3.0, 4.0, 100.0, n_exp=bad_n_exp)

    # exposure_time_for_target_snr_s: positive target_snr/source_rate/n_pix, non-negative noise
    for bad_pos in (0.0, -1.0):
        with pytest.raises(ValueError):
            exposure_time_for_target_snr_s(bad_pos, 10.0, 0.1, 0.0, 3.0, 4.0)
        with pytest.raises(ValueError):
            exposure_time_for_target_snr_s(10.0, bad_pos, 0.1, 0.0, 3.0, 4.0)
        with pytest.raises(ValueError):
            exposure_time_for_target_snr_s(10.0, 10.0, 0.1, 0.0, 3.0, bad_pos)
    with pytest.raises(ValueError):
        exposure_time_for_target_snr_s(10.0, 10.0, -0.1, 0.0, 3.0, 4.0)
    with pytest.raises(ValueError):
        exposure_time_for_target_snr_s(10.0, 10.0, 0.1, -0.01, 3.0, 4.0)
    with pytest.raises(ValueError):
        exposure_time_for_target_snr_s(10.0, 10.0, 0.1, 0.0, -3.0, 4.0)

    # seeing_fwhm_at_wavelength: strictly positive FWHM and wavelengths
    for bad_pos in (0.0, -0.5):
        with pytest.raises(ValueError):
            seeing_fwhm_at_wavelength(bad_pos, 5000.0)
        with pytest.raises(ValueError):
            seeing_fwhm_at_wavelength(1.0, bad_pos)
        with pytest.raises(ValueError):
            seeing_fwhm_at_wavelength(1.0, 5000.0, ref_wavelength_a=bad_pos)
