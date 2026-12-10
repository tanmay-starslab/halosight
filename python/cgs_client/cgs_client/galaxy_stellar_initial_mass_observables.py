"""Pure-Python IMF mismatch parameter observables (ATLAS3D & van Dokkum & Conroy).

Zero-dependency, offline utilities implementing the canonical stellar initial
mass function (IMF) mass-to-light mismatch parameter :math:`\\alpha_{\\rm IMF}`,
empirical ATLAS3D scaling with galaxy velocity dispersion, IMF regime
classification, and dynamical dark-matter budget diagnostics:

- Mass-to-light IMF mismatch parameter
  :math:`\\alpha_{\\rm IMF} = (M_\\star / L)_{\\rm true} / (M_\\star / L)_{\\rm MW}`
  relative to a Milky Way (Chabrier 2003 / Kroupa 2001) reference IMF
  (Cappellari et al. 2012, 2013; Conroy & van Dokkum 2012; Smith 2020).
- Canonical Salpeter (1955) to Chabrier (2003) stellar mass conversion factor
  :math:`\\alpha_{\\rm Salp/Chab} = 1 / 0.63 \\approx 1.5873`
  (:math:`+0.20\\,\\mathrm{dex}`; Madau & Dickinson 2014).
- Cappellari et al. (2013, MNRAS, 432, 1862, Eq. 12) ATLAS3D empirical
  power-law scaling of :math:`\\alpha_{\\rm IMF}` with effective stellar
  velocity dispersion :math:`\\sigma_e`:
  :math:`\\log_{10} \\alpha_{\\rm IMF} = \\log_{10} \\alpha_0 + \\beta \\log_{10}(\\sigma_e / 130\\,\\mathrm{km\\,s^{-1}})`.
- IMF regime classification from top-heavy/light through Milky Way-like and
  Salpeter-like to bottom-heavy massive early-type galaxies
  (van Dokkum & Conroy 2010; Conroy & van Dokkum 2012; Cappellari et al. 2012).
- IMF-rescaled stellar mass :math:`M_{\\star,\\rm true} = \\alpha_{\\rm IMF} M_{\\star,\\rm MW}`,
  dark-matter fraction inside :math:`R_e`
  :math:`f_{\\rm DM} = 1 - \\alpha_{\\rm IMF} M_{\\star,\\rm MW} / M_{\\rm dyn}`,
  and the maximum-disk / zero-DM upper bound
  :math:`\\alpha_{\\rm max} = M_{\\rm dyn} / M_{\\star,\\rm MW}`.

References
----------
- Salpeter, E. E. (1955), ApJ, 121, 161 (power-law stellar IMF
  :math:`dN/dm \\propto m^{-2.35}`).
- Chabrier, G. (2003), PASP, 115, 763 (Galactic disk log-normal + power-law
  reference IMF).
- van Dokkum, P. G., & Conroy, C. (2010), Nature, 468, 940 (spectroscopic
  evidence for a bottom-heavy IMF in massive early-type galaxies).
- Cappellari, M., et al. (2012), Nature, 484, 485 (systematic variation of the
  stellar IMF in early-type galaxies from ATLAS3D dynamical modeling).
- Conroy, C., & van Dokkum, P. G. (2012), ApJ, 760, 71 (stellar population
  synthesis constraints on :math:`\\alpha_{\\rm IMF}` vs. :math:`\\sigma`).
- Cappellari, M., et al. (2013), MNRAS, 432, 1862 (ATLAS3D Paper XX, Eq. 12:
  empirical :math:`\\alpha_{\\rm IMF}`--:math:`\\sigma_e` relation).
- Madau, P., & Dickinson, M. (2014), ARA&A, 52, 415 (canonical
  Chabrier-to-Salpeter stellar mass factor ``0.63``).
- Smith, R. J. (2020), ARA&A, 58, 577 (comprehensive review of IMF variation
  evidence from dynamics, lensing, and stellar population spectroscopy).
"""

from __future__ import annotations

from dataclasses import dataclass
import math
from typing import Any

__all__ = [
    "CAPPELLARI13_DEFAULT_LOG10_ALPHA_PIVOT",
    "CAPPELLARI13_DEFAULT_SIGMA_PIVOT_KMS",
    "CAPPELLARI13_DEFAULT_SLOPE",
    "CHABRIER_TO_SALPETER_MASS_RATIO",
    "IMF_REGIME_MILKY_WAY_MAX_ALPHA",
    "IMF_REGIME_SALPETER_MAX_ALPHA",
    "IMF_REGIME_TOP_HEAVY_MAX_ALPHA",
    "IMF_REGIMES",
    "SALPETER_TO_CHABRIER_ALPHA",
    "SALPETER_TO_CHABRIER_LOG10_DEX",
    "Cappellari13IMFPrediction",
    "IMFDynamicalBudget",
    "IMFMismatchMeasurement",
    "cappellari13_imf_alpha_from_sigma",
    "cappellari13_imf_prediction",
    "classify_imf_regime",
    "imf_adjusted_dm_fraction",
    "imf_dynamical_budget",
    "imf_mismatch_alpha",
    "imf_mismatch_log10_alpha",
    "imf_mismatch_measurement",
    "max_physical_imf_alpha",
    "salpeter_to_chabrier_alpha_ratio",
    "stellar_mass_with_imf_mismatch_msun",
]

#: Canonical Madau & Dickinson (2014) / Chabrier (2003) ratio of Chabrier to
#: Salpeter (1955) stellar mass for the same stellar population luminosity.
CHABRIER_TO_SALPETER_MASS_RATIO: float = 0.63

#: Canonical Salpeter-to-Chabrier IMF mismatch parameter
#: :math:`\\alpha_{\\rm Salp/Chab} = 1 / 0.63 \\approx 1.5873` (+0.20 dex).
SALPETER_TO_CHABRIER_ALPHA: float = 1.0 / CHABRIER_TO_SALPETER_MASS_RATIO

#: Base-10 logarithmic offset :math:`\\log_{10}(\\alpha_{\\rm Salp/Chab})` [dex].
SALPETER_TO_CHABRIER_LOG10_DEX: float = math.log10(SALPETER_TO_CHABRIER_ALPHA)

#: Default ATLAS3D velocity-dispersion pivot :math:`\\sigma_{\\rm pivot}` [km s^-1]
#: (Cappellari et al. 2013, MNRAS, 432, 1862, Eq. 12).
CAPPELLARI13_DEFAULT_SIGMA_PIVOT_KMS: float = 130.0

#: Default ATLAS3D power-law slope :math:`\\beta` of
#: :math:`\\log_{10} \\alpha_{\\rm IMF}` vs. :math:`\\log_{10} \\sigma_e`.
CAPPELLARI13_DEFAULT_SLOPE: float = 0.35

#: Default ATLAS3D zero-point :math:`\\log_{10} \\alpha_0` at
#: :math:`\\sigma_e = 130\\,\\mathrm{km\\,s^{-1}}` (Chabrier reference = 0.0 dex).
CAPPELLARI13_DEFAULT_LOG10_ALPHA_PIVOT: float = 0.0

#: Upper threshold on :math:`\\alpha_{\\rm IMF}` for ``"top_heavy_or_light"``.
IMF_REGIME_TOP_HEAVY_MAX_ALPHA: float = 0.85

#: Upper threshold on :math:`\\alpha_{\\rm IMF}` for ``"milky_way_like"``.
IMF_REGIME_MILKY_WAY_MAX_ALPHA: float = 1.30

#: Upper threshold on :math:`\\alpha_{\\rm IMF}` for ``"salpeter_like"``.
IMF_REGIME_SALPETER_MAX_ALPHA: float = 1.80

#: Ordered tuple of valid IMF regime classification labels.
IMF_REGIMES: tuple[str, ...] = (
    "top_heavy_or_light",
    "milky_way_like",
    "salpeter_like",
    "bottom_heavy",
)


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


def _check_positive_finite(value: float, quantity: str) -> float:
    if not math.isfinite(value) or value <= 0.0:
        raise ValueError(f"{quantity} overflowed or underflowed to {value!r}")
    return value


def _pow10_checked(exponent: float, quantity: str) -> float:
    try:
        out = math.pow(10.0, exponent)
    except (OverflowError, ValueError) as exc:
        raise ValueError(f"{quantity} failed for exponent={exponent!r}") from exc
    return _check_positive_finite(out, quantity)


@dataclass(frozen=True)
class IMFMismatchMeasurement:
    """Summary of an observed IMF mass-to-light mismatch measurement.

    Attributes
    ----------
    ml_true:
        True (dynamically or spectroscopically inferred) stellar mass-to-light
        ratio :math:`(M_\\star / L)_{\\rm true}` in solar units.
    ml_reference_mw:
        Reference Milky Way (Chabrier 2003 / Kroupa 2001) stellar mass-to-light
        ratio :math:`(M_\\star / L)_{\\rm MW}` in the same bandpass.
    alpha_imf:
        Dimensionless IMF mismatch parameter
        :math:`\\alpha_{\\rm IMF} = (M_\\star / L)_{\\rm true} / (M_\\star / L)_{\\rm MW}`.
    log10_alpha_imf:
        Base-10 logarithm :math:`\\log_{10} \\alpha_{\\rm IMF}` [dex].
    regime:
        Qualitative IMF classification from :func:`classify_imf_regime`.
    alpha_relative_to_salpeter:
        Ratio :math:`\\alpha_{\\rm IMF} / \\alpha_{\\rm Salp/Chab}` expressing
        the stellar mass-to-light ratio relative to a Salpeter (1955) IMF.
    """

    ml_true: float
    ml_reference_mw: float
    alpha_imf: float
    log10_alpha_imf: float
    regime: str
    alpha_relative_to_salpeter: float

    def __post_init__(self) -> None:
        _validate_positive(self.ml_true, "ml_true")
        _validate_positive(self.ml_reference_mw, "ml_reference_mw")
        _validate_positive(self.alpha_imf, "alpha_imf")
        _require_finite_float(self.log10_alpha_imf, "log10_alpha_imf")
        _validate_positive(self.alpha_relative_to_salpeter, "alpha_relative_to_salpeter")
        if self.regime not in IMF_REGIMES:
            raise ValueError(f"regime must be one of {IMF_REGIMES!r}, got {self.regime!r}")


@dataclass(frozen=True)
class Cappellari13IMFPrediction:
    """ATLAS3D empirical prediction of :math:`\\alpha_{\\rm IMF}` from :math:`\\sigma_e`.

    Attributes
    ----------
    sigma_e_kms:
        Aperture-averaged stellar velocity dispersion :math:`\\sigma_e` [km s^-1].
    alpha_imf:
        Predicted IMF mismatch parameter :math:`\\alpha_{\\rm IMF}`.
    log10_alpha_imf:
        Predicted :math:`\\log_{10} \\alpha_{\\rm IMF}` [dex].
    regime:
        Qualitative IMF classification from :func:`classify_imf_regime`.
    sigma_pivot_kms:
        Pivot velocity dispersion :math:`\\sigma_{\\rm pivot}` [km s^-1].
    slope:
        Power-law slope :math:`\\beta` in :math:`\\log_{10} \\alpha_{\\rm IMF}`
        vs. :math:`\\log_{10}(\\sigma_e / \\sigma_{\\rm pivot})`.
    log10_alpha_pivot:
        Zero-point :math:`\\log_{10} \\alpha_0` at :math:`\\sigma_{\\rm pivot}` [dex].
    """

    sigma_e_kms: float
    alpha_imf: float
    log10_alpha_imf: float
    regime: str
    sigma_pivot_kms: float
    slope: float
    log10_alpha_pivot: float

    def __post_init__(self) -> None:
        _validate_positive(self.sigma_e_kms, "sigma_e_kms")
        _validate_positive(self.alpha_imf, "alpha_imf")
        _require_finite_float(self.log10_alpha_imf, "log10_alpha_imf")
        _validate_positive(self.sigma_pivot_kms, "sigma_pivot_kms")
        _require_finite_float(self.slope, "slope")
        _require_finite_float(self.log10_alpha_pivot, "log10_alpha_pivot")
        if self.regime not in IMF_REGIMES:
            raise ValueError(f"regime must be one of {IMF_REGIMES!r}, got {self.regime!r}")


@dataclass(frozen=True)
class IMFDynamicalBudget:
    """Dark-matter and stellar mass budget inside :math:`R_e` under an IMF mismatch.

    Attributes
    ----------
    m_star_mw_msun:
        Reference Milky Way-IMF stellar mass :math:`M_{\\star,\\rm MW}` [:math:`M_\\odot`].
    m_dyn_msun:
        Total dynamical mass :math:`M_{\\rm dyn}` within the same aperture [:math:`M_\\odot`].
    alpha_imf:
        Assumed or inferred IMF mismatch parameter :math:`\\alpha_{\\rm IMF}`.
    m_star_true_msun:
        IMF-rescaled stellar mass :math:`\\alpha_{\\rm IMF} M_{\\star,\\rm MW}` [:math:`M_\\odot`].
    f_dm:
        Resulting dark-matter fraction
        :math:`f_{\\rm DM} = 1 - \\alpha_{\\rm IMF} M_{\\star,\\rm MW} / M_{\\rm dyn}`.
        Negative values indicate that the assumed IMF exceeds the dynamical mass
        budget.
    max_physical_alpha:
        Maximum-disk / zero-DM upper bound
        :math:`\\alpha_{\\rm max} = M_{\\rm dyn} / M_{\\star,\\rm MW}`.
    is_dynamically_physical:
        ``True`` if :math:`f_{\\rm DM} \\ge 0` (stellar mass does not exceed
        dynamical mass), ``False`` otherwise.
    regime:
        Qualitative IMF classification from :func:`classify_imf_regime`.
    """

    m_star_mw_msun: float
    m_dyn_msun: float
    alpha_imf: float
    m_star_true_msun: float
    f_dm: float
    max_physical_alpha: float
    is_dynamically_physical: bool
    regime: str

    def __post_init__(self) -> None:
        _validate_positive(self.m_star_mw_msun, "m_star_mw_msun")
        _validate_positive(self.m_dyn_msun, "m_dyn_msun")
        _validate_positive(self.alpha_imf, "alpha_imf")
        _validate_positive(self.m_star_true_msun, "m_star_true_msun")
        _require_finite_float(self.f_dm, "f_dm")
        _validate_positive(self.max_physical_alpha, "max_physical_alpha")
        if not isinstance(self.is_dynamically_physical, bool):
            raise ValueError(
                f"is_dynamically_physical must be a bool, got {type(self.is_dynamically_physical).__name__}"
            )
        if self.regime not in IMF_REGIMES:
            raise ValueError(f"regime must be one of {IMF_REGIMES!r}, got {self.regime!r}")


def salpeter_to_chabrier_alpha_ratio() -> float:
    """Return the canonical Salpeter-to-Chabrier IMF mismatch parameter.

    Uses the standard Madau & Dickinson (2014, ARA&A, 52, 415) / Chabrier
    (2003, PASP, 115, 763) conversion factor ``0.63`` between Chabrier and
    Salpeter (1955) stellar masses:

    .. math::
        \\alpha_{\\rm Salp/Chab} = \\frac{1}{0.63} \\approx 1.5873
        \\quad (+0.20\\,\\mathrm{dex}).

    Returns
    -------
    float
        Dimensionless Salpeter-to-Chabrier mass-to-light ratio (~1.5873).
    """
    return SALPETER_TO_CHABRIER_ALPHA


def imf_mismatch_alpha(ml_true: float, ml_reference_mw: float) -> float:
    """Compute the IMF mass-to-light mismatch parameter :math:`\\alpha_{\\rm IMF}`.

    Defined following Cappellari et al. (2012, Nature, 484, 485), Conroy &
    van Dokkum (2012, ApJ, 760, 71), and Smith (2020, ARA&A, 58, 577) as

    .. math::
        \\alpha_{\\rm IMF} = \\frac{(M_\\star / L)_{\\rm true}}{(M_\\star / L)_{\\rm MW}},

    which equals ``1.0`` for a Milky Way (Chabrier/Kroupa) IMF, ``~1.59`` for a
    Salpeter (1955) IMF, and ``> 1.6`` for bottom-heavy massive early-type
    galaxies (van Dokkum & Conroy 2010).

    Parameters
    ----------
    ml_true:
        True stellar mass-to-light ratio :math:`(M_\\star / L)_{\\rm true}`
        (must be finite and strictly positive).
    ml_reference_mw:
        Reference Milky Way stellar mass-to-light ratio
        :math:`(M_\\star / L)_{\\rm MW}` in the same photometric band (must be
        finite and strictly positive).

    Returns
    -------
    float
        Dimensionless IMF mismatch parameter :math:`\\alpha_{\\rm IMF}`.

    Raises
    ------
    ValueError
        If either input is boolean, non-numeric, non-finite, or non-positive,
        or if the ratio overflows/underflows.
    """
    true_val = _validate_positive(ml_true, "ml_true")
    ref_val = _validate_positive(ml_reference_mw, "ml_reference_mw")
    return _check_positive_finite(true_val / ref_val, "imf_mismatch_alpha")


def imf_mismatch_log10_alpha(ml_true: float, ml_reference_mw: float) -> float:
    """Compute :math:`\\log_{10} \\alpha_{\\rm IMF}` [dex] from mass-to-light ratios.

    Parameters
    ----------
    ml_true:
        True stellar mass-to-light ratio :math:`(M_\\star / L)_{\\rm true}`.
    ml_reference_mw:
        Reference Milky Way stellar mass-to-light ratio
        :math:`(M_\\star / L)_{\\rm MW}`.

    Returns
    -------
    float
        Base-10 logarithmic IMF mismatch parameter [dex].
    """
    alpha = imf_mismatch_alpha(ml_true, ml_reference_mw)
    return math.log10(alpha)


def cappellari13_imf_alpha_from_sigma(
    sigma_e_kms: float,
    *,
    log10_alpha_pivot: float = CAPPELLARI13_DEFAULT_LOG10_ALPHA_PIVOT,
    slope: float = CAPPELLARI13_DEFAULT_SLOPE,
    sigma_pivot_kms: float = CAPPELLARI13_DEFAULT_SIGMA_PIVOT_KMS,
) -> float:
    """Compute the ATLAS3D empirical :math:`\\alpha_{\\rm IMF}(\\sigma_e)` relation.

    Implements Cappellari et al. (2013, MNRAS, 432, 1862, Eq. 12) parameterizing
    the systematic variation of the stellar IMF mismatch parameter with
    effective velocity dispersion :math:`\\sigma_e`:

    .. math::
        \\log_{10} \\alpha_{\\rm IMF}
        = \\log_{10} \\alpha_0
        + \\beta \\log_{10}\\!\\left(\\frac{\\sigma_e}{\\sigma_{\\rm pivot}}\\right).

    With the default Chabrier-referenced calibration
    (``log10_alpha_pivot=0.0``, ``slope=0.35``, ``sigma_pivot_kms=130.0``),
    this yields exactly ``1.0`` at :math:`\\sigma_e = 130\\,\\mathrm{km\\,s^{-1}}`
    and rises toward Salpeter-like values (:math:`\\alpha_{\\rm IMF} \\approx 1.26`--`1.34`)
    at :math:`\\sigma_e \\sim 250`--`300\\,\\mathrm{km\\,s^{-1}}`.

    Parameters
    ----------
    sigma_e_kms:
        Galaxy effective velocity dispersion :math:`\\sigma_e` [km s^-1]
        (must be finite and strictly positive).
    log10_alpha_pivot:
        Zero-point :math:`\\log_{10} \\alpha_0` at ``sigma_pivot_kms`` [dex]
        (default ``0.0`` for Milky Way Chabrier reference).
    slope:
        Power-law slope :math:`\\beta` (default ``0.35``).
    sigma_pivot_kms:
        Pivot velocity dispersion :math:`\\sigma_{\\rm pivot}` [km s^-1]
        (default ``130.0``).

    Returns
    -------
    float
        Predicted IMF mismatch parameter :math:`\\alpha_{\\rm IMF}`.

    Raises
    ------
    ValueError
        If inputs are invalid (boolean, non-numeric, non-finite, or
        non-positive dispersion/pivot) or if the result overflows/underflows.
    """
    sigma = _validate_positive(sigma_e_kms, "sigma_e_kms")
    pivot = _validate_positive(sigma_pivot_kms, "sigma_pivot_kms")
    log10_a0 = _require_finite_float(log10_alpha_pivot, "log10_alpha_pivot")
    beta = _require_finite_float(slope, "slope")

    log10_ratio = math.log10(sigma / pivot)
    log10_alpha = log10_a0 + beta * log10_ratio
    if not math.isfinite(log10_alpha):
        raise ValueError(f"cappellari13_imf_alpha_from_sigma log10_alpha is non-finite: {log10_alpha!r}")
    return _pow10_checked(log10_alpha, "cappellari13_imf_alpha_from_sigma")


def classify_imf_regime(alpha_imf: float) -> str:
    """Classify the IMF regime relative to a Milky Way Chabrier reference.

    Thresholds:
    - ``"top_heavy_or_light"``: :math:`\\alpha_{\\rm IMF} < 0.85`
    - ``"milky_way_like"``: :math:`0.85 \\le \\alpha_{\\rm IMF} < 1.30`
    - ``"salpeter_like"``: :math:`1.30 \\le \\alpha_{\\rm IMF} < 1.80`
    - ``"bottom_heavy"``: :math:`\\alpha_{\\rm IMF} \\ge 1.80`

    Parameters
    ----------
    alpha_imf:
        Dimensionless IMF mismatch parameter :math:`\\alpha_{\\rm IMF}`
        (must be finite and strictly positive).

    Returns
    -------
    str
        One of ``"top_heavy_or_light"``, ``"milky_way_like"``,
        ``"salpeter_like"``, or ``"bottom_heavy"``.
    """
    alpha = _validate_positive(alpha_imf, "alpha_imf")
    if alpha < IMF_REGIME_TOP_HEAVY_MAX_ALPHA:
        return "top_heavy_or_light"
    if alpha < IMF_REGIME_MILKY_WAY_MAX_ALPHA:
        return "milky_way_like"
    if alpha < IMF_REGIME_SALPETER_MAX_ALPHA:
        return "salpeter_like"
    return "bottom_heavy"


def stellar_mass_with_imf_mismatch_msun(m_star_mw_msun: float, alpha_imf: float) -> float:
    """Rescale a Milky Way-IMF stellar mass by :math:`\\alpha_{\\rm IMF}`.

    .. math::
        M_{\\star,\\rm true} = \\alpha_{\\rm IMF} \\, M_{\\star,\\rm MW}.

    Parameters
    ----------
    m_star_mw_msun:
        Reference Milky Way-IMF stellar mass :math:`M_{\\star,\\rm MW}`
        [:math:`M_\\odot`] (must be finite and strictly positive).
    alpha_imf:
        Dimensionless IMF mismatch parameter :math:`\\alpha_{\\rm IMF}`
        (must be finite and strictly positive).

    Returns
    -------
    float
        IMF-rescaled stellar mass :math:`M_{\\star,\\rm true}` [:math:`M_\\odot`].
    """
    m_star = _validate_positive(m_star_mw_msun, "m_star_mw_msun")
    alpha = _validate_positive(alpha_imf, "alpha_imf")
    return _check_positive_finite(alpha * m_star, "stellar_mass_with_imf_mismatch_msun")


def max_physical_imf_alpha(m_star_mw_msun: float, m_dyn_msun: float) -> float:
    """Compute the maximum-disk (zero-DM) upper bound on :math:`\\alpha_{\\rm IMF}`.

    Setting :math:`f_{\\rm DM} = 0` inside the dynamical aperture gives the
    hard upper limit on the IMF mismatch parameter allowed by total dynamical
    mass :math:`M_{\\rm dyn}`:

    .. math::
        \\alpha_{\\rm max} = \\frac{M_{\\rm dyn}}{M_{\\star,\\rm MW}}.

    Parameters
    ----------
    m_star_mw_msun:
        Reference Milky Way-IMF stellar mass :math:`M_{\\star,\\rm MW}`
        [:math:`M_\\odot`] (must be finite and strictly positive).
    m_dyn_msun:
        Total dynamical mass :math:`M_{\\rm dyn}` within the same aperture
        [:math:`M_\\odot`] (must be finite and strictly positive).

    Returns
    -------
    float
        Upper bound :math:`\\alpha_{\\rm max}` beyond which the inferred stellar
        mass exceeds the dynamical mass (:math:`f_{\\rm DM} < 0`).
    """
    m_star = _validate_positive(m_star_mw_msun, "m_star_mw_msun")
    m_dyn = _validate_positive(m_dyn_msun, "m_dyn_msun")
    return _check_positive_finite(m_dyn / m_star, "max_physical_imf_alpha")


def imf_adjusted_dm_fraction(
    m_star_mw_msun: float,
    m_dyn_msun: float,
    alpha_imf: float,
) -> float:
    """Compute the dark-matter fraction inside :math:`R_e` after IMF rescaling.

    .. math::
        f_{\\rm DM} = 1 - \\frac{\\alpha_{\\rm IMF} \\, M_{\\star,\\rm MW}}{M_{\\rm dyn}}.

    A value :math:`f_{\\rm DM} < 0` indicates that the assumed
    :math:`\\alpha_{\\rm IMF}` exceeds :func:`max_physical_imf_alpha` and is
    dynamically unphysical (stellar mass exceeds total dynamical mass).

    Parameters
    ----------
    m_star_mw_msun:
        Reference Milky Way-IMF stellar mass :math:`M_{\\star,\\rm MW}`
        [:math:`M_\\odot`] (must be finite and strictly positive).
    m_dyn_msun:
        Total dynamical mass :math:`M_{\\rm dyn}` within the same aperture
        [:math:`M_\\odot`] (must be finite and strictly positive).
    alpha_imf:
        Dimensionless IMF mismatch parameter :math:`\\alpha_{\\rm IMF}`
        (must be finite and strictly positive).

    Returns
    -------
    float
        Dark-matter fraction :math:`f_{\\rm DM}` (unclamped; negative if
        :math:`\\alpha_{\\rm IMF} > M_{\\rm dyn} / M_{\\star,\\rm MW}`).
    """
    m_star = _validate_positive(m_star_mw_msun, "m_star_mw_msun")
    m_dyn = _validate_positive(m_dyn_msun, "m_dyn_msun")
    alpha = _validate_positive(alpha_imf, "alpha_imf")

    stellar_fraction = alpha * (m_star / m_dyn)
    if not math.isfinite(stellar_fraction):
        raise ValueError(f"imf_adjusted_dm_fraction stellar_fraction overflowed: {stellar_fraction!r}")
    f_dm = 1.0 - stellar_fraction
    if not math.isfinite(f_dm):
        raise ValueError(f"imf_adjusted_dm_fraction produced non-finite value: {f_dm!r}")
    return f_dm


def imf_mismatch_measurement(
    ml_true: float,
    ml_reference_mw: float,
) -> IMFMismatchMeasurement:
    """Build a complete :class:`IMFMismatchMeasurement` from mass-to-light ratios.

    Parameters
    ----------
    ml_true:
        True stellar mass-to-light ratio :math:`(M_\\star / L)_{\\rm true}`.
    ml_reference_mw:
        Reference Milky Way stellar mass-to-light ratio
        :math:`(M_\\star / L)_{\\rm MW}`.

    Returns
    -------
    IMFMismatchMeasurement
        Frozen summary dataclass containing :math:`\\alpha_{\\rm IMF}`,
        :math:`\\log_{10} \\alpha_{\\rm IMF}`, regime classification, and
        Salpeter-relative scaling.
    """
    true_val = _validate_positive(ml_true, "ml_true")
    ref_val = _validate_positive(ml_reference_mw, "ml_reference_mw")
    alpha = imf_mismatch_alpha(true_val, ref_val)
    return IMFMismatchMeasurement(
        ml_true=true_val,
        ml_reference_mw=ref_val,
        alpha_imf=alpha,
        log10_alpha_imf=math.log10(alpha),
        regime=classify_imf_regime(alpha),
        alpha_relative_to_salpeter=_check_positive_finite(
            alpha / SALPETER_TO_CHABRIER_ALPHA,
            "alpha_relative_to_salpeter",
        ),
    )


def cappellari13_imf_prediction(
    sigma_e_kms: float,
    *,
    log10_alpha_pivot: float = CAPPELLARI13_DEFAULT_LOG10_ALPHA_PIVOT,
    slope: float = CAPPELLARI13_DEFAULT_SLOPE,
    sigma_pivot_kms: float = CAPPELLARI13_DEFAULT_SIGMA_PIVOT_KMS,
) -> Cappellari13IMFPrediction:
    """Build a frozen :class:`Cappellari13IMFPrediction` for :math:`\\sigma_e`.

    Parameters
    ----------
    sigma_e_kms:
        Galaxy effective velocity dispersion :math:`\\sigma_e` [km s^-1].
    log10_alpha_pivot:
        Zero-point :math:`\\log_{10} \\alpha_0` at ``sigma_pivot_kms`` [dex].
    slope:
        Power-law slope :math:`\\beta`.
    sigma_pivot_kms:
        Pivot velocity dispersion :math:`\\sigma_{\\rm pivot}` [km s^-1].

    Returns
    -------
    Cappellari13IMFPrediction
        Frozen dataclass summarizing the ATLAS3D scaling prediction.
    """
    sigma = _validate_positive(sigma_e_kms, "sigma_e_kms")
    pivot = _validate_positive(sigma_pivot_kms, "sigma_pivot_kms")
    log10_a0 = _require_finite_float(log10_alpha_pivot, "log10_alpha_pivot")
    beta = _require_finite_float(slope, "slope")
    alpha = cappellari13_imf_alpha_from_sigma(
        sigma,
        log10_alpha_pivot=log10_a0,
        slope=beta,
        sigma_pivot_kms=pivot,
    )
    return Cappellari13IMFPrediction(
        sigma_e_kms=sigma,
        alpha_imf=alpha,
        log10_alpha_imf=math.log10(alpha),
        regime=classify_imf_regime(alpha),
        sigma_pivot_kms=pivot,
        slope=beta,
        log10_alpha_pivot=log10_a0,
    )


def imf_dynamical_budget(
    m_star_mw_msun: float,
    m_dyn_msun: float,
    alpha_imf: float,
) -> IMFDynamicalBudget:
    """Compute the full :class:`IMFDynamicalBudget` inside the dynamical aperture.

    Parameters
    ----------
    m_star_mw_msun:
        Reference Milky Way-IMF stellar mass :math:`M_{\\star,\\rm MW}` [:math:`M_\\odot`].
    m_dyn_msun:
        Total dynamical mass :math:`M_{\\rm dyn}` [:math:`M_\\odot`].
    alpha_imf:
        Dimensionless IMF mismatch parameter :math:`\\alpha_{\\rm IMF}`.

    Returns
    -------
    IMFDynamicalBudget
        Frozen dataclass combining the rescaled stellar mass, dark-matter
        fraction, maximum physical :math:`\\alpha_{\\rm IMF}`, physicality flag,
        and IMF regime.
    """
    m_star = _validate_positive(m_star_mw_msun, "m_star_mw_msun")
    m_dyn = _validate_positive(m_dyn_msun, "m_dyn_msun")
    alpha = _validate_positive(alpha_imf, "alpha_imf")

    m_star_true = stellar_mass_with_imf_mismatch_msun(m_star, alpha)
    f_dm = imf_adjusted_dm_fraction(m_star, m_dyn, alpha)
    max_alpha = max_physical_imf_alpha(m_star, m_dyn)
    return IMFDynamicalBudget(
        m_star_mw_msun=m_star,
        m_dyn_msun=m_dyn,
        alpha_imf=alpha,
        m_star_true_msun=m_star_true,
        f_dm=f_dm,
        max_physical_alpha=max_alpha,
        is_dynamically_physical=(f_dm >= 0.0),
        regime=classify_imf_regime(alpha),
    )
