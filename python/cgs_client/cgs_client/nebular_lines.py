"""Pure-Python nebular emission-line BPT, strong-line metallicity, and SFR diagnostics.

Zero-dependency, offline utilities for optical nebular emission-line
classification on the Baldwin-Phillips-Terlevich (BPT-NII) diagram,
Pettini & Pagel (2004) strong-line gas-phase oxygen abundance
:math:`12 + \\log(\\mathrm{O/H})` calibrations, and H\\ :math:`\\alpha`
star-formation-rate calibrations.

References
----------
- Baldwin, J. A., Phillips, M. M., & Terlevich, R. (1981), PASP, 93, 5
  (BPT emission-line classification diagram).
- Kewley, L. J., Dopita, M. A., Sutherland, R. S., Heisler, C. A., &
  Trevena, J. (2001), ApJ, 556, 121 (extreme starburst demarcation line).
- Kauffmann, G., et al. (2003), MNRAS, 346, 1055 (empirical pure
  star-forming demarcation line).
- Kewley, L. J., Groves, B., Kauffmann, G., & Heckman, T. (2006), MNRAS,
  372, 961 (composite and AGN classification scheme).
- Pettini, M., & Pagel, B. E. J. (2004), MNRAS, 348, L59 (O3N2 and N2
  strong-line oxygen abundance calibrations).
- Asplund, M., Grevesse, N., Sauval, A. J., & Scott, P. (2009), ARA&A,
  47, 481 (solar photospheric oxygen abundance :math:`12 + \\log(\\mathrm{O/H})_\\odot = 8.69`).
- Kennicutt, R. C., Jr. (1998), ARA&A, 36, 189 (Salpeter IMF H\\ :math:`\\alpha`
  SFR calibration).
- Murphy, E. J., et al. (2011), ApJ, 737, 67 (Chabrier/Kroupa IMF
  H\\ :math:`\\alpha` SFR calibration).
"""

from __future__ import annotations

import math
import numbers
from typing import Any

__all__ = [
    "BPT_CLASSIFICATIONS",
    "KAUFFMANN03_NII_ASYMPTOTE",
    "KEWLEY01_NII_ASYMPTOTE",
    "SFR_HALPHA_COEFF_CHABRIER",
    "SFR_HALPHA_COEFF_SALPETER",
    "SOLAR_OXYGEN_ABUNDANCE",
    "classify_bpt_nii",
    "kauffmann03_nii_demarcation",
    "kewley01_nii_demarcation",
    "pp04_n2_metallicity",
    "pp04_o3n2_metallicity",
    "sfr_halpha_msun_yr",
]

#: Vertical asymptote of the Kewley et al. (2001) extreme starburst line in log([N II]/Halpha).
KEWLEY01_NII_ASYMPTOTE: float = 0.47

#: Vertical asymptote of the Kauffmann et al. (2003) pure star-forming line in log([N II]/Halpha).
KAUFFMANN03_NII_ASYMPTOTE: float = 0.05

#: Canonical BPT-NII region labels returned by :func:`classify_bpt_nii`.
BPT_CLASSIFICATIONS: tuple[str, ...] = ("star_forming", "composite", "agn")

#: Solar photospheric oxygen abundance 12 + log(O/H)_sun (Asplund et al. 2009).
SOLAR_OXYGEN_ABUNDANCE: float = 8.69

#: Kennicutt (1998) Salpeter IMF Halpha SFR coefficient [M_sun yr^-1 (erg s^-1)^-1].
SFR_HALPHA_COEFF_SALPETER: float = 7.9e-42

#: Murphy et al. (2011) / Chabrier IMF Halpha SFR coefficient [M_sun yr^-1 (erg s^-1)^-1].
SFR_HALPHA_COEFF_CHABRIER: float = 5.37e-42


def _is_bool_like(value: Any) -> bool:
    return isinstance(value, bool) or type(value).__name__ == "bool_"


def _require_finite_float(value: Any, name: str) -> float:
    if _is_bool_like(value) or not isinstance(value, numbers.Real):
        raise ValueError(f"{name} must be a finite real number, got {type(value).__name__}")
    out = float(value)
    if not math.isfinite(out):
        raise ValueError(f"{name} must be finite, got {value!r}")
    return out


def _validate_non_negative(value: Any, name: str) -> float:
    out = _require_finite_float(value, name)
    if out < 0.0:
        raise ValueError(f"{name} must be non-negative, got {value!r}")
    return out


def kewley01_nii_demarcation(log_nii_ha: float) -> float:
    """Kewley et al. (2001) extreme starburst demarcation line on the BPT-NII diagram.

    Evaluates Eq. (5) of Kewley et al. (2001, ApJ, 556, 121):

    .. math::

        \\log([\\mathrm{O\\,III}]\\lambda5007 / \\mathrm{H}\\beta)
        = \\frac{0.61}{\\log([\\mathrm{N\\,II}]\\lambda6584 / \\mathrm{H}\\alpha) - 0.47}
        + 1.19

    Parameters
    ----------
    log_nii_ha : float
        Decimal logarithm of the flux ratio ``[N II] 6584 / Halpha``.
        Must be strictly less than ``0.47`` (the vertical asymptote).

    Returns
    -------
    float
        Demarcation threshold in ``log([O III] 5007 / Hbeta)``.

    Raises
    ------
    ValueError
        If ``log_nii_ha`` is boolean, non-finite, or ``>= 0.47``.
    """
    x = _require_finite_float(log_nii_ha, "log_nii_ha")
    if x >= KEWLEY01_NII_ASYMPTOTE:
        raise ValueError(
            f"log_nii_ha must be strictly less than {KEWLEY01_NII_ASYMPTOTE} "
            f"(Kewley+01 vertical asymptote), got {log_nii_ha!r}"
        )
    result = 0.61 / (x - KEWLEY01_NII_ASYMPTOTE) + 1.19
    if not math.isfinite(result):
        raise ValueError(f"kewley01_nii_demarcation overflowed for log_nii_ha={log_nii_ha!r}")
    return result


def kauffmann03_nii_demarcation(log_nii_ha: float) -> float:
    """Kauffmann et al. (2003) pure star-forming demarcation line on the BPT-NII diagram.

    Evaluates Eq. (1) of Kauffmann et al. (2003, MNRAS, 346, 1055):

    .. math::

        \\log([\\mathrm{O\\,III}]\\lambda5007 / \\mathrm{H}\\beta)
        = \\frac{0.61}{\\log([\\mathrm{N\\,II}]\\lambda6584 / \\mathrm{H}\\alpha) - 0.05}
        + 1.30

    Parameters
    ----------
    log_nii_ha : float
        Decimal logarithm of the flux ratio ``[N II] 6584 / Halpha``.
        Must be strictly less than ``0.05`` (the vertical asymptote).

    Returns
    -------
    float
        Demarcation threshold in ``log([O III] 5007 / Hbeta)``.

    Raises
    ------
    ValueError
        If ``log_nii_ha`` is boolean, non-finite, or ``>= 0.05``.
    """
    x = _require_finite_float(log_nii_ha, "log_nii_ha")
    if x >= KAUFFMANN03_NII_ASYMPTOTE:
        raise ValueError(
            f"log_nii_ha must be strictly less than {KAUFFMANN03_NII_ASYMPTOTE} "
            f"(Kauffmann+03 vertical asymptote), got {log_nii_ha!r}"
        )
    result = 0.61 / (x - KAUFFMANN03_NII_ASYMPTOTE) + 1.30
    if not math.isfinite(result):
        raise ValueError(f"kauffmann03_nii_demarcation overflowed for log_nii_ha={log_nii_ha!r}")
    return result


def classify_bpt_nii(log_nii_ha: float, log_oiii_hb: float) -> str:
    """Classify a spectrum on the BPT ``[N II]/Halpha`` vs ``[O III]/Hbeta`` diagram.

    Follows Kewley et al. (2006, MNRAS, 372, 961) combining the
    Kauffmann et al. (2003) pure star-forming boundary and the
    Kewley et al. (2001) extreme starburst boundary:

    - ``"agn"``: ``log_nii_ha >= 0.47`` or ``log_oiii_hb > kewley01_nii_demarcation(log_nii_ha)``.
    - ``"composite"``: below or on Kewley+01, and either ``log_nii_ha >= 0.05``
      or ``log_oiii_hb > kauffmann03_nii_demarcation(log_nii_ha)``.
    - ``"star_forming"``: ``log_nii_ha < 0.05`` and below or on both Kauffmann+03
      and Kewley+01.

    Handles the vertical asymptotes at ``log_nii_ha = 0.05`` and ``0.47``
    cleanly without division by zero.

    Parameters
    ----------
    log_nii_ha : float
        ``log10([N II] 6584 / Halpha)``.
    log_oiii_hb : float
        ``log10([O III] 5007 / Hbeta)``.

    Returns
    -------
    str
        One of ``"star_forming"``, ``"composite"``, or ``"agn"``.

    Raises
    ------
    ValueError
        If either input is boolean or non-finite.
    """
    x = _require_finite_float(log_nii_ha, "log_nii_ha")
    y = _require_finite_float(log_oiii_hb, "log_oiii_hb")

    if x >= KEWLEY01_NII_ASYMPTOTE:
        return "agn"
    if y > kewley01_nii_demarcation(x):
        return "agn"

    if x >= KAUFFMANN03_NII_ASYMPTOTE:
        return "composite"
    if y > kauffmann03_nii_demarcation(x):
        return "composite"

    return "star_forming"


def pp04_o3n2_metallicity(log_oiii_hb: float, log_nii_ha: float) -> float:
    """Pettini & Pagel (2004) O3N2 strong-line oxygen abundance ``12 + log(O/H)``.

    Evaluates Eq. (3) of Pettini & Pagel (2004, MNRAS, 348, L59):

    .. math::

        \\mathrm{O3N2} = \\log([\\mathrm{O\\,III}]\\lambda5007 / \\mathrm{H}\\beta)
        - \\log([\\mathrm{N\\,II}]\\lambda6584 / \\mathrm{H}\\alpha)

        12 + \\log(\\mathrm{O/H}) = 8.73 - 0.32 \\times \\mathrm{O3N2}

    Empirically calibrated over ``-1.0 < O3N2 < 1.9`` (approximately
    ``8.12 < 12 + log(O/H) < 9.05``) with a 1-sigma scatter of ~0.14 dex.

    Parameters
    ----------
    log_oiii_hb : float
        ``log10([O III] 5007 / Hbeta)``.
    log_nii_ha : float
        ``log10([N II] 6584 / Halpha)``.

    Returns
    -------
    float
        Gas-phase oxygen abundance ``12 + log(O/H)``.

    Raises
    ------
    ValueError
        If either input is boolean or non-finite.
    """
    o3 = _require_finite_float(log_oiii_hb, "log_oiii_hb")
    n2 = _require_finite_float(log_nii_ha, "log_nii_ha")
    result = 8.73 - 0.32 * (o3 - n2)
    if not math.isfinite(result):
        raise ValueError(
            f"pp04_o3n2_metallicity overflowed for log_oiii_hb={log_oiii_hb!r}, log_nii_ha={log_nii_ha!r}"
        )
    return result


def pp04_n2_metallicity(log_nii_ha: float, *, method: str = "cubic") -> float:
    """Pettini & Pagel (2004) N2 strong-line oxygen abundance ``12 + log(O/H)``.

    Evaluates Eqs. (1) and (2) of Pettini & Pagel (2004, MNRAS, 348, L59)
    where :math:`N2 = \\log([\\mathrm{N\\,II}]\\lambda6584 / \\mathrm{H}\\alpha)`:

    - ``method="linear"`` (Eq. 1):
      ``12 + log(O/H) = 8.90 + 0.57 * N2``
    - ``method="cubic"`` (Eq. 2, default):
      ``12 + log(O/H) = 9.37 + 2.03 * N2 + 1.26 * N2**2 + 0.32 * N2**3``

    Empirically calibrated over ``-2.5 < N2 < -0.3`` (1-sigma scatter ~0.18 dex).

    Parameters
    ----------
    log_nii_ha : float
        ``log10([N II] 6584 / Halpha)``.
    method : str, optional
        Polynomial calibration order: ``"cubic"`` (default) or ``"linear"``.

    Returns
    -------
    float
        Gas-phase oxygen abundance ``12 + log(O/H)``.

    Raises
    ------
    ValueError
        If ``log_nii_ha`` is boolean or non-finite, or if ``method`` is not
        ``"cubic"`` or ``"linear"``.
    """
    n2 = _require_finite_float(log_nii_ha, "log_nii_ha")
    if not isinstance(method, str):
        raise ValueError(f"method must be 'cubic' or 'linear', got {type(method).__name__}")
    key = method.strip().lower()
    if key == "linear":
        result = 8.90 + 0.57 * n2
    elif key == "cubic":
        result = 9.37 + n2 * (2.03 + n2 * (1.26 + 0.32 * n2))
    else:
        raise ValueError(f"Unknown PP04 N2 calibration method {method!r}; expected 'cubic' or 'linear'")
    if not math.isfinite(result):
        raise ValueError(f"pp04_n2_metallicity overflowed for log_nii_ha={log_nii_ha!r}, method={method!r}")
    return result


def sfr_halpha_msun_yr(l_halpha_erg_s: float, *, imf: str = "chabrier") -> float:
    """Star-formation rate [M_sun yr^-1] from dust-corrected Halpha luminosity.

    Uses standard literature calibrations:

    - ``imf="chabrier"`` (default): Murphy et al. (2011, ApJ, 737, 67),
      ``SFR = 5.37e-42 * L_Halpha``
    - ``imf="salpeter"``: Kennicutt (1998, ARA&A, 36, 189),
      ``SFR = 7.9e-42 * L_Halpha``

    Parameters
    ----------
    l_halpha_erg_s : float
        Dust-corrected H\\ :math:`\\alpha` luminosity in ``erg s^-1`` (non-negative).
    imf : str, optional
        Initial mass function calibration: ``"chabrier"`` (default) or
        ``"salpeter"``.

    Returns
    -------
    float
        Star-formation rate in ``M_sun yr^-1``.

    Raises
    ------
    ValueError
        If ``l_halpha_erg_s`` is boolean, non-finite, or negative, or if
        ``imf`` is not ``"chabrier"`` or ``"salpeter"``.
    """
    lum = _validate_non_negative(l_halpha_erg_s, "l_halpha_erg_s")
    if not isinstance(imf, str):
        raise ValueError(f"imf must be 'chabrier' or 'salpeter', got {type(imf).__name__}")
    key = imf.strip().lower()
    if key == "chabrier":
        return SFR_HALPHA_COEFF_CHABRIER * lum
    if key == "salpeter":
        return SFR_HALPHA_COEFF_SALPETER * lum
    raise ValueError(f"Unknown IMF {imf!r}; expected 'chabrier' or 'salpeter'")
