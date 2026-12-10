"""Pure-Python observing proposal, airmass, and spectroscopic exposure-time planning utilities.

Zero-dependency, offline utilities for astronomical observing proposal preparation
and spectroscopic exposure-time calculation without requiring ``astropy`` or
``scipy``:

- Kasten & Young (1989) atmospheric airmass :math:`X(h)` valid down to the
  horizon without the plane-parallel :math:`\\sec z` singularity,
- Rayleigh circular-aperture diffraction limit :math:`\\theta = 1.22\\lambda/D`,
- Exact CCD / spectrograph signal-to-noise ratio (source Poisson, sky
  background, dark current, read noise, and multi-exposure coadding),
- Exact closed-form positive quadratic inversion for required single-exposure
  integration time to reach a target S/N,
- Kolmogorov atmospheric turbulence seeing wavelength scaling
  :math:`\\mathrm{FWHM}(\\lambda) \\propto \\lambda^{-1/5}`,
- AB surface brightness to Jansky per square arcsecond conversion.

References
----------
- Kasten, F., & Young, A. T. (1989), *Applied Optics*, 28, 4735 (revised
  optical air mass tables and approximation formula).
- Oke, J. B., & Gunn, J. E. (1983), *ApJ*, 266, 713 (AB magnitude system
  zero-point flux density :math:`3631\\,\\mathrm{Jy}`).
- Fried, D. L. (1966), *JOSA*, 56, 1372; Roddier, F. (1981), *Progress in
  Optics*, 19, 281 (Kolmogorov atmospheric seeing :math:`\\lambda^{-1/5}`
  scaling).
- Howell, S. B. (2006), *Handbook of CCD Astronomy*, 2nd ed., Cambridge
  University Press (the CCD signal-to-noise equation).
"""

from __future__ import annotations

import math
import numbers
from typing import Any

__all__ = [
    "AB_ZERO_POINT_JY",
    "ARCSEC_PER_RAD",
    "DEFAULT_SEEING_REF_WAVELENGTH_A",
    "KOLMOGOROV_SEEING_EXPONENT",
    "RAYLEIGH_DIFFRACTION_FACTOR",
    "airmass_kasten_young89",
    "ccd_signal_to_noise",
    "diffraction_limit_arcsec",
    "exposure_time_for_target_snr_s",
    "seeing_fwhm_at_wavelength",
    "sky_brightness_mag_to_flux_jy_arcsec2",
]

#: Arcseconds per radian [arcsec rad^-1].
ARCSEC_PER_RAD: float = (180.0 * 3600.0) / math.pi

#: Rayleigh criterion diffraction factor for a circular aperture.
RAYLEIGH_DIFFRACTION_FACTOR: float = 1.22

#: Standard AB magnitude system flux-density zero point [Jy] (Oke & Gunn 1983).
AB_ZERO_POINT_JY: float = 3631.0

#: Default reference wavelength for Kolmogorov seeing scaling [Angstrom].
DEFAULT_SEEING_REF_WAVELENGTH_A: float = 5000.0

#: Kolmogorov turbulence seeing wavelength exponent (-1/5).
KOLMOGOROV_SEEING_EXPONENT: float = -0.2

#: Micrometers to meters conversion factor [m um^-1].
_UM_TO_M: float = 1.0e-6

#: Kasten & Young (1989) airmass empirical coefficients.
_KY89_A: float = 0.50572
_KY89_B_DEG: float = 6.07995
_KY89_C: float = -1.6364


def _is_bool_like(value: Any) -> bool:
    return isinstance(value, bool) or type(value).__name__ == "bool_"


def _require_finite_float(value: Any, name: str) -> float:
    if _is_bool_like(value) or not isinstance(value, numbers.Real):
        raise ValueError(f"{name} must be a finite real number, got {type(value).__name__}")
    out = float(value)
    if not math.isfinite(out):
        raise ValueError(f"{name} must be finite, got {value!r}")
    return out


def _validate_positive(value: Any, name: str) -> float:
    out = _require_finite_float(value, name)
    if out <= 0.0:
        raise ValueError(f"{name} must be strictly positive, got {value!r}")
    return out


def _validate_non_negative(value: Any, name: str) -> float:
    out = _require_finite_float(value, name)
    if out < 0.0:
        raise ValueError(f"{name} must be non-negative, got {value!r}")
    return out


def _validate_positive_int(value: Any, name: str) -> int:
    if _is_bool_like(value) or not isinstance(value, numbers.Integral):
        raise ValueError(f"{name} must be a positive integer, got {type(value).__name__}")
    out = int(value)
    if out < 1:
        raise ValueError(f"{name} must be >= 1, got {value!r}")
    return out


def airmass_kasten_young89(altitude_deg: float) -> float:
    """Atmospheric airmass via the Kasten & Young (1989) empirical formula.

    Evaluates

    .. math::
        X(h) = \\left[\\sin h + 0.50572\\,(h + 6.07995^\\circ)^{-1.6364}\\right]^{-1}

    for apparent altitude :math:`h \\in (0^\\circ, 90^\\circ]`, avoiding the
    plane-parallel :math:`\\sec z` divergence near the horizon.

    Parameters
    ----------
    altitude_deg : float
        Apparent altitude :math:`h` above the horizon in degrees, in
        :math:`(0, 90]`.

    Returns
    -------
    float
        Dimensionless relative optical airmass :math:`X(h)`.
    """
    alt = _require_finite_float(altitude_deg, "altitude_deg")
    if alt <= 0.0 or alt > 90.0:
        raise ValueError(f"altitude_deg must be in (0, 90], got {altitude_deg!r}")
    denom = math.sin(math.radians(alt)) + _KY89_A * math.pow(alt + _KY89_B_DEG, _KY89_C)
    return 1.0 / denom


def diffraction_limit_arcsec(wavelength_um: float, aperture_diameter_m: float) -> float:
    """Rayleigh circular-aperture diffraction limit in arcseconds.

    Evaluates

    .. math::
        \\theta = 1.22 \\frac{\\lambda}{D}
        \\times \\frac{180 \\times 3600}{\\pi}\\,[\\mathrm{arcsec}].

    Parameters
    ----------
    wavelength_um : float
        Observing wavelength :math:`\\lambda` in micrometers (:math:`> 0`).
    aperture_diameter_m : float
        Telescope primary mirror aperture diameter :math:`D` in meters
        (:math:`> 0`).

    Returns
    -------
    float
        Angular resolution :math:`\\theta` in arcseconds.
    """
    lam_um = _validate_positive(wavelength_um, "wavelength_um")
    diam_m = _validate_positive(aperture_diameter_m, "aperture_diameter_m")
    return RAYLEIGH_DIFFRACTION_FACTOR * ((lam_um * _UM_TO_M) / diam_m) * ARCSEC_PER_RAD


def ccd_signal_to_noise(
    source_rate_e_s: float,
    sky_rate_e_s_pix: float,
    dark_rate_e_s_pix: float,
    read_noise_e: float,
    n_pix: float,
    exposure_s: float,
    *,
    n_exp: int = 1,
) -> float:
    """Exact CCD / spectrograph signal-to-noise ratio for coadded exposures.

    Evaluates

    .. math::
        \\mathrm{S/N} =
        \\frac{N_{\\mathrm{exp}} R_* t}
             {\\sqrt{N_{\\mathrm{exp}} \\left[
                 R_* t + n_{\\mathrm{pix}}
                 (R_{\\mathrm{sky}} t + R_{\\mathrm{dark}} t + \\sigma_{\\mathrm{RN}}^2)
             \\right]}}.

    Parameters
    ----------
    source_rate_e_s : float
        Integrated source count rate :math:`R_*` in electrons per second
        (:math:`\\ge 0`).
    sky_rate_e_s_pix : float
        Sky background count rate :math:`R_{\\mathrm{sky}}` in electrons per
        second per pixel (:math:`\\ge 0`).
    dark_rate_e_s_pix : float
        Detector dark current rate :math:`R_{\\mathrm{dark}}` in electrons per
        second per pixel (:math:`\\ge 0`).
    read_noise_e : float
        Detector RMS read noise :math:`\\sigma_{\\mathrm{RN}}` in electrons per
        pixel per readout (:math:`\\ge 0`).
    n_pix : float
        Effective number of pixels :math:`n_{\\mathrm{pix}}` in the photometric
        or spectral extraction aperture (:math:`> 0`).
    exposure_s : float
        Integration time :math:`t` per individual exposure in seconds
        (:math:`\\ge 0`).
    n_exp : int, optional
        Number of identical coadded exposures :math:`N_{\\mathrm{exp}}`
        (:math:`\\ge 1`, default ``1``).

    Returns
    -------
    float
        Dimensionless signal-to-noise ratio :math:`\\mathrm{S/N}`.
    """
    r_src = _validate_non_negative(source_rate_e_s, "source_rate_e_s")
    r_sky = _validate_non_negative(sky_rate_e_s_pix, "sky_rate_e_s_pix")
    r_dark = _validate_non_negative(dark_rate_e_s_pix, "dark_rate_e_s_pix")
    rn = _validate_non_negative(read_noise_e, "read_noise_e")
    npix = _validate_positive(n_pix, "n_pix")
    exp_s = _validate_non_negative(exposure_s, "exposure_s")
    n_exposures = _validate_positive_int(n_exp, "n_exp")

    signal_single = r_src * exp_s
    if signal_single == 0.0:
        return 0.0

    variance_single = signal_single + npix * ((r_sky + r_dark) * exp_s + rn * rn)
    return math.sqrt(float(n_exposures)) * (signal_single / math.sqrt(variance_single))


def exposure_time_for_target_snr_s(
    target_snr: float,
    source_rate_e_s: float,
    sky_rate_e_s_pix: float,
    dark_rate_e_s_pix: float,
    read_noise_e: float,
    n_pix: float,
) -> float:
    """Exact single-exposure integration time required to reach a target S/N.

    Solves the positive root of the quadratic obtained by inverting
    :func:`ccd_signal_to_noise` for ``n_exp=1``:

    .. math::
        R_*^2 t^2
        - (\\mathrm{S/N})^2 \\left[R_* + n_{\\mathrm{pix}}
          (R_{\\mathrm{sky}} + R_{\\mathrm{dark}})\\right] t
        - (\\mathrm{S/N})^2 n_{\\mathrm{pix}} \\sigma_{\\mathrm{RN}}^2 = 0.

    Uses ``math.hypot`` on normalized coefficients to avoid catastrophic
    cancellation and intermediate overflow.

    Parameters
    ----------
    target_snr : float
        Desired signal-to-noise ratio :math:`\\mathrm{S/N}` (:math:`> 0`).
    source_rate_e_s : float
        Integrated source count rate :math:`R_*` in electrons per second
        (:math:`> 0`).
    sky_rate_e_s_pix : float
        Sky background count rate :math:`R_{\\mathrm{sky}}` in electrons per
        second per pixel (:math:`\\ge 0`).
    dark_rate_e_s_pix : float
        Detector dark current rate :math:`R_{\\mathrm{dark}}` in electrons per
        second per pixel (:math:`\\ge 0`).
    read_noise_e : float
        Detector RMS read noise :math:`\\sigma_{\\mathrm{RN}}` in electrons per
        pixel per readout (:math:`\\ge 0`).
    n_pix : float
        Effective number of pixels :math:`n_{\\mathrm{pix}}` in the extraction
        aperture (:math:`> 0`).

    Returns
    -------
    float
        Required single-exposure integration time :math:`t` in seconds.
    """
    snr = _validate_positive(target_snr, "target_snr")
    r_src = _validate_positive(source_rate_e_s, "source_rate_e_s")
    r_sky = _validate_non_negative(sky_rate_e_s_pix, "sky_rate_e_s_pix")
    r_dark = _validate_non_negative(dark_rate_e_s_pix, "dark_rate_e_s_pix")
    rn = _validate_non_negative(read_noise_e, "read_noise_e")
    npix = _validate_positive(n_pix, "n_pix")

    snr_over_r = snr / r_src
    half_b = 0.5 * (snr_over_r * snr_over_r) * (r_src + npix * (r_sky + r_dark))
    sqrt_c = snr_over_r * math.sqrt(npix) * rn
    return half_b + math.hypot(half_b, sqrt_c)


def seeing_fwhm_at_wavelength(
    fwhm_ref_arcsec: float,
    wavelength_a: float,
    *,
    ref_wavelength_a: float = DEFAULT_SEEING_REF_WAVELENGTH_A,
) -> float:
    """Kolmogorov atmospheric seeing FWHM scaled to another wavelength.

    Evaluates

    .. math::
        \\mathrm{FWHM}(\\lambda) =
        \\mathrm{FWHM}_0 \\left(\\frac{\\lambda}{\\lambda_0}\\right)^{-1/5}.

    Parameters
    ----------
    fwhm_ref_arcsec : float
        Reference seeing FWHM :math:`\\mathrm{FWHM}_0` in arcseconds at
        ``ref_wavelength_a`` (:math:`> 0`).
    wavelength_a : float
        Target observing wavelength :math:`\\lambda` in Angstroms (:math:`> 0`).
    ref_wavelength_a : float, optional
        Reference wavelength :math:`\\lambda_0` in Angstroms (:math:`> 0`,
        default ``5000.0``).

    Returns
    -------
    float
        Scaled atmospheric seeing FWHM in arcseconds.
    """
    fwhm_ref = _validate_positive(fwhm_ref_arcsec, "fwhm_ref_arcsec")
    lam = _validate_positive(wavelength_a, "wavelength_a")
    lam_ref = _validate_positive(ref_wavelength_a, "ref_wavelength_a")
    return fwhm_ref * math.pow(lam / lam_ref, KOLMOGOROV_SEEING_EXPONENT)


def sky_brightness_mag_to_flux_jy_arcsec2(mu_ab_mag_arcsec2: float) -> float:
    """Convert AB surface brightness to flux density per square arcsecond.

    Evaluates

    .. math::
        F_\\nu = 3631 \\times 10^{-0.4\\,\\mu_{\\mathrm{AB}}}
        \\quad [\\mathrm{Jy\\,arcsec^{-2}}].

    Parameters
    ----------
    mu_ab_mag_arcsec2 : float
        Sky or object AB surface brightness :math:`\\mu_{\\mathrm{AB}}` in
        :math:`\\mathrm{mag\\,arcsec^{-2}}` (any finite real number).

    Returns
    -------
    float
        Surface brightness flux density in :math:`\\mathrm{Jy\\,arcsec^{-2}}`.
    """
    mu = _require_finite_float(mu_ab_mag_arcsec2, "mu_ab_mag_arcsec2")
    return AB_ZERO_POINT_JY * math.pow(10.0, -0.4 * mu)
