"""Pure-Python binary Roche-lobe and SMBH tidal disruption event (TDE) physics.

Zero-dependency, offline utilities implementing canonical binary-star orbital
mechanics, Roche-lobe geometry, and supermassive black hole (SMBH) tidal
disruption event (TDE) scaling relations without requiring ``astropy`` or
``scipy``:

- **Eggleton (1983) Roche-lobe radius** (ApJ, 268, 368, Eq. 2):
  :math:`R_L / a = 0.49\\,q^{2/3} / [0.6\\,q^{2/3} + \\ln(1 + q^{1/3})]`.
- **Kepler's third law orbital period**:
  :math:`P = 2\\pi \\sqrt{a^3 / [G(m_1 + m_2)]}` in days.
- **Spectroscopic binary mass function**:
  :math:`f(M) = [P K^3 / (2\\pi G)] (1 - e^2)^{3/2}` in :math:`M_\\odot`.
- **Hills (1975) tidal disruption radius**:
  :math:`R_t = R_* (M_{\\mathrm{BH}} / M_*)^{1/3}` in AU.
- **Rees (1988) / Phinney (1989) most-bound debris fallback timescale**:
  :math:`t_{\\mathrm{fb}} = (\\pi / \\sqrt{2}) \\sqrt{R_*^3 / (G M_*)}
  (M_{\\mathrm{BH}} / M_*)^{1/2} \\approx 41\\,\\mathrm{days}\\,
  (M_{\\mathrm{BH}} / 10^6\\,M_\\odot)^{1/2} (R_* / R_\\odot)^{3/2}
  (M_* / M_\\odot)^{-1}`.
- **Hills (1975) maximum disruption mass**:
  :math:`M_{\\mathrm{Hills}}` satisfying
  :math:`R_t(M_{\\mathrm{Hills}}) = r_{\\mathrm{hor}}\\,r_g(M_{\\mathrm{Hills}})`.

All physical constants follow CODATA 2018 / SI 2019 exact values and IAU
2012/2015 nominal astronomical definitions, consistent with ``cgs_client.units``,
``cgs_client.accretion_disks``, and ``cgs_client.exoplanet_transits``.

References
----------
- Eggleton, P. P. (1983), ApJ, 268, 368 (approximations to the radii of Roche
  lobes; Eq. 2).
- Hills, J. G. (1975), Nature, 254, 295 (possible power source of Seyfert
  galaxies and QSOs; tidal disruption radius and Hills mass).
- Rees, M. J. (1988), Nature, 333, 523 (tidal disruption of stars by black
  holes of :math:`10^6`--:math:`10^8` solar masses in nearby galaxies).
- Phinney, E. S. (1989), in *The Center of the Galaxy* (IAU Symp. 136), ed.
  M. Morris, p. 543 (manifestations of a massive black hole in the Galactic
  center; fallback rate and timescale).
- Prša, A., Harmanec, P., Torres, G., et al. (2016), AJ, 152, 41 (IAU 2015
  Resolution B3 nominal solar conversion constants).
"""

from __future__ import annotations

import math
import numbers
from typing import Any

__all__ = [
    "AU_CM",
    "C_CM_S",
    "DAY_S",
    "DEFAULT_R_HORIZON_RG",
    "EGGLETON83_ASYMPTOTIC_LIMIT",
    "GM_SUN_CGS",
    "KM_CM",
    "R_G_SUN_AU",
    "R_G_SUN_CM",
    "R_SUN_AU",
    "R_SUN_CM",
    "TDE_FALLBACK_REF_DAYS",
    "binary_mass_function_msun",
    "eggleton83_roche_lobe_ratio",
    "hills_mass_msun",
    "kepler_orbital_period_days",
    "tde_fallback_time_days",
    "tde_tidal_radius_au",
]

#: Exact speed of light in vacuum [cm s^-1] (SI 2019 / CODATA 2018).
C_CM_S: float = 2.997_924_58e10

#: Nominal solar mass parameter (GM)_sun^N [cm^3 s^-2] (IAU 2015 Resolution B3).
GM_SUN_CGS: float = 1.327_124_4e26

#: Exact astronomical unit [cm] (IAU 2012 Resolution B2).
AU_CM: float = 1.495_978_707e13

#: Nominal solar radius R_sun^N [cm] (IAU 2015 Resolution B3).
R_SUN_CM: float = 6.957e10

#: Exact Julian day [s].
DAY_S: float = 86_400.0

#: Exact kilometer [cm].
KM_CM: float = 1.0e5

#: Gravitational radius of 1 Msun, r_{g,sun} = (GM)_sun / c^2 [cm].
R_G_SUN_CM: float = GM_SUN_CGS / (C_CM_S * C_CM_S)

#: Nominal solar radius expressed in AU.
R_SUN_AU: float = R_SUN_CM / AU_CM

#: Gravitational radius of 1 Msun expressed in AU.
R_G_SUN_AU: float = R_G_SUN_CM / AU_CM

#: Default Schwarzschild event-horizon radius in gravitational radii (r_s = 2 r_g).
DEFAULT_R_HORIZON_RG: float = 2.0

#: Upper asymptotic limit of Eggleton (1983, Eq. 2) R_L / a as q -> +inf (0.49 / 0.6).
EGGLETON83_ASYMPTOTIC_LIMIT: float = 0.49 / 0.6

#: Keplerian orbital period for a = 1 AU and m1 + m2 = 1 Msun [days] (~365.2569 d).
_KEPLER_1AU_1MSUN_DAYS: float = (2.0 * math.pi / DAY_S) * math.sqrt(
    math.pow(AU_CM, 3.0) / GM_SUN_CGS
)

#: Prefactor P[d] * K[km/s]^3 -> f(M)[Msun] (~1.036149e-7 Msun d^-1 (km/s)^-3).
_MASS_FUNCTION_PREFACTOR: float = (DAY_S * math.pow(KM_CM, 3.0)) / (2.0 * math.pi * GM_SUN_CGS)

#: Rees (1988) / Phinney (1989) fallback time for M_BH = 10^6 Msun, R_* = R_sun,
#: M_* = M_sun [days] (~40.954 days).
TDE_FALLBACK_REF_DAYS: float = (
    (math.pi / math.sqrt(2.0))
    * math.sqrt(math.pow(R_SUN_CM, 3.0) / GM_SUN_CGS)
    * 1.0e3
    / DAY_S
)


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


# ---------------------------------------------------------------------------
# Binary-star Roche lobe & Keplerian orbital mechanics
# ---------------------------------------------------------------------------


def eggleton83_roche_lobe_ratio(mass_ratio_q: float) -> float:
    """Effective Roche-lobe radius :math:`R_L / a` (Eggleton 1983, Eq. 2).

    Implements the volume-equivalent Roche-lobe radius approximation of
    Eggleton (1983, ApJ, 268, 368, Eq. 2), accurate to better than 1% over the
    full mass-ratio range :math:`0 < q < \\infty`:

    .. math::
        \\frac{R_L}{a} = \\frac{0.49\\,q^{2/3}}{0.6\\,q^{2/3} + \\ln(1 + q^{1/3})}

    where :math:`q = M_{\\mathrm{donor}} / M_{\\mathrm{companion}} > 0`. The
    function is strictly increasing in :math:`q`, equals
    :math:`\\approx 0.3789` at :math:`q = 1`, and is bounded in
    :math:`(0, 0.49 / 0.6)`.

    Parameters
    ----------
    mass_ratio_q:
        Binary mass ratio :math:`q = M_1 / M_2 > 0` (dimensionless).

    Returns
    -------
    float
        Effective Roche-lobe radius normalized by the orbital separation,
        :math:`R_L / a \\in (0, 0.49 / 0.6)`.
    """
    q = _validate_positive(mass_ratio_q, "mass_ratio_q")
    q_cbrt = math.pow(q, 1.0 / 3.0)
    q_two_thirds = q_cbrt * q_cbrt
    return (0.49 * q_two_thirds) / (0.6 * q_two_thirds + math.log1p(q_cbrt))


def kepler_orbital_period_days(
    a_au: float,
    m1_msun: float,
    m2_msun: float,
) -> float:
    """Kepler's third law binary orbital period :math:`P` in days.

    .. math::
        P = 2\\pi \\sqrt{\\frac{a^3}{G (m_1 + m_2)}}

    Parameters
    ----------
    a_au:
        Orbital semi-major axis :math:`a > 0` [AU].
    m1_msun:
        Primary component mass :math:`m_1 > 0` [:math:`M_\\odot`].
    m2_msun:
        Secondary component mass :math:`m_2 > 0` [:math:`M_\\odot`].

    Returns
    -------
    float
        Keplerian orbital period :math:`P` [days].
    """
    a = _validate_positive(a_au, "a_au")
    m1 = _validate_positive(m1_msun, "m1_msun")
    m2 = _validate_positive(m2_msun, "m2_msun")
    return _KEPLER_1AU_1MSUN_DAYS * math.pow(a, 1.5) / math.sqrt(m1 + m2)


def binary_mass_function_msun(
    period_days: float,
    k_semi_amp_kms: float,
    *,
    eccentricity: float = 0.0,
) -> float:
    """Spectroscopic binary mass function :math:`f(M)` in :math:`M_\\odot`.

    Computes the observable single-lined spectroscopic binary mass function,
    which sets a strict lower limit on the unseen companion mass :math:`M_2`:

    .. math::
        f(M) = \\frac{M_2^3 \\sin^3 i}{(M_1 + M_2)^2}
             = \\frac{P K^3}{2\\pi G} (1 - e^2)^{3/2}

    Parameters
    ----------
    period_days:
        Orbital period :math:`P > 0` [days].
    k_semi_amp_kms:
        Radial-velocity semi-amplitude :math:`K > 0` [km s^-1].
    eccentricity:
        Orbital eccentricity :math:`e \\in [0, 1)` (default ``0.0``, circular
        orbit).

    Returns
    -------
    float
        Binary mass function :math:`f(M)` [:math:`M_\\odot`].
    """
    period = _validate_positive(period_days, "period_days")
    k_amp = _validate_positive(k_semi_amp_kms, "k_semi_amp_kms")
    ecc = _require_finite_float(eccentricity, "eccentricity")
    if ecc < 0.0 or ecc >= 1.0:
        raise ValueError(f"eccentricity must satisfy 0 <= eccentricity < 1, got {eccentricity!r}")
    ecc_factor = math.pow((1.0 - ecc) * (1.0 + ecc), 1.5)
    return _MASS_FUNCTION_PREFACTOR * period * math.pow(k_amp, 3.0) * ecc_factor


# ---------------------------------------------------------------------------
# SMBH tidal disruption events (Hills 1975; Rees 1988; Phinney 1989)
# ---------------------------------------------------------------------------


def tde_tidal_radius_au(
    m_bh_msun: float,
    r_star_rsun: float = 1.0,
    m_star_msun: float = 1.0,
) -> float:
    """Hills (1975) tidal disruption radius :math:`R_t` in AU.

    .. math::
        R_t = R_* \\left(\\frac{M_{\\mathrm{BH}}}{M_*}\\right)^{1/3}

    Parameters
    ----------
    m_bh_msun:
        Supermassive black hole mass :math:`M_{\\mathrm{BH}} > 0`
        [:math:`M_\\odot`].
    r_star_rsun:
        Disrupted star radius :math:`R_* > 0` [:math:`R_\\odot`]
        (default ``1.0``).
    m_star_msun:
        Disrupted star mass :math:`M_* > 0` [:math:`M_\\odot`]
        (default ``1.0``).

    Returns
    -------
    float
        Tidal disruption radius :math:`R_t` [AU].
    """
    m_bh = _validate_positive(m_bh_msun, "m_bh_msun")
    r_star = _validate_positive(r_star_rsun, "r_star_rsun")
    m_star = _validate_positive(m_star_msun, "m_star_msun")
    return (r_star * R_SUN_AU) * math.pow(m_bh / m_star, 1.0 / 3.0)


def tde_fallback_time_days(
    m_bh_msun: float,
    r_star_rsun: float = 1.0,
    m_star_msun: float = 1.0,
) -> float:
    """Most-bound TDE debris fallback timescale :math:`t_{\\mathrm{fb}}` in days.

    Implements the Rees (1988) / Phinney (1989) Keplerian return time of the
    most-bound tidal debris stream with semi-major axis
    :math:`a_{\\mathrm{min}} = R_t^2 / (2 R_*)`:

    .. math::
        t_{\\mathrm{fb}} = \\frac{\\pi}{\\sqrt{2}}
        \\sqrt{\\frac{R_*^3}{G M_*}}
        \\left(\\frac{M_{\\mathrm{BH}}}{M_*}\\right)^{1/2}
        \\approx 41\\,\\mathrm{days}
        \\left(\\frac{M_{\\mathrm{BH}}}{10^6\\,M_\\odot}\\right)^{1/2}
        \\left(\\frac{R_*}{R_\\odot}\\right)^{3/2}
        \\left(\\frac{M_*}{M_\\odot}\\right)^{-1}

    Parameters
    ----------
    m_bh_msun:
        Supermassive black hole mass :math:`M_{\\mathrm{BH}} > 0`
        [:math:`M_\\odot`].
    r_star_rsun:
        Disrupted star radius :math:`R_* > 0` [:math:`R_\\odot`]
        (default ``1.0``).
    m_star_msun:
        Disrupted star mass :math:`M_* > 0` [:math:`M_\\odot`]
        (default ``1.0``).

    Returns
    -------
    float
        Most-bound debris fallback timescale :math:`t_{\\mathrm{fb}}` [days].
    """
    m_bh = _validate_positive(m_bh_msun, "m_bh_msun")
    r_star = _validate_positive(r_star_rsun, "r_star_rsun")
    m_star = _validate_positive(m_star_msun, "m_star_msun")
    return TDE_FALLBACK_REF_DAYS * math.sqrt(m_bh / 1.0e6) * math.pow(r_star, 1.5) / m_star


def hills_mass_msun(
    r_star_rsun: float = 1.0,
    m_star_msun: float = 1.0,
    *,
    r_horizon_rg: float = DEFAULT_R_HORIZON_RG,
) -> float:
    """Hills (1975) maximum black hole mass :math:`M_{\\mathrm{Hills}}` in :math:`M_\\odot`.

    Computes the limiting SMBH mass at which the tidal disruption radius equals
    the event-horizon radius,
    :math:`R_t(M_{\\mathrm{Hills}}) = r_{\\mathrm{hor}}\\,r_g(M_{\\mathrm{Hills}})`,
    where :math:`r_g = G M_{\\mathrm{BH}} / c^2`:

    .. math::
        M_{\\mathrm{Hills}} =
        \\left(\\frac{R_*}{r_{\\mathrm{hor}}\\,r_{g,\\odot}}\\right)^{3/2}
        \\left(\\frac{M_*}{M_\\odot}\\right)^{-1/2} M_\\odot

    For a solar-type star and a non-spinning Schwarzschild black hole
    (``r_horizon_rg = 2.0``), :math:`M_{\\mathrm{Hills}} \\approx 1.14 \\times 10^8\\,M_\\odot`.
    More massive black holes swallow the star whole without an observable flare.

    Parameters
    ----------
    r_star_rsun:
        Disrupted star radius :math:`R_* > 0` [:math:`R_\\odot`]
        (default ``1.0``).
    m_star_msun:
        Disrupted star mass :math:`M_* > 0` [:math:`M_\\odot`]
        (default ``1.0``).
    r_horizon_rg:
        Event-horizon (or direct-capture) radius in gravitational radii
        :math:`r_{\\mathrm{hor}} / r_g > 0` (default ``2.0`` for Schwarzschild;
        ``1.0`` for maximally spinning Kerr).

    Returns
    -------
    float
        Hills limiting black hole mass :math:`M_{\\mathrm{Hills}}`
        [:math:`M_\\odot`].
    """
    r_star = _validate_positive(r_star_rsun, "r_star_rsun")
    m_star = _validate_positive(m_star_msun, "m_star_msun")
    r_hor = _validate_positive(r_horizon_rg, "r_horizon_rg")
    return math.pow((r_star * R_SUN_CM) / (r_hor * R_G_SUN_CM), 1.5) / math.sqrt(m_star)
