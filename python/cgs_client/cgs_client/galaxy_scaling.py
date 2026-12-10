"""Pure-Python empirical galaxy scaling relations for HaloSight.

Zero-dependency, offline utilities implementing canonical extragalactic scaling
relations connecting rotation velocity, baryonic and stellar mass, gas-phase
metallicity, star formation rate, specific SFR, mass-doubling timescale, and
effective half-light radius without requiring ``astropy`` or ``scipy``:

- **Baryonic Tully-Fisher Relation (BTFR)** — Lelli et al. (2019, MNRAS, 484,
  3267):
  :math:`\\log_{10}(M_b / M_\\odot) = 3.85 \\log_{10}(v_f / \\mathrm{km\\,s^{-1}}) + 1.99`.
- **Mass-Metallicity Relation (MZR)** — Tremonti et al. (2004, ApJ, 613, 898,
  Eq. 3):
  :math:`12 + \\log_{10}(\\mathrm{O/H}) = -1.492 + 1.847 \\log_{10} M_* - 0.08026 (\\log_{10} M_*)^2`
  over :math:`M_* \\in [10^{8.5}, 10^{11.5}]\\,M_\\odot`.
- **Star-Forming Main Sequence (SFMS)** — Speagle et al. (2014, ApJS, 214, 15,
  Eq. 28):
  :math:`\\log_{10}(\\mathrm{SFR} / M_\\odot\\,\\mathrm{yr}^{-1}) = (0.84 - 0.026 t)\\log_{10} M_* - (6.51 - 0.11 t)`
  as a function of cosmic age :math:`t` in Gyr.
- **Specific SFR and Mass-Doubling Time**:
  :math:`\\mathrm{sSFR} = (\\mathrm{SFR} / M_*) \\times 10^9\\,\\mathrm{Gyr}^{-1}`
  and :math:`t_{\\mathrm{double}} = 1 / \\mathrm{sSFR}` in Gyr.
- **Galaxy Size-Mass Relation** — van der Wel et al. (2014, ApJ, 788, 28,
  Table 1 low-:math:`z` parameterization):
  :math:`R_e = A (M_* / 5 \\times 10^{10}\\,M_\\odot)^{\\alpha}` for late-type
  (:math:`A = 6.0\\,\\mathrm{kpc}, \\alpha = 0.22`) and early-type
  (:math:`A = 3.5\\,\\mathrm{kpc}, \\alpha = 0.75`) galaxies.

References
----------
- Tremonti, C. A., et al. (2004), ApJ, 613, 898 (SDSS mass-metallicity relation).
- Speagle, J. S., Steinhardt, C. L., Capak, P. L., & Silverman, J. D. (2014),
  ApJS, 214, 15, Eq. 28 (consensus Star-Forming Main Sequence).
- van der Wel, A., et al. (2014), ApJ, 788, 28, Table 1 (3D-HST+CANDELS
  galaxy size-mass distribution).
- Lelli, F., McGaugh, S. S., Schombert, J. M., Desmond, H., & Katz, H. (2019),
  MNRAS, 484, 3267 (SPARC Baryonic Tully-Fisher Relation).
"""

from __future__ import annotations

import math
import numbers
from typing import Any

__all__ = [
    "DEFAULT_COSMIC_AGE_GYR",
    "LELLI19_BTFR_SLOPE",
    "LELLI19_BTFR_ZERO_POINT_LOG10",
    "SPEAGLE14_INTERCEPT_CONST",
    "SPEAGLE14_INTERCEPT_T_COEFF",
    "SPEAGLE14_SLOPE_CONST",
    "SPEAGLE14_SLOPE_T_COEFF",
    "TREMONTI04_C0",
    "TREMONTI04_C1",
    "TREMONTI04_C2",
    "TREMONTI04_LOG10_MSTAR_MAX",
    "TREMONTI04_LOG10_MSTAR_MIN",
    "TREMONTI04_MSTAR_MAX_MSUN",
    "TREMONTI04_MSTAR_MIN_MSUN",
    "VANDERWEL14_EARLY_ALPHA",
    "VANDERWEL14_EARLY_A_KPC",
    "VANDERWEL14_LATE_ALPHA",
    "VANDERWEL14_LATE_A_KPC",
    "VANDERWEL14_PIVOT_MASS_MSUN",
    "YR_PER_GYR",
    "baryonic_tully_fisher_mass_msun",
    "mass_doubling_time_gyr",
    "speagle14_sfms_sfr_msun_yr",
    "specific_sfr_gyr_inv",
    "tremonti04_mzr_oh",
    "vanderwel14_effective_radius_kpc",
]

#: Number of years in one gigayear.
YR_PER_GYR: float = 1.0e9

#: Default cosmic age at z = 0 [Gyr] (flat LambdaCDM, Planck 2018).
DEFAULT_COSMIC_AGE_GYR: float = 13.7

#: Lelli et al. (2019, MNRAS, 484, 3267) SPARC BTFR power-law slope.
LELLI19_BTFR_SLOPE: float = 3.85

#: Lelli et al. (2019, MNRAS, 484, 3267) SPARC BTFR log10 zero-point [Msun].
LELLI19_BTFR_ZERO_POINT_LOG10: float = 1.99

#: Tremonti et al. (2004, ApJ, 613, 898, Eq. 3) MZR constant term.
TREMONTI04_C0: float = -1.492

#: Tremonti et al. (2004, ApJ, 613, 898, Eq. 3) MZR linear log10(M*) coefficient.
TREMONTI04_C1: float = 1.847

#: Tremonti et al. (2004, ApJ, 613, 898, Eq. 3) MZR quadratic log10(M*)^2 coefficient.
TREMONTI04_C2: float = -0.08026

#: Lower log10(M* / Msun) validity bound for Tremonti et al. (2004) MZR.
TREMONTI04_LOG10_MSTAR_MIN: float = 8.5

#: Upper log10(M* / Msun) validity bound for Tremonti et al. (2004) MZR.
TREMONTI04_LOG10_MSTAR_MAX: float = 11.5

#: Lower stellar-mass validity bound [Msun] for Tremonti et al. (2004) MZR (10^8.5 Msun).
TREMONTI04_MSTAR_MIN_MSUN: float = math.pow(10.0, TREMONTI04_LOG10_MSTAR_MIN)

#: Upper stellar-mass validity bound [Msun] for Tremonti et al. (2004) MZR (10^11.5 Msun).
TREMONTI04_MSTAR_MAX_MSUN: float = math.pow(10.0, TREMONTI04_LOG10_MSTAR_MAX)

#: Speagle et al. (2014, ApJS, 214, 15, Eq. 28) SFMS slope constant term.
SPEAGLE14_SLOPE_CONST: float = 0.84

#: Speagle et al. (2014, ApJS, 214, 15, Eq. 28) SFMS slope cosmic-age coefficient [Gyr^-1].
SPEAGLE14_SLOPE_T_COEFF: float = 0.026

#: Speagle et al. (2014, ApJS, 214, 15, Eq. 28) SFMS intercept constant term.
SPEAGLE14_INTERCEPT_CONST: float = 6.51

#: Speagle et al. (2014, ApJS, 214, 15, Eq. 28) SFMS intercept cosmic-age coefficient [Gyr^-1].
SPEAGLE14_INTERCEPT_T_COEFF: float = 0.11

#: van der Wel et al. (2014, ApJ, 788, 28, Table 1) pivot stellar mass [Msun].
VANDERWEL14_PIVOT_MASS_MSUN: float = 5.0e10

#: van der Wel et al. (2014, Table 1, rounded low-z) late-type normalization A [kpc].
VANDERWEL14_LATE_A_KPC: float = 6.0

#: van der Wel et al. (2014, Table 1, rounded low-z) late-type power-law slope alpha.
VANDERWEL14_LATE_ALPHA: float = 0.22

#: van der Wel et al. (2014, Table 1, rounded low-z) early-type normalization A [kpc].
VANDERWEL14_EARLY_A_KPC: float = 3.5

#: van der Wel et al. (2014, Table 1, rounded low-z) early-type power-law slope alpha.
VANDERWEL14_EARLY_ALPHA: float = 0.75


def _is_bool_like(value: Any) -> bool:
    return isinstance(value, bool) or type(value).__name__ == "bool_"


def _require_finite_float(value: Any, name: str) -> float:
    if _is_bool_like(value) or not isinstance(value, numbers.Real):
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


def _validate_non_negative(value: float, name: str) -> float:
    out = _require_finite_float(value, name)
    if out < 0.0:
        raise ValueError(f"{name} must be non-negative, got {value!r}")
    return out


# ---------------------------------------------------------------------------
# Baryonic Tully-Fisher Relation (Lelli et al. 2019)
# ---------------------------------------------------------------------------


def baryonic_tully_fisher_mass_msun(
    v_flat_kms: float,
    *,
    slope: float = LELLI19_BTFR_SLOPE,
    zero_point_log10: float = LELLI19_BTFR_ZERO_POINT_LOG10,
) -> float:
    """Baryonic mass :math:`M_b` from the Baryonic Tully-Fisher Relation (BTFR).

    Implements Lelli et al. (2019, MNRAS, 484, 3267):

    .. math::
        \\log_{10}\\!\\left(\\frac{M_b}{M_\\odot}\\right)
        = \\mathrm{slope} \\cdot \\log_{10}\\!\\left(\\frac{v_f}{\\mathrm{km\\,s^{-1}}}\\right)
        + \\mathrm{zero\\_point\\_log10}

    With the default SPARC calibration (``slope=3.85``, ``zero_point_log10=1.99``),
    a Milky-Way-scale flat rotation speed :math:`v_f = 200\\,\\mathrm{km\\,s^{-1}}`
    yields :math:`M_b \\approx 7.06 \\times 10^{10}\\,M_\\odot`.

    Parameters
    ----------
    v_flat_kms:
        Asymptotic flat rotation velocity :math:`v_f > 0` [km s^-1].
    slope:
        Power-law slope of :math:`\\log_{10} M_b` vs :math:`\\log_{10} v_f`
        (default: ``3.85``, strictly positive).
    zero_point_log10:
        Logarithmic zero-point :math:`\\log_{10}(M_b / M_\\odot)` at
        :math:`v_f = 1\\,\\mathrm{km\\,s^{-1}}` (default: ``1.99``).

    Returns
    -------
    float
        Total baryonic mass :math:`M_b` in solar masses [:math:`M_\\odot`].
    """
    v_flat = _validate_positive(v_flat_kms, "v_flat_kms")
    btfr_slope = _validate_positive(slope, "slope")
    zp = _require_finite_float(zero_point_log10, "zero_point_log10")

    log10_mb = btfr_slope * math.log10(v_flat) + zp
    try:
        result = math.pow(10.0, log10_mb)
    except OverflowError as exc:
        raise ValueError(
            f"BTFR mass overflows float64 for v_flat_kms={v_flat_kms!r}, "
            f"slope={slope!r}, zero_point_log10={zero_point_log10!r}"
        ) from exc
    if not math.isfinite(result):
        raise ValueError(
            f"BTFR mass is non-finite for v_flat_kms={v_flat_kms!r}, "
            f"slope={slope!r}, zero_point_log10={zero_point_log10!r}"
        )
    return result


# ---------------------------------------------------------------------------
# Mass-Metallicity Relation (Tremonti et al. 2004)
# ---------------------------------------------------------------------------


def tremonti04_mzr_oh(m_star_msun: float) -> float:
    """Gas-phase oxygen abundance :math:`12 + \\log_{10}(\\mathrm{O/H})` from SDSS MZR.

    Implements Tremonti et al. (2004, ApJ, 613, 898, Eq. 3):

    .. math::
        12 + \\log_{10}(\\mathrm{O/H})
        = -1.492 + 1.847 \\log_{10}(M_* / M_\\odot)
          - 0.08026 \\left[\\log_{10}(M_* / M_\\odot)\\right]^2

    Calibrated over :math:`M_* \\in [10^{8.5}, 10^{11.5}]\\,M_\\odot`. The
    polynomial increases monotonically across this entire domain (turning over
    just above the upper bound at :math:`\\log_{10}(M_* / M_\\odot) \\approx 11.51`)
    and gives :math:`12 + \\log_{10}(\\mathrm{O/H}) \\approx 9.05` at
    :math:`M_* = 10^{10.5}\\,M_\\odot`.

    Parameters
    ----------
    m_star_msun:
        Galaxy stellar mass :math:`M_* \\in [10^{8.5}, 10^{11.5}]\\,M_\\odot` [:math:`M_\\odot`].

    Returns
    -------
    float
        Gas-phase oxygen abundance :math:`12 + \\log_{10}(\\mathrm{O/H})` [dex].
    """
    m_star = _validate_positive(m_star_msun, "m_star_msun")
    if m_star < TREMONTI04_MSTAR_MIN_MSUN or m_star > TREMONTI04_MSTAR_MAX_MSUN:
        raise ValueError(
            f"m_star_msun must lie within [10^{TREMONTI04_LOG10_MSTAR_MIN}, "
            f"10^{TREMONTI04_LOG10_MSTAR_MAX}] Msun for Tremonti et al. (2004) MZR, "
            f"got {m_star_msun!r}"
        )

    log10_m = math.log10(m_star)
    return TREMONTI04_C0 + TREMONTI04_C1 * log10_m + TREMONTI04_C2 * (log10_m * log10_m)


# ---------------------------------------------------------------------------
# Star-Forming Main Sequence (Speagle et al. 2014) & sSFR / Doubling Time
# ---------------------------------------------------------------------------


def speagle14_sfms_sfr_msun_yr(
    m_star_msun: float,
    cosmic_age_gyr: float = DEFAULT_COSMIC_AGE_GYR,
) -> float:
    """Star-Forming Main Sequence (SFMS) star formation rate :math:`\\mathrm{SFR}(M_*, t)`.

    Implements Speagle et al. (2014, ApJS, 214, 15, Eq. 28):

    .. math::
        \\log_{10}\\!\\left(\\frac{\\mathrm{SFR}}{M_\\odot\\,\\mathrm{yr}^{-1}}\\right)
        = (0.84 - 0.026\\,t)\\log_{10}(M_* / M_\\odot) - (6.51 - 0.11\\,t)

    where :math:`t` is the age of the Universe in Gyr (calibrated over
    :math:`0 \\lesssim z \\lesssim 6`, i.e., :math:`t \\in [0.9, 13.8]\\,\\mathrm{Gyr}`).

    Parameters
    ----------
    m_star_msun:
        Galaxy stellar mass :math:`M_* > 0` [:math:`M_\\odot`].
    cosmic_age_gyr:
        Age of the Universe :math:`t > 0` [Gyr] (default: ``13.7`` Gyr at :math:`z = 0`).

    Returns
    -------
    float
        Main-sequence star formation rate [:math:`M_\\odot\\,\\mathrm{yr}^{-1}`].
    """
    m_star = _validate_positive(m_star_msun, "m_star_msun")
    age_gyr = _validate_positive(cosmic_age_gyr, "cosmic_age_gyr")

    slope = SPEAGLE14_SLOPE_CONST - SPEAGLE14_SLOPE_T_COEFF * age_gyr
    intercept = SPEAGLE14_INTERCEPT_CONST - SPEAGLE14_INTERCEPT_T_COEFF * age_gyr
    log10_sfr = slope * math.log10(m_star) - intercept

    try:
        result = math.pow(10.0, log10_sfr)
    except OverflowError as exc:
        raise ValueError(
            f"SFMS SFR overflows float64 for m_star_msun={m_star_msun!r}, "
            f"cosmic_age_gyr={cosmic_age_gyr!r}"
        ) from exc
    if not math.isfinite(result):
        raise ValueError(
            f"SFMS SFR is non-finite for m_star_msun={m_star_msun!r}, "
            f"cosmic_age_gyr={cosmic_age_gyr!r}"
        )
    return result


def specific_sfr_gyr_inv(sfr_msun_yr: float, m_star_msun: float) -> float:
    """Specific star formation rate :math:`\\mathrm{sSFR} = \\mathrm{SFR} / M_*` in :math:`\\mathrm{Gyr}^{-1}`.

    .. math::
        \\mathrm{sSFR} = \\frac{\\mathrm{SFR}}{M_*} \\times 10^9\\,\\mathrm{Gyr}^{-1}

    Parameters
    ----------
    sfr_msun_yr:
        Star formation rate :math:`\\mathrm{SFR} \\ge 0` [:math:`M_\\odot\\,\\mathrm{yr}^{-1}`].
    m_star_msun:
        Galaxy stellar mass :math:`M_* > 0` [:math:`M_\\odot`].

    Returns
    -------
    float
        Specific star formation rate [:math:`\\mathrm{Gyr}^{-1}`].
    """
    sfr = _validate_non_negative(sfr_msun_yr, "sfr_msun_yr")
    m_star = _validate_positive(m_star_msun, "m_star_msun")
    return (sfr / m_star) * YR_PER_GYR


def mass_doubling_time_gyr(sfr_msun_yr: float, m_star_msun: float) -> float:
    """Stellar mass-doubling timescale :math:`t_{\\mathrm{double}} = M_* / \\mathrm{SFR}` in Gyr.

    Satisfies the exact reciprocal identity
    :math:`\\mathrm{sSFR}\\,[\\mathrm{Gyr}^{-1}] \\times t_{\\mathrm{double}}\\,[\\mathrm{Gyr}] = 1`.

    Parameters
    ----------
    sfr_msun_yr:
        Star formation rate :math:`\\mathrm{SFR} > 0` [:math:`M_\\odot\\,\\mathrm{yr}^{-1}`].
    m_star_msun:
        Galaxy stellar mass :math:`M_* > 0` [:math:`M_\\odot`].

    Returns
    -------
    float
        Mass-doubling timescale at constant SFR [Gyr].
    """
    sfr = _validate_positive(sfr_msun_yr, "sfr_msun_yr")
    m_star = _validate_positive(m_star_msun, "m_star_msun")
    return (m_star / sfr) / YR_PER_GYR


# ---------------------------------------------------------------------------
# Galaxy Size-Mass Relation (van der Wel et al. 2014)
# ---------------------------------------------------------------------------


def vanderwel14_effective_radius_kpc(
    m_star_msun: float,
    *,
    galaxy_type: str = "late",
) -> float:
    """Effective half-light radius :math:`R_e` from the van der Wel et al. (2014) size-mass relation.

    Implements the rounded low-:math:`z` parameterization of van der Wel et al.
    (2014, ApJ, 788, 28, Table 1):

    .. math::
        R_e = A \\left(\\frac{M_*}{5 \\times 10^{10}\\,M_\\odot}\\right)^{\\alpha}

    with:
    - ``"late"`` (star-forming / late-type): :math:`A = 6.0\\,\\mathrm{kpc}`, :math:`\\alpha = 0.22`
    - ``"early"`` (quiescent / early-type): :math:`A = 3.5\\,\\mathrm{kpc}`, :math:`\\alpha = 0.75`

    Note: the exact Table 1 row at :math:`z = 0.25` lists
    :math:`\\log_{10}(A/\\mathrm{kpc}) = 0.86` (:math:`7.24\\,\\mathrm{kpc}`),
    :math:`\\alpha = 0.25` for late-type galaxies and
    :math:`\\log_{10}(A/\\mathrm{kpc}) = 0.60` (:math:`3.98\\,\\mathrm{kpc}`),
    :math:`\\alpha = 0.75` for early-type galaxies, while the :math:`z = 0.75`
    late-type row has :math:`\\log_{10}(A/\\mathrm{kpc}) = 0.78`
    (:math:`6.03\\,\\mathrm{kpc}`), :math:`\\alpha = 0.22`. The rounded low-:math:`z`
    defaults above are retained as the module's canonical benchmark values.

    Parameters
    ----------
    m_star_msun:
        Galaxy stellar mass :math:`M_* > 0` [:math:`M_\\odot`].
    galaxy_type:
        Morphological/star-formation class: ``"late"`` (default) or ``"early"``
        (case-insensitive).

    Returns
    -------
    float
        Effective half-light radius :math:`R_e` [kpc].
    """
    m_star = _validate_positive(m_star_msun, "m_star_msun")
    if not isinstance(galaxy_type, str):
        raise ValueError(
            f"galaxy_type must be 'late' or 'early', got {type(galaxy_type).__name__}"
        )
    normalized = galaxy_type.strip().lower()
    if normalized == "late":
        amp_kpc = VANDERWEL14_LATE_A_KPC
        alpha = VANDERWEL14_LATE_ALPHA
    elif normalized == "early":
        amp_kpc = VANDERWEL14_EARLY_A_KPC
        alpha = VANDERWEL14_EARLY_ALPHA
    else:
        raise ValueError(
            f"galaxy_type must be 'late' or 'early', got {galaxy_type!r}"
        )

    return amp_kpc * math.pow(m_star / VANDERWEL14_PIVOT_MASS_MSUN, alpha)
