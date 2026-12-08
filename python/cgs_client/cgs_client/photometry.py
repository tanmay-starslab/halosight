"""Pure-Python AB photometry, flux-density, and luminosity conversion utilities.

Zero-dependency, offline utilities for converting between AB magnitudes,
Jansky and CGS spectral flux densities (:math:`f_\\nu` and :math:`f_\\lambda`),
distance moduli, absolute magnitudes, power-law K-corrections, rest-frame
monochromatic luminosities, and UV (1500 Å) star-formation rates without
requiring ``astropy`` or ``scipy``.

All physical constants follow CODATA 2018 / SI 2019 exact CGS values and
IAU 2012/2015 astronomical length definitions.

References
----------
- Oke, J. B., & Gunn, J. E. (1983), ApJ, 266, 713; Fukugita, M., et al. (1996),
  AJ, 111, 1748 (AB magnitude system, :math:`f_{\\nu,0} = 3631\\,\\mathrm{Jy}`).
- Oke, J. B., & Sandage, A. (1968), ApJ, 154, 21; Hogg, D. W., Baldry, I. K.,
  Blanton, M. R., & Eisenstein, D. J. (2002), arXiv:astro-ph/0210394
  (distance modulus, absolute magnitude, and power-law K-correction).
- Kennicutt, R. C. (1998), ARA&A, 36, 189; Madau, P., & Dickinson, M. (2014),
  ARA&A, 52, 415 (rest-frame 1500 Å UV luminosity to SFR calibration and
  Salpeter/Chabrier/Kroupa IMF conversion factors).
"""

from __future__ import annotations

import math
import numbers
from typing import Any

__all__ = [
    "AB_ZERO_POINT_CGS",
    "AB_ZERO_POINT_JY",
    "ANGSTROM_CM",
    "AU_CM",
    "C_ANGSTROM_S",
    "C_CM_S",
    "FOUR_PI_TEN_PC_CM2",
    "IMF_SCALE_CHABRIER",
    "IMF_SCALE_KROUPA",
    "IMF_SCALE_SALPETER",
    "JY_TO_CGS",
    "K_UV_SALPETER_MD14",
    "MPC_CM",
    "PC_CM",
    "TEN_PC_CM",
    "ab_mag_to_flux_jy",
    "apparent_to_absolute_mag",
    "distance_modulus",
    "flam_to_fnu_cgs",
    "flux_jy_to_ab_mag",
    "fnu_to_flam_cgs",
    "m_uv_to_sfr_msun_yr",
    "monochromatic_luminosity_erg_s_hz",
    "powerlaw_k_correction_mag",
]

#: Exact speed of light in vacuum [cm s^-1] (SI 2019 / CODATA 2018).
C_CM_S: float = 2.997_924_58e10

#: Exact Angstrom in centimeters [cm A^-1].
ANGSTROM_CM: float = 1.0e-8

#: Exact speed of light in Angstroms per second [A s^-1] (c / 1e-8 cm A^-1).
C_ANGSTROM_S: float = C_CM_S / ANGSTROM_CM

#: Exact Jansky in CGS spectral flux density [erg s^-1 cm^-2 Hz^-1 Jy^-1].
JY_TO_CGS: float = 1.0e-23

#: Standard AB magnitude reference flux density [Jy] (Oke & Gunn 1983; Fukugita+ 1996).
AB_ZERO_POINT_JY: float = 3631.0

#: Standard AB magnitude reference flux density [erg s^-1 cm^-2 Hz^-1].
AB_ZERO_POINT_CGS: float = AB_ZERO_POINT_JY * JY_TO_CGS

#: Exact astronomical unit [cm] (IAU 2012 Resolution B2).
AU_CM: float = 1.495_978_707e13

#: Parsec [cm] defined as (648000 / pi) au (IAU 2015 Resolution B2).
PC_CM: float = (648_000.0 / math.pi) * AU_CM

#: Megaparsec [cm] (10^6 pc).
MPC_CM: float = 1.0e6 * PC_CM

#: Reference distance of 10 pc in centimeters [cm] for absolute magnitudes.
TEN_PC_CM: float = 10.0 * PC_CM

#: Surface area of a 10 pc sphere [cm^2], 4 * pi * (10 pc)^2.
FOUR_PI_TEN_PC_CM2: float = 4.0 * math.pi * TEN_PC_CM * TEN_PC_CM

#: Madau & Dickinson (2014, ARA&A, 52, 415) 1500 A UV SFR factor for a Salpeter
#: (1955) IMF [M_sun yr^-1 (erg s^-1 Hz^-1)^-1].
K_UV_SALPETER_MD14: float = 1.15e-28

#: Salpeter (1955) IMF reference multiplier relative to Salpeter.
IMF_SCALE_SALPETER: float = 1.0

#: Chabrier (2003) IMF multiplier relative to Salpeter (Madau & Dickinson 2014).
IMF_SCALE_CHABRIER: float = 0.63

#: Kroupa (2001) IMF multiplier relative to Salpeter (Madau & Dickinson 2014).
IMF_SCALE_KROUPA: float = 0.67

#: Mapping of normalized IMF names to multiplicative scale factors relative to Salpeter.
_IMF_SCALES: dict[str, float] = {
    "salpeter": IMF_SCALE_SALPETER,
    "chabrier": IMF_SCALE_CHABRIER,
    "kroupa": IMF_SCALE_KROUPA,
}


def _is_bool_like(value: Any) -> bool:
    return isinstance(value, bool) or type(value).__name__ == "bool_"


def _require_finite_float(value: Any, name: str) -> float:
    if _is_bool_like(value) or not isinstance(value, numbers.Real):
        raise ValueError(f"{name} must be a finite real number, got {type(value).__name__}")
    out = float(value)
    if not math.isfinite(out):
        raise ValueError(f"{name} must be finite, got {value!r}")
    return out


def _validate_non_negative(value: float, name: str) -> float:
    out = _require_finite_float(value, name)
    if out < 0.0:
        raise ValueError(f"{name} must be non-negative, got {value!r}")
    return out


def _validate_positive(value: float, name: str) -> float:
    out = _require_finite_float(value, name)
    if out <= 0.0:
        raise ValueError(f"{name} must be strictly positive, got {value!r}")
    return out


def flux_jy_to_ab_mag(flux_jy: float) -> float:
    """Convert a spectral flux density in Jansky to an AB magnitude.

    Evaluates the standard Oke & Gunn (1983) AB magnitude definition:

    .. math::
        m_{\\mathrm{AB}} = -2.5 \\log_{10}\\!\\left(\\frac{f_\\nu}{3631\\,\\mathrm{Jy}}\\right).

    Parameters
    ----------
    flux_jy : float
        Spectral flux density :math:`f_\\nu` in Jansky (:math:`f_\\nu > 0`).

    Returns
    -------
    float
        AB magnitude :math:`m_{\\mathrm{AB}}`.

    Raises
    ------
    ValueError
        If ``flux_jy`` is not a strictly positive finite real number.
    """
    f_jy = _validate_positive(flux_jy, "flux_jy")
    return -2.5 * math.log10(f_jy / AB_ZERO_POINT_JY) + 0.0


def ab_mag_to_flux_jy(ab_mag: float) -> float:
    """Convert an AB magnitude to a spectral flux density in Jansky.

    Exact inverse of :func:`flux_jy_to_ab_mag`:

    .. math::
        f_\\nu = 3631\\,\\mathrm{Jy} \\cdot 10^{-0.4\\,m_{\\mathrm{AB}}}.

    Parameters
    ----------
    ab_mag : float
        AB magnitude :math:`m_{\\mathrm{AB}}` (any finite real number).

    Returns
    -------
    float
        Spectral flux density :math:`f_\\nu` in Jansky.

    Raises
    ------
    ValueError
        If ``ab_mag`` is not a finite real number or overflows float64.
    """
    m_ab = _require_finite_float(ab_mag, "ab_mag")
    try:
        factor = math.pow(10.0, -0.4 * m_ab)
    except OverflowError as exc:
        raise ValueError(f"ab_mag={m_ab!r} overflows float64 flux density") from exc
    out = AB_ZERO_POINT_JY * factor
    if not math.isfinite(out):
        raise ValueError(f"ab_mag={m_ab!r} overflows float64 flux density")
    return out


def flam_to_fnu_cgs(f_lambda_erg_s_cm2_a: float, wavelength_a: float) -> float:
    """Convert CGS wavelength flux density :math:`f_\\lambda` to frequency flux density :math:`f_\\nu`.

    Uses the exact relation :math:`f_\\nu = f_\\lambda \\lambda^2 / c` with
    :math:`1\\,\\text{\\AA} = 10^{-8}\\,\\mathrm{cm}`:

    .. math::
        f_\\nu\\,[\\mathrm{erg\\,s^{-1}\\,cm^{-2}\\,Hz^{-1}}]
        = f_\\lambda\\,[\\mathrm{erg\\,s^{-1}\\,cm^{-2}\\,\\text{\\AA}^{-1}}]
        \\cdot \\frac{\\lambda_{\\text{\\AA}}^2}{c_{\\text{\\AA}\\,\\mathrm{s}^{-1}}}.

    Parameters
    ----------
    f_lambda_erg_s_cm2_a : float
        Spectral flux density per unit wavelength :math:`f_\\lambda` in
        :math:`\\mathrm{erg\\,s^{-1}\\,cm^{-2}\\,\\text{\\AA}^{-1}}` (any finite real number).
    wavelength_a : float
        Wavelength :math:`\\lambda` in Angstroms (:math:`\\lambda > 0`).

    Returns
    -------
    float
        Spectral flux density per unit frequency :math:`f_\\nu` in
        :math:`\\mathrm{erg\\,s^{-1}\\,cm^{-2}\\,Hz^{-1}}`.

    Raises
    ------
    ValueError
        If inputs are non-finite/non-real, ``wavelength_a <= 0``, or the result overflows float64.
    """
    f_lam = _require_finite_float(f_lambda_erg_s_cm2_a, "f_lambda_erg_s_cm2_a")
    lam_a = _validate_positive(wavelength_a, "wavelength_a")
    out = f_lam * (lam_a / C_ANGSTROM_S) * lam_a
    if not math.isfinite(out):
        raise ValueError(
            f"flam_to_fnu_cgs overflowed float64 for f_lambda={f_lam!r}, wavelength_a={lam_a!r}"
        )
    return out + 0.0


def fnu_to_flam_cgs(f_nu_erg_s_cm2_hz: float, wavelength_a: float) -> float:
    """Convert CGS frequency flux density :math:`f_\\nu` to wavelength flux density :math:`f_\\lambda`.

    Exact inverse of :func:`flam_to_fnu_cgs`:

    .. math::
        f_\\lambda\\,[\\mathrm{erg\\,s^{-1}\\,cm^{-2}\\,\\text{\\AA}^{-1}}]
        = f_\\nu\\,[\\mathrm{erg\\,s^{-1}\\,cm^{-2}\\,Hz^{-1}}]
        \\cdot \\frac{c_{\\text{\\AA}\\,\\mathrm{s}^{-1}}}{\\lambda_{\\text{\\AA}}^2}.

    Parameters
    ----------
    f_nu_erg_s_cm2_hz : float
        Spectral flux density per unit frequency :math:`f_\\nu` in
        :math:`\\mathrm{erg\\,s^{-1}\\,cm^{-2}\\,Hz^{-1}}` (any finite real number).
    wavelength_a : float
        Wavelength :math:`\\lambda` in Angstroms (:math:`\\lambda > 0`).

    Returns
    -------
    float
        Spectral flux density per unit wavelength :math:`f_\\lambda` in
        :math:`\\mathrm{erg\\,s^{-1}\\,cm^{-2}\\,\\text{\\AA}^{-1}}`.

    Raises
    ------
    ValueError
        If inputs are non-finite/non-real, ``wavelength_a <= 0``, or the result overflows float64.
    """
    f_nu = _require_finite_float(f_nu_erg_s_cm2_hz, "f_nu_erg_s_cm2_hz")
    lam_a = _validate_positive(wavelength_a, "wavelength_a")
    out = (f_nu / lam_a) * (C_ANGSTROM_S / lam_a)
    if not math.isfinite(out):
        raise ValueError(
            f"fnu_to_flam_cgs overflowed float64 for f_nu={f_nu!r}, wavelength_a={lam_a!r}"
        )
    return out + 0.0


def distance_modulus(luminosity_distance_mpc: float) -> float:
    """Compute the cosmological distance modulus :math:`\\mu` in magnitudes.

    Evaluates:

    .. math::
        \\mu = 5 \\log_{10}\\!\\left(\\frac{d_L}{10\\,\\mathrm{pc}}\\right)
             = 5 \\log_{10}\\!\\left(d_{L,\\mathrm{Mpc}} \\cdot 10^5\\right).

    Parameters
    ----------
    luminosity_distance_mpc : float
        Luminosity distance :math:`d_L` in megaparsecs (:math:`d_L > 0`).

    Returns
    -------
    float
        Distance modulus :math:`\\mu` in magnitudes (``0.0`` at ``10 pc`` =
        ``1e-5 Mpc``, ``30.0`` at ``10 Mpc``).

    Raises
    ------
    ValueError
        If ``luminosity_distance_mpc`` is not a strictly positive finite real number.
    """
    d_l_mpc = _validate_positive(luminosity_distance_mpc, "luminosity_distance_mpc")
    return 5.0 * math.log10(d_l_mpc * 1.0e5) + 0.0


def apparent_to_absolute_mag(
    apparent_mag: float,
    luminosity_distance_mpc: float,
    *,
    k_corr_mag: float = 0.0,
) -> float:
    """Convert an apparent magnitude to a rest-frame absolute magnitude.

    Follows the Hogg et al. (2002) convention :math:`m = M + \\mu + K`:

    .. math::
        M = m - \\mu(d_L) - K.

    Parameters
    ----------
    apparent_mag : float
        Observed apparent magnitude :math:`m` (any finite real number).
    luminosity_distance_mpc : float
        Luminosity distance :math:`d_L` in megaparsecs (:math:`d_L > 0`).
    k_corr_mag : float, optional
        K-correction :math:`K` in magnitudes (default ``0.0``).

    Returns
    -------
    float
        Rest-frame absolute magnitude :math:`M`.

    Raises
    ------
    ValueError
        If any input is non-finite/non-real or ``luminosity_distance_mpc <= 0``.
    """
    m_app = _require_finite_float(apparent_mag, "apparent_mag")
    mu = distance_modulus(luminosity_distance_mpc)
    k_corr = _require_finite_float(k_corr_mag, "k_corr_mag")
    return m_app - mu - k_corr


def powerlaw_k_correction_mag(redshift: float, alpha_nu: float) -> float:
    """Compute the single-band K-correction for a power-law spectrum :math:`f_\\nu \\propto \\nu^{\\alpha_\\nu}`.

    Evaluates Oke & Sandage (1968) / Hogg et al. (2002):

    .. math::
        K(z) = -2.5\\,(1 + \\alpha_\\nu)\\,\\log_{10}(1 + z).

    Note that :math:`K(z) = 0` identically for :math:`\\alpha_\\nu = -1`
    (equivalently :math:`f_\\lambda \\propto \\lambda^{-1}`) and at :math:`z = 0`.

    Parameters
    ----------
    redshift : float
        Cosmological redshift :math:`z` (:math:`z \\ge 0`).
    alpha_nu : float
        Frequency spectral index :math:`\\alpha_\\nu` in :math:`f_\\nu \\propto \\nu^{\\alpha_\\nu}`
        (any finite real number).

    Returns
    -------
    float
        K-correction :math:`K(z)` in magnitudes.

    Raises
    ------
    ValueError
        If ``redshift < 0`` or either input is non-finite/non-real.
    """
    z = _validate_non_negative(redshift, "redshift")
    alpha = _require_finite_float(alpha_nu, "alpha_nu")
    return -2.5 * (1.0 + alpha) * math.log10(1.0 + z) + 0.0


def monochromatic_luminosity_erg_s_hz(
    flux_jy: float,
    luminosity_distance_mpc: float,
    *,
    redshift: float = 0.0,
) -> float:
    """Compute the rest-frame monochromatic luminosity :math:`L_\\nu` from an observed flux density.

    Evaluates:

    .. math::
        L_\\nu = \\frac{4\\pi\\,d_L^2\\,f_\\nu}{1 + z},

    where the :math:`(1 + z)^{-1}` factor accounts for cosmological bandwidth
    compression between observed and rest-frame frequency intervals
    (:math:`\\Delta\\nu_{\\mathrm{rest}} = (1 + z)\\Delta\\nu_{\\mathrm{obs}}`).

    Parameters
    ----------
    flux_jy : float
        Observed spectral flux density :math:`f_\\nu` in Jansky (:math:`f_\\nu \\ge 0`).
    luminosity_distance_mpc : float
        Luminosity distance :math:`d_L` in megaparsecs (:math:`d_L > 0`).
    redshift : float, optional
        Source redshift :math:`z` (:math:`z \\ge 0`, default ``0.0``).

    Returns
    -------
    float
        Rest-frame monochromatic luminosity :math:`L_\\nu` at
        :math:`\\nu_{\\mathrm{rest}} = (1 + z)\\nu_{\\mathrm{obs}}` in
        :math:`\\mathrm{erg\\,s^{-1}\\,Hz^{-1}}`.

    Raises
    ------
    ValueError
        If ``flux_jy < 0``, ``luminosity_distance_mpc <= 0``, ``redshift < 0``,
        any input is non-finite/non-real, or the result overflows float64.
    """
    f_jy = _validate_non_negative(flux_jy, "flux_jy")
    d_l_mpc = _validate_positive(luminosity_distance_mpc, "luminosity_distance_mpc")
    z = _validate_non_negative(redshift, "redshift")
    d_l_cm = d_l_mpc * MPC_CM
    f_nu_cgs = f_jy * JY_TO_CGS
    out = (4.0 * math.pi * d_l_cm * d_l_cm * f_nu_cgs) / (1.0 + z)
    if not math.isfinite(out):
        raise ValueError(
            f"monochromatic_luminosity_erg_s_hz overflowed float64 for "
            f"flux_jy={f_jy!r}, luminosity_distance_mpc={d_l_mpc!r}, redshift={z!r}"
        )
    return out


def m_uv_to_sfr_msun_yr(m_uv_ab: float, *, imf: str = "chabrier") -> float:
    """Convert a rest-frame 1500 Å absolute AB magnitude :math:`M_{\\mathrm{UV}}` to SFR.

    Converts :math:`M_{\\mathrm{UV}}` to rest-frame monochromatic luminosity
    :math:`L_{\\nu,1500}` at 10 pc using the exact AB zero-point and applies the
    Kennicutt (1998) / Madau & Dickinson (2014, ARA&A, 52, 415, §3.1.2)
    1500 Å UV calibration:

    .. math::
        L_{\\nu,1500} = 4\\pi\\,(10\\,\\mathrm{pc})^2\\,f_{\\nu,0}\\,10^{-0.4\\,M_{\\mathrm{UV}}},

    .. math::
        \\mathrm{SFR}\\,[M_\\odot\\,\\mathrm{yr}^{-1}]
        = s_{\\mathrm{IMF}} \\cdot \\mathcal{K}_{\\mathrm{FUV,Salpeter}} \\cdot L_{\\nu,1500},

    with :math:`\\mathcal{K}_{\\mathrm{FUV,Salpeter}} = 1.15 \\times 10^{-28}\\,
    M_\\odot\\,\\mathrm{yr}^{-1}\\,(\\mathrm{erg\\,s^{-1}\\,Hz^{-1}})^{-1}`
    and IMF conversion factors :math:`s_{\\mathrm{Salpeter}} = 1.0`,
    :math:`s_{\\mathrm{Chabrier}} = 0.63`, and :math:`s_{\\mathrm{Kroupa}} = 0.67`.

    Parameters
    ----------
    m_uv_ab : float
        Rest-frame 1500 Å absolute AB magnitude :math:`M_{\\mathrm{UV}}`
        (any finite real number; typically dust-corrected).
    imf : str, optional
        Initial mass function identifier: ``"chabrier"`` (default), ``"kroupa"``,
        or ``"salpeter"`` (case-insensitive).

    Returns
    -------
    float
        Star-formation rate in :math:`M_\\odot\\,\\mathrm{yr}^{-1}`.

    Raises
    ------
    ValueError
        If ``m_uv_ab`` is not a finite real number, ``imf`` is unsupported,
        or the result overflows float64.
    """
    m_uv = _require_finite_float(m_uv_ab, "m_uv_ab")
    if not isinstance(imf, str):
        raise ValueError(f"imf must be a string ('chabrier', 'kroupa', or 'salpeter'), got {type(imf).__name__}")
    imf_key = imf.strip().lower()
    if imf_key not in _IMF_SCALES:
        supported = ", ".join(sorted(_IMF_SCALES))
        raise ValueError(f"unsupported imf {imf!r}; expected one of: {supported}")
    try:
        flux_scale = math.pow(10.0, -0.4 * m_uv)
    except OverflowError as exc:
        raise ValueError(f"m_uv_ab={m_uv!r} overflows float64 UV luminosity") from exc
    l_nu_1500 = FOUR_PI_TEN_PC_CM2 * AB_ZERO_POINT_CGS * flux_scale
    out = _IMF_SCALES[imf_key] * K_UV_SALPETER_MD14 * l_nu_1500
    if not math.isfinite(out):
        raise ValueError(f"m_uv_ab={m_uv!r} overflows float64 SFR")
    return out
