"""Pure-Python broadband photometry conversions, UV slopes, and filter passbands.

Zero-dependency, offline utilities for converting between AB magnitudes,
microjansky flux densities, CGS specific flux densities (:math:`f_\\nu` and
:math:`f_\\lambda`), computing two-band rest-frame UV continuum slopes
(:math:`\\beta`), magnitude-difference/flux-ratio conversions, and computing
broadband filter pivot wavelengths (:math:`\\lambda_{\\mathrm{piv}}`) and
rectangular equivalent widths (:math:`W_{\\mathrm{eq}}`) without requiring
``astropy``, ``numpy``, or ``scipy``.

All physical constants follow the SI 2019 / CODATA 2018 exact speed of light
and the Oke & Gunn (1983) / Fukugita et al. (1996) AB magnitude zero-point of
exact ``3631 Jy`` (:math:`3.631 \\times 10^{9}\\,\\mu\\mathrm{Jy}`).

References
----------
- Oke, J. B., & Gunn, J. E. (1983), ApJ, 266, 713 (AB magnitude system and
  zero-point definition).
- Fukugita, M., Ichikawa, T., Gunn, J. E., Doi, M., Shimasaku, K., &
  Schneider, D. P. (1996), AJ, 111, 1748 (SDSS photometric system, AB
  zero-point, and broadband flux transformations).
- Tokunaga, A. T., & Vacca, W. D. (2005), PASP, 117, 421 (filter pivot
  wavelength :math:`\\lambda_{\\mathrm{piv}}`, equivalent width, and
  broadband flux density conversions).
- Dunlop, J. S., McLure, R. J., Robertson, B. E., et al. (2012), MNRAS, 420,
  901 (two-band UV continuum slope :math:`\\beta` estimation for high-redshift
  galaxies).
- Bouwens, R. J., Illingworth, G. D., Oesch, P. A., et al. (2014), ApJ, 793,
  115 (UV-continuum slopes :math:`\\beta` of :math:`z \\sim 4\\text{--}8`
  galaxies from broadband photometry).
"""

from __future__ import annotations

from dataclasses import dataclass
import math
from typing import Sequence

__all__ = [
    "AB_ZERO_POINT_F_NU_CGS",
    "AB_ZERO_POINT_JY",
    "AB_ZERO_POINT_MAG_UJY",
    "AB_ZERO_POINT_UJY",
    "C_ANGSTROM_S",
    "C_CM_S",
    "JY_TO_CGS",
    "UJY_TO_CGS",
    "BroadbandFluxPoint",
    "PhotometricBandSummary",
    "ab_mag_to_ujy",
    "band_width_equivalent_angstrom",
    "delta_mag_from_flux_ratio",
    "f_lambda_cgs_a_to_f_nu_cgs",
    "f_nu_cgs_to_f_lambda_cgs_a",
    "flux_point_from_ab_mag",
    "flux_point_from_ujy",
    "flux_ratio_from_delta_mag",
    "pivot_wavelength_angstrom",
    "summarize_bandpass",
    "ujy_to_ab_mag",
    "uv_slope_beta_from_two_bands",
]

#: Exact speed of light in vacuum [cm s^-1] (SI 2019 / CODATA 2018).
C_CM_S: float = 2.997_924_58e10

#: Exact speed of light in Angstroms per second [A s^-1] (1 cm = 1e8 A).
C_ANGSTROM_S: float = 2.997_924_58e18

#: Exact conversion from Jansky to CGS f_nu [erg s^-1 cm^-2 Hz^-1 Jy^-1].
JY_TO_CGS: float = 1.0e-23

#: Exact conversion from microjansky to CGS f_nu [erg s^-1 cm^-2 Hz^-1 uJy^-1].
UJY_TO_CGS: float = 1.0e-29

#: AB magnitude zero-point flux density in Jansky [Jy] (Oke & Gunn 1983; Fukugita et al. 1996).
AB_ZERO_POINT_JY: float = 3631.0

#: Exact AB magnitude zero-point flux density in microjanskys [uJy] (3631 Jy = 3.631e9 uJy).
AB_ZERO_POINT_UJY: float = 3.631e9

#: AB magnitude zero-point in microjansky units (~23.90006562228223 mag).
AB_ZERO_POINT_MAG_UJY: float = 2.5 * math.log10(AB_ZERO_POINT_UJY)

#: AB magnitude zero-point flux density in CGS f_nu [erg s^-1 cm^-2 Hz^-1].
AB_ZERO_POINT_F_NU_CGS: float = AB_ZERO_POINT_JY * JY_TO_CGS


def _is_bool_like(value: object) -> bool:
    return isinstance(value, bool) or type(value).__name__ == "bool_"


def _require_finite_float(value: object, name: str) -> float:
    if _is_bool_like(value) or not isinstance(value, (int, float)):
        raise ValueError(f"{name} must be a finite real number, got {type(value).__name__}")
    out = float(value)
    if not math.isfinite(out):
        raise ValueError(f"{name} must be finite, got {value!r}")
    return out


def _require_positive_float(value: object, name: str) -> float:
    out = _require_finite_float(value, name)
    if out <= 0.0:
        raise ValueError(f"{name} must be strictly positive, got {value!r}")
    return out


def _require_non_negative_float(value: object, name: str) -> float:
    out = _require_finite_float(value, name)
    if out < 0.0:
        raise ValueError(f"{name} must be non-negative, got {value!r}")
    return out


def _validate_bandpass(
    wavelengths_angstrom: Sequence[float],
    throughput: Sequence[float],
) -> tuple[list[float], list[float]]:
    """Validate strictly increasing positive wavelengths and non-negative throughput."""
    if isinstance(wavelengths_angstrom, (str, bytes)):
        raise ValueError("wavelengths_angstrom must be a numeric sequence, not str or bytes")
    if isinstance(throughput, (str, bytes)):
        raise ValueError("throughput must be a numeric sequence, not str or bytes")

    n_lam = len(wavelengths_angstrom)
    n_trans = len(throughput)
    if n_lam != n_trans:
        raise ValueError(
            f"wavelengths_angstrom and throughput must have equal length, got {n_lam} and {n_trans}"
        )
    if n_lam < 2:
        raise ValueError(f"bandpass requires at least 2 sample points, got {n_lam}")

    lams: list[float] = []
    trans: list[float] = []
    prev_lam: float | None = None
    for idx in range(n_lam):
        lam = _require_positive_float(wavelengths_angstrom[idx], f"wavelengths_angstrom[{idx}]")
        if prev_lam is not None and lam <= prev_lam:
            raise ValueError(
                f"wavelengths_angstrom must be strictly increasing, "
                f"got {lam!r} <= {prev_lam!r} at index {idx}"
            )
        t_val = _require_non_negative_float(throughput[idx], f"throughput[{idx}]")
        lams.append(lam)
        trans.append(t_val)
        prev_lam = lam

    return lams, trans


@dataclass(frozen=True)
class BroadbandFluxPoint:
    """Consistent broadband photometric flux representation at a single wavelength.

    Attributes
    ----------
    wavelength_angstrom : float
        Reference or pivot wavelength :math:`\\lambda` in Angstroms (:math:`> 0`).
    ab_mag : float
        AB apparent magnitude :math:`m_{\\mathrm{AB}}` (Oke & Gunn 1983).
    flux_ujy : float
        Specific flux density :math:`f_\\nu` in microjanskys (:math:`\\mu\\mathrm{Jy}`).
    f_nu_erg_s_cm2_hz : float
        Specific flux density :math:`f_\\nu` in :math:`\\mathrm{erg\\,s^{-1}\\,cm^{-2}\\,Hz^{-1}}`.
    f_lambda_erg_s_cm2_a : float
        Specific flux density :math:`f_\\lambda` in :math:`\\mathrm{erg\\,s^{-1}\\,cm^{-2}\\,\\AA^{-1}}`.
    """

    wavelength_angstrom: float
    ab_mag: float
    flux_ujy: float
    f_nu_erg_s_cm2_hz: float
    f_lambda_erg_s_cm2_a: float

    def __post_init__(self) -> None:
        _require_positive_float(self.wavelength_angstrom, "wavelength_angstrom")
        _require_finite_float(self.ab_mag, "ab_mag")
        _require_positive_float(self.flux_ujy, "flux_ujy")
        _require_positive_float(self.f_nu_erg_s_cm2_hz, "f_nu_erg_s_cm2_hz")
        _require_positive_float(self.f_lambda_erg_s_cm2_a, "f_lambda_erg_s_cm2_a")


@dataclass(frozen=True)
class PhotometricBandSummary:
    """Summary metrics for a broadband photometric filter transmission curve.

    Attributes
    ----------
    name : str
        Non-empty filter identifier (e.g. ``"JWST/NIRCam F200W"``).
    pivot_wavelength_angstrom : float
        Tokunaga & Vacca (2005) pivot wavelength :math:`\\lambda_{\\mathrm{piv}}` in Angstroms.
    equivalent_width_angstrom : float
        Rectangular equivalent width :math:`W_{\\mathrm{eq}}` in Angstroms.
    peak_throughput : float
        Maximum filter transmission :math:`\\max(T(\\lambda))` (:math:`> 0`).
    lambda_min_angstrom : float
        Minimum wavelength of the sampled bandpass grid in Angstroms.
    lambda_max_angstrom : float
        Maximum wavelength of the sampled bandpass grid in Angstroms.
    """

    name: str
    pivot_wavelength_angstrom: float
    equivalent_width_angstrom: float
    peak_throughput: float
    lambda_min_angstrom: float
    lambda_max_angstrom: float

    def __post_init__(self) -> None:
        if not isinstance(self.name, str) or not self.name.strip():
            raise ValueError("name must be a non-empty string")
        _require_positive_float(self.pivot_wavelength_angstrom, "pivot_wavelength_angstrom")
        _require_positive_float(self.equivalent_width_angstrom, "equivalent_width_angstrom")
        _require_positive_float(self.peak_throughput, "peak_throughput")
        lam_min = _require_positive_float(self.lambda_min_angstrom, "lambda_min_angstrom")
        lam_max = _require_positive_float(self.lambda_max_angstrom, "lambda_max_angstrom")
        if lam_max <= lam_min:
            raise ValueError(
                f"lambda_max_angstrom ({lam_max!r}) must exceed lambda_min_angstrom ({lam_min!r})"
            )


def ab_mag_to_ujy(ab_mag: float) -> float:
    """Convert AB magnitude to specific flux density in microjanskys (:math:`\\mu\\mathrm{Jy}`).

    Uses the exact Oke & Gunn (1983) / Fukugita et al. (1996) AB zero-point
    :math:`F_{\\nu,0} = 3631\\,\\mathrm{Jy} = 3.631 \\times 10^9\\,\\mu\\mathrm{Jy}`:

    .. math::
        f_{\\mu\\mathrm{Jy}} = 3.631 \\times 10^9 \\times 10^{-0.4\\,m_{\\mathrm{AB}}}.

    With this exact zero-point, :math:`m_{\\mathrm{AB}} = 0.0` maps to exact
    ``3.631e9 uJy`` (``3631 Jy``), :math:`m_{\\mathrm{AB}} = 8.9` maps to
    :math:`\\approx 1\\,\\mathrm{Jy}`, and :math:`m_{\\mathrm{AB}} = 23.9` maps
    to :math:`\\approx 1\\,\\mu\\mathrm{Jy}`.

    Parameters
    ----------
    ab_mag : float
        AB apparent magnitude :math:`m_{\\mathrm{AB}}`.

    Returns
    -------
    float
        Flux density in :math:`\\mu\\mathrm{Jy}`.

    Raises
    ------
    ValueError
        If ``ab_mag`` is boolean, non-numeric, non-finite, or overflows ``float``.
    """
    m = _require_finite_float(ab_mag, "ab_mag")
    try:
        flux = AB_ZERO_POINT_UJY * math.pow(10.0, -0.4 * m)
    except OverflowError as exc:
        raise ValueError(f"ab_mag={ab_mag!r} overflows float64 flux in uJy") from exc
    if not math.isfinite(flux):
        raise ValueError(f"ab_mag={ab_mag!r} overflows float64 flux in uJy")
    return flux


def ujy_to_ab_mag(flux_ujy: float) -> float:
    """Convert specific flux density in microjanskys (:math:`\\mu\\mathrm{Jy}`) to AB magnitude.

    Exact round-trip inverse of :func:`ab_mag_to_ujy` using the Oke & Gunn
    (1983) / Fukugita et al. (1996) zero-point ``3.631e9 uJy``:

    .. math::
        m_{\\mathrm{AB}} = -2.5 \\log_{10}\\!\\left(\\frac{f_{\\mu\\mathrm{Jy}}}{3.631 \\times 10^9}\\right).

    Parameters
    ----------
    flux_ujy : float
        Specific flux density in :math:`\\mu\\mathrm{Jy}` (:math:`> 0`).

    Returns
    -------
    float
        AB apparent magnitude :math:`m_{\\mathrm{AB}}`.

    Raises
    ------
    ValueError
        If ``flux_ujy`` is boolean, non-numeric, non-finite, or :math:`\\le 0`.
    """
    f = _require_positive_float(flux_ujy, "flux_ujy")
    ratio = f / AB_ZERO_POINT_UJY
    if ratio >= 1.0e-300:
        mag = -2.5 * math.log10(ratio)
    else:
        mag = 2.5 * (math.log10(AB_ZERO_POINT_UJY) - math.log10(f))
    return 0.0 if mag == 0.0 else mag


def f_nu_cgs_to_f_lambda_cgs_a(
    f_nu_erg_s_cm2_hz: float,
    wavelength_angstrom: float,
) -> float:
    """Convert CGS :math:`f_\\nu` to CGS :math:`f_\\lambda` per Angstrom.

    Applies the exact energy-conserving transformation
    :math:`\\nu f_\\nu = \\lambda f_\\lambda`:

    .. math::
        f_\\lambda = f_\\nu \\frac{c}{\\lambda^2}
        \\quad [\\mathrm{erg\\,s^{-1}\\,cm^{-2}\\,\\AA^{-1}}],

    with :math:`c = 2.99792458 \\times 10^{18}\\,\\mathrm{\\AA\\,s^{-1}}` and
    :math:`\\lambda` in Angstroms (Tokunaga & Vacca 2005).

    Parameters
    ----------
    f_nu_erg_s_cm2_hz : float
        Specific flux density :math:`f_\\nu` in :math:`\\mathrm{erg\\,s^{-1}\\,cm^{-2}\\,Hz^{-1}}` (:math:`> 0`).
    wavelength_angstrom : float
        Wavelength :math:`\\lambda` in Angstroms (:math:`> 0`).

    Returns
    -------
    float
        Specific flux density :math:`f_\\lambda` in :math:`\\mathrm{erg\\,s^{-1}\\,cm^{-2}\\,\\AA^{-1}}`.

    Raises
    ------
    ValueError
        If inputs are boolean, non-numeric, non-finite, :math:`\\le 0`, or overflow ``float``.
    """
    f_nu = _require_positive_float(f_nu_erg_s_cm2_hz, "f_nu_erg_s_cm2_hz")
    lam = _require_positive_float(wavelength_angstrom, "wavelength_angstrom")
    f_lam = (f_nu * (C_ANGSTROM_S / lam)) / lam
    if not math.isfinite(f_lam):
        raise ValueError("f_nu_cgs_to_f_lambda_cgs_a result overflows float64")
    return f_lam


def f_lambda_cgs_a_to_f_nu_cgs(
    f_lambda_erg_s_cm2_a: float,
    wavelength_angstrom: float,
) -> float:
    """Convert CGS :math:`f_\\lambda` per Angstrom to CGS :math:`f_\\nu`.

    Exact round-trip inverse of :func:`f_nu_cgs_to_f_lambda_cgs_a`:

    .. math::
        f_\\nu = f_\\lambda \\frac{\\lambda^2}{c}
        \\quad [\\mathrm{erg\\,s^{-1}\\,cm^{-2}\\,Hz^{-1}}],

    with :math:`c = 2.99792458 \\times 10^{18}\\,\\mathrm{\\AA\\,s^{-1}}` and
    :math:`\\lambda` in Angstroms (Tokunaga & Vacca 2005).

    Parameters
    ----------
    f_lambda_erg_s_cm2_a : float
        Specific flux density :math:`f_\\lambda` in :math:`\\mathrm{erg\\,s^{-1}\\,cm^{-2}\\,\\AA^{-1}}` (:math:`> 0`).
    wavelength_angstrom : float
        Wavelength :math:`\\lambda` in Angstroms (:math:`> 0`).

    Returns
    -------
    float
        Specific flux density :math:`f_\\nu` in :math:`\\mathrm{erg\\,s^{-1}\\,cm^{-2}\\,Hz^{-1}}`.

    Raises
    ------
    ValueError
        If inputs are boolean, non-numeric, non-finite, :math:`\\le 0`, or overflow ``float``.
    """
    f_lam = _require_positive_float(f_lambda_erg_s_cm2_a, "f_lambda_erg_s_cm2_a")
    lam = _require_positive_float(wavelength_angstrom, "wavelength_angstrom")
    f_nu = (f_lam * lam) * (lam / C_ANGSTROM_S)
    if not math.isfinite(f_nu):
        raise ValueError("f_lambda_cgs_a_to_f_nu_cgs result overflows float64")
    return f_nu


def uv_slope_beta_from_two_bands(
    m_ab_1: float,
    lambda1_angstrom: float,
    m_ab_2: float,
    lambda2_angstrom: float,
) -> float:
    """Compute the UV continuum power-law slope :math:`\\beta` from two AB bands.

    For a power-law UV continuum :math:`f_\\lambda \\propto \\lambda^\\beta`
    (equivalently :math:`f_\\nu \\propto \\lambda^{\\beta + 2}`), the AB color
    between two bands at pivot wavelengths :math:`\\lambda_1` and
    :math:`\\lambda_2` satisfies (Dunlop et al. 2012, Eq. 1; Bouwens et al.
    2014, Eq. 1):

    .. math::
        \\beta = \\frac{0.4\\,(m_1 - m_2)}{\\log_{10}(\\lambda_2 / \\lambda_1)} - 2.0
               = -\\frac{0.4\\,(m_1 - m_2)}{\\log_{10}(\\lambda_1 / \\lambda_2)} - 2.0.

    The expression is symmetric under exchanging band 1 and band 2. A flat
    :math:`f_\\nu` spectrum (:math:`m_1 = m_2`) yields exact
    :math:`\\beta = -2.0`; redder spectra (:math:`m_1 > m_2` for
    :math:`\\lambda_1 < \\lambda_2`) yield :math:`\\beta > -2.0`.

    Parameters
    ----------
    m_ab_1 : float
        AB magnitude in band 1.
    lambda1_angstrom : float
        Effective or pivot wavelength of band 1 in Angstroms (:math:`> 0`).
    m_ab_2 : float
        AB magnitude in band 2.
    lambda2_angstrom : float
        Effective or pivot wavelength of band 2 in Angstroms (:math:`> 0`,
        must differ from ``lambda1_angstrom``).

    Returns
    -------
    float
        UV continuum slope :math:`\\beta` (dimensionless).

    Raises
    ------
    ValueError
        If any argument is boolean, non-numeric, non-finite, if either
        wavelength is :math:`\\le 0`, or if ``lambda1_angstrom == lambda2_angstrom``.
    """
    m1 = _require_finite_float(m_ab_1, "m_ab_1")
    lam1 = _require_positive_float(lambda1_angstrom, "lambda1_angstrom")
    m2 = _require_finite_float(m_ab_2, "m_ab_2")
    lam2 = _require_positive_float(lambda2_angstrom, "lambda2_angstrom")
    if lam1 == lam2:
        raise ValueError(
            f"lambda1_angstrom and lambda2_angstrom must differ, both are {lam1!r}"
        )
    if m1 == m2:
        return -2.0
    return (0.4 * (m1 - m2)) / math.log10(lam2 / lam1) - 2.0


def flux_ratio_from_delta_mag(delta_mag: float) -> float:
    """Convert a magnitude difference :math:`\\Delta m = m_1 - m_2` to flux ratio :math:`f_1 / f_2`.

    Applies Pogson's exact relation:

    .. math::
        \\frac{f_1}{f_2} = 10^{-0.4\\,\\Delta m}.

    Parameters
    ----------
    delta_mag : float
        Magnitude difference :math:`\\Delta m = m_1 - m_2`.

    Returns
    -------
    float
        Flux ratio :math:`f_1 / f_2`.

    Raises
    ------
    ValueError
        If ``delta_mag`` is boolean, non-numeric, non-finite, or overflows ``float``.
    """
    dm = _require_finite_float(delta_mag, "delta_mag")
    try:
        ratio = math.pow(10.0, -0.4 * dm)
    except OverflowError as exc:
        raise ValueError(f"delta_mag={delta_mag!r} overflows float64 flux ratio") from exc
    if not math.isfinite(ratio):
        raise ValueError(f"delta_mag={delta_mag!r} overflows float64 flux ratio")
    return ratio


def delta_mag_from_flux_ratio(flux_ratio: float) -> float:
    """Convert a positive flux ratio :math:`f_1 / f_2` to magnitude difference :math:`m_1 - m_2`.

    Exact round-trip inverse of :func:`flux_ratio_from_delta_mag`:

    .. math::
        \\Delta m = m_1 - m_2 = -2.5 \\log_{10}\\!\\left(\\frac{f_1}{f_2}\\right).

    Parameters
    ----------
    flux_ratio : float
        Positive flux ratio :math:`f_1 / f_2` (:math:`> 0`).

    Returns
    -------
    float
        Magnitude difference :math:`\\Delta m = m_1 - m_2`.

    Raises
    ------
    ValueError
        If ``flux_ratio`` is boolean, non-numeric, non-finite, or :math:`\\le 0`.
    """
    r = _require_positive_float(flux_ratio, "flux_ratio")
    dm = -2.5 * math.log10(r)
    return 0.0 if dm == 0.0 else dm


def pivot_wavelength_angstrom(
    wavelengths_angstrom: Sequence[float],
    throughput: Sequence[float],
) -> float:
    """Compute the Tokunaga & Vacca (2005) filter pivot wavelength :math:`\\lambda_{\\mathrm{piv}}`.

    Evaluates

    .. math::
        \\lambda_{\\mathrm{piv}} = \\sqrt{\\frac{\\int T(\\lambda)\\,\\lambda\\,d\\lambda}
                                               {\\int T(\\lambda)\\,\\lambda^{-1}\\,d\\lambda}}

    via composite trapezoidal quadrature on a strictly increasing positive
    wavelength grid. The pivot wavelength is the unique source-independent
    wavelength connecting band-averaged :math:`\\langle f_\\nu \\rangle` and
    :math:`\\langle f_\\lambda \\rangle` via
    :math:`\\langle f_\\lambda \\rangle = \\langle f_\\nu \\rangle\\,c / \\lambda_{\\mathrm{piv}}^2`
    (Tokunaga & Vacca 2005, PASP, 117, 421, Eq. A11).

    For a constant boxcar passband on :math:`[\\lambda_1, \\lambda_2]`, the
    exact continuum value is
    :math:`\\lambda_{\\mathrm{piv}} = \\sqrt{(\\lambda_2^2 - \\lambda_1^2) / (2 \\ln(\\lambda_2 / \\lambda_1))}`.

    Parameters
    ----------
    wavelengths_angstrom : Sequence[float]
        Strictly increasing positive wavelength grid in Angstroms (length :math:`\\ge 2`).
    throughput : Sequence[float]
        Non-negative dimensionless filter transmission :math:`T(\\lambda)` at
        each wavelength (same length as ``wavelengths_angstrom``, with positive
        integrated throughput).

    Returns
    -------
    float
        Filter pivot wavelength :math:`\\lambda_{\\mathrm{piv}}` in Angstroms.

    Raises
    ------
    ValueError
        If sequences have mismatched lengths, length :math:`< 2`, non-finite /
        boolean / non-positive wavelengths, non-monotonic wavelengths, negative
        throughput, or zero integrated throughput.
    """
    lams, trans = _validate_bandpass(wavelengths_angstrom, throughput)
    num = 0.0
    den = 0.0
    for i in range(len(lams) - 1):
        dlam = lams[i + 1] - lams[i]
        num += 0.5 * (trans[i] * lams[i] + trans[i + 1] * lams[i + 1]) * dlam
        den += 0.5 * (trans[i] / lams[i] + trans[i + 1] / lams[i + 1]) * dlam

    if not (math.isfinite(num) and math.isfinite(den)) or num <= 0.0 or den <= 0.0:
        raise ValueError("bandpass throughput integral must be strictly positive and finite")
    return math.sqrt(num / den)


def band_width_equivalent_angstrom(
    wavelengths_angstrom: Sequence[float],
    throughput: Sequence[float],
) -> float:
    """Compute the filter rectangular equivalent width :math:`W_{\\mathrm{eq}}` in Angstroms.

    Evaluates

    .. math::
        W_{\\mathrm{eq}} = \\frac{\\int T(\\lambda)\\,d\\lambda}{\\max(T)}

    via composite trapezoidal quadrature (Tokunaga & Vacca 2005). For a
    constant boxcar passband on :math:`[\\lambda_1, \\lambda_2]`,
    :math:`W_{\\mathrm{eq}} = \\lambda_2 - \\lambda_1` exactly, independent of
    the peak transmission amplitude.

    Parameters
    ----------
    wavelengths_angstrom : Sequence[float]
        Strictly increasing positive wavelength grid in Angstroms (length :math:`\\ge 2`).
    throughput : Sequence[float]
        Non-negative filter transmission :math:`T(\\lambda)` at each wavelength
        (same length as ``wavelengths_angstrom``, with positive integral).

    Returns
    -------
    float
        Filter rectangular equivalent width :math:`W_{\\mathrm{eq}}` in Angstroms.

    Raises
    ------
    ValueError
        If sequences fail bandpass validation or have zero integrated throughput.
    """
    lams, trans = _validate_bandpass(wavelengths_angstrom, throughput)
    peak_t = max(trans)
    if peak_t <= 0.0:
        raise ValueError("bandpass throughput must have a strictly positive maximum")

    integral = 0.0
    for i in range(len(lams) - 1):
        integral += 0.5 * (trans[i] + trans[i + 1]) * (lams[i + 1] - lams[i])

    if not math.isfinite(integral) or integral <= 0.0:
        raise ValueError("bandpass throughput integral must be strictly positive and finite")
    return integral / peak_t


def flux_point_from_ab_mag(ab_mag: float, wavelength_angstrom: float) -> BroadbandFluxPoint:
    """Construct a :class:`BroadbandFluxPoint` from an AB magnitude and wavelength.

    Parameters
    ----------
    ab_mag : float
        AB apparent magnitude :math:`m_{\\mathrm{AB}}`.
    wavelength_angstrom : float
        Reference or pivot wavelength :math:`\\lambda` in Angstroms (:math:`> 0`).

    Returns
    -------
    BroadbandFluxPoint
        Frozen photometric flux bundle with consistent AB mag, :math:`\\mu\\mathrm{Jy}`,
        CGS :math:`f_\\nu`, and CGS :math:`f_\\lambda`.
    """
    m = _require_finite_float(ab_mag, "ab_mag")
    lam = _require_positive_float(wavelength_angstrom, "wavelength_angstrom")
    flux_ujy = ab_mag_to_ujy(m)
    if flux_ujy <= 0.0:
        raise ValueError(f"ab_mag={ab_mag!r} underflows positive float64 flux in uJy")
    f_nu = flux_ujy * UJY_TO_CGS
    if f_nu <= 0.0:
        raise ValueError(f"ab_mag={ab_mag!r} underflows positive float64 CGS f_nu")
    f_lam = f_nu_cgs_to_f_lambda_cgs_a(f_nu, lam)
    return BroadbandFluxPoint(
        wavelength_angstrom=lam,
        ab_mag=m,
        flux_ujy=flux_ujy,
        f_nu_erg_s_cm2_hz=f_nu,
        f_lambda_erg_s_cm2_a=f_lam,
    )


def flux_point_from_ujy(flux_ujy: float, wavelength_angstrom: float) -> BroadbandFluxPoint:
    """Construct a :class:`BroadbandFluxPoint` from a flux in :math:`\\mu\\mathrm{Jy}` and wavelength.

    Parameters
    ----------
    flux_ujy : float
        Specific flux density in :math:`\\mu\\mathrm{Jy}` (:math:`> 0`).
    wavelength_angstrom : float
        Reference or pivot wavelength :math:`\\lambda` in Angstroms (:math:`> 0`).

    Returns
    -------
    BroadbandFluxPoint
        Frozen photometric flux bundle with consistent AB mag, :math:`\\mu\\mathrm{Jy}`,
        CGS :math:`f_\\nu`, and CGS :math:`f_\\lambda`.
    """
    f_ujy = _require_positive_float(flux_ujy, "flux_ujy")
    lam = _require_positive_float(wavelength_angstrom, "wavelength_angstrom")
    ab_mag = ujy_to_ab_mag(f_ujy)
    f_nu = f_ujy * UJY_TO_CGS
    if f_nu <= 0.0:
        raise ValueError(f"flux_ujy={flux_ujy!r} underflows positive float64 CGS f_nu")
    f_lam = f_nu_cgs_to_f_lambda_cgs_a(f_nu, lam)
    return BroadbandFluxPoint(
        wavelength_angstrom=lam,
        ab_mag=ab_mag,
        flux_ujy=f_ujy,
        f_nu_erg_s_cm2_hz=f_nu,
        f_lambda_erg_s_cm2_a=f_lam,
    )


def summarize_bandpass(
    name: str,
    wavelengths_angstrom: Sequence[float],
    throughput: Sequence[float],
) -> PhotometricBandSummary:
    """Compute a frozen :class:`PhotometricBandSummary` for a filter transmission curve.

    Parameters
    ----------
    name : str
        Non-empty filter identifier.
    wavelengths_angstrom : Sequence[float]
        Strictly increasing positive wavelength grid in Angstroms (length :math:`\\ge 2`).
    throughput : Sequence[float]
        Non-negative filter transmission :math:`T(\\lambda)` at each wavelength.

    Returns
    -------
    PhotometricBandSummary
        Frozen summary containing pivot wavelength, equivalent width, peak
        throughput, and wavelength bounds.
    """
    lams, trans = _validate_bandpass(wavelengths_angstrom, throughput)
    piv = pivot_wavelength_angstrom(lams, trans)
    weq = band_width_equivalent_angstrom(lams, trans)
    return PhotometricBandSummary(
        name=name,
        pivot_wavelength_angstrom=piv,
        equivalent_width_angstrom=weq,
        peak_throughput=max(trans),
        lambda_min_angstrom=lams[0],
        lambda_max_angstrom=lams[-1],
    )
