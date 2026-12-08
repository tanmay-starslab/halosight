"""Pure-Python stellar wind bubble, momentum-driven shell, and bow-shock utilities.

Zero-dependency, offline utilities implementing canonical analytical models for
massive-star radiatively driven winds and their circumstellar / interstellar
feedback structures without requiring ``astropy`` or ``scipy``:

* **Wind mechanical luminosity** :math:`L_w = \\tfrac{1}{2} \\dot{M} v_\\infty^2`
  and **momentum injection rate** :math:`\\dot{p}_w = \\dot{M} v_\\infty`.
* **Energy-driven interstellar wind bubble** radius :math:`R_b(t)` and
  expansion velocity :math:`v_b(t) = \\tfrac{3}{5} R_b(t) / t` (Castor, McCray
  & Weaver 1975, ApJ, 200, L107; Weaver et al. 1977, ApJ, 218, 377, Eq. 21).
* **Momentum-driven circumstellar shell** radius :math:`R_p(t)` (Steigman,
  Strittmatter & Williams 1975, ApJ, 198, 575).
* **Stellar-wind bow-shock standoff distance** :math:`R_0` for a runaway or
  moving star in a uniform medium (Wilkin 1996, ApJ, 459, L31, Eq. 1).
* **Metallicity scaling of OB-star wind mass-loss rate, terminal velocity, and
  mechanical luminosity** (Vink, de Koter & Lamers 2001, A&A, 369, 574).

All physical constants follow CODATA 2018 / SI 2019 exact CGS values and
IAU 2012/2015 astronomical length, time, and nominal solar-mass definitions,
matching ``cgs_client.units``.

References
----------
- Castor, J., McCray, R., & Weaver, R. (1975), ApJ, 200, L107 (interstellar
  bubbles driven by stellar winds).
- Weaver, R., McCray, R., Castor, J., Shapiro, P., & Moore, R. (1977), ApJ,
  218, 377, Eq. 21 (self-similar energy-conserving stellar wind bubble
  :math:`R_b(t) = (125 / (154\\pi))^{1/5} (L_w / \\rho_0)^{1/5} t^{3/5}`).
- Steigman, G., Strittmatter, P. A., & Williams, R. E. (1975), ApJ, 198, 575
  (momentum-conserving stellar wind shell
  :math:`R_p(t) = (3 \\dot{p}_w / (2\\pi \\rho_0))^{1/4} t^{1/2}`).
- Wilkin, F. P. (1996), ApJ, 459, L31, Eq. 1 (exact analytical solution for
  thin-shell stellar wind bow shocks with standoff distance
  :math:`R_0 = \\sqrt{\\dot{M} v_\\infty / (4\\pi \\rho_0 v_\\star^2)}`).
- Vink, J. S., de Koter, A., & Lamers, H. J. G. L. M. (2001), A&A, 369, 574
  (metallicity dependence of mass-loss rates and wind energetics for hot
  massive stars: :math:`\\dot{M} \\propto Z^{0.85}`,
  :math:`v_\\infty \\propto Z^{0.13}`).
"""

from __future__ import annotations

from dataclasses import dataclass
import math
from typing import Any

__all__ = [
    "AU_CM",
    "DEFAULT_MU_H",
    "G_CGS",
    "JULIAN_YEAR_S",
    "KM_CM",
    "MP_G",
    "MSUN_G",
    "MYR_S",
    "PC_CM",
    "STEIGMAN75_RADIUS_COEFF",
    "VINK01_ALPHA_MDOT",
    "VINK01_ALPHA_VINF",
    "WEAVER77_RADIUS_COEFF",
    "StellarWindProperties",
    "WindBubbleState",
    "bow_shock_standoff_radius_pc",
    "momentum_driven_bubble_radius_pc",
    "vink01_metallicity_wind_scaling",
    "weaver77_bubble_radius_pc",
    "weaver77_bubble_velocity_kms",
    "wind_mechanical_luminosity_erg_s",
    "wind_momentum_rate_dyn",
]

#: Exact astronomical unit [cm] (IAU 2012 Resolution B2).
AU_CM: float = 1.495_978_707e13

#: Parsec [cm] defined as (648000 / pi) au (IAU 2015 Resolution B2).
PC_CM: float = (648_000.0 / math.pi) * AU_CM

#: Newtonian gravitational constant [cm^3 g^-1 s^-2] (CODATA 2018).
G_CGS: float = 6.674_30e-8

#: Nominal solar mass [g] from (GM)_sun^N = 1.3271244e26 cm^3 s^-2 (IAU 2015 B3) / G.
MSUN_G: float = 1.327_124_4e26 / G_CGS

#: Proton mass [g] (CODATA 2018).
MP_G: float = 1.672_621_923_69e-24

#: Exact Julian year [s] (365.25 * 86400 s, IAU).
JULIAN_YEAR_S: float = 31_557_600.0

#: Exact megayear [s] (10^6 Julian years).
MYR_S: float = 1.0e6 * JULIAN_YEAR_S

#: Exact kilometer [cm].
KM_CM: float = 1.0e5

#: Default mean mass per hydrogen nucleus in units of m_p (solar-like ISM, ~10% He by number).
DEFAULT_MU_H: float = 1.4

#: Weaver et al. (1977, Eq. 21) dimensionless similarity coefficient (125 / (154 pi))^(1/5) ~ 0.76287.
WEAVER77_RADIUS_COEFF: float = math.pow(125.0 / (154.0 * math.pi), 0.2)

#: Steigman, Strittmatter & Williams (1975) dimensionless momentum-shell coefficient (3 / (2 pi))^(1/4).
STEIGMAN75_RADIUS_COEFF: float = math.pow(3.0 / (2.0 * math.pi), 0.25)

#: Vink, de Koter & Lamers (2001) default metallicity exponent for OB-star mass-loss rate (Mdot ~ Z^0.85).
VINK01_ALPHA_MDOT: float = 0.85

#: Default metallicity exponent for OB-star wind terminal velocity (v_inf ~ Z^0.13).
VINK01_ALPHA_VINF: float = 0.13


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


def _require_finite_result(value: float, context: str) -> float:
    if not math.isfinite(value):
        raise OverflowError(f"{context} overflowed float range")
    return value


def _ambient_mass_density_g_cm3(n_h_cm3: float, mu_h: float) -> float:
    n_h = _validate_positive(n_h_cm3, "n_h_cm3")
    mu = _validate_positive(mu_h, "mu_h")
    rho_0 = mu * MP_G * n_h
    return _require_finite_result(rho_0, "ambient mass density")


@dataclass(frozen=True)
class StellarWindProperties:
    """Immutable summary of a stellar wind's mechanical energetics.

    Attributes
    ----------
    mdot_msun_yr:
        Mass-loss rate :math:`\\dot{M}` in :math:`M_\\odot\\,\\mathrm{yr}^{-1}`.
    v_inf_kms:
        Wind terminal velocity :math:`v_\\infty` in :math:`\\mathrm{km\\,s}^{-1}`.
    l_wind_erg_s:
        Mechanical wind luminosity :math:`L_w = \\tfrac{1}{2}\\dot{M} v_\\infty^2`
        in :math:`\\mathrm{erg\\,s}^{-1}`.
    pdot_wind_dyn:
        Wind momentum injection rate :math:`\\dot{p}_w = \\dot{M} v_\\infty`
        in :math:`\\mathrm{dyn}` (:math:`\\mathrm{g\\,cm\\,s}^{-2}`).
    """

    mdot_msun_yr: float
    v_inf_kms: float
    l_wind_erg_s: float
    pdot_wind_dyn: float

    def __post_init__(self) -> None:
        _validate_positive(self.mdot_msun_yr, "mdot_msun_yr")
        _validate_positive(self.v_inf_kms, "v_inf_kms")
        _validate_positive(self.l_wind_erg_s, "l_wind_erg_s")
        _validate_positive(self.pdot_wind_dyn, "pdot_wind_dyn")

    @classmethod
    def from_wind_parameters(
        cls,
        mdot_msun_yr: float,
        v_inf_kms: float,
    ) -> StellarWindProperties:
        """Construct ``StellarWindProperties`` from mass-loss rate and terminal speed."""
        mdot = _validate_positive(mdot_msun_yr, "mdot_msun_yr")
        v_inf = _validate_positive(v_inf_kms, "v_inf_kms")
        pdot = wind_momentum_rate_dyn(mdot, v_inf)
        l_wind = wind_mechanical_luminosity_erg_s(mdot, v_inf)
        return cls(
            mdot_msun_yr=mdot,
            v_inf_kms=v_inf,
            l_wind_erg_s=l_wind,
            pdot_wind_dyn=pdot,
        )


@dataclass(frozen=True)
class WindBubbleState:
    """Immutable snapshot of a stellar wind bubble in energy- and momentum-driven limits.

    Attributes
    ----------
    time_myr:
        Bubble age :math:`t` in :math:`\\mathrm{Myr}`.
    n_h_cm3:
        Ambient hydrogen number density :math:`n_{\\mathrm{H}}` in :math:`\\mathrm{cm}^{-3}`.
    mu_h:
        Mean mass per hydrogen nucleus in units of :math:`m_p`.
    radius_energy_pc:
        Weaver et al. (1977) energy-driven bubble radius :math:`R_b(t)` in :math:`\\mathrm{pc}`.
    velocity_energy_kms:
        Weaver et al. (1977) shell expansion speed :math:`v_b(t) = \\tfrac{3}{5} R_b/t`
        in :math:`\\mathrm{km\\,s}^{-1}`.
    radius_momentum_pc:
        Steigman, Strittmatter & Williams (1975) momentum-driven shell radius
        :math:`R_p(t)` in :math:`\\mathrm{pc}`.
    """

    time_myr: float
    n_h_cm3: float
    mu_h: float
    radius_energy_pc: float
    velocity_energy_kms: float
    radius_momentum_pc: float

    def __post_init__(self) -> None:
        _validate_positive(self.time_myr, "time_myr")
        _validate_positive(self.n_h_cm3, "n_h_cm3")
        _validate_positive(self.mu_h, "mu_h")
        _validate_positive(self.radius_energy_pc, "radius_energy_pc")
        _validate_positive(self.velocity_energy_kms, "velocity_energy_kms")
        _validate_positive(self.radius_momentum_pc, "radius_momentum_pc")

    @classmethod
    def from_wind_parameters(
        cls,
        time_myr: float,
        mdot_msun_yr: float,
        v_inf_kms: float,
        n_h_cm3: float,
        *,
        mu_h: float = DEFAULT_MU_H,
    ) -> WindBubbleState:
        """Evaluate both energy-driven and momentum-driven bubble radii at age ``time_myr``."""
        t_myr = _validate_positive(time_myr, "time_myr")
        n_h = _validate_positive(n_h_cm3, "n_h_cm3")
        mu = _validate_positive(mu_h, "mu_h")
        wind = StellarWindProperties.from_wind_parameters(mdot_msun_yr, v_inf_kms)
        r_energy = weaver77_bubble_radius_pc(t_myr, wind.l_wind_erg_s, n_h, mu_h=mu)
        v_energy = weaver77_bubble_velocity_kms(t_myr, wind.l_wind_erg_s, n_h, mu_h=mu)
        r_momentum = momentum_driven_bubble_radius_pc(t_myr, wind.pdot_wind_dyn, n_h, mu_h=mu)
        return cls(
            time_myr=t_myr,
            n_h_cm3=n_h,
            mu_h=mu,
            radius_energy_pc=r_energy,
            velocity_energy_kms=v_energy,
            radius_momentum_pc=r_momentum,
        )


def wind_momentum_rate_dyn(mdot_msun_yr: float, v_inf_kms: float) -> float:
    """Stellar wind momentum injection rate :math:`\\dot{p}_w = \\dot{M} v_\\infty`.

    Parameters
    ----------
    mdot_msun_yr:
        Mass-loss rate :math:`\\dot{M}` in :math:`M_\\odot\\,\\mathrm{yr}^{-1}` (strictly positive).
    v_inf_kms:
        Wind terminal velocity :math:`v_\\infty` in :math:`\\mathrm{km\\,s}^{-1}` (strictly positive).

    Returns
    -------
    float
        Momentum injection rate :math:`\\dot{p}_w` in :math:`\\mathrm{dyn}`
        (:math:`\\mathrm{g\\,cm\\,s}^{-2}`).

    Raises
    ------
    ValueError
        If ``mdot_msun_yr`` or ``v_inf_kms`` is non-positive, non-finite, or boolean.
    OverflowError
        If the result overflows IEEE-754 float range.
    """
    mdot = _validate_positive(mdot_msun_yr, "mdot_msun_yr")
    v_inf = _validate_positive(v_inf_kms, "v_inf_kms")
    mdot_g_s = mdot * (MSUN_G / JULIAN_YEAR_S)
    v_cm_s = v_inf * KM_CM
    return _require_finite_result(mdot_g_s * v_cm_s, "wind_momentum_rate_dyn")


def wind_mechanical_luminosity_erg_s(mdot_msun_yr: float, v_inf_kms: float) -> float:
    """Stellar wind mechanical luminosity :math:`L_w = \\tfrac{1}{2} \\dot{M} v_\\infty^2`.

    Satisfies the exact relation :math:`L_w = \\tfrac{1}{2} \\dot{p}_w v_\\infty`
    (with :math:`v_\\infty` in :math:`\\mathrm{cm\\,s}^{-1}`).

    Parameters
    ----------
    mdot_msun_yr:
        Mass-loss rate :math:`\\dot{M}` in :math:`M_\\odot\\,\\mathrm{yr}^{-1}` (strictly positive).
    v_inf_kms:
        Wind terminal velocity :math:`v_\\infty` in :math:`\\mathrm{km\\,s}^{-1}` (strictly positive).

    Returns
    -------
    float
        Mechanical wind power :math:`L_w` in :math:`\\mathrm{erg\\,s}^{-1}`.

    Raises
    ------
    ValueError
        If ``mdot_msun_yr`` or ``v_inf_kms`` is non-positive, non-finite, or boolean.
    OverflowError
        If the result overflows IEEE-754 float range.
    """
    pdot_dyn = wind_momentum_rate_dyn(mdot_msun_yr, v_inf_kms)
    v_cm_s = float(v_inf_kms) * KM_CM
    return _require_finite_result(0.5 * pdot_dyn * v_cm_s, "wind_mechanical_luminosity_erg_s")


def weaver77_bubble_radius_pc(
    time_myr: float,
    l_wind_erg_s: float,
    n_h_cm3: float,
    *,
    mu_h: float = DEFAULT_MU_H,
) -> float:
    """Weaver et al. (1977) energy-driven interstellar bubble radius :math:`R_b(t)`.

    Implements Weaver et al. (1977, ApJ, 218, 377, Eq. 21; see also Castor,
    McCray & Weaver 1975, ApJ, 200, L107) for an adiabatic shocked-wind cavity
    expanding into a uniform ambient medium of mass density
    :math:`\\rho_0 = \\mu_{\\mathrm{H}} m_p n_{\\mathrm{H}}`:

    .. math::

        R_b(t) = \\left(\\frac{125}{154\\pi}\\right)^{1/5}
                 \\left(\\frac{L_w}{\\rho_0}\\right)^{1/5} t^{3/5}

    Parameters
    ----------
    time_myr:
        Bubble age :math:`t` in :math:`\\mathrm{Myr}` (strictly positive).
    l_wind_erg_s:
        Wind mechanical luminosity :math:`L_w` in :math:`\\mathrm{erg\\,s}^{-1}` (strictly positive).
    n_h_cm3:
        Ambient hydrogen number density :math:`n_{\\mathrm{H}}` in :math:`\\mathrm{cm}^{-3}`
        (strictly positive).
    mu_h:
        Mean mass per hydrogen nucleus in units of :math:`m_p` (default ``1.4``).

    Returns
    -------
    float
        Bubble radius :math:`R_b(t)` in :math:`\\mathrm{pc}`.

    Raises
    ------
    ValueError
        If any argument is non-positive, non-finite, or boolean.
    OverflowError
        If the result overflows IEEE-754 float range.
    """
    t_myr = _validate_positive(time_myr, "time_myr")
    l_wind = _validate_positive(l_wind_erg_s, "l_wind_erg_s")
    rho_0 = _ambient_mass_density_g_cm3(n_h_cm3, mu_h)
    t_s = _require_finite_result(t_myr * MYR_S, "time_s")
    r_cm = (
        WEAVER77_RADIUS_COEFF
        * (math.pow(l_wind, 0.2) / math.pow(rho_0, 0.2))
        * math.pow(t_s, 0.6)
    )
    return _require_finite_result(r_cm / PC_CM, "weaver77_bubble_radius_pc")


def weaver77_bubble_velocity_kms(
    time_myr: float,
    l_wind_erg_s: float,
    n_h_cm3: float,
    *,
    mu_h: float = DEFAULT_MU_H,
) -> float:
    """Weaver et al. (1977) energy-driven bubble expansion speed :math:`v_b(t)`.

    Exact time derivative of :func:`weaver77_bubble_radius_pc`:

    .. math::

        v_b(t) = \\frac{\\mathrm{d} R_b}{\\mathrm{d} t} = \\frac{3}{5} \\frac{R_b(t)}{t}

    Parameters
    ----------
    time_myr:
        Bubble age :math:`t` in :math:`\\mathrm{Myr}` (strictly positive).
    l_wind_erg_s:
        Wind mechanical luminosity :math:`L_w` in :math:`\\mathrm{erg\\,s}^{-1}` (strictly positive).
    n_h_cm3:
        Ambient hydrogen number density :math:`n_{\\mathrm{H}}` in :math:`\\mathrm{cm}^{-3}`
        (strictly positive).
    mu_h:
        Mean mass per hydrogen nucleus in units of :math:`m_p` (default ``1.4``).

    Returns
    -------
    float
        Shell expansion velocity :math:`v_b(t)` in :math:`\\mathrm{km\\,s}^{-1}`.

    Raises
    ------
    ValueError
        If any argument is non-positive, non-finite, or boolean.
    OverflowError
        If the result overflows IEEE-754 float range.
    """
    r_pc = weaver77_bubble_radius_pc(time_myr, l_wind_erg_s, n_h_cm3, mu_h=mu_h)
    t_s = float(time_myr) * MYR_S
    v_kms = (0.6 * r_pc * PC_CM) / (t_s * KM_CM)
    return _require_finite_result(v_kms, "weaver77_bubble_velocity_kms")


def momentum_driven_bubble_radius_pc(
    time_myr: float,
    pdot_wind_dyn: float,
    n_h_cm3: float,
    *,
    mu_h: float = DEFAULT_MU_H,
) -> float:
    """Steigman, Strittmatter & Williams (1975) momentum-driven shell radius :math:`R_p(t)`.

    In the radiative, momentum-conserving limit where shocked-wind thermal
    energy is immediately lost, sweeping up a uniform medium of density
    :math:`\\rho_0 = \\mu_{\\mathrm{H}} m_p n_{\\mathrm{H}}` yields:

    .. math::

        R_p(t) = \\left(\\frac{3 \\dot{p}_w}{2\\pi \\rho_0}\\right)^{1/4} t^{1/2}

    Parameters
    ----------
    time_myr:
        Shell age :math:`t` in :math:`\\mathrm{Myr}` (strictly positive).
    pdot_wind_dyn:
        Wind momentum injection rate :math:`\\dot{p}_w` in :math:`\\mathrm{dyn}`
        (strictly positive).
    n_h_cm3:
        Ambient hydrogen number density :math:`n_{\\mathrm{H}}` in :math:`\\mathrm{cm}^{-3}`
        (strictly positive).
    mu_h:
        Mean mass per hydrogen nucleus in units of :math:`m_p` (default ``1.4``).

    Returns
    -------
    float
        Momentum-driven shell radius :math:`R_p(t)` in :math:`\\mathrm{pc}`.

    Raises
    ------
    ValueError
        If any argument is non-positive, non-finite, or boolean.
    OverflowError
        If the result overflows IEEE-754 float range.
    """
    t_myr = _validate_positive(time_myr, "time_myr")
    pdot = _validate_positive(pdot_wind_dyn, "pdot_wind_dyn")
    rho_0 = _ambient_mass_density_g_cm3(n_h_cm3, mu_h)
    t_s = _require_finite_result(t_myr * MYR_S, "time_s")
    r_cm = (
        STEIGMAN75_RADIUS_COEFF
        * (math.pow(pdot, 0.25) / math.pow(rho_0, 0.25))
        * math.sqrt(t_s)
    )
    return _require_finite_result(r_cm / PC_CM, "momentum_driven_bubble_radius_pc")


def bow_shock_standoff_radius_pc(
    mdot_msun_yr: float,
    v_inf_kms: float,
    n_h_cm3: float,
    v_star_kms: float,
    *,
    mu_h: float = DEFAULT_MU_H,
) -> float:
    """Wilkin (1996) stellar-wind bow-shock standoff distance :math:`R_0`.

    Balances stellar-wind ram pressure :math:`\\dot{M} v_\\infty / (4\\pi R_0^2)`
    against ambient ISM ram pressure :math:`\\rho_0 v_\\star^2` (Wilkin 1996,
    ApJ, 459, L31, Eq. 1):

    .. math::

        R_0 = \\sqrt{\\frac{\\dot{M} v_\\infty}{4\\pi \\rho_0 v_\\star^2}}

    Parameters
    ----------
    mdot_msun_yr:
        Mass-loss rate :math:`\\dot{M}` in :math:`M_\\odot\\,\\mathrm{yr}^{-1}` (strictly positive).
    v_inf_kms:
        Wind terminal velocity :math:`v_\\infty` in :math:`\\mathrm{km\\,s}^{-1}` (strictly positive).
    n_h_cm3:
        Ambient hydrogen number density :math:`n_{\\mathrm{H}}` in :math:`\\mathrm{cm}^{-3}`
        (strictly positive).
    v_star_kms:
        Stellar space velocity relative to the ambient medium :math:`v_\\star`
        in :math:`\\mathrm{km\\,s}^{-1}` (strictly positive).
    mu_h:
        Mean mass per hydrogen nucleus in units of :math:`m_p` (default ``1.4``).

    Returns
    -------
    float
        Bow-shock standoff distance :math:`R_0` in :math:`\\mathrm{pc}`.

    Raises
    ------
    ValueError
        If any argument is non-positive, non-finite, or boolean.
    OverflowError
        If the result overflows IEEE-754 float range.
    """
    pdot_dyn = wind_momentum_rate_dyn(mdot_msun_yr, v_inf_kms)
    rho_0 = _ambient_mass_density_g_cm3(n_h_cm3, mu_h)
    v_star = _validate_positive(v_star_kms, "v_star_kms")
    v_star_cm_s = _require_finite_result(v_star * KM_CM, "v_star_cm_s")
    r0_cm = math.sqrt(pdot_dyn / (4.0 * math.pi)) / (math.sqrt(rho_0) * v_star_cm_s)
    return _require_finite_result(r0_cm / PC_CM, "bow_shock_standoff_radius_pc")


def vink01_metallicity_wind_scaling(
    z_solar: float,
    *,
    alpha_mdot: float = VINK01_ALPHA_MDOT,
    alpha_vinf: float = VINK01_ALPHA_VINF,
) -> tuple[float, float, float]:
    """Vink, de Koter & Lamers (2001) metallicity scaling of OB-star wind parameters.

    Computes multiplicative scaling factors relative to solar metallicity
    (:math:`Z / Z_\\odot = 1`) for mass-loss rate, terminal velocity, and
    mechanical wind luminosity:

    .. math::

        \\frac{\\dot{M}(Z)}{\\dot{M}(Z_\\odot)} = \\left(\\frac{Z}{Z_\\odot}\\right)^{\\alpha_{\\dot{M}}}, \\qquad
        \\frac{v_\\infty(Z)}{v_\\infty(Z_\\odot)} = \\left(\\frac{Z}{Z_\\odot}\\right)^{\\alpha_{v_\\infty}}, \\qquad
        \\frac{L_w(Z)}{L_w(Z_\\odot)} = \\left(\\frac{Z}{Z_\\odot}\\right)^{\\alpha_{\\dot{M}} + 2\\alpha_{v_\\infty}}

    Parameters
    ----------
    z_solar:
        Metallicity in solar units :math:`Z / Z_\\odot` (strictly positive).
    alpha_mdot:
        Power-law exponent for :math:`\\dot{M}(Z)` (default ``0.85``, Vink et al. 2001).
    alpha_vinf:
        Power-law exponent for :math:`v_\\infty(Z)` (default ``0.13``).

    Returns
    -------
    tuple[float, float, float]
        ``(mdot_factor, vinf_factor, l_wind_factor)``, guaranteed to equal
        ``(1.0, 1.0, 1.0)`` identically when ``z_solar == 1.0``.

    Raises
    ------
    ValueError
        If ``z_solar`` is non-positive, non-finite, or boolean, or if
        ``alpha_mdot`` or ``alpha_vinf`` is non-finite or boolean.
    OverflowError
        If any scaling factor overflows IEEE-754 float range.
    """
    z = _validate_positive(z_solar, "z_solar")
    a_mdot = _require_finite_float(alpha_mdot, "alpha_mdot")
    a_vinf = _require_finite_float(alpha_vinf, "alpha_vinf")
    if z == 1.0:
        return (1.0, 1.0, 1.0)
    mdot_factor = _require_finite_result(math.pow(z, a_mdot), "mdot_factor")
    vinf_factor = _require_finite_result(math.pow(z, a_vinf), "vinf_factor")
    l_wind_factor = _require_finite_result(
        mdot_factor * vinf_factor * vinf_factor,
        "l_wind_factor",
    )
    return (mdot_factor, vinf_factor, l_wind_factor)
