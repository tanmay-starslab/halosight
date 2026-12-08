"""Pure-Python Shakura-Sunyaev thin accretion disk & Kerr ISCO physics.

Zero-dependency, offline utilities for computing black-hole gravitational
radii, Bardeen-Press-Teukolsky (1972) exact Kerr innermost stable circular
orbit (ISCO) radii and radiative efficiencies, Shakura-Sunyaev (1973) thin
accretion disk effective temperature profiles, and Barvainis (1987) AGN dust
torus sublimation radii without requiring ``astropy`` or ``scipy``.

All physical constants follow CODATA 2018 / SI 2019 exact CGS values and
IAU 2012/2015 astronomical definitions, consistent with ``cgs_client.units``,
``cgs_client.agn_feedback``, and ``cgs_client.blackbody_sed``.

References
----------
- Bardeen, J. M., Press, W. H., & Teukolsky, S. A. (1972), ApJ, 178, 347
  (rotating black holes: locally nonrotating frames, energy extraction, and
  scalar synchrotron radiation; Eq. 2.21 for :math:`r_{\\mathrm{ISCO}}(a_*)`).
- Shakura, N. I., & Sunyaev, R. A. (1973), A&A, 24, 337 (black holes in
  binary systems: observational appearance of optically thick, geometrically
  thin accretion disks).
- Novikov, I. D., & Thorne, K. S. (1973), in *Black Holes (Les Astres
  Occlus)*, ed. C. DeWitt & B. S. DeWitt, Gordon & Breach, p. 343
  (relativistic thin-disk radiative efficiency :math:`\\eta(a_*)`).
- Barvainis, R. (1987), ApJ, 320, 537 (hot dust and the near-infrared bump
  in the continuum spectra of quasars and active galactic nuclei; Eq. 5
  sublimation radius).
"""

from __future__ import annotations

import math
import numbers
from typing import Any

__all__ = [
    "BARVAINIS87_L_UV_PIVOT_ERG_S",
    "BARVAINIS87_R_SUB_NORM_PC",
    "BARVAINIS87_T_SUB_EXP",
    "BARVAINIS87_T_SUB_PIVOT_K",
    "C_CM_S",
    "DEFAULT_DISK_R_IN_RG",
    "G_CGS",
    "GM_SUN_CGS",
    "H_PLANCK_ERG_S",
    "JULIAN_YEAR_S",
    "KB_ERG_K",
    "MSUN_G",
    "SIGMA_SB_CGS",
    "barvainis87_dust_sublimation_pc",
    "gravitational_radius_cm",
    "kerr_isco_radius_rg",
    "kerr_radiative_efficiency",
    "shakura_sunyaev_temp_k",
]

#: Exact speed of light in vacuum [cm s^-1] (SI 2019 / CODATA 2018).
C_CM_S: float = 2.997_924_58e10

#: Newtonian gravitational constant [cm^3 g^-1 s^-2] (CODATA 2018).
G_CGS: float = 6.674_30e-8

#: Nominal solar mass parameter (GM)_sun^N [cm^3 s^-2] (IAU 2015 Resolution B3).
GM_SUN_CGS: float = 1.327_124_4e26

#: Nominal solar mass [g] derived from (GM)_sun^N / G.
MSUN_G: float = GM_SUN_CGS / G_CGS

#: Exact Planck constant [erg s] (SI 2019 / CODATA 2018).
H_PLANCK_ERG_S: float = 6.626_070_15e-27

#: Exact Boltzmann constant [erg K^-1] (SI 2019 / CODATA 2018).
KB_ERG_K: float = 1.380_649e-16

#: Stefan-Boltzmann constant [erg s^-1 cm^-2 K^-4] derived from exact SI 2019 constants.
SIGMA_SB_CGS: float = (
    2.0
    * math.pow(math.pi, 5.0)
    * math.pow(KB_ERG_K, 4.0)
    / (15.0 * math.pow(H_PLANCK_ERG_S, 3.0) * C_CM_S * C_CM_S)
)

#: Exact Julian year [s] (365.25 * 86400 s, IAU).
JULIAN_YEAR_S: float = 31_557_600.0

#: Default inner disk edge in gravitational radii (Schwarzschild ISCO = 6 r_g).
DEFAULT_DISK_R_IN_RG: float = 6.0

#: Barvainis (1987, ApJ, 320, 537, Eq. 5) dust sublimation radius normalization [pc].
BARVAINIS87_R_SUB_NORM_PC: float = 1.3

#: Barvainis (1987) UV luminosity pivot [erg s^-1].
BARVAINIS87_L_UV_PIVOT_ERG_S: float = 1.0e46

#: Barvainis (1987) canonical graphite sublimation temperature pivot [K].
BARVAINIS87_T_SUB_PIVOT_K: float = 1500.0

#: Barvainis (1987) sublimation-temperature power-law exponent.
BARVAINIS87_T_SUB_EXP: float = -2.8

#: Threshold for |spin_a| below which the Taylor expansion of r_ISCO(a_*) avoids
#: catastrophic cancellation in (3 - Z_1) ~ (8/9) a^2.
_KERR_SMALL_SPIN_EPS: float = 1.0e-4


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


def _validate_kerr_spin(value: float) -> float:
    out = _require_finite_float(value, "spin_a")
    if out <= -1.0 or out >= 1.0:
        raise ValueError(f"spin_a must lie strictly in (-1, 1), got {value!r}")
    return out


def _cbrt(x: float) -> float:
    """Real cube root compatible with Python >=3.9 (without ``math.cbrt``)."""
    return math.copysign(math.pow(abs(x), 1.0 / 3.0), x)


def gravitational_radius_cm(m_bh_msun: float) -> float:
    """Gravitational radius :math:`r_g = G M_{\\mathrm{BH}} / c^2` in cm.

    Evaluates half the Schwarzschild radius:

    .. math::
        r_g = \\frac{G M_{\\mathrm{BH}}}{c^2}
        \\approx 1.4766 \\times 10^5 \\left(\\frac{M_{\\mathrm{BH}}}{M_\\odot}\\right)
        \\,\\mathrm{cm}.

    Parameters
    ----------
    m_bh_msun : float
        Black-hole mass in solar masses (:math:`> 0`).

    Returns
    -------
    float
        Gravitational radius :math:`r_g` in cm.
    """
    m_bh = _validate_positive(m_bh_msun, "m_bh_msun")
    return (GM_SUN_CGS * m_bh) / (C_CM_S * C_CM_S)


def kerr_isco_radius_rg(spin_a: float) -> float:
    """Exact Kerr ISCO radius in units of :math:`r_g` (Bardeen, Press & Teukolsky 1972).

    Evaluates Eq. (2.21) of Bardeen, Press & Teukolsky (1972, ApJ, 178, 347)
    for dimensionless Kerr spin :math:`a_* = J c / (G M^2) \\in (-1, 1)`, where
    :math:`a_* > 0` denotes prograde (corotating) orbits and :math:`a_* < 0`
    denotes retrograde (counter-rotating) orbits:

    .. math::
        Z_1 = 1 + (1 - a_*^2)^{1/3} \\left[(1 + |a_*|)^{1/3} + (1 - |a_*|)^{1/3}\\right],
        \\quad
        Z_2 = \\sqrt{3 a_*^2 + Z_1^2},

    .. math::
        \\frac{r_{\\mathrm{ISCO}}}{r_g}
        = 3 + Z_2 - \\operatorname{sgn}(a_*) \\sqrt{(3 - Z_1)(3 + Z_1 + 2 Z_2)}.

    Limiting values:

    - Schwarzschild (:math:`a_* = 0`): exact :math:`6.0\\,r_g`.
    - Maximal prograde (:math:`a_* \\to +1`): :math:`r_{\\mathrm{ISCO}} \\to 1.0\\,r_g`.
    - Maximal retrograde (:math:`a_* \\to -1`): :math:`r_{\\mathrm{ISCO}} \\to 9.0\\,r_g`.

    Parameters
    ----------
    spin_a : float
        Dimensionless Kerr black-hole spin parameter :math:`a_* \\in (-1, 1)`.

    Returns
    -------
    float
        ISCO radius in units of :math:`r_g = G M_{\\mathrm{BH}} / c^2`.
    """
    a_signed = _validate_kerr_spin(spin_a)
    if a_signed == 0.0:
        return 6.0
    a = abs(a_signed)
    if a < _KERR_SMALL_SPIN_EPS:
        # Exact Taylor expansion around a_* = 0 to avoid catastrophic cancellation
        # in (3 - Z_1) = (8/9) a^2 + O(a^4).
        sqrt_2_3 = math.sqrt(2.0 / 3.0)
        a2 = a_signed * a_signed
        return (
            6.0
            - 4.0 * sqrt_2_3 * a_signed
            - (7.0 / 18.0) * a2
            - (sqrt_2_3 / 3.0) * a2 * a_signed
        )
    one_minus_a = 1.0 - a
    one_plus_a = 1.0 + a
    z1 = 1.0 + _cbrt(one_minus_a * one_plus_a) * (_cbrt(one_plus_a) + _cbrt(one_minus_a))
    z2 = math.sqrt(3.0 * a * a + z1 * z1)
    radicand = max(0.0, (3.0 - z1) * (3.0 + z1 + 2.0 * z2))
    sign = 1.0 if a_signed > 0.0 else -1.0
    return 3.0 + z2 - sign * math.sqrt(radicand)


def kerr_radiative_efficiency(spin_a: float) -> float:
    """Exact thin-disk radiative efficiency :math:`\\eta(a_*)` for a Kerr black hole.

    Evaluates the binding energy fraction radiated by matter spiralling down
    to the ISCO (Bardeen, Press & Teukolsky 1972; Novikov & Thorne 1973):

    .. math::
        \\eta(a_*) = 1 - \\sqrt{1 - \\frac{2}{3\\,(r_{\\mathrm{ISCO}} / r_g)}}.

    Limiting values:

    - Schwarzschild (:math:`a_* = 0`): :math:`1 - \\sqrt{8/9} \\approx 0.05719`.
    - Maximal prograde (:math:`a_* \\to +1`): :math:`1 - 1/\\sqrt{3} \\approx 0.42265`.
    - Maximal retrograde (:math:`a_* \\to -1`): :math:`1 - \\sqrt{25/27} \\approx 0.03775`.

    Parameters
    ----------
    spin_a : float
        Dimensionless Kerr black-hole spin parameter :math:`a_* \\in (-1, 1)`.

    Returns
    -------
    float
        Dimensionless thin-disk radiative efficiency :math:`\\eta(a_*)`.
    """
    r_isco = kerr_isco_radius_rg(spin_a)
    return 1.0 - math.sqrt(1.0 - (2.0 / (3.0 * r_isco)))


def shakura_sunyaev_temp_k(
    r_rg: float,
    m_bh_msun: float,
    mdot_msun_yr: float,
    *,
    r_in_rg: float = DEFAULT_DISK_R_IN_RG,
) -> float:
    """Shakura & Sunyaev (1973) thin-disk effective temperature :math:`T_{\\mathrm{eff}}(r)` [K].

    Evaluates the steady-state, optically thick, geometrically thin accretion
    disk effective temperature profile with a zero-torque inner boundary
    condition at :math:`r_{\\mathrm{in}}`:

    .. math::
        T_{\\mathrm{eff}}(r) = \\left[
            \\frac{3 G M_{\\mathrm{BH}} \\dot{M}}{8 \\pi \\sigma_{\\mathrm{SB}} r^3}
            \\left(1 - \\sqrt{\\frac{r_{\\mathrm{in}}}{r}}\\right)
        \\right]^{1/4}.

    Properties:

    - Exact zero at the inner boundary: :math:`T_{\\mathrm{eff}}(r_{\\mathrm{in}}) = 0`.
    - Exact temperature peak at :math:`r = (49 / 36)\\,r_{\\mathrm{in}}`.
    - Asymptotic outer power-law slope :math:`T_{\\mathrm{eff}}(r) \\propto r^{-3/4}`
      for :math:`r \\gg r_{\\mathrm{in}}`.

    Parameters
    ----------
    r_rg : float
        Disk radius in units of :math:`r_g = G M_{\\mathrm{BH}} / c^2`
        (:math:`\\ge r_{\\mathrm{in}}`).
    m_bh_msun : float
        Black-hole mass in solar masses (:math:`> 0`).
    mdot_msun_yr : float
        Mass accretion rate in :math:`M_\\odot\\,\\mathrm{yr}^{-1}` (:math:`\\ge 0`).
    r_in_rg : float, optional
        Inner disk edge in units of :math:`r_g` (:math:`> 0`). Default is
        ``6.0`` (Schwarzschild ISCO).

    Returns
    -------
    float
        Effective disk surface temperature in Kelvin.
    """
    r_val = _validate_positive(r_rg, "r_rg")
    m_bh = _validate_positive(m_bh_msun, "m_bh_msun")
    mdot = _validate_non_negative(mdot_msun_yr, "mdot_msun_yr")
    r_in = _validate_positive(r_in_rg, "r_in_rg")
    if r_val < r_in:
        raise ValueError(f"r_rg must be >= r_in_rg ({r_in!r}), got {r_rg!r}")
    if mdot == 0.0 or r_val == r_in:
        return 0.0
    r_g_cm = gravitational_radius_cm(m_bh)
    r_cm = r_val * r_g_cm
    mdot_g_s = mdot * (MSUN_G / JULIAN_YEAR_S)
    gm = GM_SUN_CGS * m_bh
    boundary_factor = 1.0 - math.sqrt(r_in / r_val)
    if boundary_factor <= 0.0:
        return 0.0
    t4 = (3.0 * gm * mdot_g_s * boundary_factor) / (
        8.0 * math.pi * SIGMA_SB_CGS * r_cm * r_cm * r_cm
    )
    return math.pow(t4, 0.25)


def barvainis87_dust_sublimation_pc(
    l_uv_erg_s: float,
    *,
    t_sub_k: float = BARVAINIS87_T_SUB_PIVOT_K,
) -> float:
    """Barvainis (1987) AGN dust torus sublimation radius :math:`R_{\\mathrm{sub}}` in pc.

    Evaluates Eq. (5) of Barvainis (1987, ApJ, 320, 537) for graphite dust
    grains heated by an AGN UV continuum of luminosity :math:`L_{\\mathrm{UV}}`:

    .. math::
        R_{\\mathrm{sub}} = 1.3\\,\\mathrm{pc}
        \\left(\\frac{L_{\\mathrm{UV}}}{10^{46}\\,\\mathrm{erg\\,s^{-1}}}\\right)^{1/2}
        \\left(\\frac{T_{\\mathrm{sub}}}{1500\\,\\mathrm{K}}\\right)^{-2.8}.

    Parameters
    ----------
    l_uv_erg_s : float
        AGN UV ionizing/continuum luminosity :math:`L_{\\mathrm{UV}}` in
        :math:`\\mathrm{erg\\,s^{-1}}` (:math:`> 0`).
    t_sub_k : float, optional
        Dust sublimation temperature :math:`T_{\\mathrm{sub}}` in Kelvin
        (:math:`> 0`). Default is ``1500.0`` K.

    Returns
    -------
    float
        Dust sublimation radius in parsecs.
    """
    l_uv = _validate_positive(l_uv_erg_s, "l_uv_erg_s")
    t_sub = _validate_positive(t_sub_k, "t_sub_k")
    return (
        BARVAINIS87_R_SUB_NORM_PC
        * math.sqrt(l_uv / BARVAINIS87_L_UV_PIVOT_ERG_S)
        * math.pow(t_sub / BARVAINIS87_T_SUB_PIVOT_K, BARVAINIS87_T_SUB_EXP)
    )
