"""Pure-Python tidal disruption event (TDE) physics: Hills mass limit & fallback decay.

Zero-dependency, offline utilities implementing the canonical Newtonian and
relativistic tidal disruption event (TDE) scaling relations for stars
encountering supermassive black holes (SMBHs):

- Classical tidal disruption radius :math:`R_t = R_\\star (M_{\\rm BH} / M_\\star)^{1/3}`
  in centimeters and in units of the black hole gravitational radius
  :math:`r_g = G M_{\\rm BH} / c^2` (Hills 1975; Rees 1988).
- Hills (1975) maximum black hole mass :math:`M_{\\rm Hills}` capable of
  disrupting a star outside the event horizon (:math:`R_t = r_{\\rm hor}`),
  supporting both Schwarzschild (:math:`r_{\\rm hor} / r_g = 2`) and Kerr
  (:math:`1 \\le r_{\\rm hor} / r_g \\le 2`) horizons.
- Orbital impact penetration factor :math:`\\beta = R_t / R_p` (Guillochon &
  Ramirez-Ruiz 2013).
- Rees (1988) and Stone, Sari & Loeb (2013) fallback timescale
  :math:`t_{\\rm fb}` for the most tightly bound stellar debris.
- Rees (1988) and Phinney (1989) peak fallback accretion rate
  :math:`\\dot{M}_{\\rm peak} = M_\\star / (3 t_{\\rm fb})` and asymptotic
  :math:`t^{-5/3}` power-law fallback decay (with configurable slope for
  partial disruptions).

References
----------
- Hills, J. G. (1975), Nature, 254, 295 (tidal disruption radius and Hills
  mass limit for direct capture vs. observable disruption).
- Rees, M. J. (1988), Nature, 333, 523 (tidal disruption fallback timescale,
  peak fallback rate, and :math:`t^{-5/3}` luminosity decay).
- Phinney, E. S. (1989), in IAU Symp. 136, *The Center of the Galaxy*, ed.
  M. Morris (Dordrecht: Kluwer), 543 (flat energy distribution
  :math:`dM/dE = \\mathrm{const}` and :math:`t^{-5/3}` fallback scaling).
- Stone, N., Sari, R., & Loeb, A. (2013), MNRAS, 435, 1809 (frozen-in
  specific energy spread and exact fallback timescale calibration).
- Guillochon, J., & Ramirez-Ruiz, E. (2013), ApJ, 767, 25 (hydrodynamic TDE
  simulations as a function of impact penetration factor :math:`\\beta`).
- Gezari, S. (2021), ARA&A, 59, 21 (observational and theoretical review of
  tidal disruption events across the electromagnetic spectrum).
"""

from __future__ import annotations

from dataclasses import dataclass
import math
from typing import Any

__all__ = [
    "CANONICAL_FALLBACK_POWER_INDEX",
    "C_CM_S",
    "DAYS_PER_JULIAN_YEAR",
    "DAY_S",
    "EXTREMAL_KERR_HORIZON_RG",
    "GM_SUN_CGS",
    "G_CGS",
    "JULIAN_YEAR_S",
    "R_G_SUN_CM",
    "R_SUN_CM",
    "SCHWARZSCHILD_HORIZON_RG",
    "T_DYN_SUN_S",
    "TDEFallbackSample",
    "TidalDisruptionParameters",
    "hills_mass_limit_msun",
    "tde_fallback_rate_at_time_msun_yr",
    "tde_fallback_sample",
    "tde_fallback_time_days",
    "tde_parameters",
    "tde_peak_fallback_rate_msun_yr",
    "tde_penetration_factor_beta",
    "tidal_disruption_radius_cm",
    "tidal_radius_in_rg",
]

#: Exact speed of light in vacuum [cm s^-1] (SI 2019 / CODATA 2018).
C_CM_S: float = 2.997_924_58e10

#: Newtonian constant of gravitation [cm^3 g^-1 s^-2] (CODATA 2018).
G_CGS: float = 6.674_30e-8

#: Nominal solar mass parameter :math:`(GM)_\\odot^{\\rm N}` [cm^3 s^-2]
#: (IAU 2015 Resolution B3).
GM_SUN_CGS: float = 1.327_124_4e26

#: Nominal solar radius :math:`R_\\odot^{\\rm N}` [cm]
#: (IAU 2015 Resolution B3).
R_SUN_CM: float = 6.957e10

#: Gravitational radius of a :math:`1\\,M_\\odot` black hole,
#: :math:`r_{g,\\odot} = (GM)_\\odot / c^2` [cm].
R_G_SUN_CM: float = GM_SUN_CGS / (C_CM_S * C_CM_S)

#: Solar dynamical timescale :math:`(R_\\odot^3 / (GM)_\\odot)^{1/2}` [s].
T_DYN_SUN_S: float = math.sqrt((R_SUN_CM**3) / GM_SUN_CGS)

#: Exact Julian day [s].
DAY_S: float = 86_400.0

#: Days per Julian year [d yr^-1].
DAYS_PER_JULIAN_YEAR: float = 365.25

#: Exact Julian year [s].
JULIAN_YEAR_S: float = DAYS_PER_JULIAN_YEAR * DAY_S

#: Schwarzschild (non-spinning) event-horizon radius in gravitational radii
#: (:math:`r_s / r_g = 2`).
SCHWARZSCHILD_HORIZON_RG: float = 2.0

#: Extremal Kerr (:math:`a_* = 1`) event-horizon radius in gravitational radii
#: (:math:`r_+ / r_g = 1`).
EXTREMAL_KERR_HORIZON_RG: float = 1.0

#: Canonical Rees (1988) / Phinney (1989) asymptotic fallback decay slope
#: :math:`p = -5/3`.
CANONICAL_FALLBACK_POWER_INDEX: float = -5.0 / 3.0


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


def _validate_horizon_rg(value: Any, name: str = "r_horizon_over_rg") -> float:
    out = _require_finite_float(value, name)
    if out < EXTREMAL_KERR_HORIZON_RG or out > SCHWARZSCHILD_HORIZON_RG:
        raise ValueError(
            f"{name} must lie in [{EXTREMAL_KERR_HORIZON_RG}, "
            f"{SCHWARZSCHILD_HORIZON_RG}], got {value!r}"
        )
    return out


def _validate_negative(value: Any, name: str) -> float:
    out = _require_finite_float(value, name)
    if out >= 0.0:
        raise ValueError(f"{name} must be strictly negative, got {value!r}")
    return out


def _pow_checked(base: float, exponent: float, quantity: str) -> float:
    try:
        out = math.pow(base, exponent)
    except (OverflowError, ValueError) as exc:
        raise ValueError(f"{quantity} failed for base={base!r}, exponent={exponent!r}") from exc
    if not math.isfinite(out) or out <= 0.0:
        raise ValueError(f"{quantity} produced non-positive or non-finite value: {out!r}")
    return out


def _check_positive_finite(value: float, quantity: str) -> float:
    if not math.isfinite(value) or value <= 0.0:
        raise ValueError(f"{quantity} overflowed or underflowed to {value!r}")
    return value


@dataclass(frozen=True)
class TidalDisruptionParameters:
    """Characteristic tidal disruption event (TDE) parameters for a BH–star pair.

    Attributes
    ----------
    m_bh_msun : float
        Supermassive black hole mass in :math:`M_\\odot`.
    m_star_msun : float
        Disrupted star mass in :math:`M_\\odot`.
    r_star_rsun : float
        Disrupted star radius in :math:`R_\\odot`.
    r_horizon_over_rg : float
        Event-horizon radius in gravitational radii :math:`r_{\\rm hor} / r_g`,
        constrained to :math:`[1.0, 2.0]` (Kerr to Schwarzschild).
    r_tidal_cm : float
        Classical tidal disruption radius :math:`R_t` in :math:`\\mathrm{cm}`.
    r_tidal_rg : float
        Tidal disruption radius in gravitational radii :math:`R_t / r_g`.
    hills_mass_msun : float
        Hills (1975) maximum BH mass :math:`M_{\\rm Hills}` in :math:`M_\\odot`
        for disruption outside :math:`r_{\\rm hor}`.
    is_disrupted_outside_horizon : bool
        ``True`` if :math:`R_t > r_{\\rm hor}` (observable disruption outside
        the event horizon), ``False`` if the star is swallowed whole.
    t_fb_days : float
        Fallback timescale :math:`t_{\\rm fb}` of the most tightly bound
        stellar debris in days.
    mdot_peak_msun_yr : float
        Peak mass fallback rate :math:`\\dot{M}_{\\rm peak}` in
        :math:`M_\\odot\\,\\mathrm{yr}^{-1}`.
    """

    m_bh_msun: float
    m_star_msun: float
    r_star_rsun: float
    r_horizon_over_rg: float
    r_tidal_cm: float
    r_tidal_rg: float
    hills_mass_msun: float
    is_disrupted_outside_horizon: bool
    t_fb_days: float
    mdot_peak_msun_yr: float

    def __post_init__(self) -> None:
        _validate_positive(self.m_bh_msun, "m_bh_msun")
        _validate_positive(self.m_star_msun, "m_star_msun")
        _validate_positive(self.r_star_rsun, "r_star_rsun")
        _validate_horizon_rg(self.r_horizon_over_rg, "r_horizon_over_rg")
        _validate_positive(self.r_tidal_cm, "r_tidal_cm")
        _validate_positive(self.r_tidal_rg, "r_tidal_rg")
        _validate_positive(self.hills_mass_msun, "hills_mass_msun")
        if not isinstance(self.is_disrupted_outside_horizon, bool):
            raise ValueError(
                "is_disrupted_outside_horizon must be a bool, "
                f"got {type(self.is_disrupted_outside_horizon).__name__}"
            )
        _validate_positive(self.t_fb_days, "t_fb_days")
        _validate_positive(self.mdot_peak_msun_yr, "mdot_peak_msun_yr")


@dataclass(frozen=True)
class TDEFallbackSample:
    """Single epoch evaluation of the power-law TDE mass fallback rate.

    Attributes
    ----------
    time_days : float
        Time since disruption in days (:math:`t \\ge t_{\\rm fb}`).
    t_fb_days : float
        Characteristic fallback timescale :math:`t_{\\rm fb}` in days.
    mdot_msun_yr : float
        Mass fallback rate :math:`\\dot{M}(t)` at ``time_days`` in
        :math:`M_\\odot\\,\\mathrm{yr}^{-1}`.
    mdot_peak_msun_yr : float
        Peak mass fallback rate :math:`\\dot{M}_{\\rm peak}` at
        :math:`t = t_{\\rm fb}` in :math:`M_\\odot\\,\\mathrm{yr}^{-1}`.
    power_index : float
        Power-law decay slope :math:`p < 0` (default ``-5/3``).
    """

    time_days: float
    t_fb_days: float
    mdot_msun_yr: float
    mdot_peak_msun_yr: float
    power_index: float

    def __post_init__(self) -> None:
        t_val = _validate_positive(self.time_days, "time_days")
        t_fb = _validate_positive(self.t_fb_days, "t_fb_days")
        if t_val < t_fb:
            raise ValueError(f"time_days ({t_val!r}) must be >= t_fb_days ({t_fb!r})")
        _validate_positive(self.mdot_msun_yr, "mdot_msun_yr")
        _validate_positive(self.mdot_peak_msun_yr, "mdot_peak_msun_yr")
        _validate_negative(self.power_index, "power_index")


def tidal_disruption_radius_cm(
    m_bh_msun: float,
    m_star_msun: float = 1.0,
    r_star_rsun: float = 1.0,
) -> float:
    """Compute the classical Hills (1975) / Rees (1988) tidal disruption radius.

    Evaluates:

    .. math::

        R_t = R_\\star \\left(\\frac{M_{\\rm BH}}{M_\\star}\\right)^{1/3}

    where :math:`R_\\star = r_\\star R_\\odot` with the IAU 2015 nominal solar
    radius :math:`R_\\odot = 6.957 \\times 10^{10}\\,\\mathrm{cm}`.

    Parameters
    ----------
    m_bh_msun : float
        Black hole mass in :math:`M_\\odot` (strictly positive).
    m_star_msun : float, optional
        Stellar mass in :math:`M_\\odot` (strictly positive; default ``1.0``).
    r_star_rsun : float, optional
        Stellar radius in :math:`R_\\odot` (strictly positive; default ``1.0``).

    Returns
    -------
    float
        Tidal disruption radius :math:`R_t` in :math:`\\mathrm{cm}`.

    Raises
    ------
    ValueError
        If any input is non-finite, non-positive, boolean, or causes numerical
        overflow/underflow.
    """
    m_bh = _validate_positive(m_bh_msun, "m_bh_msun")
    m_star = _validate_positive(m_star_msun, "m_star_msun")
    r_star = _validate_positive(r_star_rsun, "r_star_rsun")

    mass_ratio = _check_positive_finite(m_bh / m_star, "tidal_disruption_radius_cm mass ratio")
    r_t_cm = r_star * R_SUN_CM * _pow_checked(mass_ratio, 1.0 / 3.0, "tidal_disruption_radius_cm")
    return _check_positive_finite(r_t_cm, "tidal_disruption_radius_cm")


def tidal_radius_in_rg(
    m_bh_msun: float,
    m_star_msun: float = 1.0,
    r_star_rsun: float = 1.0,
) -> float:
    """Express the tidal disruption radius in black hole gravitational radii.

    Evaluates:

    .. math::

        \\frac{R_t}{r_g} = \\frac{R_t c^2}{G M_{\\rm BH}}
        = \\frac{R_\\star}{r_{g,\\odot} M_{\\rm BH}^{2/3} M_\\star^{1/3}}

    where :math:`r_g = G M_{\\rm BH} / c^2`. Disruption occurs outside the
    event horizon when :math:`R_t / r_g > r_{\\rm hor} / r_g` (2 for a
    Schwarzschild BH, down to 1 for an extremal Kerr BH).

    Parameters
    ----------
    m_bh_msun : float
        Black hole mass in :math:`M_\\odot` (strictly positive).
    m_star_msun : float, optional
        Stellar mass in :math:`M_\\odot` (strictly positive; default ``1.0``).
    r_star_rsun : float, optional
        Stellar radius in :math:`R_\\odot` (strictly positive; default ``1.0``).

    Returns
    -------
    float
        Dimensionless tidal radius :math:`R_t / r_g`.

    Raises
    ------
    ValueError
        If any input is non-finite, non-positive, boolean, or causes numerical
        overflow/underflow.
    """
    m_bh = _validate_positive(m_bh_msun, "m_bh_msun")
    r_t_cm = tidal_disruption_radius_cm(m_bh, m_star_msun, r_star_rsun)
    r_g_cm = _check_positive_finite(m_bh * R_G_SUN_CM, "tidal_radius_in_rg r_g")
    return _check_positive_finite(r_t_cm / r_g_cm, "tidal_radius_in_rg")


def hills_mass_limit_msun(
    m_star_msun: float = 1.0,
    r_star_rsun: float = 1.0,
    *,
    r_horizon_over_rg: float = SCHWARZSCHILD_HORIZON_RG,
) -> float:
    """Compute the Hills (1975) maximum black hole mass for tidal disruption.

    Solves :math:`R_t = r_{\\rm hor} = (r_{\\rm hor}/r_g) G M_{\\rm BH} / c^2`
    for :math:`M_{\\rm BH}`:

    .. math::

        M_{\\rm Hills}
        = \\left(\\frac{R_\\star c^2}{(r_{\\rm hor} / r_g) G}\\right)^{3/2}
          M_\\star^{-1/2}
        = \\left(\\frac{R_\\star}{(r_{\\rm hor} / r_g) r_{g,\\odot}}\\right)^{3/2}
          \\left(\\frac{M_\\star}{M_\\odot}\\right)^{-1/2} M_\\odot

    For a solar-type star (:math:`M_\\star = 1\\,M_\\odot`,
    :math:`R_\\star = 1\\,R_\\odot`) around a non-spinning Schwarzschild black
    hole (:math:`r_{\\rm hor} / r_g = 2`), :math:`M_{\\rm Hills} \\approx
    1.143 \\times 10^8\\,M_\\odot` (Hills 1975; Gezari 2021). For an extremal
    prograde Kerr black hole (:math:`r_{\\rm hor} / r_g = 1`), the limit
    increases by :math:`2^{3/2} \\approx 2.828` to
    :math:`\\approx 3.23 \\times 10^8\\,M_\\odot`.

    Parameters
    ----------
    m_star_msun : float, optional
        Stellar mass in :math:`M_\\odot` (strictly positive; default ``1.0``).
    r_star_rsun : float, optional
        Stellar radius in :math:`R_\\odot` (strictly positive; default ``1.0``).
    r_horizon_over_rg : float, optional
        Event-horizon radius in gravitational radii :math:`r_{\\rm hor} / r_g`
        in :math:`[1.0, 2.0]` (default ``2.0`` for Schwarzschild).

    Returns
    -------
    float
        Hills mass limit :math:`M_{\\rm Hills}` in :math:`M_\\odot`.

    Raises
    ------
    ValueError
        If stellar parameters are non-positive/non-finite/boolean, if
        ``r_horizon_over_rg`` lies outside ``[1.0, 2.0]``, or on numerical
        overflow/underflow.
    """
    m_star = _validate_positive(m_star_msun, "m_star_msun")
    r_star = _validate_positive(r_star_rsun, "r_star_rsun")
    r_hor = _validate_horizon_rg(r_horizon_over_rg, "r_horizon_over_rg")

    ratio = _check_positive_finite(
        (r_star * R_SUN_CM) / (r_hor * R_G_SUN_CM),
        "hills_mass_limit_msun radius ratio",
    )
    m_hills = _pow_checked(ratio, 1.5, "hills_mass_limit_msun") / math.sqrt(m_star)
    return _check_positive_finite(m_hills, "hills_mass_limit_msun")


def tde_penetration_factor_beta(
    r_tidal_cm: float,
    r_pericenter_cm: float,
) -> float:
    """Compute the TDE orbital impact penetration factor :math:`\\beta = R_t / R_p`.

    Following Guillochon & Ramirez-Ruiz (2013), encounters with
    :math:`\\beta \\ge 1` penetrate inside the tidal radius (deep/full
    disruption), while :math:`\\beta < 1` corresponds to grazing or partial
    tidal stripping.

    Parameters
    ----------
    r_tidal_cm : float
        Tidal disruption radius :math:`R_t` in :math:`\\mathrm{cm}`
        (strictly positive).
    r_pericenter_cm : float
        Orbital pericenter distance :math:`R_p` in :math:`\\mathrm{cm}`
        (strictly positive).

    Returns
    -------
    float
        Dimensionless penetration factor :math:`\\beta = R_t / R_p`.

    Raises
    ------
    ValueError
        If either input is non-finite, non-positive, boolean, or causes
        numerical overflow/underflow.
    """
    r_t = _validate_positive(r_tidal_cm, "r_tidal_cm")
    r_p = _validate_positive(r_pericenter_cm, "r_pericenter_cm")
    return _check_positive_finite(r_t / r_p, "tde_penetration_factor_beta")


def tde_fallback_time_days(
    m_bh_msun: float,
    m_star_msun: float = 1.0,
    r_star_rsun: float = 1.0,
) -> float:
    """Compute the Rees (1988) / Stone, Sari & Loeb (2013) fallback timescale.

    Returns the orbital period of the most tightly bound stellar debris under
    the frozen-in approximation:

    .. math::

        t_{\\rm fb}
        = \\frac{\\pi}{\\sqrt{2}}
          \\left(\\frac{R_t^3}{G M_{\\rm BH}}\\right)^{1/2}
          \\left(\\frac{M_{\\rm BH}}{M_\\star}\\right)^{1/2}
        = \\frac{\\pi}{\\sqrt{2}}
          \\left(\\frac{R_\\star^3}{G M_\\star}\\right)^{1/2}
          \\left(\\frac{M_{\\rm BH}}{M_\\star}\\right)^{1/2}

    converted to Julian days (:math:`86{,}400\\,\\mathrm{s}`). For a
    :math:`10^6\\,M_\\odot` SMBH disrupting a solar-type star,
    :math:`t_{\\rm fb} \\approx 40.95\\,\\mathrm{days}` (Rees 1988; Stone,
    Sari & Loeb 2013; Gezari 2021).

    Parameters
    ----------
    m_bh_msun : float
        Black hole mass in :math:`M_\\odot` (strictly positive).
    m_star_msun : float, optional
        Stellar mass in :math:`M_\\odot` (strictly positive; default ``1.0``).
    r_star_rsun : float, optional
        Stellar radius in :math:`R_\\odot` (strictly positive; default ``1.0``).

    Returns
    -------
    float
        Characteristic fallback timescale :math:`t_{\\rm fb}` in days.

    Raises
    ------
    ValueError
        If any input is non-finite, non-positive, boolean, or causes numerical
        overflow/underflow.
    """
    m_bh = _validate_positive(m_bh_msun, "m_bh_msun")
    m_star = _validate_positive(m_star_msun, "m_star_msun")
    r_star = _validate_positive(r_star_rsun, "r_star_rsun")

    r_star_3_2 = _pow_checked(r_star, 1.5, "tde_fallback_time_days r_star^(3/2)")
    prefactor_days = (math.pi / math.sqrt(2.0)) * (T_DYN_SUN_S / DAY_S)
    t_fb_days = prefactor_days * r_star_3_2 * (math.sqrt(m_bh) / m_star)
    return _check_positive_finite(t_fb_days, "tde_fallback_time_days")


def tde_peak_fallback_rate_msun_yr(
    m_bh_msun: float,
    m_star_msun: float = 1.0,
    r_star_rsun: float = 1.0,
) -> float:
    """Compute the Rees (1988) / Phinney (1989) peak mass fallback rate.

    Assuming a uniform specific binding-energy distribution
    :math:`dM/dE = \\mathrm{const}` across the bound half of the disrupted
    star, the fallback rate peaks at :math:`t = t_{\\rm fb}` at:

    .. math::

        \\dot{M}_{\\rm peak} = \\frac{1}{3} \\frac{M_\\star}{t_{\\rm fb}}

    so that the exact integral of the :math:`t^{-5/3}` decay equals half the
    stellar mass:

    .. math::

        \\int_{t_{\\rm fb}}^{\\infty}
            \\dot{M}_{\\rm peak} \\left(\\frac{t}{t_{\\rm fb}}\\right)^{-5/3} dt
        = \\frac{3}{2} \\dot{M}_{\\rm peak} t_{\\rm fb}
        = \\frac{1}{2} M_\\star

    Parameters
    ----------
    m_bh_msun : float
        Black hole mass in :math:`M_\\odot` (strictly positive).
    m_star_msun : float, optional
        Stellar mass in :math:`M_\\odot` (strictly positive; default ``1.0``).
    r_star_rsun : float, optional
        Stellar radius in :math:`R_\\odot` (strictly positive; default ``1.0``).

    Returns
    -------
    float
        Peak mass fallback rate :math:`\\dot{M}_{\\rm peak}` in
        :math:`M_\\odot\\,\\mathrm{yr}^{-1}`.

    Raises
    ------
    ValueError
        If any input is non-finite, non-positive, boolean, or causes numerical
        overflow/underflow.
    """
    m_bh = _validate_positive(m_bh_msun, "m_bh_msun")
    m_star = _validate_positive(m_star_msun, "m_star_msun")
    r_star = _validate_positive(r_star_rsun, "r_star_rsun")

    t_fb_days = tde_fallback_time_days(m_bh, m_star, r_star)
    t_fb_yr = t_fb_days / DAYS_PER_JULIAN_YEAR
    mdot_peak = (m_star / 3.0) / t_fb_yr
    return _check_positive_finite(mdot_peak, "tde_peak_fallback_rate_msun_yr")


def tde_fallback_rate_at_time_msun_yr(
    time_days: float,
    t_fb_days: float,
    mdot_peak_msun_yr: float,
    *,
    power_index: float = CANONICAL_FALLBACK_POWER_INDEX,
) -> float:
    """Evaluate the power-law TDE mass fallback decay rate :math:`\\dot{M}(t)`.

    For :math:`t \\ge t_{\\rm fb}`, evaluates:

    .. math::

        \\dot{M}(t) = \\dot{M}_{\\rm peak}
        \\left(\\frac{t}{t_{\\rm fb}}\\right)^{p}

    with canonical slope :math:`p = -5/3` (Rees 1988; Phinney 1989). Returns
    ``mdot_peak_msun_yr`` identically when ``time_days == t_fb_days``.

    Parameters
    ----------
    time_days : float
        Time since disruption in days (must satisfy ``time_days >= t_fb_days``).
    t_fb_days : float
        Fallback timescale :math:`t_{\\rm fb}` in days (strictly positive).
    mdot_peak_msun_yr : float
        Peak mass fallback rate :math:`\\dot{M}_{\\rm peak}` in
        :math:`M_\\odot\\,\\mathrm{yr}^{-1}` (strictly positive).
    power_index : float, optional
        Power-law decay exponent :math:`p < 0` (default ``-5.0 / 3.0``).

    Returns
    -------
    float
        Mass fallback rate :math:`\\dot{M}(t)` in
        :math:`M_\\odot\\,\\mathrm{yr}^{-1}`.

    Raises
    ------
    ValueError
        If inputs are non-finite, boolean, non-positive (for time/rate inputs),
        if ``time_days < t_fb_days``, if ``power_index >= 0``, or on numerical
        overflow/underflow.
    """
    t_val = _validate_positive(time_days, "time_days")
    t_fb = _validate_positive(t_fb_days, "t_fb_days")
    mdot_peak = _validate_positive(mdot_peak_msun_yr, "mdot_peak_msun_yr")
    slope = _validate_negative(power_index, "power_index")

    if t_val < t_fb:
        raise ValueError(f"time_days ({t_val!r}) must be >= t_fb_days ({t_fb!r})")
    if t_val == t_fb:
        return mdot_peak

    ratio = _check_positive_finite(t_val / t_fb, "tde_fallback_rate_at_time_msun_yr time ratio")
    scale = _pow_checked(ratio, slope, "tde_fallback_rate_at_time_msun_yr")
    return _check_positive_finite(mdot_peak * scale, "tde_fallback_rate_at_time_msun_yr")


def tde_parameters(
    m_bh_msun: float,
    m_star_msun: float = 1.0,
    r_star_rsun: float = 1.0,
    *,
    r_horizon_over_rg: float = SCHWARZSCHILD_HORIZON_RG,
) -> TidalDisruptionParameters:
    """Compute a complete frozen summary of TDE scales for a BH–star encounter.

    Parameters
    ----------
    m_bh_msun : float
        Black hole mass in :math:`M_\\odot` (strictly positive).
    m_star_msun : float, optional
        Stellar mass in :math:`M_\\odot` (strictly positive; default ``1.0``).
    r_star_rsun : float, optional
        Stellar radius in :math:`R_\\odot` (strictly positive; default ``1.0``).
    r_horizon_over_rg : float, optional
        Event-horizon radius in gravitational radii :math:`r_{\\rm hor} / r_g`
        in :math:`[1.0, 2.0]` (default ``2.0`` for Schwarzschild).

    Returns
    -------
    TidalDisruptionParameters
        Frozen dataclass bundling tidal radius, Hills mass limit, horizon
        disruption flag, fallback timescale, and peak fallback rate.
    """
    m_bh = _validate_positive(m_bh_msun, "m_bh_msun")
    m_star = _validate_positive(m_star_msun, "m_star_msun")
    r_star = _validate_positive(r_star_rsun, "r_star_rsun")
    r_hor = _validate_horizon_rg(r_horizon_over_rg, "r_horizon_over_rg")

    r_t_cm = tidal_disruption_radius_cm(m_bh, m_star, r_star)
    r_t_rg = tidal_radius_in_rg(m_bh, m_star, r_star)
    m_hills = hills_mass_limit_msun(m_star, r_star, r_horizon_over_rg=r_hor)
    t_fb = tde_fallback_time_days(m_bh, m_star, r_star)
    mdot_peak = tde_peak_fallback_rate_msun_yr(m_bh, m_star, r_star)

    return TidalDisruptionParameters(
        m_bh_msun=m_bh,
        m_star_msun=m_star,
        r_star_rsun=r_star,
        r_horizon_over_rg=r_hor,
        r_tidal_cm=r_t_cm,
        r_tidal_rg=r_t_rg,
        hills_mass_msun=m_hills,
        is_disrupted_outside_horizon=r_t_rg > r_hor,
        t_fb_days=t_fb,
        mdot_peak_msun_yr=mdot_peak,
    )


def tde_fallback_sample(
    time_days: float,
    t_fb_days: float,
    mdot_peak_msun_yr: float,
    *,
    power_index: float = CANONICAL_FALLBACK_POWER_INDEX,
) -> TDEFallbackSample:
    """Evaluate and package a single epoch of the TDE mass fallback curve.

    Parameters
    ----------
    time_days : float
        Time since disruption in days (``time_days >= t_fb_days``).
    t_fb_days : float
        Fallback timescale :math:`t_{\\rm fb}` in days (strictly positive).
    mdot_peak_msun_yr : float
        Peak mass fallback rate in :math:`M_\\odot\\,\\mathrm{yr}^{-1}`
        (strictly positive).
    power_index : float, optional
        Power-law decay exponent :math:`p < 0` (default ``-5.0 / 3.0``).

    Returns
    -------
    TDEFallbackSample
        Frozen dataclass containing the epoch, fallback rate, and model
        parameters.
    """
    t_val = _validate_positive(time_days, "time_days")
    t_fb = _validate_positive(t_fb_days, "t_fb_days")
    mdot_peak = _validate_positive(mdot_peak_msun_yr, "mdot_peak_msun_yr")
    slope = _validate_negative(power_index, "power_index")
    mdot = tde_fallback_rate_at_time_msun_yr(
        t_val,
        t_fb,
        mdot_peak,
        power_index=slope,
    )
    return TDEFallbackSample(
        time_days=t_val,
        t_fb_days=t_fb,
        mdot_msun_yr=mdot,
        mdot_peak_msun_yr=mdot_peak,
        power_index=slope,
    )
