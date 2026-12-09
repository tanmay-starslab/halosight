"""Pure-Python white-dwarf initial-to-final mass relations and stellar mass return.

Zero-dependency, offline utilities for white-dwarf initial-to-final mass relations
(IFMRs), single-star remnant fate classification, per-star ejecta/return
fractions, and instantaneous-recycling stellar mass budgets without requiring
``astropy`` or ``scipy``:

- Linear white-dwarf IFMR from open clusters and field white dwarfs
  (Kalirai et al. 2008, ApJ, 676, 594, Eq. 2).
- MIST-based three-segment piecewise-linear white-dwarf IFMR
  (Cummings et al. 2018, ApJ, 866, 21, Eqs. 4--6).
- Per-star returned ISM ejecta mass :math:`M_{\\mathrm{ej}} = M_{\\mathrm{init}}
  - M_{\\mathrm{rem}}` and fractional return
  :math:`r = M_{\\mathrm{ej}} / M_{\\mathrm{init}}`.
- Canonical single-star solar-metallicity remnant fate classification
  (long-lived main-sequence star, white dwarf, neutron star, black hole;
  Fryer et al. 2012; Vincenzo et al. 2016).
- Instantaneous-recycling surviving stellar mass
  :math:`M_{\\mathrm{surv}} = (1 - R) M_{\\mathrm{formed}}` and its exact
  inverse (Madau & Dickinson 2014, ARA&A, 52, 415; Vincenzo et al. 2016).

References
----------
- Kalirai, J. S., Hansen, B. M. S., Kelson, D. D., Reitzel, D. B., Rich, R. M.,
  & Richer, H. B. (2008), ApJ, 676, 594, Eq. 2 (linear white-dwarf IFMR
  :math:`M_{\\mathrm{final}} = (0.109 \\pm 0.007)\\,M_{\\mathrm{init}} +
  (0.394 \\pm 0.025)\\,M_\\odot` over :math:`0.8 \\le M_{\\mathrm{init}} \\le
  8.0\\,M_\\odot`).
- Fryer, C. L., Belczynski, K., Wiktorowicz, G., Dominik, M., Kalogera, V., &
  Holz, D. E. (2012), ApJ, 749, 91 (compact remnant mass spectrum and
  progenitor mass boundaries for neutron stars and black holes).
- Madau, P., & Dickinson, M. (2014), ARA&A, 52, 415, Section 3.1 (cosmic
  star-formation history and IMF-averaged return fractions :math:`R = 0.41` for
  Chabrier and :math:`R = 0.27` for Salpeter IMFs).
- Vincenzo, F., Matteucci, F., Belfiore, F., & Maiolino, R. (2016), MNRAS, 455,
  4183 (metallicity- and IMF-dependent stellar mass return fractions and
  yields).
- Cummings, J. D., Kalirai, J. S., Tremblay, P.-E., Ramirez-Ruiz, E., &
  Choi, J. (2018), ApJ, 866, 21, Eqs. 4--6 (MIST-based semi-empirical
  piecewise-linear white-dwarf IFMR over :math:`0.83 \\le M_{\\mathrm{init}}
  \\le 7.20\\,M_\\odot`).
"""

from __future__ import annotations

import math
from dataclasses import dataclass
from typing import Any

__all__ = [
    "CHANDRASEKHAR_LIMIT_MSUN",
    "CUMMINGS18_BREAK_1_MSUN",
    "CUMMINGS18_BREAK_2_MSUN",
    "CUMMINGS18_M_INIT_MAX_MSUN",
    "CUMMINGS18_M_INIT_MIN_MSUN",
    "DEFAULT_LONG_LIVED_MAX_MSUN",
    "DEFAULT_NS_MAX_MSUN",
    "DEFAULT_WD_MAX_MSUN",
    "KALIRAI08_INTERCEPT_MSUN",
    "KALIRAI08_M_INIT_MAX_MSUN",
    "KALIRAI08_M_INIT_MIN_MSUN",
    "KALIRAI08_SLOPE",
    "MADAU14_RETURN_FRACTION_CHABRIER",
    "MADAU14_RETURN_FRACTION_SALPETER",
    "InstantaneousRecyclingSummary",
    "StellarRemnantSummary",
    "cummings18_wd_final_mass_msun",
    "formed_mass_from_surviving_msun",
    "kalirai08_wd_final_mass_msun",
    "remnant_type_from_initial_mass",
    "stellar_ejecta_mass_msun",
    "stellar_return_fraction",
    "summarize_instantaneous_recycling",
    "summarize_stellar_remnant",
    "surviving_stellar_mass_msun",
]

#: Canonical white-dwarf Chandrasekhar mass limit [M_sun].
CHANDRASEKHAR_LIMIT_MSUN: float = 1.44

#: Slope of the Kalirai et al. (2008, ApJ, 676, 594, Eq. 2) linear WD IFMR.
KALIRAI08_SLOPE: float = 0.109

#: Intercept of the Kalirai et al. (2008, ApJ, 676, 594, Eq. 2) linear WD IFMR [M_sun].
KALIRAI08_INTERCEPT_MSUN: float = 0.394

#: Lower initial-mass validity bound for Kalirai et al. (2008) [M_sun].
KALIRAI08_M_INIT_MIN_MSUN: float = 0.8

#: Upper initial-mass validity bound for Kalirai et al. (2008) [M_sun].
KALIRAI08_M_INIT_MAX_MSUN: float = 8.0

#: Lower initial-mass validity bound for Cummings et al. (2018, Eqs. 4--6) [M_sun].
CUMMINGS18_M_INIT_MIN_MSUN: float = 0.83

#: First breakpoint of Cummings et al. (2018, Eqs. 4--5) [M_sun].
CUMMINGS18_BREAK_1_MSUN: float = 2.85

#: Second breakpoint of Cummings et al. (2018, Eqs. 5--6) [M_sun].
CUMMINGS18_BREAK_2_MSUN: float = 3.60

#: Upper initial-mass validity bound for Cummings et al. (2018, Eqs. 4--6) [M_sun].
CUMMINGS18_M_INIT_MAX_MSUN: float = 7.20

#: Canonical Chabrier (2003) IMF return fraction (Madau & Dickinson 2014).
MADAU14_RETURN_FRACTION_CHABRIER: float = 0.41

#: Canonical Salpeter (1955) IMF return fraction (Madau & Dickinson 2014).
MADAU14_RETURN_FRACTION_SALPETER: float = 0.27

#: Upper mass bound for stars whose main-sequence lifetime exceeds a Hubble time [M_sun].
DEFAULT_LONG_LIVED_MAX_MSUN: float = 0.8

#: Canonical solar-metallicity upper mass bound for white-dwarf progenitors [M_sun].
DEFAULT_WD_MAX_MSUN: float = 8.0

#: Canonical solar-metallicity upper mass bound for neutron-star progenitors [M_sun].
DEFAULT_NS_MAX_MSUN: float = 20.0


@dataclass(frozen=True)
class StellarRemnantSummary:
    """Summary of single-star remnant fate and mass return.

    Attributes
    ----------
    m_init_msun : float
        Zero-age main-sequence initial stellar mass :math:`M_{\\mathrm{init}}`
        in :math:`M_\\odot`.
    remnant_type : str
        Canonical remnant classification: ``"main_sequence_long_lived"``,
        ``"white_dwarf"``, ``"neutron_star"``, or ``"black_hole"``.
    m_remnant_msun : float | None
        Final remnant mass in :math:`M_\\odot` when evaluated via a white-dwarf
        IFMR, or ``None`` if outside the selected IFMR domain.
    m_ejecta_msun : float | None
        Returned ISM ejecta mass :math:`M_{\\mathrm{ej}} = M_{\\mathrm{init}}
        - M_{\\mathrm{rem}}` in :math:`M_\\odot`, or ``None`` if no remnant mass
        was computed.
    return_fraction : float | None
        Single-star fractional mass returned to the ISM
        :math:`r = M_{\\mathrm{ej}} / M_{\\mathrm{init}}`, or ``None`` if no
        remnant mass was computed.
    ifmr_model : str | None
        Name of the IFMR evaluated (``"cummings18"`` or ``"kalirai08"``), or
        ``None`` if no IFMR was applied.
    """

    m_init_msun: float
    remnant_type: str
    m_remnant_msun: float | None = None
    m_ejecta_msun: float | None = None
    return_fraction: float | None = None
    ifmr_model: str | None = None


@dataclass(frozen=True)
class InstantaneousRecyclingSummary:
    """Summary of a galaxy's instantaneous-recycling stellar mass budget.

    Attributes
    ----------
    formed_mass_msun : float
        Total time-integrated stellar mass formed :math:`M_{\\mathrm{formed}}`
        in :math:`M_\\odot`.
    surviving_mass_msun : float
        Surviving stellar mass :math:`M_{\\mathrm{surv}} = (1 - R)
        M_{\\mathrm{formed}}` in :math:`M_\\odot`.
    returned_mass_msun : float
        Total mass returned to the ISM :math:`M_{\\mathrm{ret}} = R
        M_{\\mathrm{formed}}` in :math:`M_\\odot`.
    return_fraction_r : float
        IMF-averaged instantaneous return fraction :math:`R \\in [0, 1)`.
    """

    formed_mass_msun: float
    surviving_mass_msun: float
    returned_mass_msun: float
    return_fraction_r: float


def _is_bool_like(value: Any) -> bool:
    return isinstance(value, bool) or type(value).__name__ == "bool_"


def _require_finite_float(value: Any, name: str) -> float:
    if _is_bool_like(value) or not isinstance(value, (int, float)):
        raise ValueError(f"{name} must be a finite real number, got {type(value).__name__}")
    out = float(value)
    if not math.isfinite(out):
        raise ValueError(f"{name} must be finite, got {value!r}")
    return out


def _validate_positive(value: float, name: str) -> float:
    out = _require_finite_float(value, name)
    if out <= 0.0:
        raise ValueError(f"{name} must be strictly positive, got {value!r}")
    return out


def _validate_range_inclusive(
    value: float,
    name: str,
    low: float,
    high: float,
) -> float:
    out = _require_finite_float(value, name)
    if out < low or out > high:
        raise ValueError(f"{name} must lie in [{low}, {high}], got {value!r}")
    return out


def _validate_return_fraction(value: float, name: str = "return_fraction_r") -> float:
    out = _require_finite_float(value, name)
    if out < 0.0 or out >= 1.0:
        raise ValueError(f"{name} must lie in [0, 1), got {value!r}")
    return out


def kalirai08_wd_final_mass_msun(m_init_msun: float) -> float:
    """Compute white-dwarf final mass using the Kalirai et al. (2008) linear IFMR.

    Implements Kalirai et al. (2008, ApJ, 676, 594, Eq. 2):

    .. math::
        M_{\\mathrm{final}} = 0.109\\,M_{\\mathrm{init}} + 0.394\\;M_\\odot

    valid over :math:`0.8 \\le M_{\\mathrm{init}} \\le 8.0\\,M_\\odot`.

    Parameters
    ----------
    m_init_msun : float
        Initial stellar mass :math:`M_{\\mathrm{init}}` in :math:`M_\\odot`,
        restricted to ``[0.8, 8.0]``.

    Returns
    -------
    float
        White-dwarf final mass :math:`M_{\\mathrm{final}}` in :math:`M_\\odot`
        (strictly below the Chandrasekhar limit :math:`1.44\\,M_\\odot`).

    Raises
    ------
    ValueError
        If ``m_init_msun`` is not a finite real number or lies outside
        ``[0.8, 8.0]``.
    """
    m_i = _validate_range_inclusive(
        m_init_msun,
        "m_init_msun",
        KALIRAI08_M_INIT_MIN_MSUN,
        KALIRAI08_M_INIT_MAX_MSUN,
    )
    return KALIRAI08_SLOPE * m_i + KALIRAI08_INTERCEPT_MSUN


def cummings18_wd_final_mass_msun(m_init_msun: float) -> float:
    """Compute white-dwarf final mass using the Cummings et al. (2018) MIST IFMR.

    Implements the three-segment MIST-based semi-empirical piecewise-linear IFMR
    of Cummings et al. (2018, ApJ, 866, 21, Eqs. 4--6) over
    :math:`0.83 \\le M_{\\mathrm{init}} \\le 7.20\\,M_\\odot`:

    .. math::
        M_{\\mathrm{final}} =
        \\begin{cases}
            0.080\\,M_{\\mathrm{init}} + 0.489, & 0.83 \\le M_{\\mathrm{init}} < 2.85 \\\\
            0.187\\,M_{\\mathrm{init}} + 0.184, & 2.85 \\le M_{\\mathrm{init}} < 3.60 \\\\
            0.107\\,M_{\\mathrm{init}} + 0.471, & 3.60 \\le M_{\\mathrm{init}} \\le 7.20
        \\end{cases}

    Because the published coefficients are rounded to three decimal places, the
    piecewise relation is nearly continuous at the breakpoints (with small
    rounding offsets of :math:`5 \\times 10^{-5}\\,M_\\odot` at
    :math:`2.85\\,M_\\odot` and :math:`1.0 \\times 10^{-3}\\,M_\\odot` at
    :math:`3.60\\,M_\\odot`), strictly increasing within every segment, and
    strictly below the Chandrasekhar limit :math:`1.44\\,M_\\odot` across its
    entire domain.

    Parameters
    ----------
    m_init_msun : float
        Initial stellar mass :math:`M_{\\mathrm{init}}` in :math:`M_\\odot`,
        restricted to ``[0.83, 7.20]``.

    Returns
    -------
    float
        White-dwarf final mass :math:`M_{\\mathrm{final}}` in :math:`M_\\odot`.

    Raises
    ------
    ValueError
        If ``m_init_msun`` is not a finite real number or lies outside
        ``[0.83, 7.20]``.
    """
    m_i = _validate_range_inclusive(
        m_init_msun,
        "m_init_msun",
        CUMMINGS18_M_INIT_MIN_MSUN,
        CUMMINGS18_M_INIT_MAX_MSUN,
    )
    if m_i < CUMMINGS18_BREAK_1_MSUN:
        return 0.080 * m_i + 0.489
    if m_i < CUMMINGS18_BREAK_2_MSUN:
        return 0.187 * m_i + 0.184
    return 0.107 * m_i + 0.471


def stellar_ejecta_mass_msun(m_init_msun: float, m_remnant_msun: float) -> float:
    """Compute the stellar mass returned to the ISM as ejecta.

    .. math::
        M_{\\mathrm{ej}} = M_{\\mathrm{init}} - M_{\\mathrm{rem}} \\ge 0

    Parameters
    ----------
    m_init_msun : float
        Initial stellar mass :math:`M_{\\mathrm{init}}` in :math:`M_\\odot`
        (:math:`> 0`).
    m_remnant_msun : float
        Final remnant mass :math:`M_{\\mathrm{rem}}` in :math:`M_\\odot`,
        satisfying :math:`0 < M_{\\mathrm{rem}} \\le M_{\\mathrm{init}}`.

    Returns
    -------
    float
        Ejecta mass :math:`M_{\\mathrm{ej}}` returned to the ISM in
        :math:`M_\\odot` (:math:`\\ge 0`).

    Raises
    ------
    ValueError
        If either mass is non-positive/non-finite or if
        ``m_remnant_msun > m_init_msun``.
    """
    m_i = _validate_positive(m_init_msun, "m_init_msun")
    m_r = _validate_positive(m_remnant_msun, "m_remnant_msun")
    if m_r > m_i:
        raise ValueError(f"m_remnant_msun ({m_r!r}) must not exceed m_init_msun ({m_i!r})")
    return m_i - m_r


def stellar_return_fraction(m_init_msun: float, m_remnant_msun: float) -> float:
    """Compute the fractional mass returned to the ISM by a single star.

    .. math::
        r = \\frac{M_{\\mathrm{init}} - M_{\\mathrm{rem}}}{M_{\\mathrm{init}}}
        \\in [0, 1)

    Parameters
    ----------
    m_init_msun : float
        Initial stellar mass :math:`M_{\\mathrm{init}}` in :math:`M_\\odot`
        (:math:`> 0`).
    m_remnant_msun : float
        Final remnant mass :math:`M_{\\mathrm{rem}}` in :math:`M_\\odot`,
        satisfying :math:`0 < M_{\\mathrm{rem}} \\le M_{\\mathrm{init}}`.

    Returns
    -------
    float
        Fractional mass returned to the ISM in ``[0, 1)``.

    Raises
    ------
    ValueError
        If either mass is non-positive/non-finite or if
        ``m_remnant_msun > m_init_msun``.
    """
    m_ej = stellar_ejecta_mass_msun(m_init_msun, m_remnant_msun)
    return m_ej / float(m_init_msun)


def remnant_type_from_initial_mass(
    m_init_msun: float,
    *,
    m_wd_max: float = DEFAULT_WD_MAX_MSUN,
    m_ns_max: float = DEFAULT_NS_MAX_MSUN,
) -> str:
    """Classify the canonical single-star solar-metallicity evolutionary remnant.

    Uses standard single-star mass thresholds (Fryer et al. 2012; Vincenzo et al.
    2016):

    - :math:`M_{\\mathrm{init}} < 0.8\\,M_\\odot`: ``"main_sequence_long_lived"``
      (main-sequence lifetime exceeds the age of the Universe).
    - :math:`0.8\\,M_\\odot \\le M_{\\mathrm{init}} < m_{\\mathrm{wd,max}}`:
      ``"white_dwarf"``.
    - :math:`m_{\\mathrm{wd,max}} \\le M_{\\mathrm{init}} < m_{\\mathrm{ns,max}}`:
      ``"neutron_star"``.
    - :math:`M_{\\mathrm{init}} \\ge m_{\\mathrm{ns,max}}`: ``"black_hole"``.

    Parameters
    ----------
    m_init_msun : float
        Initial stellar mass :math:`M_{\\mathrm{init}}` in :math:`M_\\odot`
        (:math:`> 0`).
    m_wd_max : float, optional
        Upper mass boundary for white-dwarf progenitors in :math:`M_\\odot`
        (default ``8.0``; must exceed ``0.8``).
    m_ns_max : float, optional
        Upper mass boundary for neutron-star progenitors in :math:`M_\\odot`
        (default ``20.0``; must exceed ``m_wd_max``).

    Returns
    -------
    str
        One of ``"main_sequence_long_lived"``, ``"white_dwarf"``,
        ``"neutron_star"``, or ``"black_hole"``.

    Raises
    ------
    ValueError
        If ``m_init_msun <= 0``, ``m_wd_max <= 0.8``, or
        ``m_ns_max <= m_wd_max``.
    """
    m_i = _validate_positive(m_init_msun, "m_init_msun")
    wd_max = _validate_positive(m_wd_max, "m_wd_max")
    ns_max = _validate_positive(m_ns_max, "m_ns_max")
    if wd_max <= DEFAULT_LONG_LIVED_MAX_MSUN:
        raise ValueError(f"m_wd_max must exceed {DEFAULT_LONG_LIVED_MAX_MSUN}, got {m_wd_max!r}")
    if ns_max <= wd_max:
        raise ValueError(f"m_ns_max ({ns_max!r}) must exceed m_wd_max ({wd_max!r})")
    if m_i < DEFAULT_LONG_LIVED_MAX_MSUN:
        return "main_sequence_long_lived"
    if m_i < wd_max:
        return "white_dwarf"
    if m_i < ns_max:
        return "neutron_star"
    return "black_hole"


def surviving_stellar_mass_msun(
    formed_mass_msun: float,
    *,
    return_fraction_r: float = MADAU14_RETURN_FRACTION_CHABRIER,
) -> float:
    """Compute surviving stellar mass under the instantaneous-recycling approximation.

    Implements the Madau & Dickinson (2014, ARA&A, 52, 415, Section 3.1)
    relation:

    .. math::
        M_{\\mathrm{surv}} = (1 - R)\\,M_{\\mathrm{formed}}

    with canonical IMF-averaged return fractions :math:`R = 0.41` for a
    Chabrier (2003) IMF (default) and :math:`R = 0.27` for a Salpeter (1955)
    IMF (see also Vincenzo et al. 2016).

    Parameters
    ----------
    formed_mass_msun : float
        Total stellar mass formed :math:`M_{\\mathrm{formed}}` in
        :math:`M_\\odot` (:math:`> 0`).
    return_fraction_r : float, optional
        IMF-averaged return fraction :math:`R \\in [0, 1)` (default ``0.41``).

    Returns
    -------
    float
        Surviving stellar mass :math:`M_{\\mathrm{surv}}` in :math:`M_\\odot`.

    Raises
    ------
    ValueError
        If ``formed_mass_msun <= 0`` or ``return_fraction_r`` is outside
        ``[0, 1)``.
    """
    m_formed = _validate_positive(formed_mass_msun, "formed_mass_msun")
    r_frac = _validate_return_fraction(return_fraction_r)
    return (1.0 - r_frac) * m_formed


def formed_mass_from_surviving_msun(
    surviving_mass_msun: float,
    *,
    return_fraction_r: float = MADAU14_RETURN_FRACTION_CHABRIER,
) -> float:
    """Invert the instantaneous-recycling relation to recover total formed mass.

    Exact inverse of :func:`surviving_stellar_mass_msun`:

    .. math::
        M_{\\mathrm{formed}} = \\frac{M_{\\mathrm{surv}}}{1 - R}

    Parameters
    ----------
    surviving_mass_msun : float
        Surviving stellar mass :math:`M_{\\mathrm{surv}}` in :math:`M_\\odot`
        (:math:`> 0`).
    return_fraction_r : float, optional
        IMF-averaged return fraction :math:`R \\in [0, 1)` (default ``0.41``).

    Returns
    -------
    float
        Total formed stellar mass :math:`M_{\\mathrm{formed}}` in
        :math:`M_\\odot`.

    Raises
    ------
    ValueError
        If ``surviving_mass_msun <= 0`` or ``return_fraction_r`` is outside
        ``[0, 1)``.
    """
    m_surv = _validate_positive(surviving_mass_msun, "surviving_mass_msun")
    r_frac = _validate_return_fraction(return_fraction_r)
    return m_surv / (1.0 - r_frac)


def summarize_stellar_remnant(
    m_init_msun: float,
    *,
    ifmr: str = "cummings18",
    m_wd_max: float = DEFAULT_WD_MAX_MSUN,
    m_ns_max: float = DEFAULT_NS_MAX_MSUN,
) -> StellarRemnantSummary:
    """Build a :class:`StellarRemnantSummary` for a single star.

    Classifies the star's remnant fate via
    :func:`remnant_type_from_initial_mass`. When the fate is ``"white_dwarf"``
    and ``m_init_msun`` lies within the chosen IFMR's calibrated initial-mass
    domain, also computes the final white-dwarf mass, ISM ejecta mass, and
    single-star return fraction.

    Parameters
    ----------
    m_init_msun : float
        Initial stellar mass :math:`M_{\\mathrm{init}}` in :math:`M_\\odot`
        (:math:`> 0`).
    ifmr : str, optional
        White-dwarf IFMR to evaluate: ``"cummings18"`` (default) or
        ``"kalirai08"``.
    m_wd_max : float, optional
        Upper mass boundary for white-dwarf progenitors in :math:`M_\\odot`
        (default ``8.0``).
    m_ns_max : float, optional
        Upper mass boundary for neutron-star progenitors in :math:`M_\\odot`
        (default ``20.0``).

    Returns
    -------
    StellarRemnantSummary
        Frozen summary dataclass.

    Raises
    ------
    ValueError
        If ``ifmr`` is unrecognized or mass arguments are invalid.
    """
    if ifmr not in ("cummings18", "kalirai08"):
        raise ValueError(f"ifmr must be 'cummings18' or 'kalirai08', got {ifmr!r}")
    m_i = _validate_positive(m_init_msun, "m_init_msun")
    remnant_type = remnant_type_from_initial_mass(
        m_i,
        m_wd_max=m_wd_max,
        m_ns_max=m_ns_max,
    )
    m_rem: float | None = None
    m_ej: float | None = None
    r_frac: float | None = None
    used_ifmr: str | None = None

    if remnant_type == "white_dwarf":
        if ifmr == "cummings18" and (CUMMINGS18_M_INIT_MIN_MSUN <= m_i <= CUMMINGS18_M_INIT_MAX_MSUN):
            m_rem = cummings18_wd_final_mass_msun(m_i)
            used_ifmr = "cummings18"
        elif ifmr == "kalirai08" and (KALIRAI08_M_INIT_MIN_MSUN <= m_i <= KALIRAI08_M_INIT_MAX_MSUN):
            m_rem = kalirai08_wd_final_mass_msun(m_i)
            used_ifmr = "kalirai08"

        if m_rem is not None:
            m_ej = stellar_ejecta_mass_msun(m_i, m_rem)
            r_frac = stellar_return_fraction(m_i, m_rem)

    return StellarRemnantSummary(
        m_init_msun=m_i,
        remnant_type=remnant_type,
        m_remnant_msun=m_rem,
        m_ejecta_msun=m_ej,
        return_fraction=r_frac,
        ifmr_model=used_ifmr,
    )


def summarize_instantaneous_recycling(
    formed_mass_msun: float,
    *,
    return_fraction_r: float = MADAU14_RETURN_FRACTION_CHABRIER,
) -> InstantaneousRecyclingSummary:
    """Build an :class:`InstantaneousRecyclingSummary` from formed stellar mass.

    Parameters
    ----------
    formed_mass_msun : float
        Total stellar mass formed :math:`M_{\\mathrm{formed}}` in
        :math:`M_\\odot` (:math:`> 0`).
    return_fraction_r : float, optional
        IMF-averaged return fraction :math:`R \\in [0, 1)` (default ``0.41``).

    Returns
    -------
    InstantaneousRecyclingSummary
        Frozen summary dataclass containing formed, surviving, and returned
        masses.
    """
    m_formed = _validate_positive(formed_mass_msun, "formed_mass_msun")
    r_frac = _validate_return_fraction(return_fraction_r)
    m_surv = surviving_stellar_mass_msun(m_formed, return_fraction_r=r_frac)
    m_ret = m_formed - m_surv
    return InstantaneousRecyclingSummary(
        formed_mass_msun=m_formed,
        surviving_mass_msun=m_surv,
        returned_mass_msun=m_ret,
        return_fraction_r=r_frac,
    )
