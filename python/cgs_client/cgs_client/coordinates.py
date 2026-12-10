"""Pure-Python celestial coordinate transforms and spherical geometry for HaloSight.

Zero-dependency, offline utilities for circumgalactic medium (CGM) sightline and
galaxy geometry without requiring ``astropy`` or ``scipy``:

* Exact spherical Vincenty (1975) angular separation in arcseconds, immune to
  ``cos(Delta theta)`` catastrophic cancellation for sub-arcsecond QSO-galaxy
  pairs as well as antipodal 180-degree separations.
* East-of-North position angle on the celestial sphere.
* Sexagesimal Right Ascension (HMS) and Declination (DMS) conversions with an
  explicit ``+1``/``-1`` sign to prevent ``-0`` sign loss for southern
  declinations (e.g., ``-00:15:30``).
* Exact ICRS/J2000 to Galactic ``(l, b)`` transformation using the Hipparcos/IAU
  J2000 North Galactic Pole
  (:math:`\\alpha_{\\mathrm{NGP}} = 192.85948^\\circ`,
  :math:`\\delta_{\\mathrm{NGP}} = +27.12825^\\circ`,
  :math:`l_{\\mathrm{NCP}} = 122.93192^\\circ`).
"""

from __future__ import annotations

import math
import numbers
from typing import Any

__all__ = [
    "ARCSEC_PER_DEG",
    "ARCSEC_PER_RAD",
    "DEG_PER_HOUR",
    "GALACTIC_NCP_L_DEG",
    "GALACTIC_NGP_DEC_DEG",
    "GALACTIC_NGP_RA_DEG",
    "angular_separation_arcsec",
    "dec_deg_to_dms",
    "dms_to_dec_deg",
    "hms_to_ra_deg",
    "icrs_to_galactic_deg",
    "position_angle_deg",
    "ra_deg_to_hms",
]

#: Arcseconds per degree (exact).
ARCSEC_PER_DEG: float = 3600.0

#: Arcseconds per radian (180 * 3600 / pi).
ARCSEC_PER_RAD: float = 648_000.0 / math.pi

#: Degrees of Right Ascension per hour (exact).
DEG_PER_HOUR: float = 15.0

#: J2000/ICRS Right Ascension of the North Galactic Pole [deg] (Hipparcos/IAU).
GALACTIC_NGP_RA_DEG: float = 192.85948

#: J2000/ICRS Declination of the North Galactic Pole [deg] (Hipparcos/IAU).
GALACTIC_NGP_DEC_DEG: float = 27.12825

#: Galactic longitude of the J2000 North Celestial Pole [deg] (Hipparcos/IAU).
GALACTIC_NCP_L_DEG: float = 122.93192

_NGP_RA_RAD: float = math.radians(GALACTIC_NGP_RA_DEG)
_NGP_DEC_RAD: float = math.radians(GALACTIC_NGP_DEC_DEG)
_SIN_NGP_DEC: float = math.sin(_NGP_DEC_RAD)
_COS_NGP_DEC: float = math.cos(_NGP_DEC_RAD)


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


def _validate_ra_deg(ra_deg: float, name: str = "ra_deg") -> float:
    return _require_finite_float(ra_deg, name)


def _validate_dec_deg(dec_deg: float, name: str = "dec_deg") -> float:
    val = _require_finite_float(dec_deg, name)
    if val < -90.0 or val > 90.0:
        raise ValueError(f"{name} must be in [-90, 90], got {dec_deg!r}")
    return val


def _wrap_deg_360(angle_deg: float) -> float:
    wrapped = angle_deg % 360.0
    if wrapped >= 360.0 or wrapped == 0.0:
        return 0.0
    return wrapped


def angular_separation_arcsec(
    ra1_deg: float,
    dec1_deg: float,
    ra2_deg: float,
    dec2_deg: float,
) -> float:
    """Exact spherical angular separation in arcseconds via Vincenty (1975).

    Uses the numerically stable ``atan2`` form:

    .. math::

        \\Delta\\theta = \\operatorname{atan2}\\!\\left(
            \\sqrt{(\\cos\\delta_2 \\sin\\Delta\\alpha)^2
                  + (\\cos\\delta_1 \\sin\\delta_2 - \\sin\\delta_1 \\cos\\delta_2 \\cos\\Delta\\alpha)^2},
            \\; \\sin\\delta_1 \\sin\\delta_2 + \\cos\\delta_1 \\cos\\delta_2 \\cos\\Delta\\alpha
        \\right)

    which avoids ``cos(Delta theta)`` catastrophic cancellation for sub-arcsec
    QSO-galaxy CGM pairs as well as antipodal 180-degree pairs.

    Args:
        ra1_deg: Right Ascension of point 1 in degrees (any finite real).
        dec1_deg: Declination of point 1 in degrees, in ``[-90, 90]``.
        ra2_deg: Right Ascension of point 2 in degrees (any finite real).
        dec2_deg: Declination of point 2 in degrees, in ``[-90, 90]``.

    Returns:
        Great-circle angular separation in arcseconds, in ``[0, 648000]``.
    """
    ra1 = math.radians(_validate_ra_deg(ra1_deg, "ra1_deg"))
    dec1 = math.radians(_validate_dec_deg(dec1_deg, "dec1_deg"))
    ra2 = math.radians(_validate_ra_deg(ra2_deg, "ra2_deg"))
    dec2 = math.radians(_validate_dec_deg(dec2_deg, "dec2_deg"))

    delta_ra = ra2 - ra1
    sin_d1 = math.sin(dec1)
    cos_d1 = math.cos(dec1)
    sin_d2 = math.sin(dec2)
    cos_d2 = math.cos(dec2)
    sin_dra = math.sin(delta_ra)
    cos_dra = math.cos(delta_ra)

    num_a = cos_d2 * sin_dra
    num_b = cos_d1 * sin_d2 - sin_d1 * cos_d2 * cos_dra
    numerator = math.hypot(num_a, num_b)
    denominator = sin_d1 * sin_d2 + cos_d1 * cos_d2 * cos_dra

    sep_rad = math.atan2(numerator, denominator)
    return sep_rad * ARCSEC_PER_RAD


def position_angle_deg(
    ra1_deg: float,
    dec1_deg: float,
    ra2_deg: float,
    dec2_deg: float,
) -> float:
    """East-of-North position angle in degrees from point 1 to point 2.

    Follows the standard astronomical convention: ``0°`` is due North,
    ``90°`` is due East, ``180°`` is due South, and ``270°`` is due West.

    Args:
        ra1_deg: Right Ascension of origin point 1 in degrees.
        dec1_deg: Declination of origin point 1 in degrees, in ``[-90, 90]``.
        ra2_deg: Right Ascension of target point 2 in degrees.
        dec2_deg: Declination of target point 2 in degrees, in ``[-90, 90]``.

    Returns:
        Position angle in degrees wrapped to ``[0, 360)``.
    """
    ra1 = math.radians(_validate_ra_deg(ra1_deg, "ra1_deg"))
    dec1 = math.radians(_validate_dec_deg(dec1_deg, "dec1_deg"))
    ra2 = math.radians(_validate_ra_deg(ra2_deg, "ra2_deg"))
    dec2 = math.radians(_validate_dec_deg(dec2_deg, "dec2_deg"))

    delta_ra = ra2 - ra1
    sin_d1 = math.sin(dec1)
    cos_d1 = math.cos(dec1)
    sin_d2 = math.sin(dec2)
    cos_d2 = math.cos(dec2)

    y = math.sin(delta_ra) * cos_d2
    x = cos_d1 * sin_d2 - sin_d1 * cos_d2 * math.cos(delta_ra)

    return _wrap_deg_360(math.degrees(math.atan2(y, x)))


def ra_deg_to_hms(ra_deg: float) -> tuple[int, int, float]:
    """Convert Right Ascension in degrees to sexagesimal ``(hours, minutes, seconds)``.

    Input values are wrapped modulo ``360°`` into ``[0°, 360°)``.

    Args:
        ra_deg: Right Ascension in degrees (any finite real).

    Returns:
        Tuple ``(hours, minutes, seconds)`` with ``hours in 0..23``,
        ``minutes in 0..59``, and ``seconds in [0.0, 60.0)``.
    """
    ra_wrapped = _wrap_deg_360(_validate_ra_deg(ra_deg, "ra_deg"))
    total_seconds = ra_wrapped * 240.0  # 360 deg = 86400 s -> 240 s/deg
    hours = int(total_seconds // 3600.0)
    rem = total_seconds - hours * 3600.0
    minutes = int(rem // 60.0)
    seconds = rem - minutes * 60.0

    if seconds >= 60.0:
        seconds = 0.0
        minutes += 1
    if minutes >= 60:
        minutes = 0
        hours += 1
    if hours >= 24:
        hours = 0

    return (hours, minutes, seconds)


def hms_to_ra_deg(hours: int, minutes: int, seconds: float) -> float:
    """Convert sexagesimal Right Ascension ``(hours, minutes, seconds)`` to degrees.

    Args:
        hours: Integer hours in ``[0, 23]``.
        minutes: Integer minutes in ``[0, 59]``.
        seconds: Finite real seconds in ``[0.0, 60.0)``.

    Returns:
        Right Ascension in degrees in ``[0.0, 360.0)``.
    """
    h = _require_int(hours, "hours")
    m = _require_int(minutes, "minutes")
    s = _require_finite_float(seconds, "seconds")

    if h < 0 or h >= 24:
        raise ValueError(f"hours must be in [0, 23], got {hours!r}")
    if m < 0 or m >= 60:
        raise ValueError(f"minutes must be in [0, 59], got {minutes!r}")
    if s < 0.0 or s >= 60.0:
        raise ValueError(f"seconds must be in [0, 60), got {seconds!r}")

    return (h + m / 60.0 + s / 3600.0) * DEG_PER_HOUR


def dec_deg_to_dms(dec_deg: float) -> tuple[int, int, int, float]:
    """Convert Declination in degrees to ``(sign, degrees, arcmin, arcsec)``.

    Uses an explicit integer ``sign`` (``+1`` for non-negative declinations,
    ``-1`` for strictly negative declinations) so southern declinations between
    ``-1°`` and ``0°`` (such as ``-00°15'30"``) never suffer ``-0`` sign loss.

    Args:
        dec_deg: Declination in degrees, in ``[-90, 90]``.

    Returns:
        Tuple ``(sign, degrees, arcmin, arcsec)`` with ``sign in {-1, +1}``,
        ``degrees in 0..90``, ``arcmin in 0..59``, and ``arcsec in [0.0, 60.0)``.
    """
    val = _validate_dec_deg(dec_deg, "dec_deg")
    sign = -1 if val < 0.0 else 1
    abs_arcsec = abs(val) * ARCSEC_PER_DEG

    degrees = int(abs_arcsec // 3600.0)
    rem = abs_arcsec - degrees * 3600.0
    arcmin = int(rem // 60.0)
    arcsec = rem - arcmin * 60.0

    if arcsec >= 60.0:
        arcsec = 0.0
        arcmin += 1
    if arcmin >= 60:
        arcmin = 0
        degrees += 1

    return (sign, degrees, arcmin, arcsec)


def dms_to_dec_deg(sign: int, degrees: int, arcmin: int, arcsec: float) -> float:
    """Convert sexagesimal Declination ``(sign, degrees, arcmin, arcsec)`` to degrees.

    Args:
        sign: Explicit sign, either ``+1`` or ``-1``.
        degrees: Integer degrees magnitude in ``[0, 90]``.
        arcmin: Integer arcminutes in ``[0, 59]``.
        arcsec: Finite real arcseconds in ``[0.0, 60.0)``.

    Returns:
        Declination in degrees in ``[-90.0, 90.0]``.
    """
    s_val = _require_int(sign, "sign")
    d_val = _require_int(degrees, "degrees")
    m_val = _require_int(arcmin, "arcmin")
    sec_val = _require_finite_float(arcsec, "arcsec")

    if s_val not in (-1, 1):
        raise ValueError(f"sign must be +1 or -1, got {sign!r}")
    if d_val < 0 or d_val > 90:
        raise ValueError(f"degrees must be in [0, 90], got {degrees!r}")
    if m_val < 0 or m_val >= 60:
        raise ValueError(f"arcmin must be in [0, 59], got {arcmin!r}")
    if sec_val < 0.0 or sec_val >= 60.0:
        raise ValueError(f"arcsec must be in [0, 60), got {arcsec!r}")

    magnitude = d_val + m_val / 60.0 + sec_val / 3600.0
    if magnitude > 90.0:
        raise ValueError(
            f"declination magnitude must not exceed 90 deg, got {magnitude!r} "
            f"(degrees={d_val}, arcmin={m_val}, arcsec={sec_val})"
        )
    if magnitude == 0.0:
        return 0.0
    return s_val * magnitude


def icrs_to_galactic_deg(ra_deg: float, dec_deg: float) -> tuple[float, float]:
    """Convert ICRS/J2000 equatorial coordinates to Galactic ``(l_deg, b_deg)``.

    Uses the Hipparcos/IAU J2000 Galactic pole:
    ``alpha_NGP = 192.85948°``, ``delta_NGP = +27.12825°``,
    ``l_NCP = 122.93192°``.

    Computes Galactic latitude ``b`` via ``atan2(sin b, cos b)`` for full
    floating-point accuracy near the Galactic poles.

    Args:
        ra_deg: ICRS/J2000 Right Ascension in degrees.
        dec_deg: ICRS/J2000 Declination in degrees, in ``[-90, 90]``.

    Returns:
        Tuple ``(l_deg, b_deg)`` with ``l_deg in [0, 360)`` and
        ``b_deg in [-90, 90]``.
    """
    ra_rad = math.radians(_validate_ra_deg(ra_deg, "ra_deg"))
    dec_rad = math.radians(_validate_dec_deg(dec_deg, "dec_deg"))

    delta_ra = ra_rad - _NGP_RA_RAD
    sin_dec = math.sin(dec_rad)
    cos_dec = math.cos(dec_rad)
    sin_dra = math.sin(delta_ra)
    cos_dra = math.cos(delta_ra)

    sin_b = _SIN_NGP_DEC * sin_dec + _COS_NGP_DEC * cos_dec * cos_dra
    y_l = cos_dec * sin_dra
    x_l = _COS_NGP_DEC * sin_dec - _SIN_NGP_DEC * cos_dec * cos_dra
    cos_b = math.hypot(x_l, y_l)

    b_deg = math.degrees(math.atan2(sin_b, cos_b))
    l_deg = _wrap_deg_360(GALACTIC_NCP_L_DEG - math.degrees(math.atan2(y_l, x_l)))
    return (l_deg, b_deg)
