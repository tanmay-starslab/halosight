"""Pure-Python optical & JWST high-z nebular emission-line diagnostics.

Zero-dependency, offline utilities implementing canonical rest-optical and
high-redshift JWST nebular emission-line classification diagrams, ionization
indices, and strong-line gas-phase metallicity calibrations without requiring
``astropy``, ``numpy``, or ``scipy``:

- **Baldwin, Phillips & Terlevich (1981)**, PASP, 93, 5 (BPT ``[N II]/Halpha``
  vs ``[O III]/Hbeta`` excitation diagnostic diagram).
- **Veilleux & Osterbrock (1987)**, ApJS, 63, 295 (VO87 ``[S II]/Halpha``
  diagnostic diagram).
- **Kewley et al. (2001)**, ApJ, 556, 121, Eqs. 5 & 6 (theoretical extreme
  starburst upper envelopes for the ``[N II]`` and ``[S II]`` diagrams).
- **Kauffmann et al. (2003)**, MNRAS, 346, 1055, Eq. 1 (empirical SDSS pure
  star-forming demarcation line on the ``[N II]`` BPT diagram).
- **Kewley et al. (2006)**, MNRAS, 372, 961, Eq. 7 (composite/AGN scheme and
  ``[S II]`` Seyfert/LINER demarcation line).
- **Pettini & Pagel (2004)**, MNRAS, 348, L59, Eq. 3 (``O3N2`` strong-line
  gas-phase oxygen abundance calibration).
- **Pagel et al. (1979)**, MNRAS, 189, 95 (:math:`R_{23}` metallicity-sensitive
  ratio and :math:`O_{32}` ionization-parameter proxy).
- **Curti et al. (2017)**, MNRAS, 465, 1384, Table 4 (empirical direct-:math:`T_e`
  strong-line metallicity polynomials for ``R2``, ``R3``, ``O32``, ``R23``,
  ``N2``, and ``O3N2``).
- **Backhaus et al. (2022)**, ApJ, 926, 161, Eq. 1 (JWST/high-:math:`z` OHNO
  ``[O III]/Hbeta`` vs ``[Ne III]/[O II]`` AGN demarcation line).
"""

from __future__ import annotations

import math
from dataclasses import dataclass
from typing import Any

__all__ = [
    "BACKHAUS22_OHNO_ASYMPTOTE",
    "BACKHAUS22_OHNO_DENOM_OFFSET",
    "BACKHAUS22_OHNO_DENOM_SLOPE",
    "BACKHAUS22_OHNO_NUMERATOR",
    "BACKHAUS22_OHNO_OFFSET",
    "BPT_NII_CLASSES",
    "CURTI17_OH12_MAX",
    "CURTI17_OH12_MIN",
    "CURTI17_O3N2_INVERT_OH12_MIN",
    "CURTI17_POLYNOMIALS",
    "CURTI17_SOLAR_OH12",
    "KAUFFMANN03_NII_ASYMPTOTE",
    "KEWLEY01_NII_ASYMPTOTE",
    "KEWLEY01_SII_ASYMPTOTE",
    "KEWLEY06_SII_MIN_LOG_RATIO",
    "KEWLEY06_SII_OFFSET",
    "KEWLEY06_SII_SLOPE",
    "OHNO_CLASSES",
    "PP04_O3N2_INTERCEPT",
    "PP04_O3N2_SLOPE",
    "VO87_SII_CLASSES",
    "BPTNiiDiagnostic",
    "NebularLineIndices",
    "OHNOHighZDiagnostic",
    "backhaus22_ohno_agn_limit",
    "classify_nii_bpt",
    "classify_ohno_agn",
    "classify_sii_vo87",
    "curti17_log10_ratio",
    "curti17_o3n2_metallicity_oh12",
    "evaluate_nii_bpt",
    "evaluate_ohno_diagnostic",
    "evaluate_oxygen_indices",
    "kauffmann03_nii_bpt_limit",
    "kewley01_nii_bpt_limit",
    "kewley01_sii_bpt_limit",
    "kewley06_sii_seyfert_liner_limit",
    "o32_index",
    "pp04_o3n2_metallicity_oh12",
    "r23_index",
]

#: Vertical asymptote of the Kauffmann et al. (2003, Eq. 1) pure star-forming line.
KAUFFMANN03_NII_ASYMPTOTE: float = 0.05

#: Vertical asymptote of the Kewley et al. (2001, Eq. 5) extreme starburst [N II] line.
KEWLEY01_NII_ASYMPTOTE: float = 0.47

#: Vertical asymptote of the Kewley et al. (2001, Eq. 6) extreme starburst [S II] line.
KEWLEY01_SII_ASYMPTOTE: float = 0.32

#: Kewley et al. (2006, Eq. 7) [S II] Seyfert/LINER divider parameters.
KEWLEY06_SII_SLOPE: float = 1.89
KEWLEY06_SII_OFFSET: float = 0.76
KEWLEY06_SII_MIN_LOG_RATIO: float = -0.31

#: Pettini & Pagel (2004, Eq. 3) O3N2 metallicity calibration constants.
PP04_O3N2_INTERCEPT: float = 8.73
PP04_O3N2_SLOPE: float = -0.32

#: Backhaus et al. (2022, Eq. 1) OHNO AGN demarcation constants.
BACKHAUS22_OHNO_NUMERATOR: float = 0.35
BACKHAUS22_OHNO_DENOM_SLOPE: float = 2.8
BACKHAUS22_OHNO_DENOM_OFFSET: float = 0.8
BACKHAUS22_OHNO_OFFSET: float = 0.64
#: Vertical asymptote of Backhaus+22 Eq. 1: 0.8 / 2.8 = 2/7.
BACKHAUS22_OHNO_ASYMPTOTE: float = BACKHAUS22_OHNO_DENOM_OFFSET / BACKHAUS22_OHNO_DENOM_SLOPE

#: Curti et al. (2017, MNRAS, 465, 1384, Table 4) reference solar abundance & valid range.
CURTI17_SOLAR_OH12: float = 8.69
CURTI17_OH12_MIN: float = 7.60
CURTI17_OH12_MAX: float = 8.85
#: Lower bound for monotonic inversion of the Curti+17 quadratic O3N2 calibration.
CURTI17_O3N2_INVERT_OH12_MIN: float = 7.65

#: Curti et al. (2017, Table 4) polynomial coefficients (c0, c1, ...) in x = OH12 - 8.69.
CURTI17_POLYNOMIALS: dict[str, tuple[float, ...]] = {
    "R2": (0.418, -0.961, -3.505, -1.949),
    "R3": (-0.277, -3.549, -3.593, -0.981),
    "O32": (-0.691, -2.944, -1.308),
    "R23": (0.527, -1.569, -1.652, -0.421),
    "N2": (-0.489, 1.513, -2.554, -5.293, -2.867),
    "O3N2": (0.281, -4.765, -2.268),
}

#: Valid classification labels for each nebular diagnostic diagram.
BPT_NII_CLASSES: tuple[str, ...] = ("star_forming", "composite", "agn")
VO87_SII_CLASSES: tuple[str, ...] = ("star_forming", "seyfert", "liner")
OHNO_CLASSES: tuple[str, ...] = ("star_forming", "agn")


# ---------------------------------------------------------------------------
# Strict numeric validation helpers
# ---------------------------------------------------------------------------


def _is_bool_like(value: Any) -> bool:
    return isinstance(value, bool) or type(value).__name__ == "bool_"


def _require_finite_float(value: Any, name: str) -> float:
    if _is_bool_like(value) or not isinstance(value, (int, float)):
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


def _eval_horner(coeffs: tuple[float, ...], x: float) -> float:
    acc = 0.0
    for c in reversed(coeffs):
        acc = acc * x + c
    return acc


# ---------------------------------------------------------------------------
# Frozen diagnostic dataclasses
# ---------------------------------------------------------------------------


@dataclass(frozen=True)
class BPTNiiDiagnostic:
    """Immutable summary of a BPT ``[N II]/Halpha`` vs ``[O III]/Hbeta`` evaluation.

    Attributes
    ----------
    log10_nii_ha:
        :math:`\\log_{10}([\\mathrm{N\\,II}]\\,\\lambda 6584 / \\mathrm{H}\\alpha)`.
    log10_oiii_hb:
        :math:`\\log_{10}([\\mathrm{O\\,III}]\\,\\lambda 5007 / \\mathrm{H}\\beta)`.
    classification:
        BPT-NII excitation class: ``"star_forming"``, ``"composite"``, or ``"agn"``.
    kauffmann03_limit:
        Kauffmann et al. (2003) pure star-forming threshold at ``log10_nii_ha``,
        or ``None`` when ``log10_nii_ha >= 0.05``.
    kewley01_limit:
        Kewley et al. (2001) extreme starburst threshold at ``log10_nii_ha``,
        or ``None`` when ``log10_nii_ha >= 0.47``.
    pp04_oh12:
        Pettini & Pagel (2004) O3N2 oxygen abundance :math:`12 + \\log_{10}(\\mathrm{O/H})`.
    """

    log10_nii_ha: float
    log10_oiii_hb: float
    classification: str
    kauffmann03_limit: float | None
    kewley01_limit: float | None
    pp04_oh12: float

    def __post_init__(self) -> None:
        _require_finite_float(self.log10_nii_ha, "log10_nii_ha")
        _require_finite_float(self.log10_oiii_hb, "log10_oiii_hb")
        if self.classification not in BPT_NII_CLASSES:
            raise ValueError(f"classification must be one of {BPT_NII_CLASSES}, got {self.classification!r}")
        if self.kauffmann03_limit is not None:
            _require_finite_float(self.kauffmann03_limit, "kauffmann03_limit")
        if self.kewley01_limit is not None:
            _require_finite_float(self.kewley01_limit, "kewley01_limit")
        _require_finite_float(self.pp04_oh12, "pp04_oh12")


@dataclass(frozen=True)
class OHNOHighZDiagnostic:
    """Immutable summary of a Backhaus et al. (2022) high-z OHNO evaluation.

    Attributes
    ----------
    log10_neiii_oii:
        :math:`\\log_{10}([\\mathrm{Ne\\,III}]\\,\\lambda 3869 / [\\mathrm{O\\,II}]\\,\\lambda 3727)`.
    log10_oiii_hb:
        :math:`\\log_{10}([\\mathrm{O\\,III}]\\,\\lambda 5007 / \\mathrm{H}\\beta)`.
    classification:
        OHNO excitation class: ``"star_forming"`` or ``"agn"``.
    backhaus22_limit:
        Backhaus et al. (2022, Eq. 1) AGN demarcation threshold at
        ``log10_neiii_oii``, or ``None`` when ``2.8 * log10_neiii_oii >= 0.8``.
    """

    log10_neiii_oii: float
    log10_oiii_hb: float
    classification: str
    backhaus22_limit: float | None

    def __post_init__(self) -> None:
        _require_finite_float(self.log10_neiii_oii, "log10_neiii_oii")
        _require_finite_float(self.log10_oiii_hb, "log10_oiii_hb")
        if self.classification not in OHNO_CLASSES:
            raise ValueError(f"classification must be one of {OHNO_CLASSES}, got {self.classification!r}")
        if self.backhaus22_limit is not None:
            _require_finite_float(self.backhaus22_limit, "backhaus22_limit")


@dataclass(frozen=True)
class NebularLineIndices:
    """Immutable summary of Pagel et al. (1979) oxygen strong-line indices.

    Attributes
    ----------
    r23:
        Linear :math:`R_{23} = ([\\mathrm{O\\,II}]_{3727} + [\\mathrm{O\\,III}]_{4959,5007}) / \\mathrm{H}\\beta`.
    log10_r23:
        Decimal logarithm :math:`\\log_{10}(R_{23})`.
    o32:
        Linear ionization-parameter proxy :math:`O_{32} = [\\mathrm{O\\,III}]_{4959,5007} / [\\mathrm{O\\,II}]_{3727}`.
    log10_o32:
        Decimal logarithm :math:`\\log_{10}(O_{32})`.
    """

    r23: float
    log10_r23: float
    o32: float
    log10_o32: float

    def __post_init__(self) -> None:
        _validate_positive(self.r23, "r23")
        _require_finite_float(self.log10_r23, "log10_r23")
        _validate_positive(self.o32, "o32")
        _require_finite_float(self.log10_o32, "log10_o32")


# ---------------------------------------------------------------------------
# BPT [N II] & VO87 [S II] excitation diagnostics
# ---------------------------------------------------------------------------


def kauffmann03_nii_bpt_limit(log10_nii_ha: float) -> float:
    """Kauffmann et al. (2003, Eq. 1) pure star-forming BPT-NII upper envelope.

    Computes the empirical SDSS demarcation curve on the Baldwin, Phillips &
    Terlevich (1981) ``[N II]/Halpha`` vs ``[O III]/Hbeta`` diagram
    (Kauffmann et al. 2003, MNRAS, 346, 1055, Eq. 1):

    .. math::

        \\log_{10}([\\mathrm{O\\,III}]/\\mathrm{H}\\beta)
        = \\frac{0.61}{\\log_{10}([\\mathrm{N\\,II}]/\\mathrm{H}\\alpha) - 0.05} + 1.30

    Parameters
    ----------
    log10_nii_ha : float
        :math:`\\log_{10}([\\mathrm{N\\,II}]\\,\\lambda 6584 / \\mathrm{H}\\alpha)`.
        Must be strictly less than ``0.05`` (the vertical asymptote).

    Returns
    -------
    float
        Demarcation threshold in :math:`\\log_{10}([\\mathrm{O\\,III}]/\\mathrm{H}\\beta)`.

    Raises
    ------
    ValueError
        If ``log10_nii_ha`` is boolean, non-finite, or ``>= 0.05``.
    """
    x = _require_finite_float(log10_nii_ha, "log10_nii_ha")
    if x >= KAUFFMANN03_NII_ASYMPTOTE:
        raise ValueError(
            f"log10_nii_ha must be strictly less than {KAUFFMANN03_NII_ASYMPTOTE} "
            f"(Kauffmann+03 vertical asymptote), got {log10_nii_ha!r}"
        )
    result = 0.61 / (x - KAUFFMANN03_NII_ASYMPTOTE) + 1.30
    if not math.isfinite(result):
        raise ValueError(f"kauffmann03_nii_bpt_limit overflowed for log10_nii_ha={log10_nii_ha!r}")
    return result


def kewley01_nii_bpt_limit(log10_nii_ha: float) -> float:
    """Kewley et al. (2001, Eq. 5) extreme starburst BPT-NII upper envelope.

    Computes the theoretical maximum starburst demarcation line on the
    ``[N II]/Halpha`` vs ``[O III]/Hbeta`` diagram
    (Kewley et al. 2001, ApJ, 556, 121, Eq. 5):

    .. math::

        \\log_{10}([\\mathrm{O\\,III}]/\\mathrm{H}\\beta)
        = \\frac{0.61}{\\log_{10}([\\mathrm{N\\,II}]/\\mathrm{H}\\alpha) - 0.47} + 1.19

    Parameters
    ----------
    log10_nii_ha : float
        :math:`\\log_{10}([\\mathrm{N\\,II}]\\,\\lambda 6584 / \\mathrm{H}\\alpha)`.
        Must be strictly less than ``0.47`` (the vertical asymptote).

    Returns
    -------
    float
        Demarcation threshold in :math:`\\log_{10}([\\mathrm{O\\,III}]/\\mathrm{H}\\beta)`.

    Raises
    ------
    ValueError
        If ``log10_nii_ha`` is boolean, non-finite, or ``>= 0.47``.
    """
    x = _require_finite_float(log10_nii_ha, "log10_nii_ha")
    if x >= KEWLEY01_NII_ASYMPTOTE:
        raise ValueError(
            f"log10_nii_ha must be strictly less than {KEWLEY01_NII_ASYMPTOTE} "
            f"(Kewley+01 vertical asymptote), got {log10_nii_ha!r}"
        )
    result = 0.61 / (x - KEWLEY01_NII_ASYMPTOTE) + 1.19
    if not math.isfinite(result):
        raise ValueError(f"kewley01_nii_bpt_limit overflowed for log10_nii_ha={log10_nii_ha!r}")
    return result


def classify_nii_bpt(log10_nii_ha: float, log10_oiii_hb: float) -> str:
    """Classify a galaxy spectrum on the BPT ``[N II]/Halpha`` diagram.

    Combines the Kauffmann et al. (2003, MNRAS, 346, 1055) empirical pure
    star-forming envelope and the Kewley et al. (2001, ApJ, 556, 121) extreme
    starburst line following Kewley et al. (2006, MNRAS, 372, 961):

    - ``"agn"``: ``log10_nii_ha >= 0.47`` or
      ``log10_oiii_hb > kewley01_nii_bpt_limit(log10_nii_ha)``.
    - ``"composite"``: on or below Kewley+01, and either ``log10_nii_ha >= 0.05``
      or ``log10_oiii_hb > kauffmann03_nii_bpt_limit(log10_nii_ha)``.
    - ``"star_forming"``: ``log10_nii_ha < 0.05`` and on or below Kauffmann+03.

    Parameters
    ----------
    log10_nii_ha : float
        :math:`\\log_{10}([\\mathrm{N\\,II}]\\,\\lambda 6584 / \\mathrm{H}\\alpha)`.
    log10_oiii_hb : float
        :math:`\\log_{10}([\\mathrm{O\\,III}]\\,\\lambda 5007 / \\mathrm{H}\\beta)`.

    Returns
    -------
    str
        One of ``"star_forming"``, ``"composite"``, or ``"agn"``.

    Raises
    ------
    ValueError
        If either input is boolean or non-finite.
    """
    x = _require_finite_float(log10_nii_ha, "log10_nii_ha")
    y = _require_finite_float(log10_oiii_hb, "log10_oiii_hb")

    if x >= KEWLEY01_NII_ASYMPTOTE:
        return "agn"
    if y > kewley01_nii_bpt_limit(x):
        return "agn"

    if x >= KAUFFMANN03_NII_ASYMPTOTE:
        return "composite"
    if y > kauffmann03_nii_bpt_limit(x):
        return "composite"

    return "star_forming"


def kewley01_sii_bpt_limit(log10_sii_ha: float) -> float:
    """Kewley et al. (2001, Eq. 6) extreme starburst VO87 ``[S II]`` upper envelope.

    Computes the maximum starburst line on the Veilleux & Osterbrock (1987)
    ``[S II] 6717,6731 / Halpha`` vs ``[O III] 5007 / Hbeta`` diagram
    (Kewley et al. 2001, ApJ, 556, 121, Eq. 6):

    .. math::

        \\log_{10}([\\mathrm{O\\,III}]/\\mathrm{H}\\beta)
        = \\frac{0.72}{\\log_{10}([\\mathrm{S\\,II}]/\\mathrm{H}\\alpha) - 0.32} + 1.30

    Parameters
    ----------
    log10_sii_ha : float
        :math:`\\log_{10}([\\mathrm{S\\,II}]\\,\\lambda\\lambda 6717,6731 / \\mathrm{H}\\alpha)`.
        Must be strictly less than ``0.32`` (the vertical asymptote).

    Returns
    -------
    float
        Demarcation threshold in :math:`\\log_{10}([\\mathrm{O\\,III}]/\\mathrm{H}\\beta)`.

    Raises
    ------
    ValueError
        If ``log10_sii_ha`` is boolean, non-finite, or ``>= 0.32``.
    """
    x = _require_finite_float(log10_sii_ha, "log10_sii_ha")
    if x >= KEWLEY01_SII_ASYMPTOTE:
        raise ValueError(
            f"log10_sii_ha must be strictly less than {KEWLEY01_SII_ASYMPTOTE} "
            f"(Kewley+01 [S II] vertical asymptote), got {log10_sii_ha!r}"
        )
    result = 0.72 / (x - KEWLEY01_SII_ASYMPTOTE) + 1.30
    if not math.isfinite(result):
        raise ValueError(f"kewley01_sii_bpt_limit overflowed for log10_sii_ha={log10_sii_ha!r}")
    return result


def kewley06_sii_seyfert_liner_limit(log10_sii_ha: float) -> float:
    """Kewley et al. (2006, Eq. 7) Seyfert/LINER divider on the ``[S II]`` diagram.

    Computes the empirical separation between Seyfert galaxies (above) and
    LINERs (below) on the Veilleux & Osterbrock (1987) ``[S II]/Halpha`` vs
    ``[O III]/Hbeta`` diagram (Kewley et al. 2006, MNRAS, 372, 961, Eq. 7):

    .. math::

        \\log_{10}([\\mathrm{O\\,III}]/\\mathrm{H}\\beta)
        = 1.89\\,\\log_{10}([\\mathrm{S\\,II}]/\\mathrm{H}\\alpha) + 0.76

    Valid for :math:`\\log_{10}([\\mathrm{S\\,II}]/\\mathrm{H}\\alpha) \\ge -0.31`,
    where the divider meets the Kewley et al. (2001) extreme starburst line.

    Parameters
    ----------
    log10_sii_ha : float
        :math:`\\log_{10}([\\mathrm{S\\,II}]\\,\\lambda\\lambda 6717,6731 / \\mathrm{H}\\alpha)`.
        Must be ``>= -0.31``.

    Returns
    -------
    float
        Seyfert/LINER demarcation threshold in
        :math:`\\log_{10}([\\mathrm{O\\,III}]/\\mathrm{H}\\beta)`.

    Raises
    ------
    ValueError
        If ``log10_sii_ha`` is boolean, non-finite, or ``< -0.31``.
    """
    x = _require_finite_float(log10_sii_ha, "log10_sii_ha")
    if x < KEWLEY06_SII_MIN_LOG_RATIO:
        raise ValueError(
            f"log10_sii_ha must be >= {KEWLEY06_SII_MIN_LOG_RATIO} (Kewley+06 Eq. 7 domain), got {log10_sii_ha!r}"
        )
    result = KEWLEY06_SII_SLOPE * x + KEWLEY06_SII_OFFSET
    if not math.isfinite(result):
        raise ValueError(f"kewley06_sii_seyfert_liner_limit overflowed for log10_sii_ha={log10_sii_ha!r}")
    return result


def classify_sii_vo87(log10_sii_ha: float, log10_oiii_hb: float) -> str:
    """Classify a spectrum on the VO87 ``[S II]/Halpha`` vs ``[O III]/Hbeta`` diagram.

    Uses Kewley et al. (2001, Eq. 6) to separate star-forming galaxies from
    AGN, and Kewley et al. (2006, Eq. 7) to separate AGN into ``"seyfert"``
    and ``"liner"`` subclasses.

    Parameters
    ----------
    log10_sii_ha : float
        :math:`\\log_{10}([\\mathrm{S\\,II}]\\,\\lambda\\lambda 6717,6731 / \\mathrm{H}\\alpha)`.
    log10_oiii_hb : float
        :math:`\\log_{10}([\\mathrm{O\\,III}]\\,\\lambda 5007 / \\mathrm{H}\\beta)`.

    Returns
    -------
    str
        One of ``"star_forming"``, ``"seyfert"``, or ``"liner"``.

    Raises
    ------
    ValueError
        If either input is boolean or non-finite.
    """
    x = _require_finite_float(log10_sii_ha, "log10_sii_ha")
    y = _require_finite_float(log10_oiii_hb, "log10_oiii_hb")

    if x < KEWLEY01_SII_ASYMPTOTE and y <= kewley01_sii_bpt_limit(x):
        return "star_forming"

    if x < KEWLEY06_SII_MIN_LOG_RATIO:
        return "seyfert"

    if y > kewley06_sii_seyfert_liner_limit(x):
        return "seyfert"
    return "liner"


# ---------------------------------------------------------------------------
# Strong-line metallicity calibrations & oxygen ionization indices
# ---------------------------------------------------------------------------


def pp04_o3n2_metallicity_oh12(oiii_hb: float, nii_ha: float) -> float:
    """Pettini & Pagel (2004, Eq. 3) O3N2 gas-phase oxygen abundance.

    Computes :math:`12 + \\log_{10}(\\mathrm{O/H})` from the linear flux ratios
    :math:`[\\mathrm{O\\,III}]\\,\\lambda 5007 / \\mathrm{H}\\beta` and
    :math:`[\\mathrm{N\\,II}]\\,\\lambda 6584 / \\mathrm{H}\\alpha`
    (Pettini & Pagel 2004, MNRAS, 348, L59, Eq. 3):

    .. math::

        12 + \\log_{10}(\\mathrm{O/H})
        = 8.73 - 0.32\\,\\log_{10}\\!\\left(
            \\frac{[\\mathrm{O\\,III}]/\\mathrm{H}\\beta}
                 {[\\mathrm{N\\,II}]/\\mathrm{H}\\alpha}
          \\right)

    Parameters
    ----------
    oiii_hb : float
        Positive linear flux ratio ``[O III] 5007 / Hbeta``.
    nii_ha : float
        Positive linear flux ratio ``[N II] 6584 / Halpha``.

    Returns
    -------
    float
        Gas-phase oxygen abundance :math:`12 + \\log_{10}(\\mathrm{O/H})`.
        Returns exact ``8.73`` when ``oiii_hb == nii_ha``.

    Raises
    ------
    ValueError
        If either ratio is boolean, non-finite, or ``<= 0``.
    """
    r_o3 = _validate_positive(oiii_hb, "oiii_hb")
    r_n2 = _validate_positive(nii_ha, "nii_ha")
    if r_o3 == r_n2:
        return PP04_O3N2_INTERCEPT
    log10_o3n2 = math.log10(r_o3) - math.log10(r_n2)
    return PP04_O3N2_INTERCEPT + PP04_O3N2_SLOPE * log10_o3n2


def r23_index(
    oii_3727: float,
    oiii_4959: float,
    oiii_5007: float,
    hbeta: float,
) -> float:
    """Pagel et al. (1979) :math:`R_{23}` strong-line oxygen index.

    Computes the classic metallicity-sensitive strong-line ratio
    (Pagel et al. 1979, MNRAS, 189, 95):

    .. math::

        R_{23} = \\frac{[\\mathrm{O\\,II}]\\,\\lambda 3727
                        + [\\mathrm{O\\,III}]\\,\\lambda 4959
                        + [\\mathrm{O\\,III}]\\,\\lambda 5007}
                       {\\mathrm{H}\\beta}

    Parameters
    ----------
    oii_3727 : float
        Positive ``[O II] 3727`` doublet flux (arbitrary consistent units).
    oiii_4959 : float
        Positive ``[O III] 4959`` flux.
    oiii_5007 : float
        Positive ``[O III] 5007`` flux.
    hbeta : float
        Positive ``Hbeta`` flux.

    Returns
    -------
    float
        Dimensionless linear :math:`R_{23}` index.

    Raises
    ------
    ValueError
        If any flux is boolean, non-finite, or ``<= 0``, or if the result overflows.
    """
    f_o2 = _validate_positive(oii_3727, "oii_3727")
    f_o3_4959 = _validate_positive(oiii_4959, "oiii_4959")
    f_o3_5007 = _validate_positive(oiii_5007, "oiii_5007")
    f_hb = _validate_positive(hbeta, "hbeta")
    result = (f_o2 + f_o3_4959 + f_o3_5007) / f_hb
    if not math.isfinite(result) or result <= 0.0:
        raise ValueError("r23_index overflowed or underflowed to a non-positive value")
    return result


def o32_index(oiii_4959: float, oiii_5007: float, oii_3727: float) -> float:
    """Oxygen ionization-parameter proxy :math:`O_{32}`.

    Computes the ratio of doubly to singly ionized forbidden oxygen lines:

    .. math::

        O_{32} = \\frac{[\\mathrm{O\\,III}]\\,\\lambda 4959
                        + [\\mathrm{O\\,III}]\\,\\lambda 5007}
                       {[\\mathrm{O\\,II}]\\,\\lambda 3727}

    Parameters
    ----------
    oiii_4959 : float
        Positive ``[O III] 4959`` flux.
    oiii_5007 : float
        Positive ``[O III] 5007`` flux.
    oii_3727 : float
        Positive ``[O II] 3727`` doublet flux.

    Returns
    -------
    float
        Dimensionless linear :math:`O_{32}` ratio.

    Raises
    ------
    ValueError
        If any flux is boolean, non-finite, or ``<= 0``, or if the result overflows.
    """
    f_o3_4959 = _validate_positive(oiii_4959, "oiii_4959")
    f_o3_5007 = _validate_positive(oiii_5007, "oiii_5007")
    f_o2 = _validate_positive(oii_3727, "oii_3727")
    result = (f_o3_4959 + f_o3_5007) / f_o2
    if not math.isfinite(result) or result <= 0.0:
        raise ValueError("o32_index overflowed or underflowed to a non-positive value")
    return result


def curti17_log10_ratio(oh12: float, indicator: str) -> float:
    """Curti et al. (2017, Table 4) forward strong-line ratio polynomial.

    Evaluates :math:`\\log_{10}(R) = \\sum_{n} c_n x^n` with
    :math:`x = (12 + \\log_{10}(\\mathrm{O/H})) - 8.69` using the empirical
    direct-:math:`T_e` calibrations of Curti et al. (2017, MNRAS, 465, 1384,
    Table 4) over :math:`12 + \\log_{10}(\\mathrm{O/H}) \\in [7.60, 8.85]`.

    Parameters
    ----------
    oh12 : float
        Gas-phase oxygen abundance :math:`12 + \\log_{10}(\\mathrm{O/H})` in
        ``[7.60, 8.85]``.
    indicator : str
        Line-ratio identifier: one of ``"R2"``, ``"R3"``, ``"O32"``, ``"R23"``,
        ``"N2"``, or ``"O3N2"``.

    Returns
    -------
    float
        Predicted :math:`\\log_{10}(R)` for the requested indicator.

    Raises
    ------
    ValueError
        If ``oh12`` is boolean, non-finite, or outside ``[7.60, 8.85]``, or if
        ``indicator`` is not supported.
    """
    z = _require_finite_float(oh12, "oh12")
    if z < CURTI17_OH12_MIN or z > CURTI17_OH12_MAX:
        raise ValueError(
            f"oh12 must lie within [{CURTI17_OH12_MIN}, {CURTI17_OH12_MAX}] (Curti+17 calibration range), got {oh12!r}"
        )
    if not isinstance(indicator, str) or indicator not in CURTI17_POLYNOMIALS:
        valid = tuple(sorted(CURTI17_POLYNOMIALS))
        raise ValueError(f"indicator must be one of {valid}, got {indicator!r}")
    x = z - CURTI17_SOLAR_OH12
    return _eval_horner(CURTI17_POLYNOMIALS[indicator], x)


def curti17_o3n2_metallicity_oh12(oiii_hb: float, nii_ha: float) -> float:
    """Invert the Curti et al. (2017, Table 4) O3N2 calibration for oxygen abundance.

    Solves the quadratic calibration
    :math:`\\log_{10}(\\mathrm{O3N2}) = 0.281 - 4.765 x - 2.268 x^2`
    (:math:`x = \\mathrm{OH12} - 8.69`) analytically on its strictly monotonic
    branch covering :math:`12 + \\log_{10}(\\mathrm{O/H}) \\in [7.65, 8.85]`.

    Parameters
    ----------
    oiii_hb : float
        Positive linear flux ratio ``[O III] 5007 / Hbeta``.
    nii_ha : float
        Positive linear flux ratio ``[N II] 6584 / Halpha``.

    Returns
    -------
    float
        Gas-phase oxygen abundance :math:`12 + \\log_{10}(\\mathrm{O/H})`.

    Raises
    ------
    ValueError
        If either input is boolean, non-finite, or ``<= 0``, or if
        ``log10(oiii_hb / nii_ha)`` lies outside the monotonic Curti+17
        calibration interval corresponding to ``oh12 in [7.65, 8.85]``.
    """
    r_o3 = _validate_positive(oiii_hb, "oiii_hb")
    r_n2 = _validate_positive(nii_ha, "nii_ha")
    log10_o3n2 = 0.0 if r_o3 == r_n2 else math.log10(r_o3) - math.log10(r_n2)

    y_min = curti17_log10_ratio(CURTI17_OH12_MAX, "O3N2")
    y_max = curti17_log10_ratio(CURTI17_O3N2_INVERT_OH12_MIN, "O3N2")
    if log10_o3n2 < y_min or log10_o3n2 > y_max:
        raise ValueError(
            f"log10(O3N2)={log10_o3n2:.6g} is outside the Curti+17 monotonic "
            f"calibration range [{y_min:.6g}, {y_max:.6g}] "
            f"(oh12 in [{CURTI17_O3N2_INVERT_OH12_MIN}, {CURTI17_OH12_MAX}])"
        )

    c0, c1, c2 = CURTI17_POLYNOMIALS["O3N2"]
    a = -c2
    b = -c1
    disc = b * b - 4.0 * a * (log10_o3n2 - c0)
    x = (-b + math.sqrt(max(0.0, disc))) / (2.0 * a)
    return CURTI17_SOLAR_OH12 + x


# ---------------------------------------------------------------------------
# JWST / high-z OHNO AGN diagnostic (Backhaus et al. 2022)
# ---------------------------------------------------------------------------


def backhaus22_ohno_agn_limit(log10_neiii_oii: float) -> float:
    """Backhaus et al. (2022, Eq. 1) JWST/high-z OHNO AGN demarcation curve.

    Computes the AGN/star-forming separation on the high-redshift OHNO diagram
    (``[O III] 5007 / Hbeta`` vs ``[Ne III] 3869 / [O II] 3727``, observable
    with JWST/NIRSpec out to :math:`z \\gtrsim 9`; Backhaus et al. 2022,
    ApJ, 926, 161, Eq. 1):

    .. math::

        \\log_{10}([\\mathrm{O\\,III}]/\\mathrm{H}\\beta)
        = \\frac{0.35}{2.8\\,\\log_{10}([\\mathrm{Ne\\,III}]/[\\mathrm{O\\,II}]) - 0.8}
          + 0.64

    Parameters
    ----------
    log10_neiii_oii : float
        :math:`\\log_{10}([\\mathrm{Ne\\,III}]\\,\\lambda 3869 / [\\mathrm{O\\,II}]\\,\\lambda 3727)`.
        Must satisfy ``2.8 * log10_neiii_oii < 0.8`` (i.e., ``< 2/7``).

    Returns
    -------
    float
        AGN demarcation threshold in :math:`\\log_{10}([\\mathrm{O\\,III}]/\\mathrm{H}\\beta)`.

    Raises
    ------
    ValueError
        If ``log10_neiii_oii`` is boolean, non-finite, or ``2.8 * log10_neiii_oii >= 0.8``.
    """
    x = _require_finite_float(log10_neiii_oii, "log10_neiii_oii")
    denom = BACKHAUS22_OHNO_DENOM_SLOPE * x - BACKHAUS22_OHNO_DENOM_OFFSET
    if denom >= 0.0:
        raise ValueError(
            "log10_neiii_oii must satisfy 2.8 * log10_neiii_oii < 0.8 "
            f"(< {BACKHAUS22_OHNO_ASYMPTOTE:.6f}, Backhaus+22 vertical asymptote), "
            f"got {log10_neiii_oii!r}"
        )
    result = BACKHAUS22_OHNO_NUMERATOR / denom + BACKHAUS22_OHNO_OFFSET
    if not math.isfinite(result):
        raise ValueError(f"backhaus22_ohno_agn_limit overflowed for log10_neiii_oii={log10_neiii_oii!r}")
    return result


def classify_ohno_agn(log10_neiii_oii: float, log10_oiii_hb: float) -> str:
    """Classify a high-z spectrum on the Backhaus et al. (2022) OHNO diagram.

    - ``"agn"``: ``2.8 * log10_neiii_oii >= 0.8`` or
      ``log10_oiii_hb > backhaus22_ohno_agn_limit(log10_neiii_oii)``.
    - ``"star_forming"``: ``2.8 * log10_neiii_oii < 0.8`` and on or below the
      Backhaus et al. (2022, Eq. 1) demarcation line.

    Parameters
    ----------
    log10_neiii_oii : float
        :math:`\\log_{10}([\\mathrm{Ne\\,III}]\\,\\lambda 3869 / [\\mathrm{O\\,II}]\\,\\lambda 3727)`.
    log10_oiii_hb : float
        :math:`\\log_{10}([\\mathrm{O\\,III}]\\,\\lambda 5007 / \\mathrm{H}\\beta)`.

    Returns
    -------
    str
        Either ``"star_forming"`` or ``"agn"``.

    Raises
    ------
    ValueError
        If either input is boolean or non-finite.
    """
    x = _require_finite_float(log10_neiii_oii, "log10_neiii_oii")
    y = _require_finite_float(log10_oiii_hb, "log10_oiii_hb")

    if BACKHAUS22_OHNO_DENOM_SLOPE * x - BACKHAUS22_OHNO_DENOM_OFFSET >= 0.0:
        return "agn"
    if y > backhaus22_ohno_agn_limit(x):
        return "agn"
    return "star_forming"


# ---------------------------------------------------------------------------
# Convenience evaluators returning frozen diagnostic dataclasses
# ---------------------------------------------------------------------------


def evaluate_nii_bpt(log10_nii_ha: float, log10_oiii_hb: float) -> BPTNiiDiagnostic:
    """Evaluate BPT-NII classification, boundary limits, and PP04 O3N2 metallicity.

    Parameters
    ----------
    log10_nii_ha : float
        :math:`\\log_{10}([\\mathrm{N\\,II}]\\,\\lambda 6584 / \\mathrm{H}\\alpha)`.
    log10_oiii_hb : float
        :math:`\\log_{10}([\\mathrm{O\\,III}]\\,\\lambda 5007 / \\mathrm{H}\\beta)`.

    Returns
    -------
    BPTNiiDiagnostic
        Frozen diagnostic summary with classification, valid boundary thresholds,
        and Pettini & Pagel (2004) O3N2 metallicity.
    """
    x = _require_finite_float(log10_nii_ha, "log10_nii_ha")
    y = _require_finite_float(log10_oiii_hb, "log10_oiii_hb")
    classification = classify_nii_bpt(x, y)
    ka03 = kauffmann03_nii_bpt_limit(x) if x < KAUFFMANN03_NII_ASYMPTOTE else None
    ke01 = kewley01_nii_bpt_limit(x) if x < KEWLEY01_NII_ASYMPTOTE else None
    pp04_oh12 = PP04_O3N2_INTERCEPT + PP04_O3N2_SLOPE * (y - x)
    return BPTNiiDiagnostic(
        log10_nii_ha=x,
        log10_oiii_hb=y,
        classification=classification,
        kauffmann03_limit=ka03,
        kewley01_limit=ke01,
        pp04_oh12=pp04_oh12,
    )


def evaluate_ohno_diagnostic(
    log10_neiii_oii: float,
    log10_oiii_hb: float,
) -> OHNOHighZDiagnostic:
    """Evaluate Backhaus et al. (2022) OHNO classification and threshold.

    Parameters
    ----------
    log10_neiii_oii : float
        :math:`\\log_{10}([\\mathrm{Ne\\,III}]\\,\\lambda 3869 / [\\mathrm{O\\,II}]\\,\\lambda 3727)`.
    log10_oiii_hb : float
        :math:`\\log_{10}([\\mathrm{O\\,III}]\\,\\lambda 5007 / \\mathrm{H}\\beta)`.

    Returns
    -------
    OHNOHighZDiagnostic
        Frozen diagnostic summary with classification and Backhaus+22 threshold.
    """
    x = _require_finite_float(log10_neiii_oii, "log10_neiii_oii")
    y = _require_finite_float(log10_oiii_hb, "log10_oiii_hb")
    classification = classify_ohno_agn(x, y)
    limit = (
        backhaus22_ohno_agn_limit(x) if BACKHAUS22_OHNO_DENOM_SLOPE * x - BACKHAUS22_OHNO_DENOM_OFFSET < 0.0 else None
    )
    return OHNOHighZDiagnostic(
        log10_neiii_oii=x,
        log10_oiii_hb=y,
        classification=classification,
        backhaus22_limit=limit,
    )


def evaluate_oxygen_indices(
    oii_3727: float,
    oiii_4959: float,
    oiii_5007: float,
    hbeta: float,
) -> NebularLineIndices:
    """Compute Pagel et al. (1979) :math:`R_{23}` and :math:`O_{32}` indices.

    Parameters
    ----------
    oii_3727 : float
        Positive ``[O II] 3727`` doublet flux.
    oiii_4959 : float
        Positive ``[O III] 4959`` flux.
    oiii_5007 : float
        Positive ``[O III] 5007`` flux.
    hbeta : float
        Positive ``Hbeta`` flux.

    Returns
    -------
    NebularLineIndices
        Frozen summary containing linear and log10 :math:`R_{23}` and :math:`O_{32}`.
    """
    r23 = r23_index(oii_3727, oiii_4959, oiii_5007, hbeta)
    o32 = o32_index(oiii_4959, oiii_5007, oii_3727)
    return NebularLineIndices(
        r23=r23,
        log10_r23=math.log10(r23),
        o32=o32,
        log10_o32=math.log10(o32),
    )
