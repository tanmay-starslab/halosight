"""Pure-Python Rankine-Hugoniot shock jump conditions and Sedov-Taylor blast-wave physics.

Zero-dependency, offline utilities for computing ideal-gas hydrodynamic shock
jump relations (density, pressure, and temperature ratios; inverse Mach number
from compression ratio; strong-shock post-shock temperature) and self-similar
Sedov-Taylor supernova / AGN blast-wave expansion radii and shock velocities
without requiring ``astropy`` or ``scipy``.

All physical constants follow CODATA 2018 / SI 2019 exact CGS values and
IAU 2012/2015 astronomical definitions.

References
----------
- Landau, L. D., & Lifshitz, E. M. (1987), *Fluid Mechanics*, 2nd ed.,
  Pergamon Press, Ch. IX (Rankine-Hugoniot shock jump relations).
- Draine, B. T. (2011), *Physics of the Interstellar and Intergalactic Medium*,
  Princeton University Press, Ch. 36 & Ch. 39 (interstellar shocks and
  Sedov-Taylor blast waves).
- Sedov, L. I. (1959), *Similarity and Dimensional Methods in Mechanics*,
  Academic Press; Taylor, G. I. (1950), Proc. R. Soc. A, 201, 159.
"""

from __future__ import annotations

import math
import numbers
from typing import Any

__all__ = [
    "AU_CM",
    "DEFAULT_GAMMA_MONATOMIC",
    "DEFAULT_MU_IONIZED",
    "DEFAULT_SEDOV_XI0",
    "DEFAULT_X_H",
    "JULIAN_YEAR_S",
    "KB_ERG_K",
    "KM_CM",
    "KYR_S",
    "MP_G",
    "PC_CM",
    "mach_from_density_ratio",
    "rankine_hugoniot_density_ratio",
    "rankine_hugoniot_pressure_ratio",
    "rankine_hugoniot_temperature_ratio",
    "sedov_taylor_radius_pc",
    "sedov_taylor_velocity_kms",
    "strong_shock_temperature_k",
]

#: Exact Boltzmann constant [erg K^-1] (SI 2019 / CODATA 2018).
KB_ERG_K: float = 1.380_649e-16

#: Proton mass [g] (CODATA 2018).
MP_G: float = 1.672_621_923_69e-24

#: Exact astronomical unit [cm] (IAU 2012 Resolution B2).
AU_CM: float = 1.495_978_707e13

#: Parsec [cm] defined as (648000 / pi) au (IAU 2015 Resolution B2).
PC_CM: float = (648_000.0 / math.pi) * AU_CM

#: Exact kilometer [cm].
KM_CM: float = 1.0e5

#: Exact Julian year [s] (365.25 * 86400 s, IAU).
JULIAN_YEAR_S: float = 31_557_600.0

#: Exact kiloyear [s] (10^3 Julian years).
KYR_S: float = 1.0e3 * JULIAN_YEAR_S

#: Adiabatic index for an ideal monatomic gas (5/3).
DEFAULT_GAMMA_MONATOMIC: float = 5.0 / 3.0

#: Default mean molecular weight for fully ionized primordial gas (X=0.76, Y=0.24).
DEFAULT_MU_IONIZED: float = 0.59

#: Default primordial hydrogen mass fraction X_H.
DEFAULT_X_H: float = 0.76

#: Dimensionless Sedov-Taylor similarity constant xi_0 for gamma = 5/3 (Draine 2011).
DEFAULT_SEDOV_XI0: float = 1.15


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


def _validate_gamma(gamma: float) -> float:
    out = _require_finite_float(gamma, "gamma")
    if out <= 1.0:
        raise ValueError(f"gamma must be strictly greater than 1.0, got {gamma!r}")
    return out


def _validate_mach(mach: float) -> float:
    out = _require_finite_float(mach, "mach")
    if out < 1.0:
        raise ValueError(f"mach must be >= 1.0 for a compressive shock, got {mach!r}")
    return out


def _validate_mass_fraction(x_h: float) -> float:
    out = _require_finite_float(x_h, "x_h")
    if out <= 0.0 or out > 1.0:
        raise ValueError(f"x_h must be in (0, 1], got {x_h!r}")
    return out


def rankine_hugoniot_density_ratio(
    mach: float,
    *,
    gamma: float = DEFAULT_GAMMA_MONATOMIC,
) -> float:
    """Rankine-Hugoniot post-shock to pre-shock density ratio :math:`\\rho_2 / \\rho_1`.

    Evaluates the ideal-gas adiabatic shock compression jump condition:

    .. math::
        \\frac{\\rho_2}{\\rho_1}
        = \\frac{(\\gamma + 1) M^2}{(\\gamma - 1) M^2 + 2}
        = \\frac{\\gamma + 1}{(\\gamma - 1) + 2 / M^2}.

    In the sonic limit :math:`M = 1`, :math:`\\rho_2 / \\rho_1 = 1`. In the
    strong-shock limit :math:`M \\to \\infty`,
    :math:`\\rho_2 / \\rho_1 \\to (\\gamma + 1) / (\\gamma - 1)`
    (equal to ``4`` for a monatomic gas with :math:`\\gamma = 5/3`).

    Parameters
    ----------
    mach : float
        Upstream shock Mach number :math:`M \\ge 1`.
    gamma : float, optional
        Adiabatic index :math:`\\gamma > 1`. Default is ``5/3``.

    Returns
    -------
    float
        Compression ratio :math:`\\rho_2 / \\rho_1 \\in [1, (\\gamma+1)/(\\gamma-1))`.
    """
    m = _validate_mach(mach)
    g = _validate_gamma(gamma)
    inv_m = 1.0 / m
    return (g + 1.0) / ((g - 1.0) + 2.0 * (inv_m * inv_m))


def rankine_hugoniot_pressure_ratio(
    mach: float,
    *,
    gamma: float = DEFAULT_GAMMA_MONATOMIC,
) -> float:
    """Rankine-Hugoniot post-shock to pre-shock pressure ratio :math:`P_2 / P_1`.

    Evaluates the ideal-gas adiabatic shock pressure jump condition:

    .. math::
        \\frac{P_2}{P_1}
        = \\frac{2\\gamma M^2 - (\\gamma - 1)}{\\gamma + 1}
        = 1 + \\frac{2\\gamma}{\\gamma + 1}(M^2 - 1).

    In the sonic limit :math:`M = 1`, :math:`P_2 / P_1 = 1`.

    Parameters
    ----------
    mach : float
        Upstream shock Mach number :math:`M \\ge 1`.
    gamma : float, optional
        Adiabatic index :math:`\\gamma > 1`. Default is ``5/3``.

    Returns
    -------
    float
        Pressure jump ratio :math:`P_2 / P_1 \\ge 1`.
    """
    m = _validate_mach(mach)
    g = _validate_gamma(gamma)
    return 1.0 + (2.0 * g / (g + 1.0)) * ((m - 1.0) * (m + 1.0))


def rankine_hugoniot_temperature_ratio(
    mach: float,
    *,
    gamma: float = DEFAULT_GAMMA_MONATOMIC,
) -> float:
    """Rankine-Hugoniot post-shock to pre-shock temperature ratio :math:`T_2 / T_1`.

    Evaluates the exact ideal-gas temperature jump from the pressure and
    density jump ratios (assuming constant mean molecular weight across the
    shock):

    .. math::
        \\frac{T_2}{T_1} = \\frac{P_2 / P_1}{\\rho_2 / \\rho_1}.

    In the sonic limit :math:`M = 1`, :math:`T_2 / T_1 = 1`.

    Parameters
    ----------
    mach : float
        Upstream shock Mach number :math:`M \\ge 1`.
    gamma : float, optional
        Adiabatic index :math:`\\gamma > 1`. Default is ``5/3``.

    Returns
    -------
    float
        Temperature jump ratio :math:`T_2 / T_1 \\ge 1`.
    """
    p_ratio = rankine_hugoniot_pressure_ratio(mach, gamma=gamma)
    rho_ratio = rankine_hugoniot_density_ratio(mach, gamma=gamma)
    return p_ratio / rho_ratio


def mach_from_density_ratio(
    density_ratio: float,
    *,
    gamma: float = DEFAULT_GAMMA_MONATOMIC,
) -> float:
    """Invert the Rankine-Hugoniot density jump to recover the Mach number :math:`M`.

    Solves :math:`\\rho_2 / \\rho_1 = (\\gamma + 1) M^2 / [(\\gamma - 1) M^2 + 2]`
    for :math:`M`:

    .. math::
        M = \\sqrt{\\frac{2\\,(\\rho_2/\\rho_1)}
        {(\\gamma + 1) - (\\gamma - 1)(\\rho_2/\\rho_1)}}.

    Parameters
    ----------
    density_ratio : float
        Compression ratio :math:`\\rho_2 / \\rho_1`, strictly in
        :math:`[1, (\\gamma + 1)/(\\gamma - 1))`.
    gamma : float, optional
        Adiabatic index :math:`\\gamma > 1`. Default is ``5/3``.

    Returns
    -------
    float
        Upstream Mach number :math:`M \\ge 1`.

    Raises
    ------
    ValueError
        If ``density_ratio < 1`` or ``density_ratio >= (gamma + 1) / (gamma - 1)``.
    """
    r = _require_finite_float(density_ratio, "density_ratio")
    g = _validate_gamma(gamma)
    max_ratio = (g + 1.0) / (g - 1.0)
    if r < 1.0:
        raise ValueError(
            f"density_ratio must be >= 1.0 for a compressive shock, got {density_ratio!r}"
        )
    denom = (g + 1.0) - r * (g - 1.0)
    if r >= max_ratio or math.isclose(r, max_ratio, rel_tol=1e-15, abs_tol=0.0) or denom <= 0.0:
        raise ValueError(
            f"density_ratio must be strictly less than the strong-shock limit "
            f"(gamma + 1) / (gamma - 1) = {max_ratio:.6g}, got {density_ratio!r}"
        )
    return math.sqrt((2.0 * r) / denom)


def strong_shock_temperature_k(
    v_shock_kms: float,
    *,
    mu: float = DEFAULT_MU_IONIZED,
    gamma: float = DEFAULT_GAMMA_MONATOMIC,
) -> float:
    """Post-shock gas temperature :math:`T_2` in the strong-shock limit (:math:`M \\gg 1`).

    Evaluates:

    .. math::
        T_2 = \\frac{2(\\gamma - 1)}{(\\gamma + 1)^2}
              \\frac{\\mu m_p}{k_B} v_s^2,

    which reduces to :math:`T_2 = \\frac{3}{16} \\frac{\\mu m_p}{k_B} v_s^2`
    for :math:`\\gamma = 5/3` (yielding
    :math:`T_2 \\approx 1.34 \\times 10^7\\,\\mathrm{K}` at
    :math:`v_s = 1000\\,\\mathrm{km\\,s^{-1}}` and :math:`\\mu = 0.59`, or
    :math:`1.38 \\times 10^7\\,\\mathrm{K}` at :math:`\\mu = 0.61`).

    Parameters
    ----------
    v_shock_kms : float
        Shock propagation speed in :math:`\\mathrm{km\\,s^{-1}}` (:math:`\\ge 0`).
    mu : float, optional
        Mean molecular weight in units of the proton mass (:math:`> 0`).
        Default is ``0.59`` (fully ionized primordial gas).
    gamma : float, optional
        Adiabatic index :math:`\\gamma > 1`. Default is ``5/3``.

    Returns
    -------
    float
        Post-shock temperature :math:`T_2` in Kelvin (:math:`\\ge 0`).
    """
    v_kms = _validate_non_negative(v_shock_kms, "v_shock_kms")
    mu_val = _validate_positive(mu, "mu")
    g = _validate_gamma(gamma)
    v_cm_s = v_kms * KM_CM
    coeff = (2.0 * (g - 1.0)) / ((g + 1.0) * (g + 1.0))
    return coeff * (mu_val * MP_G / KB_ERG_K) * (v_cm_s * v_cm_s)


def sedov_taylor_radius_pc(
    energy_erg: float,
    n_h_cm3: float,
    age_kyr: float,
    *,
    xi0: float = DEFAULT_SEDOV_XI0,
    x_h: float = DEFAULT_X_H,
) -> float:
    """Self-similar Sedov-Taylor blast-wave radius :math:`R(t)` in parsecs.

    Computes the adiabatic supernova or AGN blast-wave radius expanding into a
    uniform ambient medium of hydrogen number density :math:`n_{\\mathrm{H}}`
    and mass density :math:`\\rho_0 = n_{\\mathrm{H}} m_p / X_{\\mathrm{H}}`:

    .. math::
        R(t) = \\xi_0 \\left(\\frac{E t^2}{\\rho_0}\\right)^{1/5}.

    Parameters
    ----------
    energy_erg : float
        Explosion energy :math:`E` in erg (:math:`> 0`).
    n_h_cm3 : float
        Ambient hydrogen number density :math:`n_{\\mathrm{H}}` in
        :math:`\\mathrm{cm^{-3}}` (:math:`> 0`).
    age_kyr : float
        Blast-wave age :math:`t` in kiloyears (:math:`> 0`).
    xi0 : float, optional
        Dimensionless Sedov-Taylor similarity constant (:math:`> 0`).
        Default is ``1.15`` (standard value for :math:`\\gamma = 5/3`).
    x_h : float, optional
        Hydrogen mass fraction :math:`X_{\\mathrm{H}} \\in (0, 1]`.
        Default is ``0.76``.

    Returns
    -------
    float
        Shock radius :math:`R(t)` in parsecs (:math:`> 0`).
    """
    e_erg = _validate_positive(energy_erg, "energy_erg")
    n_h = _validate_positive(n_h_cm3, "n_h_cm3")
    t_kyr = _validate_positive(age_kyr, "age_kyr")
    xi0_val = _validate_positive(xi0, "xi0")
    x_h_val = _validate_mass_fraction(x_h)

    rho0_g_cm3 = (n_h * MP_G) / x_h_val
    t_s = t_kyr * KYR_S
    r_cm = xi0_val * math.pow(e_erg / rho0_g_cm3, 0.2) * math.pow(t_s, 0.4)
    return r_cm / PC_CM


def sedov_taylor_velocity_kms(
    energy_erg: float,
    n_h_cm3: float,
    age_kyr: float,
    *,
    xi0: float = DEFAULT_SEDOV_XI0,
    x_h: float = DEFAULT_X_H,
) -> float:
    """Self-similar Sedov-Taylor blast-wave expansion velocity :math:`v_s(t)` in km/s.

    Computes the instantaneous shock speed from the self-similar derivative
    :math:`v_s = \\mathrm{d}R/\\mathrm{d}t = \\frac{2}{5} R(t) / t`.

    Parameters
    ----------
    energy_erg : float
        Explosion energy :math:`E` in erg (:math:`> 0`).
    n_h_cm3 : float
        Ambient hydrogen number density :math:`n_{\\mathrm{H}}` in
        :math:`\\mathrm{cm^{-3}}` (:math:`> 0`).
    age_kyr : float
        Blast-wave age :math:`t` in kiloyears (:math:`> 0`).
    xi0 : float, optional
        Dimensionless Sedov-Taylor similarity constant (:math:`> 0`).
        Default is ``1.15`` (standard value for :math:`\\gamma = 5/3`).
    x_h : float, optional
        Hydrogen mass fraction :math:`X_{\\mathrm{H}} \\in (0, 1]`.
        Default is ``0.76``.

    Returns
    -------
    float
        Shock expansion speed :math:`v_s(t)` in :math:`\\mathrm{km\\,s^{-1}}` (:math:`> 0`).
    """
    r_pc = sedov_taylor_radius_pc(
        energy_erg,
        n_h_cm3,
        age_kyr,
        xi0=xi0,
        x_h=x_h,
    )
    t_s = float(age_kyr) * KYR_S
    v_cm_s = 0.4 * (r_pc * PC_CM) / t_s
    return v_cm_s / KM_CM
