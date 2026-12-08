"""Pure-Python Stokes polarimetry and Davis-Chandrasekhar-Fermi (DCF) magnetic-field utilities.

Zero-dependency, offline utilities for astronomical linear polarimetry,
Electric Vector Position Angle (EVPA) geometry, spin-2 Stokes $(Q, U)$
rotations, Davis-Chandrasekhar-Fermi (DCF) plane-of-sky magnetic-field
estimation, and Burn (1966) uniform-slab Faraday depolarization without
requiring ``astropy`` or ``scipy``.

All angle conventions follow the IAU polarimetric standard (EVPA
:math:`\\chi \\in [0^\\circ, 180^\\circ)` measured East of North).

References
----------
- IAU Commission 40 (1974), Trans. IAU, 15B, 166
  (standard astronomical Stokes parameter and EVPA sign convention).
- Davis, L. (1951), Phys. Rev., 81, 890;
  Chandrasekhar, S., & Fermi, E. (1953), ApJ, 118, 113
  (magnetic field strength from polarization angle dispersion).
- Ostriker, E. C., Stone, J. M., & Gammie, C. F. (2001), ApJ, 546, 980
  (3D MHD calibration of the DCF geometric factor :math:`Q \\approx 0.5`
  for :math:`\\sigma_\\phi \\lesssim 25^\\circ`).
- Crutcher, R. M., Nutter, D. J., Ward-Thompson, D., & Kirk, J. M. (2004),
  ApJ, 600, 279 (DCF plane-of-sky magnetic field scaling in molecular clouds).
- Burn, B. J. (1966), MNRAS, 133, 67
  (depolarization of discrete radio sources by Faraday dispersion in a
  uniform synchrotron-emitting and Faraday-rotating slab).
"""

from __future__ import annotations

import math
import numbers
from typing import Any

__all__ = [
    "DCF_Q_OSTRIKER_2001",
    "GAUSS_TO_UG",
    "KM_CM",
    "PHYSICAL_POLARIZATION_TOL",
    "dcf_magnetic_field_ug",
    "faraday_slab_depolarization",
    "linear_polarization_fraction",
    "polarization_angle_evpa_deg",
    "rotate_stokes_qu",
    "stokes_linear_intensity",
]

#: Exact kilometer in centimeters [:math:`\\mathrm{cm\\,km^{-1}}`].
KM_CM: float = 1.0e5

#: Exact Gauss to microgauss conversion [:math:`\\mu\\mathrm{G\\,G^{-1}}`].
GAUSS_TO_UG: float = 1.0e6

#: Ostriker, Stone & Gammie (2001, ApJ, 546, 980) DCF geometric factor :math:`Q = 0.5`.
DCF_Q_OSTRIKER_2001: float = 0.5

#: Floating-point rounding tolerance above :math:`p = 1` for strict physical validation.
PHYSICAL_POLARIZATION_TOL: float = 1.0e-12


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


def _validate_bool(value: Any, name: str) -> bool:
    if not isinstance(value, bool):
        raise ValueError(f"{name} must be a bool, got {type(value).__name__}")
    return value


def stokes_linear_intensity(q: float, u: float) -> float:
    """Compute linear polarized intensity :math:`P = \\sqrt{Q^2 + U^2}`.

    Uses :func:`math.hypot` for overflow- and underflow-safe Euclidean norm
    evaluation.

    Parameters
    ----------
    q:
        Stokes :math:`Q` linear polarization parameter (any finite real number).
    u:
        Stokes :math:`U` linear polarization parameter (any finite real number).

    Returns
    -------
    float
        Linear polarized intensity :math:`P = \\sqrt{Q^2 + U^2} \\ge 0` in the
        same flux/intensity units as ``q`` and ``u``.

    Raises
    ------
    ValueError
        If ``q`` or ``u`` is boolean, non-numeric, or non-finite.
    """
    q_val = _require_finite_float(q, "q")
    u_val = _require_finite_float(u, "u")
    return math.hypot(q_val, u_val)


def linear_polarization_fraction(
    i_stokes: float,
    q: float,
    u: float,
    *,
    strict_physical: bool = True,
) -> float:
    """Compute the linear polarization fraction :math:`p = \\sqrt{Q^2 + U^2} / I`.

    Parameters
    ----------
    i_stokes:
        Stokes :math:`I` total intensity (strictly positive).
    q:
        Stokes :math:`Q` parameter in the same units as ``i_stokes`` (finite).
    u:
        Stokes :math:`U` parameter in the same units as ``i_stokes`` (finite).
    strict_physical:
        If ``True`` (default), enforces the physical bound
        :math:`p \\le 1 + 10^{-12}`, clamping tiny floating-point rounding
        overshoots in :math:`(1, 1 + 10^{-12}]` to ``1.0`` and raising
        :class:`ValueError` when :math:`p > 1 + 10^{-12}`. Set ``False`` for
        noisy observational Stokes maps prior to debiasing.

    Returns
    -------
    float
        Dimensionless linear polarization fraction :math:`p \\ge 0` (in
        :math:`[0, 1]` when ``strict_physical=True``).

    Raises
    ------
    ValueError
        If any argument has an invalid type, is non-finite, ``i_stokes <= 0``,
        or ``strict_physical=True`` and :math:`\\sqrt{Q^2 + U^2} / I > 1 + 10^{-12}`.
    """
    i_val = _validate_positive(i_stokes, "i_stokes")
    q_val = _require_finite_float(q, "q")
    u_val = _require_finite_float(u, "u")
    strict = _validate_bool(strict_physical, "strict_physical")

    q_norm = q_val / i_val
    u_norm = u_val / i_val
    if math.isfinite(q_norm) and math.isfinite(u_norm):
        p = math.hypot(q_norm, u_norm)
    else:
        p = math.hypot(q_val, u_val) / i_val

    if strict:
        if not math.isfinite(p) or p > 1.0 + PHYSICAL_POLARIZATION_TOL:
            raise ValueError(
                f"linear polarization fraction p={p!r} exceeds physical bound 1.0 "
                f"(sqrt(Q^2 + U^2) > I)"
            )
        if p > 1.0:
            return 1.0
    elif not math.isfinite(p):
        raise ValueError(f"linear polarization fraction overflowed to {p!r}")

    return p


def polarization_angle_evpa_deg(q: float, u: float) -> float:
    """Compute the Electric Vector Position Angle (EVPA) in degrees on :math:`[0^\\circ, 180^\\circ)`.

    Evaluates the IAU polarimetric position angle:

    .. math::

        \\chi = \\frac{1}{2} \\operatorname{atan2}(U, Q) \\pmod{180^\\circ}.

    Cardinal values are:

    - :math:`(Q, U) = (+1, 0) \\implies 0^\\circ`
    - :math:`(Q, U) = (0, +1) \\implies 45^\\circ`
    - :math:`(Q, U) = (-1, 0) \\implies 90^\\circ`
    - :math:`(Q, U) = (0, -1) \\implies 135^\\circ`

    Parameters
    ----------
    q:
        Stokes :math:`Q` parameter (finite real number).
    u:
        Stokes :math:`U` parameter (finite real number).

    Returns
    -------
    float
        EVPA :math:`\\chi` in degrees, strictly within :math:`[0, 180)`.

    Raises
    ------
    ValueError
        If ``q`` or ``u`` is boolean, non-numeric, or non-finite, or if
        ``q == 0`` and ``u == 0`` (undefined polarization angle).
    """
    q_val = _require_finite_float(q, "q")
    u_val = _require_finite_float(u, "u")
    if q_val == 0.0 and u_val == 0.0:
        raise ValueError("polarization angle (EVPA) is undefined when Q = U = 0")

    chi_deg = (0.5 * math.degrees(math.atan2(u_val, q_val))) % 180.0
    if chi_deg >= 180.0 or chi_deg == 0.0:
        chi_deg = 0.0
    return chi_deg


def rotate_stokes_qu(q: float, u: float, delta_angle_deg: float) -> tuple[float, float]:
    """Rotate linear Stokes parameters :math:`(Q, U)` by position angle :math:`\\Delta\\theta`.

    Applies the exact spin-2 rotation matrix:

    .. math::

        Q' = Q \\cos(2\\Delta\\theta) - U \\sin(2\\Delta\\theta), \\qquad
        U' = Q \\sin(2\\Delta\\theta) + U \\cos(2\\Delta\\theta),

    which preserves linear polarized intensity
    :math:`P' = \\sqrt{Q'^2 + U'^2} = P` and advances the EVPA by
    :math:`\\chi' = (\\chi + \\Delta\\theta) \\pmod{180^\\circ}`.

    Parameters
    ----------
    q:
        Input Stokes :math:`Q` parameter (finite real number).
    u:
        Input Stokes :math:`U` parameter (finite real number).
    delta_angle_deg:
        Rotation angle :math:`\\Delta\\theta` in degrees (finite real number).

    Returns
    -------
    tuple[float, float]
        Rotated Stokes pair ``(q_rot, u_rot)``.

    Raises
    ------
    ValueError
        If any argument is boolean, non-numeric, or non-finite.
    """
    q_val = _require_finite_float(q, "q")
    u_val = _require_finite_float(u, "u")
    delta_deg = _require_finite_float(delta_angle_deg, "delta_angle_deg")

    two_theta_deg = math.remainder(2.0 * delta_deg, 360.0)
    two_theta_rad = math.radians(two_theta_deg)
    cos_2t = math.cos(two_theta_rad)
    sin_2t = math.sin(two_theta_rad)

    q_rot = q_val * cos_2t - u_val * sin_2t
    u_rot = q_val * sin_2t + u_val * cos_2t
    return (q_rot, u_rot)


def dcf_magnetic_field_ug(
    rho_g_cm3: float,
    sigma_v_kms: float,
    sigma_phi_deg: float,
    *,
    q_factor: float = DCF_Q_OSTRIKER_2001,
) -> float:
    """Estimate plane-of-sky magnetic field via the Davis-Chandrasekhar-Fermi (DCF) method.

    Evaluates the Davis (1951) / Chandrasekhar & Fermi (1953, ApJ, 118, 113)
    relation with the Ostriker, Stone & Gammie (2001, ApJ, 546, 980)
    calibration factor :math:`Q` (default :math:`Q = 0.5`, valid for small
    polarization angle dispersions :math:`\\sigma_\\phi \\lesssim 25^\\circ`):

    .. math::

        B_{\\mathrm{pos}} = Q \\sqrt{4\\pi\\rho} \\,
        \\frac{\\sigma_v}{\\sigma_\\phi} \\qquad [\\mathrm{G}],

    converted to microgauss (:math:`1\\,\\mathrm{G} = 10^6\\,\\mu\\mathrm{G}`),
    with :math:`\\sigma_\\phi` converted from degrees to radians and
    :math:`\\sigma_v` from :math:`\\mathrm{km\\,s^{-1}}` to
    :math:`\\mathrm{cm\\,s^{-1}}`.

    Parameters
    ----------
    rho_g_cm3:
        Gas mass density :math:`\\rho` in :math:`\\mathrm{g\\,cm^{-3}}`
        (strictly positive).
    sigma_v_kms:
        Line-of-sight non-thermal (turbulent) velocity dispersion
        :math:`\\sigma_v` in :math:`\\mathrm{km\\,s^{-1}}` (non-negative).
    sigma_phi_deg:
        Dispersion of polarization position angles :math:`\\sigma_\\phi` in
        degrees (strictly positive).
    q_factor:
        Dimensionless DCF correction factor :math:`Q` (default ``0.5`` from
        Ostriker et al. 2001; strictly positive).

    Returns
    -------
    float
        Estimated plane-of-sky magnetic field strength :math:`B_{\\mathrm{pos}}`
        in microgauss (:math:`\\mu\\mathrm{G}`).

    Raises
    ------
    ValueError
        If any argument is boolean, non-numeric, non-finite, or outside its
        physical domain.
    """
    rho = _validate_positive(rho_g_cm3, "rho_g_cm3")
    sigma_v = _validate_non_negative(sigma_v_kms, "sigma_v_kms")
    sigma_phi_d = _validate_positive(sigma_phi_deg, "sigma_phi_deg")
    q_fac = _validate_positive(q_factor, "q_factor")

    if sigma_v == 0.0:
        return 0.0

    sigma_v_cms = sigma_v * KM_CM
    sigma_phi_rad = math.radians(sigma_phi_d)
    b_gauss = q_fac * math.sqrt(4.0 * math.pi * rho) * (sigma_v_cms / sigma_phi_rad)
    return b_gauss * GAUSS_TO_UG


def faraday_slab_depolarization(rm_rad_m2: float, wavelength_m: float) -> float:
    """Compute Burn (1966) uniform-slab Faraday depolarization factor.

    Evaluates differential Faraday rotation in a uniform synchrotron-emitting
    and Faraday-rotating slab:

    .. math::

        D(\\lambda) = \\left|\\operatorname{sinc}(2\\,\\mathrm{RM}\\,\\lambda^2)\\right|
        = \\left|\\frac{\\sin(2\\,\\mathrm{RM}\\,\\lambda^2)}{2\\,\\mathrm{RM}\\,\\lambda^2}\\right|
        \\in [0, 1],

    returning exact ``1.0`` when :math:`\\mathrm{RM}\\,\\lambda^2 = 0` and
    ``0.0`` at the Burn slab nulls :math:`2\\,|\\mathrm{RM}|\\,\\lambda^2 = n\\pi`
    (:math:`n \\in \\mathbb{Z}_{>0}`).

    Parameters
    ----------
    rm_rad_m2:
        Faraday rotation measure :math:`\\mathrm{RM}` in
        :math:`\\mathrm{rad\\,m^{-2}}` (any finite real number; sign encodes
        line-of-sight magnetic-field polarity).
    wavelength_m:
        Observing wavelength :math:`\\lambda` in meters (non-negative).

    Returns
    -------
    float
        Dimensionless depolarization factor :math:`D(\\lambda) \\in [0, 1]`.

    Raises
    ------
    ValueError
        If ``rm_rad_m2`` or ``wavelength_m`` is boolean, non-numeric, or
        non-finite, or if ``wavelength_m < 0``.
    """
    rm = _require_finite_float(rm_rad_m2, "rm_rad_m2")
    lam = _validate_non_negative(wavelength_m, "wavelength_m")

    if rm == 0.0 or lam == 0.0:
        return 1.0

    x = 2.0 * rm * lam * lam
    if not math.isfinite(x):
        return 0.0
    if abs(x) < 1.0e-8:
        return 1.0 - (x * x) / 6.0

    val = abs(math.sin(x) / x)
    return min(1.0, val)
