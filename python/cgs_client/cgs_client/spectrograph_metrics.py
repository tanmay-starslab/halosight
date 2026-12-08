"""Pure-Python astronomical spectrograph resolving power, CCD SNR, and EW limit metrics.

Zero-dependency, offline, ``mypy --strict``-clean utilities for astronomical
spectroscopy performance modeling and QSO/CGM absorption-line sensitivity
calculations:

- Spectral resolving power :math:`R = \\lambda / \\Delta\\lambda` conversions to
  velocity resolution :math:`\\Delta v_{\\mathrm{FWHM}} = c / R`, Gaussian
  line-spread function dispersion :math:`\\sigma_{\\mathrm{LSF}}`, and
  Nyquist-sampled pixel scales :math:`\\Delta v_{\\mathrm{pix}}`.
- The standard astronomical CCD / photon-counting signal-to-noise ratio (SNR)
  equation including source Poisson noise, sky background, detector dark
  current, readout noise, extraction aperture pixel count, and multi-exposure
  coadding (Howell 2006).
- Exact closed-form positive quadratic inversion of the single-exposure CCD SNR
  equation for the integration time required to achieve a target SNR.
- Conversion between per-pixel and per-resolution-element SNR
  (:math:`\\mathrm{SNR}_{\\mathrm{res}} = \\mathrm{SNR}_{\\mathrm{pix}} \\sqrt{N_{\\mathrm{pix/resel}}}`).
- Unresolved and marginally resolved absorption-line minimum detectable
  rest-frame equivalent width :math:`W_{r,\\min}` in Angstroms
  (Hellsten et al. 1998; Keeney et al. 2012; Tumlinson et al. 2013).
- Frozen dataclasses (:class:`SpectrographResolution`,
  :class:`ExposureNoiseBudget`, :class:`DetectionLimitSummary`) for structured
  reporting of resolution, noise-budget, and sensitivity metrics.

References
----------
- Howell, S. B. (2006), *Handbook of CCD Astronomy*, 2nd ed., Cambridge
  University Press (the CCD signal-to-noise equation, Ch. 4).
- Hellsten, U., Hernquist, L., Katz, N., & Weinberg, D. H. (1998), *ApJ*, 499,
  172 (unresolved absorption-line equivalent-width detection limits).
- Keeney, B. A., Danforth, C. W., Stocke, J. T., France, K., & Green, J. C.
  (2012), *PASP*, 124, 830 (HST/COS resolution-element S/N and absorption-line
  sensitivity formalism).
- Tumlinson, J., Thom, C., Werk, J. K., et al. (2013), *ApJ*, 777, 59
  (COS-Halos survey rest-frame equivalent width limits and CGM spectroscopy).
"""

from __future__ import annotations

import math
from dataclasses import dataclass
from typing import Final

__all__ = [
    "DEFAULT_NYQUIST_OVERSAMPLING",
    "FWHM_TO_SIGMA",
    "NYQUIST_MIN_OVERSAMPLING",
    "SPEED_OF_LIGHT_KMS",
    "DetectionLimitSummary",
    "ExposureNoiseBudget",
    "SpectrographResolution",
    "ccd_noise_budget",
    "ccd_snr",
    "evaluate_detection_limit",
    "exposure_time_for_target_snr_s",
    "min_detectable_rest_ew_angstrom",
    "nyquist_pixel_scale_kms",
    "resolving_power_from_fwhm_kms",
    "sigma_lsf_kms",
    "snr_per_resel_from_per_pixel",
    "velocity_fwhm_kms",
]

#: Exact speed of light in vacuum :math:`c` [km s^-1] (SI 2019).
SPEED_OF_LIGHT_KMS: Final[float] = 299_792.458

#: Gaussian FWHM-to-standard-deviation factor :math:`1 / (2 \\sqrt{2 \\ln 2})`.
FWHM_TO_SIGMA: Final[float] = 1.0 / (2.0 * math.sqrt(2.0 * math.log(2.0)))

#: Minimum pixels per FWHM resolution element for Nyquist-Shannon sampling.
NYQUIST_MIN_OVERSAMPLING: Final[float] = 2.0

#: Standard spectroscopic oversampling factor [pixels per FWHM resolution element].
DEFAULT_NYQUIST_OVERSAMPLING: Final[float] = 2.5


def _is_bool_like(value: object) -> bool:
    return isinstance(value, bool) or type(value).__name__ == "bool_"


def _require_finite_float(value: object, name: str) -> float:
    if _is_bool_like(value) or not isinstance(value, (int, float)):
        raise ValueError(f"{name} must be a finite real number, got {type(value).__name__}")
    out = float(value)
    if not math.isfinite(out):
        raise ValueError(f"{name} must be finite, got {value!r}")
    return out


def _validate_positive(value: object, name: str) -> float:
    out = _require_finite_float(value, name)
    if out <= 0.0:
        raise ValueError(f"{name} must be strictly positive, got {value!r}")
    return out


def _validate_non_negative(value: object, name: str) -> float:
    out = _require_finite_float(value, name)
    if out < 0.0:
        raise ValueError(f"{name} must be non-negative, got {value!r}")
    return out


def _validate_positive_int(value: object, name: str) -> int:
    if _is_bool_like(value) or not isinstance(value, int):
        raise ValueError(f"{name} must be an integer >= 1, got {type(value).__name__}")
    if value < 1:
        raise ValueError(f"{name} must be >= 1, got {value!r}")
    return value


def velocity_fwhm_kms(resolving_power_r: float) -> float:
    """Convert spectral resolving power :math:`R` to velocity FWHM.

    Computes

    .. math::
        \\Delta v_{\\mathrm{FWHM}} = \\frac{c}{R}

    in :math:`\\mathrm{km\\,s^{-1}}`, where :math:`c = 299\\,792.458\\,\\mathrm{km\\,s^{-1}}`.
    For example, HST/COS (:math:`R \\approx 20\\,000`) yields
    :math:`\\Delta v_{\\mathrm{FWHM}} \\approx 14.99\\,\\mathrm{km\\,s^{-1}}` and
    Keck/HIRES (:math:`R \\approx 45\\,000`) yields
    :math:`\\Delta v_{\\mathrm{FWHM}} \\approx 6.66\\,\\mathrm{km\\,s^{-1}}`.

    Parameters
    ----------
    resolving_power_r : float
        Dimensionless spectral resolving power :math:`R = \\lambda / \\Delta\\lambda > 0`.

    Returns
    -------
    float
        Full width at half maximum :math:`\\Delta v_{\\mathrm{FWHM}}` in
        :math:`\\mathrm{km\\,s^{-1}}`.
    """
    r = _validate_positive(resolving_power_r, "resolving_power_r")
    return SPEED_OF_LIGHT_KMS / r


def resolving_power_from_fwhm_kms(fwhm_kms: float) -> float:
    """Convert velocity FWHM to spectral resolving power :math:`R`.

    Inverse of :func:`velocity_fwhm_kms`:

    .. math::
        R = \\frac{c}{\\Delta v_{\\mathrm{FWHM}}}.

    Parameters
    ----------
    fwhm_kms : float
        Velocity full width at half maximum :math:`\\Delta v_{\\mathrm{FWHM}} > 0`
        in :math:`\\mathrm{km\\,s^{-1}}`.

    Returns
    -------
    float
        Dimensionless spectral resolving power :math:`R`.
    """
    fwhm = _validate_positive(fwhm_kms, "fwhm_kms")
    return SPEED_OF_LIGHT_KMS / fwhm


def sigma_lsf_kms(resolving_power_r: float) -> float:
    """Gaussian LSF standard deviation :math:`\\sigma_{\\mathrm{LSF}}` from resolving power.

    Computes

    .. math::
        \\sigma_{\\mathrm{LSF}} = \\frac{\\Delta v_{\\mathrm{FWHM}}}{2\\sqrt{2\\ln 2}}
        = \\frac{c}{2\\sqrt{2\\ln 2}\\,R}

    in :math:`\\mathrm{km\\,s^{-1}}`.

    Parameters
    ----------
    resolving_power_r : float
        Dimensionless spectral resolving power :math:`R > 0`.

    Returns
    -------
    float
        Gaussian line-spread function dispersion :math:`\\sigma_{\\mathrm{LSF}}`
        in :math:`\\mathrm{km\\,s^{-1}}`.
    """
    return velocity_fwhm_kms(resolving_power_r) * FWHM_TO_SIGMA


def nyquist_pixel_scale_kms(
    resolving_power_r: float,
    *,
    oversampling: float = DEFAULT_NYQUIST_OVERSAMPLING,
) -> float:
    """Velocity pixel scale for Nyquist-sampled spectroscopy.

    Computes

    .. math::
        \\Delta v_{\\mathrm{pix}} = \\frac{\\Delta v_{\\mathrm{FWHM}}}{\\mathrm{oversampling}}

    in :math:`\\mathrm{km\\,s^{-1}}`, enforcing the Nyquist-Shannon sampling
    minimum :math:`\\mathrm{oversampling} \\ge 2.0` pixels per FWHM resolution
    element.

    Parameters
    ----------
    resolving_power_r : float
        Dimensionless spectral resolving power :math:`R > 0`.
    oversampling : float, optional
        Number of detector pixels per FWHM resolution element
        (must satisfy :math:`\\mathrm{oversampling} \\ge 2.0`; default ``2.5``).

    Returns
    -------
    float
        Detector pixel velocity width :math:`\\Delta v_{\\mathrm{pix}}` in
        :math:`\\mathrm{km\\,s^{-1}}`.
    """
    fwhm = velocity_fwhm_kms(resolving_power_r)
    osamp = _require_finite_float(oversampling, "oversampling")
    if osamp < NYQUIST_MIN_OVERSAMPLING:
        raise ValueError(
            f"oversampling must be >= {NYQUIST_MIN_OVERSAMPLING} (Nyquist minimum), "
            f"got {oversampling!r}"
        )
    return fwhm / osamp


def ccd_snr(
    source_rate_e_s: float,
    exposure_time_s: float,
    *,
    sky_rate_e_s: float = 0.0,
    dark_rate_e_s: float = 0.0,
    read_noise_e: float = 0.0,
    n_pixels: float = 1.0,
    n_exposures: int = 1,
) -> float:
    """Astronomical CCD / photon-counting signal-to-noise ratio (Howell 2006).

    Evaluates the standard CCD equation for :math:`n_{\\mathrm{exp}}` identical
    coadded exposures of duration :math:`t_{\\mathrm{exp}}` each (total
    integration time :math:`t_{\\mathrm{tot}} = n_{\\mathrm{exp}} t_{\\mathrm{exp}}`):

    .. math::
        \\mathrm{SNR} = \\frac{S\\,t_{\\mathrm{tot}}}
        {\\sqrt{S\\,t_{\\mathrm{tot}}
        + n_{\\mathrm{pix}}(B + D)\\,t_{\\mathrm{tot}}
        + n_{\\mathrm{exp}} n_{\\mathrm{pix}} \\sigma_{\\mathrm{RN}}^2}}

    In the pure Poisson (source-dominated) limit (:math:`B = D = \\sigma_{\\mathrm{RN}} = 0`),
    this reduces exactly to :math:`\\sqrt{S\\,t_{\\mathrm{tot}}}`. For identical
    coadded exposures, :math:`\\mathrm{SNR} \\propto \\sqrt{n_{\\mathrm{exp}}}`.

    Parameters
    ----------
    source_rate_e_s : float
        Source photoelectron count rate :math:`S > 0` [:math:`\\mathrm{e^-\\,s^{-1}}`].
    exposure_time_s : float
        Single-exposure integration time :math:`t_{\\mathrm{exp}} > 0` [s].
    sky_rate_e_s : float, optional
        Sky background count rate per pixel :math:`B \\ge 0`
        [:math:`\\mathrm{e^-\\,s^{-1}\\,pix^{-1}}`].
    dark_rate_e_s : float, optional
        Detector dark current per pixel :math:`D \\ge 0`
        [:math:`\\mathrm{e^-\\,s^{-1}\\,pix^{-1}}`].
    read_noise_e : float, optional
        RMS detector readout noise per pixel per read
        :math:`\\sigma_{\\mathrm{RN}} \\ge 0` [:math:`\\mathrm{e^-\\,pix^{-1/2}}`].
    n_pixels : float, optional
        Effective number of pixels in the spectral/photometric extraction
        aperture :math:`n_{\\mathrm{pix}} > 0`.
    n_exposures : int, optional
        Number of identical coadded exposures :math:`n_{\\mathrm{exp}} \\ge 1`.

    Returns
    -------
    float
        Dimensionless signal-to-noise ratio :math:`\\mathrm{SNR} > 0`.
    """
    budget = ccd_noise_budget(
        source_rate_e_s,
        exposure_time_s,
        sky_rate_e_s=sky_rate_e_s,
        dark_rate_e_s=dark_rate_e_s,
        read_noise_e=read_noise_e,
        n_pixels=n_pixels,
        n_exposures=n_exposures,
    )
    return budget.snr


def exposure_time_for_target_snr_s(
    target_snr: float,
    source_rate_e_s: float,
    *,
    sky_rate_e_s: float = 0.0,
    dark_rate_e_s: float = 0.0,
    read_noise_e: float = 0.0,
    n_pixels: float = 1.0,
) -> float:
    """Exact single-exposure integration time to reach a target CCD SNR.

    Solves :func:`ccd_snr` with ``n_exposures=1`` for :math:`t_{\\mathrm{exp}} > 0`.
    Squaring the CCD equation yields the quadratic

    .. math::
        S^2 t^2 - \\mathrm{SNR}^2\\,[S + n_{\\mathrm{pix}}(B + D)]\\,t
        - \\mathrm{SNR}^2 n_{\\mathrm{pix}} \\sigma_{\\mathrm{RN}}^2 = 0,

    whose unique positive root is evaluated in cancellation-free form using
    :func:`math.hypot`:

    .. math::
        t_{\\mathrm{exp}} = \\alpha + \\sqrt{\\alpha^2 + \\beta^2},

    with :math:`\\alpha = \\frac{\\mathrm{SNR}^2 [S + n_{\\mathrm{pix}}(B + D)]}{2 S^2}`
    and :math:`\\beta = \\frac{\\mathrm{SNR}\\sqrt{n_{\\mathrm{pix}}}\\,\\sigma_{\\mathrm{RN}}}{S}`.

    Parameters
    ----------
    target_snr : float
        Desired signal-to-noise ratio :math:`\\mathrm{SNR} > 0`.
    source_rate_e_s : float
        Source photoelectron count rate :math:`S > 0` [:math:`\\mathrm{e^-\\,s^{-1}}`].
    sky_rate_e_s : float, optional
        Sky background count rate per pixel :math:`B \\ge 0`
        [:math:`\\mathrm{e^-\\,s^{-1}\\,pix^{-1}}`].
    dark_rate_e_s : float, optional
        Detector dark current per pixel :math:`D \\ge 0`
        [:math:`\\mathrm{e^-\\,s^{-1}\\,pix^{-1}}`].
    read_noise_e : float, optional
        RMS detector readout noise per pixel :math:`\\sigma_{\\mathrm{RN}} \\ge 0`
        [:math:`\\mathrm{e^-}`].
    n_pixels : float, optional
        Effective number of extraction pixels :math:`n_{\\mathrm{pix}} > 0`.

    Returns
    -------
    float
        Required single-exposure integration time :math:`t_{\\mathrm{exp}}` [s].
    """
    snr = _validate_positive(target_snr, "target_snr")
    s_rate = _validate_positive(source_rate_e_s, "source_rate_e_s")
    b_rate = _validate_non_negative(sky_rate_e_s, "sky_rate_e_s")
    d_rate = _validate_non_negative(dark_rate_e_s, "dark_rate_e_s")
    rn = _validate_non_negative(read_noise_e, "read_noise_e")
    n_pix = _validate_positive(n_pixels, "n_pixels")

    total_rate = s_rate + n_pix * (b_rate + d_rate)
    snr_over_s = snr / s_rate
    alpha = 0.5 * snr_over_s * snr_over_s * total_rate
    beta = snr_over_s * math.sqrt(n_pix) * rn
    return alpha + math.hypot(alpha, beta)


def snr_per_resel_from_per_pixel(
    snr_per_pixel: float,
    pixels_per_resel: float,
) -> float:
    """Convert per-pixel continuum SNR to per-resolution-element SNR.

    For uncorrelated pixel noise across :math:`N_{\\mathrm{pix/resel}}` pixels
    spanning one spectral resolution element (Keeney et al. 2012):

    .. math::
        \\mathrm{SNR}_{\\mathrm{res}} = \\mathrm{SNR}_{\\mathrm{pix}} \\sqrt{N_{\\mathrm{pix/resel}}}.

    Parameters
    ----------
    snr_per_pixel : float
        Continuum signal-to-noise ratio per detector pixel
        :math:`\\mathrm{SNR}_{\\mathrm{pix}} > 0`.
    pixels_per_resel : float
        Number of detector pixels per spectral resolution element
        :math:`N_{\\mathrm{pix/resel}} > 0`.

    Returns
    -------
    float
        Signal-to-noise ratio per resolution element :math:`\\mathrm{SNR}_{\\mathrm{res}}`.
    """
    snr_pix = _validate_positive(snr_per_pixel, "snr_per_pixel")
    n_pix_resel = _validate_positive(pixels_per_resel, "pixels_per_resel")
    return snr_pix * math.sqrt(n_pix_resel)


def min_detectable_rest_ew_angstrom(
    lambda_rest_angstrom: float,
    resolving_power_r: float,
    snr_per_resel: float,
    *,
    n_sigma: float = 3.0,
    line_width_resels: float = 1.0,
) -> float:
    """Minimum detectable rest-frame equivalent width :math:`W_{r,\\min}` in Angstroms.

    Evaluates the standard unresolved / marginally resolved absorption-line
    detection limit (Hellsten et al. 1998; Keeney et al. 2012; Tumlinson et al.
    2013):

    .. math::
        W_{r,\\min} = \\frac{N_\\sigma\\,(\\lambda_{\\mathrm{rest}} / R)}{\\mathrm{SNR}_{\\mathrm{res}}}
        \\sqrt{N_{\\mathrm{resel}}}

    Because :math:`\\Delta\\lambda_{\\mathrm{obs}} / (1 + z) = (\\lambda_{\\mathrm{obs}} / R) / (1 + z)
    = \\lambda_{\\mathrm{rest}} / R`, the cosmological redshift factor
    :math:`(1 + z)` cancels identically when expressed in terms of
    :math:`\\lambda_{\\mathrm{rest}}` and :math:`\\mathrm{SNR}_{\\mathrm{res}}`.

    Parameters
    ----------
    lambda_rest_angstrom : float
        Rest-frame transition wavelength :math:`\\lambda_{\\mathrm{rest}} > 0` [Angstrom].
    resolving_power_r : float
        Spectral resolving power :math:`R = \\lambda / \\Delta\\lambda > 0`.
    snr_per_resel : float
        Continuum signal-to-noise ratio per resolution element
        :math:`\\mathrm{SNR}_{\\mathrm{res}} > 0`.
    n_sigma : float, optional
        Detection significance threshold :math:`N_\\sigma > 0` (default ``3.0``).
    line_width_resels : float, optional
        Integration window width in resolution elements
        :math:`N_{\\mathrm{resel}} > 0` (default ``1.0`` for an unresolved line).

    Returns
    -------
    float
        Minimum detectable rest-frame equivalent width :math:`W_{r,\\min}` [Angstrom].
    """
    lam_rest = _validate_positive(lambda_rest_angstrom, "lambda_rest_angstrom")
    r = _validate_positive(resolving_power_r, "resolving_power_r")
    snr_res = _validate_positive(snr_per_resel, "snr_per_resel")
    sigma_thresh = _validate_positive(n_sigma, "n_sigma")
    n_resels = _validate_positive(line_width_resels, "line_width_resels")

    delta_lambda_rest = lam_rest / r
    return (sigma_thresh * delta_lambda_rest / snr_res) * math.sqrt(n_resels)


@dataclass(frozen=True)
class SpectrographResolution:
    """Immutable summary of a spectrograph's velocity resolution and sampling.

    Attributes
    ----------
    resolving_power_r : float
        Spectral resolving power :math:`R = \\lambda / \\Delta\\lambda`.
    fwhm_kms : float
        Velocity resolution FWHM :math:`\\Delta v_{\\mathrm{FWHM}} = c / R` [km s^-1].
    sigma_lsf_kms : float
        Gaussian LSF standard deviation :math:`\\sigma_{\\mathrm{LSF}}` [km s^-1].
    nyquist_pixel_scale_kms : float
        Nyquist-sampled detector pixel scale :math:`\\Delta v_{\\mathrm{pix}}` [km s^-1].
    oversampling : float
        Detector pixels per FWHM resolution element (:math:`\\ge 2.0`).
    """

    resolving_power_r: float
    fwhm_kms: float
    sigma_lsf_kms: float
    nyquist_pixel_scale_kms: float
    oversampling: float = DEFAULT_NYQUIST_OVERSAMPLING

    def __post_init__(self) -> None:
        _validate_positive(self.resolving_power_r, "resolving_power_r")
        _validate_positive(self.fwhm_kms, "fwhm_kms")
        _validate_positive(self.sigma_lsf_kms, "sigma_lsf_kms")
        _validate_positive(self.nyquist_pixel_scale_kms, "nyquist_pixel_scale_kms")
        osamp = _require_finite_float(self.oversampling, "oversampling")
        if osamp < NYQUIST_MIN_OVERSAMPLING:
            raise ValueError(
                f"oversampling must be >= {NYQUIST_MIN_OVERSAMPLING} (Nyquist minimum), "
                f"got {self.oversampling!r}"
            )

    @classmethod
    def from_resolving_power(
        cls,
        resolving_power_r: float,
        *,
        oversampling: float = DEFAULT_NYQUIST_OVERSAMPLING,
    ) -> SpectrographResolution:
        """Construct a :class:`SpectrographResolution` from resolving power :math:`R`."""
        r = _validate_positive(resolving_power_r, "resolving_power_r")
        fwhm = velocity_fwhm_kms(r)
        sigma = sigma_lsf_kms(r)
        pix = nyquist_pixel_scale_kms(r, oversampling=oversampling)
        osamp = _require_finite_float(oversampling, "oversampling")
        return cls(
            resolving_power_r=r,
            fwhm_kms=fwhm,
            sigma_lsf_kms=sigma,
            nyquist_pixel_scale_kms=pix,
            oversampling=osamp,
        )

    @classmethod
    def from_fwhm_kms(
        cls,
        fwhm_kms: float,
        *,
        oversampling: float = DEFAULT_NYQUIST_OVERSAMPLING,
    ) -> SpectrographResolution:
        """Construct a :class:`SpectrographResolution` from velocity FWHM [km s^-1]."""
        r = resolving_power_from_fwhm_kms(fwhm_kms)
        return cls.from_resolving_power(r, oversampling=oversampling)


@dataclass(frozen=True)
class ExposureNoiseBudget:
    """Immutable variance breakdown of a CCD / photon-counting exposure (Howell 2006).

    Attributes
    ----------
    source_electrons : float
        Total source signal electrons :math:`S\\,t_{\\mathrm{tot}}`.
    sky_electrons : float
        Total sky background electrons :math:`n_{\\mathrm{pix}} B\\,t_{\\mathrm{tot}}`.
    dark_electrons : float
        Total dark current electrons :math:`n_{\\mathrm{pix}} D\\,t_{\\mathrm{tot}}`.
    read_noise_variance_e2 : float
        Total readout noise variance :math:`n_{\\mathrm{exp}} n_{\\mathrm{pix}} \\sigma_{\\mathrm{RN}}^2` [e^-^2].
    total_variance_e2 : float
        Sum of all variance components [e^-^2].
    snr : float
        Resulting signal-to-noise ratio :math:`S\\,t_{\\mathrm{tot}} / \\sqrt{\\mathrm{Var}}`.
    total_exposure_time_s : float
        Total coadded integration time :math:`t_{\\mathrm{tot}} = n_{\\mathrm{exp}} t_{\\mathrm{exp}}` [s].
    n_exposures : int
        Number of identical coadded exposures.
    """

    source_electrons: float
    sky_electrons: float
    dark_electrons: float
    read_noise_variance_e2: float
    total_variance_e2: float
    snr: float
    total_exposure_time_s: float
    n_exposures: int

    def __post_init__(self) -> None:
        _validate_positive(self.source_electrons, "source_electrons")
        _validate_non_negative(self.sky_electrons, "sky_electrons")
        _validate_non_negative(self.dark_electrons, "dark_electrons")
        _validate_non_negative(self.read_noise_variance_e2, "read_noise_variance_e2")
        _validate_positive(self.total_variance_e2, "total_variance_e2")
        _validate_positive(self.snr, "snr")
        _validate_positive(self.total_exposure_time_s, "total_exposure_time_s")
        _validate_positive_int(self.n_exposures, "n_exposures")

    @property
    def dominant_noise_term(self) -> str:
        """Return the largest variance contributor: ``'source'``, ``'sky'``, ``'dark'``, or ``'read'``."""
        terms = (
            ("source", self.source_electrons),
            ("sky", self.sky_electrons),
            ("dark", self.dark_electrons),
            ("read", self.read_noise_variance_e2),
        )
        return max(terms, key=lambda item: item[1])[0]


def ccd_noise_budget(
    source_rate_e_s: float,
    exposure_time_s: float,
    *,
    sky_rate_e_s: float = 0.0,
    dark_rate_e_s: float = 0.0,
    read_noise_e: float = 0.0,
    n_pixels: float = 1.0,
    n_exposures: int = 1,
) -> ExposureNoiseBudget:
    """Compute the full CCD exposure variance breakdown and SNR (Howell 2006).

    Parameters match :func:`ccd_snr`.

    Returns
    -------
    ExposureNoiseBudget
        Frozen dataclass containing signal electrons, sky/dark/read-noise
        variance terms, total variance, SNR, and total exposure time.
    """
    s_rate = _validate_positive(source_rate_e_s, "source_rate_e_s")
    t_exp = _validate_positive(exposure_time_s, "exposure_time_s")
    b_rate = _validate_non_negative(sky_rate_e_s, "sky_rate_e_s")
    d_rate = _validate_non_negative(dark_rate_e_s, "dark_rate_e_s")
    rn = _validate_non_negative(read_noise_e, "read_noise_e")
    n_pix = _validate_positive(n_pixels, "n_pixels")
    n_exp = _validate_positive_int(n_exposures, "n_exposures")

    t_tot = n_exp * t_exp
    source_e = s_rate * t_tot
    sky_e = n_pix * b_rate * t_tot
    dark_e = n_pix * d_rate * t_tot
    read_var = n_exp * n_pix * rn * rn
    total_var = source_e + sky_e + dark_e + read_var
    snr = source_e / math.sqrt(total_var)

    return ExposureNoiseBudget(
        source_electrons=source_e,
        sky_electrons=sky_e,
        dark_electrons=dark_e,
        read_noise_variance_e2=read_var,
        total_variance_e2=total_var,
        snr=snr,
        total_exposure_time_s=t_tot,
        n_exposures=n_exp,
    )


@dataclass(frozen=True)
class DetectionLimitSummary:
    """Immutable summary of an absorption-line equivalent-width detection limit.

    Attributes
    ----------
    lambda_rest_angstrom : float
        Rest-frame line wavelength :math:`\\lambda_{\\mathrm{rest}}` [Angstrom].
    resolving_power_r : float
        Spectral resolving power :math:`R`.
    delta_lambda_rest_angstrom : float
        Rest-frame spectral resolution element :math:`\\lambda_{\\mathrm{rest}} / R` [Angstrom].
    fwhm_kms : float
        Velocity resolution FWHM :math:`c / R` [km s^-1].
    snr_per_resel : float
        Continuum S/N per resolution element :math:`\\mathrm{SNR}_{\\mathrm{res}}`.
    n_sigma : float
        Detection significance threshold :math:`N_\\sigma`.
    line_width_resels : float
        Integration window width :math:`N_{\\mathrm{resel}}` in resolution elements.
    min_rest_ew_angstrom : float
        Minimum detectable rest-frame equivalent width :math:`W_{r,\\min}` [Angstrom].
    min_rest_ew_milliangstrom : float
        Minimum detectable rest-frame equivalent width :math:`W_{r,\\min}` [milli-Angstrom].
    """

    lambda_rest_angstrom: float
    resolving_power_r: float
    delta_lambda_rest_angstrom: float
    fwhm_kms: float
    snr_per_resel: float
    n_sigma: float
    line_width_resels: float
    min_rest_ew_angstrom: float
    min_rest_ew_milliangstrom: float

    def __post_init__(self) -> None:
        _validate_positive(self.lambda_rest_angstrom, "lambda_rest_angstrom")
        _validate_positive(self.resolving_power_r, "resolving_power_r")
        _validate_positive(self.delta_lambda_rest_angstrom, "delta_lambda_rest_angstrom")
        _validate_positive(self.fwhm_kms, "fwhm_kms")
        _validate_positive(self.snr_per_resel, "snr_per_resel")
        _validate_positive(self.n_sigma, "n_sigma")
        _validate_positive(self.line_width_resels, "line_width_resels")
        _validate_positive(self.min_rest_ew_angstrom, "min_rest_ew_angstrom")
        _validate_positive(self.min_rest_ew_milliangstrom, "min_rest_ew_milliangstrom")


def evaluate_detection_limit(
    lambda_rest_angstrom: float,
    resolving_power_r: float,
    snr_per_resel: float,
    *,
    n_sigma: float = 3.0,
    line_width_resels: float = 1.0,
) -> DetectionLimitSummary:
    """Evaluate an absorption-line sensitivity limit and return a structured summary.

    Parameters match :func:`min_detectable_rest_ew_angstrom`.

    Returns
    -------
    DetectionLimitSummary
        Frozen dataclass containing resolution element width, velocity FWHM,
        and minimum detectable rest-frame equivalent width in both Angstroms
        and milli-Angstroms.
    """
    lam_rest = _validate_positive(lambda_rest_angstrom, "lambda_rest_angstrom")
    r = _validate_positive(resolving_power_r, "resolving_power_r")
    snr_res = _validate_positive(snr_per_resel, "snr_per_resel")
    sigma_thresh = _validate_positive(n_sigma, "n_sigma")
    n_resels = _validate_positive(line_width_resels, "line_width_resels")

    ew_a = min_detectable_rest_ew_angstrom(
        lam_rest,
        r,
        snr_res,
        n_sigma=sigma_thresh,
        line_width_resels=n_resels,
    )
    return DetectionLimitSummary(
        lambda_rest_angstrom=lam_rest,
        resolving_power_r=r,
        delta_lambda_rest_angstrom=lam_rest / r,
        fwhm_kms=velocity_fwhm_kms(r),
        snr_per_resel=snr_res,
        n_sigma=sigma_thresh,
        line_width_resels=n_resels,
        min_rest_ew_angstrom=ew_a,
        min_rest_ew_milliangstrom=ew_a * 1000.0,
    )
