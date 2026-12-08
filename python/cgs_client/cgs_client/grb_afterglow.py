"""Pure-Python relativistic jet beaming & GRB afterglow physics utilities.

Zero-dependency, offline routines for relativistic bulk kinematics
(:math:`\\Gamma \\leftrightarrow \\beta`), Doppler beaming factor
:math:`\\delta(\\Gamma, \\theta)`, apparent superluminal motion
:math:`\\beta_{\\mathrm{app}}(\\Gamma, \\theta)`, isotropic-equivalent
gamma-ray energy :math:`E_{\\mathrm{iso}}`, geometric beaming correction
:math:`f_b = 1 - \\cos\\theta_j` and :math:`E_\\gamma = f_b E_{\\mathrm{iso}}`,
and the Frail et al. (2001) jet-break opening-angle relation.

All length constants follow exact IAU 2012/2015 astronomical definitions, and
all relativistic expressions are written in cancellation-safe form to remain
accurate at ultra-relativistic Lorentz factors (:math:`\\Gamma \\gtrsim 10^4`)
and small viewing angles (:math:`\\theta \\ll 1`).

References
----------
- Rybicki, G. B., & Lightman, A. P. (1979), *Radiative Processes in
  Astrophysics*, Ch. 4 (relativistic Doppler factor and beaming).
- Rees, M. J. (1966), Nature, 211, 468 (apparent superluminal expansion
  :math:`\\beta_{\\mathrm{app}} = \\beta\\sin\\theta / (1 - \\beta\\cos\\theta)`).
- Sari, R., Piran, T., & Halpern, J. P. (1999), ApJ, 519, L17
  (jet-break hydrodynamics in a uniform interstellar medium).
- Bloom, J. S., Frail, D. A., & Sari, R. (2001), AJ, 121, 2879
  (isotropic-equivalent gamma-ray energy :math:`E_{\\mathrm{iso}}`).
- Frail, D. A., et al. (2001), ApJ, 562, L55, Eq. 1
  (beaming-corrected energy :math:`E_\\gamma = f_b E_{\\mathrm{iso}}` and
  jet opening angle :math:`\\theta_j` from afterglow jet-break time).
"""

from __future__ import annotations

import math
import numbers
from typing import Any

__all__ = [
    "AU_CM",
    "FRAIL01_E_ISO_REF_ERG",
    "FRAIL01_ETA_GAMMA_REF",
    "FRAIL01_N_ISM_REF_CM3",
    "FRAIL01_THETA_JET_REF_RAD",
    "MPC_CM",
    "PC_CM",
    "apparent_superluminal_beta",
    "beaming_corrected_energy_erg",
    "beaming_fraction_fb",
    "beta_from_lorentz_factor",
    "frail01_jet_opening_angle_deg",
    "isotropic_energy_e_iso_erg",
    "lorentz_factor_from_beta",
    "relativistic_doppler_factor",
]

#: Exact astronomical unit [cm] (IAU 2012 Resolution B2).
AU_CM: float = 1.495_978_707e13

#: Parsec [cm] defined as (648000 / pi) au (IAU 2015 Resolution B2).
PC_CM: float = (648_000.0 / math.pi) * AU_CM

#: Megaparsec [cm] (10^6 pc).
MPC_CM: float = 1.0e6 * PC_CM

#: Reference jet opening angle [rad] in Frail et al. (2001, ApJ, 562, L55, Eq. 1).
FRAIL01_THETA_JET_REF_RAD: float = 0.057

#: Reference isotropic gamma-ray energy [erg] in Frail et al. (2001, Eq. 1).
FRAIL01_E_ISO_REF_ERG: float = 1.0e53

#: Default uniform ISM number density [cm^-3] in Frail et al. (2001, Eq. 1).
FRAIL01_N_ISM_REF_CM3: float = 0.1

#: Default prompt gamma-ray radiative efficiency in Frail et al. (2001, Eq. 1).
FRAIL01_ETA_GAMMA_REF: float = 0.2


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


def _validate_lorentz_factor(gamma: float) -> float:
    g = _require_finite_float(gamma, "gamma")
    if g < 1.0:
        raise ValueError(f"gamma must be >= 1.0, got {gamma!r}")
    return g


def _validate_angle_deg(angle_deg: float, name: str, upper_deg: float) -> float:
    theta = _require_finite_float(angle_deg, name)
    if theta < 0.0 or theta > upper_deg:
        raise ValueError(f"{name} must be within [0.0, {upper_deg}] degrees, got {angle_deg!r}")
    return theta


def lorentz_factor_from_beta(beta: float) -> float:
    """Compute bulk Lorentz factor :math:`\\Gamma` from dimensionless velocity :math:`\\beta = v/c`.

    Uses the cancellation-safe factorization

    .. math::
        \\Gamma = \\frac{1}{\\sqrt{(1 - \\beta)(1 + \\beta)}}

    so ultra-relativistic speeds (:math:`1 - \\beta \\ll 1`) avoid precision loss
    from squaring :math:`\\beta` before subtracting from unity.

    Parameters
    ----------
    beta : float
        Dimensionless bulk velocity :math:`\\beta = v/c` in ``[0.0, 1.0)``.

    Returns
    -------
    float
        Bulk Lorentz factor :math:`\\Gamma \\ge 1`.
    """
    b = _require_finite_float(beta, "beta")
    if b < 0.0 or b >= 1.0:
        raise ValueError(f"beta must be within [0.0, 1.0), got {beta!r}")
    if b == 0.0:
        return 1.0
    return 1.0 / math.sqrt((1.0 - b) * (1.0 + b))


def beta_from_lorentz_factor(gamma: float) -> float:
    """Compute dimensionless velocity :math:`\\beta = v/c` from bulk Lorentz factor :math:`\\Gamma`.

    Uses the cancellation- and overflow-safe factorization

    .. math::
        \\beta = \\sqrt{\\frac{\\Gamma - 1}{\\Gamma} \\cdot \\frac{\\Gamma + 1}{\\Gamma}}
               = \\sqrt{1 - \\frac{1}{\\Gamma^2}}.

    Parameters
    ----------
    gamma : float
        Bulk Lorentz factor :math:`\\Gamma \\ge 1`.

    Returns
    -------
    float
        Dimensionless velocity :math:`\\beta \\in [0.0, 1.0)`.
    """
    g = _validate_lorentz_factor(gamma)
    if g == 1.0:
        return 0.0
    return math.sqrt(((g - 1.0) / g) * ((g + 1.0) / g))


def relativistic_doppler_factor(gamma: float, viewing_angle_deg: float) -> float:
    """Relativistic Doppler factor :math:`\\delta` for a jet viewed at angle :math:`\\theta`.

    Evaluates

    .. math::
        \\delta = \\frac{1}{\\Gamma (1 - \\beta \\cos\\theta)}

    using the exact cancellation-free algebraic rewrite

    .. math::
        \\Gamma (1 - \\beta \\cos\\theta)
        = \\frac{1}{\\Gamma (1 + \\beta)} + 2 \\Gamma \\beta \\sin^2\\!\\left(\\frac{\\theta}{2}\\right),

    which preserves full float64 precision at ultra-relativistic :math:`\\Gamma`
    and small viewing angles (:math:`\\delta(\\theta=0) = \\Gamma(1+\\beta)` exactly,
    and :math:`\\delta(\\theta = 1/\\Gamma) \\approx \\Gamma`).

    Parameters
    ----------
    gamma : float
        Bulk Lorentz factor :math:`\\Gamma \\ge 1`.
    viewing_angle_deg : float
        Angle :math:`\\theta` between the jet velocity vector and the observer
        line of sight in degrees, within ``[0.0, 180.0]``.

    Returns
    -------
    float
        Dimensionless relativistic Doppler factor :math:`\\delta > 0`.
    """
    g = _validate_lorentz_factor(gamma)
    theta_deg = _validate_angle_deg(viewing_angle_deg, "viewing_angle_deg", 180.0)
    if g == 1.0:
        return 1.0
    beta = beta_from_lorentz_factor(g)
    if theta_deg == 0.0:
        return g * (1.0 + beta)
    if theta_deg == 180.0:
        return 1.0 / (g * (1.0 + beta))
    sin_half = math.sin(0.5 * math.radians(theta_deg))
    denom = 1.0 / (g * (1.0 + beta)) + 2.0 * g * beta * sin_half * sin_half
    return 1.0 / denom


def apparent_superluminal_beta(gamma: float, viewing_angle_deg: float) -> float:
    """Apparent transverse velocity :math:`\\beta_{\\mathrm{app}} = v_{\\mathrm{app}}/c` on the sky.

    Evaluates Rees (1966):

    .. math::
        \\beta_{\\mathrm{app}} = \\frac{\\beta \\sin\\theta}{1 - \\beta \\cos\\theta},

    rewriting the denominator as
    :math:`1 - \\beta \\cos\\theta = [\\Gamma^2 (1 + \\beta)]^{-1} + 2\\beta\\sin^2(\\theta/2)`
    to prevent cancellation at large :math:`\\Gamma` and small :math:`\\theta`.
    Reaches its exact maximum :math:`\\beta_{\\mathrm{app,max}} = \\Gamma\\beta`
    at :math:`\\cos\\theta = \\beta` (:math:`\\sin\\theta = 1/\\Gamma`).

    Parameters
    ----------
    gamma : float
        Bulk Lorentz factor :math:`\\Gamma \\ge 1`.
    viewing_angle_deg : float
        Viewing angle :math:`\\theta` in degrees, within ``[0.0, 180.0]``.

    Returns
    -------
    float
        Apparent transverse speed :math:`\\beta_{\\mathrm{app}} \\ge 0` in units of :math:`c`.
    """
    g = _validate_lorentz_factor(gamma)
    theta_deg = _validate_angle_deg(viewing_angle_deg, "viewing_angle_deg", 180.0)
    if g == 1.0 or theta_deg == 0.0 or theta_deg == 180.0:
        return 0.0
    beta = beta_from_lorentz_factor(g)
    theta_rad = math.radians(theta_deg)
    sin_half = math.sin(0.5 * theta_rad)
    one_minus_beta = ((1.0 / g) / g) / (1.0 + beta)
    denom = one_minus_beta + 2.0 * beta * sin_half * sin_half
    return (beta * math.sin(theta_rad)) / denom


def isotropic_energy_e_iso_erg(
    fluence_erg_cm2: float,
    luminosity_distance_mpc: float,
    redshift: float,
) -> float:
    """Isotropic-equivalent gamma-ray energy release :math:`E_{\\mathrm{iso}}` [erg].

    Computes (Bloom, Frail & Sari 2001):

    .. math::
        E_{\\mathrm{iso}} = \\frac{4 \\pi d_L^2 S_\\gamma}{1 + z},

    converting :math:`d_L` from Mpc to cm via the exact IAU 2012/2015 parsec
    definition.

    Parameters
    ----------
    fluence_erg_cm2 : float
        Bolometric (or K-corrected) gamma-ray fluence :math:`S_\\gamma` in
        :math:`\\mathrm{erg\\,cm^{-2}}` (:math:`\\ge 0`).
    luminosity_distance_mpc : float
        Cosmological luminosity distance :math:`d_L` in Mpc (:math:`\\ge 0`).
    redshift : float
        Source cosmological redshift :math:`z \\ge 0`.

    Returns
    -------
    float
        Isotropic-equivalent gamma-ray energy :math:`E_{\\mathrm{iso}}` in erg
        (:math:`\\ge 0`).
    """
    fluence = _validate_non_negative(fluence_erg_cm2, "fluence_erg_cm2")
    d_l_mpc = _validate_non_negative(luminosity_distance_mpc, "luminosity_distance_mpc")
    z = _validate_non_negative(redshift, "redshift")
    if fluence == 0.0 or d_l_mpc == 0.0:
        return 0.0
    d_l_cm = d_l_mpc * MPC_CM
    return (4.0 * math.pi * math.pow(d_l_cm, 2.0) * fluence) / (1.0 + z)


def beaming_fraction_fb(theta_jet_deg: float) -> float:
    """Geometric beaming fraction :math:`f_b` of a double-sided conical jet.

    Evaluates Frail et al. (2001):

    .. math::
        f_b = 1 - \\cos\\theta_j = 2 \\sin^2\\!\\left(\\frac{\\theta_j}{2}\\right),

    where :math:`\\theta_j \\in [0^\\circ, 90^\\circ]` is the jet half-opening
    angle. Uses the half-angle sine identity to eliminate catastrophic
    cancellation for narrow jets (:math:`f_b \\approx \\theta_j^2 / 2` in
    radians as :math:`\\theta_j \\to 0`).

    Parameters
    ----------
    theta_jet_deg : float
        Jet half-opening angle :math:`\\theta_j` in degrees, within
        ``[0.0, 90.0]``.

    Returns
    -------
    float
        Dimensionless beaming fraction :math:`f_b \\in [0.0, 1.0]`
        (``0.0`` at ``0.0`` deg, ``1.0`` at ``90.0`` deg).
    """
    theta_deg = _validate_angle_deg(theta_jet_deg, "theta_jet_deg", 90.0)
    if theta_deg == 0.0:
        return 0.0
    if theta_deg == 90.0:
        return 1.0
    sin_half = math.sin(0.5 * math.radians(theta_deg))
    return 2.0 * sin_half * sin_half


def beaming_corrected_energy_erg(e_iso_erg: float, theta_jet_deg: float) -> float:
    """Beaming-corrected gamma-ray energy :math:`E_\\gamma = f_b E_{\\mathrm{iso}}` [erg].

    Applies the Frail et al. (2001) bipolar geometric beaming factor
    :math:`f_b = 1 - \\cos\\theta_j` to an isotropic-equivalent energy release.

    Parameters
    ----------
    e_iso_erg : float
        Isotropic-equivalent gamma-ray energy :math:`E_{\\mathrm{iso}}` in erg
        (:math:`\\ge 0`).
    theta_jet_deg : float
        Jet half-opening angle :math:`\\theta_j` in degrees, within
        ``[0.0, 90.0]``.

    Returns
    -------
    float
        Beaming-corrected gamma-ray energy :math:`E_\\gamma` in erg
        (:math:`\\ge 0`).
    """
    e_iso = _validate_non_negative(e_iso_erg, "e_iso_erg")
    fb = beaming_fraction_fb(theta_jet_deg)
    return fb * e_iso


def frail01_jet_opening_angle_deg(
    t_jet_days: float,
    e_iso_erg: float,
    redshift: float,
    *,
    n_ism_cm3: float = FRAIL01_N_ISM_REF_CM3,
    eta_gamma: float = FRAIL01_ETA_GAMMA_REF,
) -> float:
    """Jet half-opening angle :math:`\\theta_j` [deg] from the Frail et al. (2001) jet-break relation.

    Evaluates Frail et al. (2001, ApJ, 562, L55, Eq. 1) for a relativistic jet
    decelerating into a uniform interstellar medium:

    .. math::
        \\theta_j \\approx 0.057\\,\\mathrm{rad}
        \\left(\\frac{t_j}{1\\,\\mathrm{day}}\\right)^{3/8}
        \\left(\\frac{1 + z}{2}\\right)^{-3/8}
        \\left(\\frac{E_{\\mathrm{iso}}}{10^{53}\\,\\mathrm{erg}}\\right)^{-1/8}
        \\left(\\frac{\\eta_\\gamma}{0.2}\\right)^{1/8}
        \\left(\\frac{n}{0.1\\,\\mathrm{cm}^{-3}}\\right)^{1/8},

    and converts the resulting angle from radians to degrees.

    Parameters
    ----------
    t_jet_days : float
        Observer-frame achromatic afterglow jet-break time :math:`t_j` in days
        (:math:`> 0`).
    e_iso_erg : float
        Isotropic-equivalent gamma-ray energy :math:`E_{\\mathrm{iso}}` in erg
        (:math:`> 0`).
    redshift : float
        Source cosmological redshift :math:`z \\ge 0`.
    n_ism_cm3 : float, optional
        Uniform circumburst ISM number density :math:`n` in
        :math:`\\mathrm{cm}^{-3}` (:math:`> 0`, default ``0.1``).
    eta_gamma : float, optional
        Efficiency of converting kinetic energy into prompt gamma-rays
        :math:`\\eta_\\gamma \\in (0, 1]` (default ``0.2``).

    Returns
    -------
    float
        Estimated jet half-opening angle :math:`\\theta_j` in degrees (:math:`> 0`).
    """
    t_j = _validate_positive(t_jet_days, "t_jet_days")
    e_iso = _validate_positive(e_iso_erg, "e_iso_erg")
    z = _validate_non_negative(redshift, "redshift")
    n_ism = _validate_positive(n_ism_cm3, "n_ism_cm3")
    eta = _validate_positive(eta_gamma, "eta_gamma")
    if eta > 1.0:
        raise ValueError(f"eta_gamma must be within (0.0, 1.0], got {eta_gamma!r}")

    theta_rad = (
        FRAIL01_THETA_JET_REF_RAD
        * math.pow(t_j, 0.375)
        * math.pow((1.0 + z) / 2.0, -0.375)
        * math.pow(e_iso / FRAIL01_E_ISO_REF_ERG, -0.125)
        * math.pow(eta / FRAIL01_ETA_GAMMA_REF, 0.125)
        * math.pow(n_ism / FRAIL01_N_ISM_REF_CM3, 0.125)
    )
    return math.degrees(theta_rad)
