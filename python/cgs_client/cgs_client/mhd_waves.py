"""Pure-Python ideal and resistive MHD wave-speed and magnetic reconnection utilities.

Zero-dependency, offline utilities implementing canonical ideal and resistive
magnetohydrodynamic (MHD) wave dispersion, Spitzer magnetic diffusivity,
dimensionless induction numbers, Sweet-Parker reconnection, and magnetic
pressure support for gravitational stability in the ISM, CGM, and ICM without
requiring ``astropy`` or ``scipy``:

- **Ideal-MHD magnetosonic phase speeds** :math:`(v_{\\mathrm{slow}},
  v_{\\mathrm{fast}})` from the Friedrichs dispersion relation using a
  cancellation-safe discriminant and exact parallel/perpendicular limits
  (Goedbloed & Poedts 2004; Priest 2014).
- **Spitzer magnetic diffusivity** :math:`\\eta_m(T, \\ln\\Lambda)` in
  :math:`\\mathrm{cm^2\\,s^{-1}}` (Spitzer 1962; Priest 2014).
- **Magnetic Reynolds number** :math:`R_m = v L / \\eta_m` (dimensionless).
- **Lundquist number** :math:`S = v_A L / \\eta_m` (dimensionless).
- **Sweet-Parker reconnection inflow speed** :math:`v_{\\mathrm{rec}} = v_A /
  \\sqrt{S}` in :math:`\\mathrm{km\\,s^{-1}}` (Sweet 1958; Parker 1957;
  Priest 2014).
- **Magnetic Jeans mass enhancement ratio** :math:`(1 + 1/\\beta)^{3/2}`
  accounting for isotropic magnetic-pressure support relative to the thermal
  Jeans mass.

All astronomical length conversions follow IAU 2012/2015 exact definitions.

References
----------
- Goedbloed, J. P., & Poedts, S. (2004), *Principles of Magnetohydrodynamics:
  With Applications to Laboratory and Astrophysical Plasmas*, Cambridge
  University Press, Ch. 5 (MHD waves and Friedrichs diagrams).
- Priest, E. (2014), *Magnetohydrodynamics of the Sun*, 2nd ed., Cambridge
  University Press, Ch. 2, 4, & 6 (magnetic diffusivity, MHD wave dispersion,
  and Sweet-Parker magnetic reconnection).
- Spitzer, L. (1962), *Physics of Fully Ionized Gases*, 2nd ed., Interscience
  Publishers, Ch. 5 (classical collisional electrical resistivity).
- Parker, E. N. (1957), J. Geophys. Res., 62, 509; Sweet, P. A. (1958),
  IAU Symposium 6, 123 (stationary resistive reconnection scaling).
"""

from __future__ import annotations

import math
import numbers
from typing import Any

__all__ = [
    "AU_CM",
    "DEFAULT_COULOMB_LOG",
    "KM_CM",
    "PC_CM",
    "SPITZER_ETA_M_PREFACTOR_CM2_S",
    "lundquist_number",
    "magnetic_jeans_mass_ratio",
    "magnetic_reynolds_number",
    "magnetosonic_phase_speeds_kms",
    "spitzer_magnetic_diffusivity_cm2_s",
    "sweet_parker_reconnection_speed_kms",
]

#: Exact astronomical unit [cm] (IAU 2012 Resolution B2).
AU_CM: float = 1.495_978_707e13

#: Parsec [cm] defined as (648000 / pi) au (IAU 2015 Resolution B2).
PC_CM: float = (648_000.0 / math.pi) * AU_CM

#: Exact kilometer [cm].
KM_CM: float = 1.0e5

#: Classical Spitzer parallel magnetic diffusivity prefactor [cm^2 s^-1 K^(3/2)]
#: (5.2e7 m^2 s^-1 in SI, Priest 2014 / Spitzer 1962).
SPITZER_ETA_M_PREFACTOR_CM2_S: float = 5.2e11

#: Default astrophysical Coulomb logarithm for warm/hot ionized plasma.
DEFAULT_COULOMB_LOG: float = 20.0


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


def _validate_lundquist_ge_one(value: float, name: str) -> float:
    out = _require_finite_float(value, name)
    if out < 1.0:
        raise ValueError(f"{name} must be >= 1.0 for Sweet-Parker scaling, got {value!r}")
    return out


def magnetosonic_phase_speeds_kms(
    c_s_kms: float,
    v_a_kms: float,
    theta_deg: float,
) -> tuple[float, float]:
    """Exact ideal-MHD slow and fast magnetosonic phase speeds :math:`(v_{\\mathrm{slow}}, v_{\\mathrm{fast}})`.

    Solves the ideal-MHD Friedrichs wave dispersion relation (Goedbloed &
    Poedts 2004, Ch. 5; Priest 2014, Ch. 4):

    .. math::
        v_{\\pm}^2 = \\frac{1}{2}\\left[
            (c_s^2 + v_A^2) \\pm \\sqrt{(c_s^2 - v_A^2)^2 + 4 c_s^2 v_A^2 \\sin^2\\theta}
        \\right],

    using the algebraically equivalent cancellation-safe discriminant
    :math:`(c_s^2 - v_A^2)^2 + 4 c_s^2 v_A^2 \\sin^2\\theta`, scale-normalized
    arithmetic for overflow protection, and the Vieta product identity
    :math:`v_{\\mathrm{slow}} = c_s v_A |\\cos\\theta| / v_{\\mathrm{fast}}`
    to eliminate subtractive cancellation near :math:`\\theta = 90^\\circ` or
    extreme plasma :math:`\\beta`.

    Exact special-angle limits:

    - Parallel propagation (:math:`\\theta \\equiv 0^\\circ \\pmod{180^\\circ}`):
      :math:`(v_{\\mathrm{slow}}, v_{\\mathrm{fast}}) = (\\min(c_s, v_A), \\max(c_s, v_A))`.
    - Perpendicular propagation (:math:`\\theta \\equiv 90^\\circ \\pmod{180^\\circ}`):
      :math:`(v_{\\mathrm{slow}}, v_{\\mathrm{fast}}) = (0, \\sqrt{c_s^2 + v_A^2})`.

    Parameters
    ----------
    c_s_kms : float
        Adiabatic sound speed :math:`c_s \\ge 0` in :math:`\\mathrm{km\\,s^{-1}}`.
    v_a_kms : float
        Alfvén speed :math:`v_A \\ge 0` in :math:`\\mathrm{km\\,s^{-1}}`.
    theta_deg : float
        Propagation angle :math:`\\theta` between the wavevector :math:`\\mathbf{k}`
        and the background magnetic field :math:`\\mathbf{B}_0`, in degrees.

    Returns
    -------
    tuple[float, float]
        ``(v_slow_kms, v_fast_kms)`` in :math:`\\mathrm{km\\,s^{-1}}`, satisfying
        :math:`0 \\le v_{\\mathrm{slow}} \\le \\min(c_s, v_A) \\le \\max(c_s, v_A)
        \\le v_{\\mathrm{fast}}` and
        :math:`v_{\\mathrm{slow}}^2 + v_{\\mathrm{fast}}^2 = c_s^2 + v_A^2`.

    Raises
    ------
    ValueError
        If any argument is boolean, non-numeric, non-finite, or if ``c_s_kms``
        or ``v_a_kms`` is negative.
    """
    cs = _validate_non_negative(c_s_kms, "c_s_kms")
    va = _validate_non_negative(v_a_kms, "v_a_kms")
    theta = _require_finite_float(theta_deg, "theta_deg")

    scale = max(cs, va)
    if scale == 0.0:
        return (0.0, 0.0)

    # Fold angle into [0, 90] degrees so exact multiples of 90 degrees avoid
    # floating-point trig residuals (e.g. cos(pi/2) != 0 in IEEE-754).
    theta_mod = abs(theta) % 180.0
    if theta_mod > 90.0:
        theta_mod = 180.0 - theta_mod

    if theta_mod == 0.0:
        return (min(cs, va), max(cs, va))
    if theta_mod == 90.0:
        return (0.0, math.hypot(cs, va))

    u = cs / scale
    w = va / scale
    u2 = u * u
    w2 = w * w
    sum_sq = u2 + w2
    diff_sq = (u - w) * (u + w)

    theta_rad = math.radians(theta_mod)
    sin_t = math.sin(theta_rad)
    cos_t = math.cos(theta_rad)

    discriminant = diff_sq * diff_sq + 4.0 * u2 * w2 * (sin_t * sin_t)
    v_fast_scaled_sq = 0.5 * (sum_sq + math.sqrt(discriminant))
    v_fast_scaled = math.sqrt(v_fast_scaled_sq)
    v_slow_scaled = (u * w * cos_t) / v_fast_scaled

    return (scale * v_slow_scaled, scale * v_fast_scaled)


def spitzer_magnetic_diffusivity_cm2_s(
    temp_k: float,
    *,
    coulomb_ln: float = DEFAULT_COULOMB_LOG,
) -> float:
    """Classical Spitzer magnetic diffusivity :math:`\\eta_m` in :math:`\\mathrm{cm^2\\,s^{-1}}`.

    Evaluates the resistive magnetic diffusion coefficient for a fully ionized
    hydrogen plasma (Spitzer 1962; Priest 2014, Ch. 2, where
    :math:`\\eta = 5.2 \\times 10^7 \\ln\\Lambda\\,T^{-3/2}\\,\\mathrm{m^2\\,s^{-1}}`):

    .. math::
        \\eta_m = 5.2 \\times 10^{11}\\,\\ln\\Lambda
        \\left(\\frac{T}{\\mathrm{K}}\\right)^{-3/2}\\,\\mathrm{cm^2\\,s^{-1}}.

    At :math:`T = 10^6\\,\\mathrm{K}` and :math:`\\ln\\Lambda = 20`,
    :math:`\\eta_m = 1.04 \\times 10^4\\,\\mathrm{cm^2\\,s^{-1}}`.

    Parameters
    ----------
    temp_k : float
        Electron temperature :math:`T > 0` in Kelvin.
    coulomb_ln : float, optional
        Electron-ion Coulomb logarithm :math:`\\ln\\Lambda > 0`. Default is
        ``20.0``.

    Returns
    -------
    float
        Spitzer magnetic diffusivity :math:`\\eta_m` in :math:`\\mathrm{cm^2\\,s^{-1}}`.

    Raises
    ------
    ValueError
        If ``temp_k`` or ``coulomb_ln`` is boolean, non-numeric, non-finite, or
        non-positive.
    """
    t = _validate_positive(temp_k, "temp_k")
    ln_l = _validate_positive(coulomb_ln, "coulomb_ln")
    return SPITZER_ETA_M_PREFACTOR_CM2_S * ln_l * math.pow(t, -1.5)


def magnetic_reynolds_number(
    v_kms: float,
    length_pc: float,
    eta_m_cm2_s: float,
) -> float:
    """Dimensionless magnetic Reynolds number :math:`R_m = v L / \\eta_m`.

    Measures the ratio of magnetic induction (advection) to resistive magnetic
    diffusion over a characteristic flow speed :math:`v` and length scale
    :math:`L`:

    .. math::
        R_m = \\frac{v L}{\\eta_m}.

    Parameters
    ----------
    v_kms : float
        Characteristic fluid velocity :math:`v \\ge 0` in :math:`\\mathrm{km\\,s^{-1}}`.
    length_pc : float
        Characteristic length scale :math:`L > 0` in parsecs.
    eta_m_cm2_s : float
        Magnetic diffusivity :math:`\\eta_m > 0` in :math:`\\mathrm{cm^2\\,s^{-1}}`.

    Returns
    -------
    float
        Dimensionless magnetic Reynolds number :math:`R_m \\ge 0`.

    Raises
    ------
    ValueError
        If any argument is boolean, non-numeric, non-finite, or outside its
        physical domain.
    """
    v = _validate_non_negative(v_kms, "v_kms")
    length = _validate_positive(length_pc, "length_pc")
    eta_m = _validate_positive(eta_m_cm2_s, "eta_m_cm2_s")
    return ((v * KM_CM) / eta_m) * (length * PC_CM)


def lundquist_number(
    v_alfven_kms: float,
    length_pc: float,
    eta_m_cm2_s: float,
) -> float:
    """Dimensionless Lundquist number :math:`S = v_A L / \\eta_m`.

    Measures the ratio of the resistive diffusion timescale
    :math:`\\tau_\\eta = L^2 / \\eta_m` to the Alfvén crossing timescale
    :math:`\\tau_A = L / v_A` (Priest 2014, Ch. 6):

    .. math::
        S = \\frac{v_A L}{\\eta_m}.

    Parameters
    ----------
    v_alfven_kms : float
        Alfvén speed :math:`v_A \\ge 0` in :math:`\\mathrm{km\\,s^{-1}}`.
    length_pc : float
        Current-sheet or system length scale :math:`L > 0` in parsecs.
    eta_m_cm2_s : float
        Magnetic diffusivity :math:`\\eta_m > 0` in :math:`\\mathrm{cm^2\\,s^{-1}}`.

    Returns
    -------
    float
        Dimensionless Lundquist number :math:`S \\ge 0`.

    Raises
    ------
    ValueError
        If any argument is boolean, non-numeric, non-finite, or outside its
        physical domain.
    """
    v_a = _validate_non_negative(v_alfven_kms, "v_alfven_kms")
    length = _validate_positive(length_pc, "length_pc")
    eta_m = _validate_positive(eta_m_cm2_s, "eta_m_cm2_s")
    return ((v_a * KM_CM) / eta_m) * (length * PC_CM)


def sweet_parker_reconnection_speed_kms(
    v_alfven_kms: float,
    lundquist_s: float,
) -> float:
    """Sweet-Parker stationary resistive reconnection inflow speed :math:`v_{\\mathrm{rec}}`.

    Evaluates the classical Sweet-Parker (Sweet 1958; Parker 1957; Priest 2014,
    Ch. 6) steady reconnection inflow velocity:

    .. math::
        v_{\\mathrm{rec}} = \\frac{v_A}{\\sqrt{S}},

    valid in the weakly resistive regime :math:`S \\ge 1`.

    Parameters
    ----------
    v_alfven_kms : float
        Upstream Alfvén speed :math:`v_A \\ge 0` in :math:`\\mathrm{km\\,s^{-1}}`.
    lundquist_s : float
        Dimensionless Lundquist number :math:`S \\ge 1`.

    Returns
    -------
    float
        Sweet-Parker reconnection inflow speed :math:`v_{\\mathrm{rec}}` in
        :math:`\\mathrm{km\\,s^{-1}}`.

    Raises
    ------
    ValueError
        If any argument is boolean, non-numeric, non-finite, if
        ``v_alfven_kms < 0``, or if ``lundquist_s < 1``.
    """
    v_a = _validate_non_negative(v_alfven_kms, "v_alfven_kms")
    s = _validate_lundquist_ge_one(lundquist_s, "lundquist_s")
    return v_a / math.sqrt(s)


def magnetic_jeans_mass_ratio(beta_plasma: float) -> float:
    """Magnetic-pressure enhancement factor to the thermal Jeans mass.

    In an isotropically magnetized gas with plasma beta
    :math:`\\beta = P_{\\mathrm{th}} / P_{\\mathrm{mag}}`, the effective
    pressure scales as :math:`P_{\\mathrm{eff}} = P_{\\mathrm{th}}(1 + 1/\\beta)`,
    enhancing the Jeans mass :math:`M_J \\propto c_{\\mathrm{eff}}^3` by:

    .. math::
        \\frac{M_{J,\\mathrm{mag}}}{M_{J,\\mathrm{th}}}
        = \\left(1 + \\frac{1}{\\beta}\\right)^{3/2}.

    In the unmagnetized limit :math:`\\beta \\to \\infty`, the ratio approaches
    ``1.0``; at equipartition (:math:`\\beta = 1`), it equals :math:`2\\sqrt{2}
    \\approx 2.828`.

    Parameters
    ----------
    beta_plasma : float
        Plasma beta :math:`\\beta = P_{\\mathrm{th}} / P_{\\mathrm{mag}} > 0`
        (dimensionless).

    Returns
    -------
    float
        Dimensionless Jeans mass enhancement factor :math:`> 1` (approaching
        ``1.0`` as :math:`\\beta \\to \\infty`).

    Raises
    ------
    ValueError
        If ``beta_plasma`` is boolean, non-numeric, non-finite, or non-positive.
    """
    beta = _validate_positive(beta_plasma, "beta_plasma")
    return math.pow(1.0 + 1.0 / beta, 1.5)
