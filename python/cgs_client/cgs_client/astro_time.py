"""Pure-Python astronomical time, Julian Date / MJD, and sidereal time utilities.

Zero-dependency, offline time-scale conversions for HaloSight observational
planning, target transit calculations, and archival epoch alignment without
requiring ``astropy`` or ``scipy``:

* Exact proleptic Gregorian UTC calendar date/time to Julian Date (JD) using
  calendar validation via :class:`datetime.date` (Meeus 1998, Ch. 7).
* Exact Julian Date (JD) <-> Modified Julian Date (MJD) conversions
  (:math:`\\mathrm{MJD} = \\mathrm{JD} - 2400000.5`; IAU 1973).
* Exact Julian Date (JD) <-> Julian Epoch conversions
  (:math:`J = 2000.0 + (\\mathrm{JD} - 2451545.0) / 365.25`).
* Greenwich Mean Sidereal Time (GMST) in degrees from ``JD_UT1`` using the
  IAU 1982 / USNO / Meeus (1998, Eq. 12.4) polynomial.
* Local Sidereal Time (LST) in :math:`[0^\\circ, 360^\\circ)` and signed
  Hour Angle :math:`H = \\mathrm{LST} - \\alpha` wrapped into
  :math:`[-180^\\circ, 180^\\circ)`.

References
----------
* Meeus, J. (1998), *Astronomical Algorithms*, 2nd ed., Willmann-Bell,
  Chapters 7 and 12.
* IAU (1982) / Aoki, S., Guinot, B., Kaplan, G. H., Kinoshita, H.,
  McCarthy, D. D., & Seidelmann, P. K. (1982), *A&A*, 105, 359.
* U.S. Naval Observatory (USNO), *Approximate Sidereal Time*.
"""

from __future__ import annotations

import datetime
import math
import numbers
from typing import Any

__all__ = [
    "DAYS_PER_JULIAN_CENTURY",
    "DAYS_PER_JULIAN_YEAR",
    "JD_J2000",
    "JD_UNIX_EPOCH",
    "MJD_OFFSET",
    "SECONDS_PER_DAY",
    "gmst_deg_from_jd",
    "gregorian_to_jd",
    "hour_angle_deg",
    "jd_to_julian_epoch",
    "jd_to_mjd",
    "julian_epoch_to_jd",
    "local_sidereal_time_deg",
    "mjd_to_jd",
]

#: Julian Date of the J2000.0 standard epoch (2000-01-01 12:00:00 TT/UT, exact).
JD_J2000: float = 2451545.0

#: Julian Date of the Unix epoch (1970-01-01 00:00:00 UTC, exact).
JD_UNIX_EPOCH: float = 2440587.5

#: Offset between Julian Date and Modified Julian Date (exact, IAU 1973).
MJD_OFFSET: float = 2400000.5

#: Length of a Julian year in days (exact, IAU).
DAYS_PER_JULIAN_YEAR: float = 365.25

#: Length of a Julian century in days (exact, IAU).
DAYS_PER_JULIAN_CENTURY: float = 36525.0

#: SI seconds per mean solar day (exact).
SECONDS_PER_DAY: float = 86400.0

#: Integer offset from ``datetime.date.toordinal()`` to Julian Day Number at noon.
#: For 2000-01-01: ``date(2000, 1, 1).toordinal() == 730120`` and
#: ``730120 + 1721425 == 2451545`` (J2000.0 noon).
_ORDINAL_TO_JDN_NOON: int = 1721425

# IAU 1982 / Meeus (1998, Eq. 12.4) GMST polynomial coefficients [deg].
_GMST_J2000_DEG: float = 280.46061837
_GMST_RATE_EXCESS_DEG_PER_DAY: float = 0.98564736629  # 360.98564736629 - 360.0
_GMST_T2_COEFF_DEG: float = 0.000387933
_GMST_T3_DIVISOR: float = 38710000.0


def _is_bool_like(value: Any) -> bool:
    return isinstance(value, bool) or type(value).__name__ == "bool_"


def _require_finite_float(value: Any, name: str) -> float:
    if _is_bool_like(value) or not isinstance(value, numbers.Real):
        raise ValueError(f"{name} must be a finite real number, got {type(value).__name__}")
    out = float(value)
    if not math.isfinite(out):
        raise ValueError(f"{name} must be finite, got {value!r}")
    return out


def _require_int(value: Any, name: str) -> int:
    if _is_bool_like(value) or not isinstance(value, numbers.Integral):
        raise ValueError(f"{name} must be an integer, got {type(value).__name__}")
    return int(value)


def _wrap_deg_360(angle_deg: float) -> float:
    wrapped = angle_deg % 360.0
    if wrapped >= 360.0 or wrapped == 0.0:
        return 0.0
    return wrapped


def _wrap_deg_signed_180(angle_deg: float) -> float:
    wrapped = (angle_deg + 180.0) % 360.0 - 180.0
    if wrapped >= 180.0:
        return -180.0
    if wrapped == 0.0:
        return 0.0
    return wrapped


def gregorian_to_jd(
    year: int,
    month: int,
    day: int,
    hour: int = 0,
    minute: int = 0,
    second: float = 0.0,
) -> float:
    """Convert a proleptic Gregorian calendar UTC date/time to Julian Date (JD).

    Calendar validity (month lengths, leap years, and supported year range
    ``1..9999``) is enforced via :class:`datetime.date`. Matches Meeus (1998,
    Ch. 7, Eq. 7.1) across the entire proleptic Gregorian calendar, with exact
    dyadic representation at 00:00, 06:00, 12:00, and 18:00 UTC (e.g.,
    ``2000-01-01 12:00:00`` -> ``2451545.0`` exact; ``1970-01-01 00:00:00`` ->
    ``2440587.5`` exact).

    Parameters
    ----------
    year:
        Gregorian calendar year in ``[1, 9999]``.
    month:
        Calendar month in ``[1, 12]``.
    day:
        Day of month valid for ``(year, month)``.
    hour:
        UTC hour of day in ``[0, 23]`` (default ``0``).
    minute:
        UTC minute of hour in ``[0, 59]`` (default ``0``).
    second:
        UTC second of minute in ``[0.0, 60.0)`` (default ``0.0``).

    Returns
    -------
    float
        Julian Date (days since 4713 BCE November 24 12:00 UTC proleptic
        Gregorian).

    Raises
    ------
    ValueError
        If any argument has an invalid type (including booleans), is
        non-finite, represents a nonexistent calendar date (e.g.,
        ``2023-02-29``), or has an out-of-range time-of-day component.
    """
    y = _require_int(year, "year")
    m = _require_int(month, "month")
    d = _require_int(day, "day")
    hr = _require_int(hour, "hour")
    mn = _require_int(minute, "minute")
    sec = _require_finite_float(second, "second")

    # Enforce Gregorian calendar validity (including leap-year rules).
    cal_date = datetime.date(y, m, d)

    if hr < 0 or hr > 23:
        raise ValueError(f"hour must be in [0, 23], got {hour!r}")
    if mn < 0 or mn > 59:
        raise ValueError(f"minute must be in [0, 59], got {minute!r}")
    if sec < 0.0 or sec >= 60.0:
        raise ValueError(f"second must be in [0, 60), got {second!r}")

    jdn_noon = cal_date.toordinal() + _ORDINAL_TO_JDN_NOON
    day_fraction_from_noon = ((hr - 12) * 3600.0 + mn * 60.0 + sec) / SECONDS_PER_DAY
    return float(jdn_noon) + day_fraction_from_noon


def jd_to_mjd(jd: float) -> float:
    """Convert Julian Date (JD) to Modified Julian Date (MJD).

    .. math::

        \\mathrm{MJD} = \\mathrm{JD} - 2400000.5

    Parameters
    ----------
    jd:
        Julian Date.

    Returns
    -------
    float
        Modified Julian Date.
    """
    jd_val = _require_finite_float(jd, "jd")
    return jd_val - MJD_OFFSET


def mjd_to_jd(mjd: float) -> float:
    """Convert Modified Julian Date (MJD) to Julian Date (JD).

    .. math::

        \\mathrm{JD} = \\mathrm{MJD} + 2400000.5

    Parameters
    ----------
    mjd:
        Modified Julian Date.

    Returns
    -------
    float
        Julian Date.
    """
    mjd_val = _require_finite_float(mjd, "mjd")
    return mjd_val + MJD_OFFSET


def jd_to_julian_epoch(jd: float) -> float:
    """Convert Julian Date (JD) to Julian Epoch (e.g., ``2000.0`` for J2000.0).

    .. math::

        J = 2000.0 + \\frac{\\mathrm{JD} - 2451545.0}{365.25}

    Parameters
    ----------
    jd:
        Julian Date.

    Returns
    -------
    float
        Julian epoch in Julian years.
    """
    jd_val = _require_finite_float(jd, "jd")
    return 2000.0 + (jd_val - JD_J2000) / DAYS_PER_JULIAN_YEAR


def julian_epoch_to_jd(epoch: float) -> float:
    """Convert Julian Epoch (e.g., ``2000.0`` for J2000.0) to Julian Date (JD).

    .. math::

        \\mathrm{JD} = 2451545.0 + (J - 2000.0) \\times 365.25

    Parameters
    ----------
    epoch:
        Julian epoch in Julian years.

    Returns
    -------
    float
        Julian Date.
    """
    epoch_val = _require_finite_float(epoch, "epoch")
    return JD_J2000 + (epoch_val - 2000.0) * DAYS_PER_JULIAN_YEAR


def gmst_deg_from_jd(jd_ut1: float) -> float:
    """Greenwich Mean Sidereal Time (GMST) in degrees from ``JD_UT1``.

    Implements the IAU 1982 / USNO / Meeus (1998, Ch. 12, Eq. 12.4) expression:

    .. math::

        \\theta_{\\mathrm{GMST}} =
            280.46061837
            + 360.98564736629\\,D
            + 0.000387933\\,T^2
            - \\frac{T^3}{38710000}

    where :math:`D = \\mathrm{JD}_{\\mathrm{UT1}} - 2451545.0` and
    :math:`T = D / 36525.0`. To preserve floating-point precision far from
    J2000.0, the integer-day multiple of :math:`360^\\circ` in
    :math:`360.98564736629\\,D` is reduced analytically before wrapping into
    :math:`[0^\\circ, 360^\\circ)`.

    Parameters
    ----------
    jd_ut1:
        Julian Date on the UT1 time scale (UTC approximates UT1 to within
        ``< 0.9 s`` / ``< 0.004 deg``).

    Returns
    -------
    float
        Greenwich Mean Sidereal Time in degrees, wrapped into ``[0, 360)``.
    """
    jd_val = _require_finite_float(jd_ut1, "jd_ut1")
    d = jd_val - JD_J2000
    t = d / DAYS_PER_JULIAN_CENTURY
    frac_day = d - math.floor(d)
    theta_deg = (
        _GMST_J2000_DEG
        + 360.0 * frac_day
        + _GMST_RATE_EXCESS_DEG_PER_DAY * d
        + _GMST_T2_COEFF_DEG * (t * t)
        - (t * t * t) / _GMST_T3_DIVISOR
    )
    return _wrap_deg_360(theta_deg)


def local_sidereal_time_deg(jd_ut1: float, east_longitude_deg: float) -> float:
    """Local Mean Sidereal Time (LST) in degrees for an East longitude.

    .. math::

        \\mathrm{LST} = (\\mathrm{GMST}(\\mathrm{JD}_{\\mathrm{UT1}})
                        + \\lambda_{\\mathrm{East}}) \\bmod 360^\\circ

    Parameters
    ----------
    jd_ut1:
        Julian Date on the UT1 time scale.
    east_longitude_deg:
        Observer geodetic longitude in degrees, positive East (e.g.,
        ``-155.47`` or ``+204.53`` for Mauna Kea; ``+0.0`` for Greenwich).

    Returns
    -------
    float
        Local Mean Sidereal Time in degrees, wrapped into ``[0, 360)``.
    """
    gmst = gmst_deg_from_jd(jd_ut1)
    lon = _require_finite_float(east_longitude_deg, "east_longitude_deg")
    return _wrap_deg_360(gmst + lon)


def hour_angle_deg(lst_deg: float, ra_deg: float) -> float:
    """Signed local Hour Angle in degrees, wrapped into ``[-180, 180)``.

    .. math::

        H = \\operatorname{wrap}_{[-180^\\circ, 180^\\circ)}(\\mathrm{LST} - \\alpha)

    By astronomical convention, :math:`H = 0^\\circ` at upper meridian
    transit, :math:`H < 0^\\circ` east of the meridian (rising), and
    :math:`H > 0^\\circ` west of the meridian (setting).

    Parameters
    ----------
    lst_deg:
        Local Sidereal Time in degrees.
    ra_deg:
        Target Right Ascension in degrees.

    Returns
    -------
    float
        Hour angle in degrees in ``[-180, 180)``.
    """
    lst = _require_finite_float(lst_deg, "lst_deg")
    ra = _require_finite_float(ra_deg, "ra_deg")
    return _wrap_deg_signed_180(lst - ra)
