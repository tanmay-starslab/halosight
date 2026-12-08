"""Pure-Python quasar proximity-zone and IGM photoionization physics.

Zero-dependency, offline utilities for optically thin quasar H I
photoionization rates, Bajtlik, Duncan & Ostriker (1988) proximity-effect
ionization enhancements, Cen & Haiman (2000) / Shapiro & Giroux (1987)
expanding cosmological Strömgren spheres, Eilers et al. (2017) high-redshift
quasar proximity-zone scaling relations, and rest-frame :math:`M_{1450}` AB
magnitude to Lyman-limit (:math:`912\\,\\text{Å}`) monochromatic luminosity
conversions without requiring ``astropy`` or ``scipy``.

All physical constants follow SI 2019 / CODATA 2018 / IAU 2012–2015
definitions, Planck 2018 cosmological defaults (:math:`\\Omega_b h^2 = 0.02242`,
:math:`X_H = 0.76`), Osterbrock & Ferland (2006) H I Lyman-limit cross-section
(:math:`\\sigma_{\\mathrm{LL}} = 6.304 \\times 10^{-18}\\,\\mathrm{cm}^2`),
and Lusso et al. (2015) extreme-UV quasar spectral slope
(:math:`\\alpha_{\\mathrm{UV}} = 1.7`).

References
----------
- Shapiro, P. R., & Giroux, M. L. (1987), ApJ, 321, L107
  (cosmological H II regions around ionizing sources).
- Bajtlik, S., Duncan, R. C., & Ostriker, J. P. (1988), ApJ, 327, 570
  (quasar proximity effect parameter :math:`\\omega = \\Gamma_{\\mathrm{QSO}} / \\Gamma_{\\mathrm{UVB}}`).
- Cen, R., & Haiman, Z. (2000), ApJ, 542, L75
  (expanding ionized Strömgren sphere around high-redshift quasars).
- Oke, J. B., & Gunn, J. E. (1983), ApJ, 266, 713
  (AB magnitude system, :math:`f_{\\nu,0} = 3631\\,\\mathrm{Jy}`).
- Osterbrock, D. E., & Ferland, G. J. (2006), *Astrophysics of Gaseous Nebulae
  and Active Galactic Nuclei*, 2nd ed. (H I Lyman-limit photoionization
  cross-section :math:`\\sigma_{\\mathrm{LL}} = 6.304 \\times 10^{-18}\\,\\mathrm{cm}^2`).
- Lusso, E., et al. (2015), MNRAS, 449, 4204
  (average quasar extreme-UV power-law slope :math:`\\alpha_{\\mathrm{UV}} = 1.7`).
- Eilers, A.-C., Davies, F. B., Hennawi, J. F., Prochaska, J. X., Lukić, Z.,
  & Mazzucchelli, C. (2017), ApJ, 840, 24
  (empirical luminosity and redshift scaling of :math:`z \\sim 6` quasar proximity zones).
- Planck Collaboration (2020), A&A, 641, A6
  (Planck 2018 physical baryon density :math:`\\Omega_b h^2 = 0.02242`).
"""

from __future__ import annotations

import math
import numbers
from typing import Any

__all__ = [
    "AB_ZERO_POINT_CGS",
    "AB_ZERO_POINT_JY",
    "ALPHA_UV_DEFAULT",
    "EILERS17_ALPHA_LUM_DEFAULT",
    "EILERS17_GAMMA_Z_DEFAULT",
    "EILERS17_M1450_REF",
    "EILERS17_R_P_REF_PMPC",
    "EILERS17_Z_REF",
    "FOUR_PI_TEN_PC_CM2",
    "G_CGS",
    "H100_S_INV",
    "H_ERG_S",
    "LAMBDA_1450_ANGSTROM",
    "LAMBDA_LL_ANGSTROM",
    "LYMAN_LIMIT_CROSS_SECTION_CM2",
    "MPC_CM",
    "MYR_S",
    "M_P_G",
    "OMEGA_B_H2_DEFAULT",
    "PC_CM",
    "RHO_CRIT_H2_G_CM3",
    "X_H_DEFAULT",
    "bdo88_enhanced_neutral_fraction_ratio",
    "bdo88_proximity_omega",
    "cen_haiman00_stromgren_radius_pmpc",
    "eilers17_scaled_proximity_zone_pmpc",
    "luminosity_912_from_m1450_erg_s_hz",
    "quasar_local_gamma_hi_s",
]

#: Exact Planck constant [erg s] (SI 2019 / CODATA 2018).
H_ERG_S: float = 6.626_070_15e-27

#: Proton mass [g] (CODATA 2018).
M_P_G: float = 1.672_621_923_69e-24

#: Newtonian gravitational constant [cm^3 g^-1 s^-2] (CODATA 2018).
G_CGS: float = 6.674_30e-8

#: Exact astronomical unit [cm] (IAU 2012 Resolution B2).
_AU_CM: float = 1.495_978_707e13

#: Parsec [cm] defined as (648000 / pi) au (IAU 2015 Resolution B2).
PC_CM: float = (648_000.0 / math.pi) * _AU_CM

#: Megaparsec [cm] (10^6 pc).
MPC_CM: float = 1.0e6 * PC_CM

#: Surface area of a 10 pc sphere [cm^2], 4 * pi * (10 pc)^2.
FOUR_PI_TEN_PC_CM2: float = 4.0 * math.pi * (10.0 * PC_CM) * (10.0 * PC_CM)

#: Julian megayear [s] (10^6 * 365.25 * 86400 s, exact IAU Julian year).
MYR_S: float = 1.0e6 * 365.25 * 86_400.0

#: Hubble parameter for h = 1, i.e. 100 km s^-1 Mpc^-1 [s^-1].
H100_S_INV: float = 1.0e7 / MPC_CM

#: Present-day critical density divided by h^2: 3 H_100^2 / (8 pi G) [g cm^-3].
RHO_CRIT_H2_G_CM3: float = 3.0 * H100_S_INV * H100_S_INV / (8.0 * math.pi * G_CGS)

#: H I photoionization cross-section at the Lyman limit (912 A / 13.6 eV) [cm^2]
#: (Osterbrock & Ferland 2006).
LYMAN_LIMIT_CROSS_SECTION_CM2: float = 6.304e-18

#: Standard AB magnitude reference flux density [Jy] (Oke & Gunn 1983).
AB_ZERO_POINT_JY: float = 3631.0

#: Standard AB magnitude reference flux density [erg s^-1 cm^-2 Hz^-1].
AB_ZERO_POINT_CGS: float = AB_ZERO_POINT_JY * 1.0e-23

#: Rest-frame Lyman-limit wavelength [Angstrom].
LAMBDA_LL_ANGSTROM: float = 912.0

#: Rest-frame UV continuum reference wavelength [Angstrom].
LAMBDA_1450_ANGSTROM: float = 1450.0

#: Default quasar extreme-UV spectral slope alpha_UV (L_nu ~ nu^-alpha_UV; Lusso+ 2015).
ALPHA_UV_DEFAULT: float = 1.7

#: Default Planck 2018 physical baryon density parameter Omega_b h^2.
OMEGA_B_H2_DEFAULT: float = 0.02242

#: Default primordial hydrogen mass fraction X_H (Y_p = 0.24).
X_H_DEFAULT: float = 0.76

#: Eilers et al. (2017, ApJ, 840, 24) reference proximity-zone radius [pMpc]
#: at M_1450 = -27 and z = 6.
EILERS17_R_P_REF_PMPC: float = 4.7

#: Eilers et al. (2017) reference rest-frame 1450 A absolute AB magnitude.
EILERS17_M1450_REF: float = -27.0

#: Eilers et al. (2017) reference redshift.
EILERS17_Z_REF: float = 6.0

#: Eilers et al. (2017) luminosity scaling exponent (R_p ~ L^alpha_lum).
EILERS17_ALPHA_LUM_DEFAULT: float = 0.47

#: Eilers et al. (2017) redshift evolution exponent (R_p ~ ((1+z)/7)^gamma_z).
EILERS17_GAMMA_Z_DEFAULT: float = -1.44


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


def _validate_unit_interval_positive(value: float, name: str) -> float:
    out = _require_finite_float(value, name)
    if out <= 0.0 or out > 1.0:
        raise ValueError(f"{name} must lie in (0, 1], got {value!r}")
    return out


def quasar_local_gamma_hi_s(
    l_912_erg_s_hz: float,
    distance_mpc: float,
    *,
    alpha_uv: float = ALPHA_UV_DEFAULT,
) -> float:
    """Return the optically thin quasar H I photoionization rate :math:`\\Gamma_{\\mathrm{QSO}}(r)`.

    For an isotropic quasar with power-law extreme-UV spectrum
    :math:`L_\\nu = L_{912} (\\nu / \\nu_{\\mathrm{LL}})^{-\\alpha_{\\mathrm{UV}}}`
    and H I photoionization cross-section
    :math:`\\sigma_{\\mathrm{HI}}(\\nu) \\approx \\sigma_{\\mathrm{LL}} (\\nu / \\nu_{\\mathrm{LL}})^{-3}`,
    integrating over :math:`\\nu \\ge \\nu_{\\mathrm{LL}}` yields

    .. math::

        \\Gamma_{\\mathrm{QSO}}(r)
        = \\frac{L_{912} \\, \\sigma_{\\mathrm{LL}}}{4\\pi r^2 \\, h \\, (\\alpha_{\\mathrm{UV}} + 3)}

    exhibiting exact :math:`r^{-2}` geometric dilution in the optically thin limit.

    Parameters
    ----------
    l_912_erg_s_hz:
        Monochromatic quasar luminosity at the Lyman limit (:math:`912\\,\\text{Å}`)
        in :math:`\\mathrm{erg\\,s^{-1}\\,Hz^{-1}}` (:math:`\\ge 0`).
    distance_mpc:
        Proper radial distance from the quasar in Mpc (:math:`> 0`).
    alpha_uv:
        Extreme-UV spectral index :math:`\\alpha_{\\mathrm{UV}} > -3`
        (:math:`L_\\nu \\propto \\nu^{-\\alpha_{\\mathrm{UV}}}`). Default is ``1.7``.

    Returns
    -------
    float
        Local quasar H I photoionization rate :math:`\\Gamma_{\\mathrm{QSO}}(r)`
        in :math:`\\mathrm{s}^{-1}`.
    """
    l_912 = _validate_non_negative(l_912_erg_s_hz, "l_912_erg_s_hz")
    dist_mpc = _validate_positive(distance_mpc, "distance_mpc")
    alpha = _require_finite_float(alpha_uv, "alpha_uv")
    if alpha <= -3.0:
        raise ValueError(f"alpha_uv must be strictly greater than -3.0 for integral convergence, got {alpha_uv!r}")

    if l_912 == 0.0:
        return 0.0

    r_cm = dist_mpc * MPC_CM
    return (l_912 * LYMAN_LIMIT_CROSS_SECTION_CM2) / (
        4.0 * math.pi * r_cm * r_cm * H_ERG_S * (alpha + 3.0)
    )


def bdo88_proximity_omega(
    gamma_qso_s: float,
    gamma_uvb_s: float,
) -> float:
    """Return the Bajtlik, Duncan & Ostriker (1988) proximity parameter :math:`\\omega`.

    Computes the dimensionless ratio of local quasar H I photoionization rate
    to the metagalactic ultraviolet background (UVB) photoionization rate
    (Bajtlik, Duncan & Ostriker 1988, ApJ, 327, 570):

    .. math::

        \\omega = \\frac{\\Gamma_{\\mathrm{QSO}}}{\\Gamma_{\\mathrm{UVB}}}

    Parameters
    ----------
    gamma_qso_s:
        Local quasar H I photoionization rate in :math:`\\mathrm{s}^{-1}` (:math:`\\ge 0`).
    gamma_uvb_s:
        Metagalactic UVB H I photoionization rate in :math:`\\mathrm{s}^{-1}` (:math:`> 0`).

    Returns
    -------
    float
        Dimensionless proximity parameter :math:`\\omega \\ge 0`.
    """
    gamma_qso = _validate_non_negative(gamma_qso_s, "gamma_qso_s")
    gamma_uvb = _validate_positive(gamma_uvb_s, "gamma_uvb_s")
    return gamma_qso / gamma_uvb


def bdo88_enhanced_neutral_fraction_ratio(omega: float) -> float:
    """Return the BDO88 neutral-fraction suppression factor :math:`(1 + \\omega)^{-1}`.

    In photoionization equilibrium within the optically thin Ly-alpha forest,
    enhancing the ionizing radiation field by :math:`\\Gamma_{\\mathrm{tot}} = \\Gamma_{\\mathrm{UVB}}(1 + \\omega)`
    reduces the neutral hydrogen fraction by (Bajtlik, Duncan & Ostriker 1988):

    .. math::

        \\frac{x_{\\mathrm{HI}}(r)}{x_{\\mathrm{HI}}(\\infty)} = \\frac{1}{1 + \\omega} \\in (0, 1]

    Parameters
    ----------
    omega:
        Dimensionless BDO88 proximity parameter :math:`\\omega \\ge 0`.

    Returns
    -------
    float
        Neutral-fraction ratio :math:`(1 + \\omega)^{-1} \\in (0, 1]`.
    """
    w = _validate_non_negative(omega, "omega")
    return 1.0 / (1.0 + w)


def cen_haiman00_stromgren_radius_pmpc(
    n_dot_ion_s: float,
    quasar_lifetime_myr: float,
    redshift: float,
    *,
    x_hi_igm: float = 1.0,
    omega_b_h2: float = OMEGA_B_H2_DEFAULT,
    x_h: float = X_H_DEFAULT,
) -> float:
    """Return the Cen & Haiman (2000) expanding cosmological Strömgren radius in proper Mpc.

    Neglecting recombinations and relativistic light-travel-time corrections,
    the proper radius of the ionized bubble carved by a quasar emitting
    :math:`\\dot{N}_{\\mathrm{ion}}` ionizing photons per second over a lifetime
    :math:`t_Q` into an IGM with neutral fraction :math:`x_{\\mathrm{HI}}` is
    (Shapiro & Giroux 1987, ApJ, 321, L107; Cen & Haiman 2000, ApJ, 542, L75):

    .. math::

        R_S = \\left( \\frac{3 \\, \\dot{N}_{\\mathrm{ion}} \\, t_Q}{4\\pi \\, \\bar{n}_H(z) \\, x_{\\mathrm{HI}}} \\right)^{1/3}

    where :math:`\\bar{n}_H(z) = [X_H (\\Omega_b h^2) (\\rho_{\\mathrm{crit},0}/h^2) / m_p](1 + z)^3`.

    Parameters
    ----------
    n_dot_ion_s:
        Quasar ionizing-photon production rate :math:`\\dot{N}_{\\mathrm{ion}}`
        in :math:`\\mathrm{s}^{-1}` (:math:`\\ge 0`).
    quasar_lifetime_myr:
        Quasar ionizing lifetime :math:`t_Q` in Myr (:math:`\\ge 0`).
    redshift:
        Cosmological redshift :math:`z \\ge 0`.
    x_hi_igm:
        Volume-averaged IGM neutral hydrogen fraction :math:`x_{\\mathrm{HI}} \\in (0, 1]`.
        Default is ``1.0`` (fully neutral IGM).
    omega_b_h2:
        Physical baryon density parameter :math:`\\Omega_b h^2 > 0`.
        Default is Planck 2018 ``0.02242``.
    x_h:
        Primordial hydrogen mass fraction :math:`X_H \\in (0, 1]`.
        Default is ``0.76``.

    Returns
    -------
    float
        Proper Strömgren sphere radius :math:`R_S` in proper Mpc (pMpc).
    """
    n_dot = _validate_non_negative(n_dot_ion_s, "n_dot_ion_s")
    t_myr = _validate_non_negative(quasar_lifetime_myr, "quasar_lifetime_myr")
    z = _validate_non_negative(redshift, "redshift")
    x_hi = _validate_unit_interval_positive(x_hi_igm, "x_hi_igm")
    ob_h2 = _validate_positive(omega_b_h2, "omega_b_h2")
    xh = _validate_unit_interval_positive(x_h, "x_h")

    if n_dot == 0.0 or t_myr == 0.0:
        return 0.0

    nh0_cm3 = xh * ob_h2 * RHO_CRIT_H2_G_CM3 / M_P_G
    nh_z_cm3 = nh0_cm3 * math.pow(1.0 + z, 3.0)
    t_s = t_myr * MYR_S
    volume_cm3 = (3.0 * n_dot * t_s) / (4.0 * math.pi * nh_z_cm3 * x_hi)
    r_cm = math.pow(volume_cm3, 1.0 / 3.0)
    return r_cm / MPC_CM


def eilers17_scaled_proximity_zone_pmpc(
    m1450_ab: float,
    redshift: float,
    *,
    r_p_ref_pmpc: float = EILERS17_R_P_REF_PMPC,
    alpha_lum: float = EILERS17_ALPHA_LUM_DEFAULT,
    gamma_z: float = EILERS17_GAMMA_Z_DEFAULT,
) -> float:
    """Return the Eilers et al. (2017) empirical high-redshift quasar proximity-zone size.

    Evaluates the luminosity- and redshift-scaled proximity-zone proper radius
    anchored at :math:`M_{1450} = -27` and :math:`z = 6`
    (Eilers et al. 2017, ApJ, 840, 24, Eqs. 6–8):

    .. math::

        R_p(M_{1450}, z)
        = R_{p,\\mathrm{ref}}
        \\cdot 10^{-0.4 \\, \\alpha_{\\mathrm{lum}} \\, (M_{1450} + 27)}
        \\cdot \\left( \\frac{1 + z}{1 + 6} \\right)^{\\gamma_z}

    The default arguments (``r_p_ref_pmpc=4.7``, ``alpha_lum=0.47``,
    ``gamma_z=-1.44``) provide a convenient fiducial scaling anchored at
    :math:`4.7\\,\\mathrm{pMpc}` for :math:`(M_{1450} = -27, z = 6)`. Callers
    requiring a specific individual fit from Eilers et al. (2017, Eqs. 6–8)
    can pass those parameters explicitly—for example,
    ``alpha_lum=1.0 / 2.35`` (radiative-transfer luminosity correction, Eq. 6),
    ``r_p_ref_pmpc=4.71, alpha_lum=1.0 / 3.42, gamma_z=0.0`` (empirical
    luminosity fit at :math:`z \\approx 6`, Eq. 7), or
    ``r_p_ref_pmpc=4.87, alpha_lum=1.0 / 2.35, gamma_z=-1.44`` (luminosity-corrected
    redshift fit, Eq. 8).

    Parameters
    ----------
    m1450_ab:
        Rest-frame absolute AB magnitude at :math:`1450\\,\\text{Å}`.
    redshift:
        Quasar redshift :math:`z \\ge 0`.
    r_p_ref_pmpc:
        Reference proximity-zone radius at :math:`M_{1450} = -27, z = 6`
        in proper Mpc (:math:`> 0`). Default is ``4.7``.
    alpha_lum:
        Luminosity power-law exponent (:math:`R_p \\propto L^{\\alpha_{\\mathrm{lum}}}`).
        Default is ``0.47``.
    gamma_z:
        Redshift evolution exponent (:math:`R_p \\propto (1 + z)^{\\gamma_z}`).
        Default is ``-1.44``.

    Returns
    -------
    float
        Scaled quasar proximity-zone radius :math:`R_p` in proper Mpc (pMpc).
    """
    m1450 = _require_finite_float(m1450_ab, "m1450_ab")
    z = _validate_non_negative(redshift, "redshift")
    r_ref = _validate_positive(r_p_ref_pmpc, "r_p_ref_pmpc")
    a_lum = _require_finite_float(alpha_lum, "alpha_lum")
    g_z = _require_finite_float(gamma_z, "gamma_z")

    lum_factor = math.pow(10.0, -0.4 * a_lum * (m1450 - EILERS17_M1450_REF))
    z_factor = math.pow((1.0 + z) / (1.0 + EILERS17_Z_REF), g_z)
    return r_ref * lum_factor * z_factor


def luminosity_912_from_m1450_erg_s_hz(
    m1450_ab: float,
    *,
    alpha_uv: float = ALPHA_UV_DEFAULT,
) -> float:
    """Convert rest-frame :math:`M_{1450}` AB magnitude to Lyman-limit luminosity :math:`L_{912}`.

    Converts the rest-frame absolute AB magnitude at :math:`1450\\,\\text{Å}` to
    monochromatic luminosity :math:`L_{1450}` via the standard AB zero point
    (:math:`f_{\\nu,0} = 3631\\,\\mathrm{Jy}` at :math:`10\\,\\mathrm{pc}`), then
    extrapolates to the Lyman limit (:math:`912\\,\\text{Å}`) assuming a power-law
    UV continuum :math:`L_\\nu \\propto \\nu^{-\\alpha_{\\mathrm{UV}}}`:

    .. math::

        L_{1450} = 4\\pi (10\\,\\mathrm{pc})^2 \\, f_{\\nu,0} \\, 10^{-0.4 M_{1450}},
        \\qquad
        L_{912} = L_{1450} \\left( \\frac{912}{1450} \\right)^{\\alpha_{\\mathrm{UV}}}

    Parameters
    ----------
    m1450_ab:
        Rest-frame absolute AB magnitude at :math:`1450\\,\\text{Å}`.
    alpha_uv:
        UV continuum power-law index :math:`\\alpha_{\\mathrm{UV}}`
        (:math:`L_\\nu \\propto \\nu^{-\\alpha_{\\mathrm{UV}}}`). Default is ``1.7``.

    Returns
    -------
    float
        Monochromatic luminosity at :math:`912\\,\\text{Å}` in
        :math:`\\mathrm{erg\\,s^{-1}\\,Hz^{-1}}`.
    """
    m1450 = _require_finite_float(m1450_ab, "m1450_ab")
    alpha = _require_finite_float(alpha_uv, "alpha_uv")

    l_1450 = FOUR_PI_TEN_PC_CM2 * AB_ZERO_POINT_CGS * math.pow(10.0, -0.4 * m1450)
    return l_1450 * math.pow(LAMBDA_LL_ANGSTROM / LAMBDA_1450_ANGSTROM, alpha)
