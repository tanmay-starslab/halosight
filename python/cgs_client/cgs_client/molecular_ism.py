"""Pure-Python molecular ISM, CO-to-H2, and Kennicutt-Schmidt scaling utilities.

Zero-dependency, offline utilities for extragalactic and Galactic molecular gas
diagnostics: CO line luminosity :math:`L'_{\\mathrm{CO}}`, CO-to-H2 mass and
column density conversions, Kennicutt-Schmidt star-formation rate surface
density scaling, molecular gas depletion timescales, and giant molecular cloud
(GMC) virial parameters without requiring ``astropy`` or ``scipy``.

Physical constants follow IAU 2015 Resolution B3 nominal solar values
(:math:`G = 4.30091727003628 \\times 10^{-3}\\,\\mathrm{pc\\,km^2\\,s^{-2}\\,M_\\odot^{-1}}`)
and standard extragalactic literature conventions.

References
----------
- Solomon, P. M., & Vanden Bout, P. A. (2005), ARA&A, 43, 677, Eq. 3
  (:math:`L'_{\\mathrm{CO}}` from integrated flux density).
- Bolatto, A. D., Wolfire, M., & Leroy, A. K. (2013), ARA&A, 51, 207
  (Milky Way CO-to-H2 conversion factors :math:`\\alpha_{\\mathrm{CO}}` and
  :math:`X_{\\mathrm{CO}}`).
- Kennicutt, R. C., Jr. (1998), ApJ, 498, 541, Eq. 4
  (Kennicutt-Schmidt star-formation law).
- Bertoldi, F., & McKee, C. F. (1992), ApJ, 395, 140, Eq. 2.8a
  (GMC virial parameter :math:`\\alpha_{\\mathrm{vir}}`).
"""

from __future__ import annotations

import math
import numbers
from typing import Any

__all__ = [
    "ALPHA_CO_MW_DEFAULT",
    "G_PC_KMS2_MSUN",
    "KENNICUTT_SCHMIDT_A_DEFAULT",
    "KENNICUTT_SCHMIDT_N_DEFAULT",
    "SOLOMON_VANDEN_BOUT_COEFF",
    "X_CO_MW_DEFAULT",
    "YR_PER_GYR",
    "co_luminosity_prime_k_kms_pc2",
    "gas_depletion_time_gyr",
    "h2_column_from_co_cm2",
    "kennicutt_schmidt_sigma_sfr",
    "molecular_gas_mass_msun",
    "virial_parameter_alpha_vir",
]

#: Solomon & Vanden Bout (2005, Eq. 3) prefactor for :math:`L'_{\\mathrm{CO}}`
#: in :math:`\\mathrm{K\\,km\\,s^{-1}\\,pc^2}` given flux in
#: :math:`\\mathrm{Jy\\,km\\,s^{-1}}`, frequency in GHz, and :math:`D_L` in Mpc.
SOLOMON_VANDEN_BOUT_COEFF: float = 3.25e7

#: Milky Way CO-to-H2 mass conversion factor :math:`\\alpha_{\\mathrm{CO}}`
#: [:math:`M_\\odot\\,(\\mathrm{K\\,km\\,s^{-1}\\,pc^2})^{-1}`], including a
#: factor of 1.36 for helium (Bolatto, Wolfire & Leroy 2013, ARA&A, 51, 207).
ALPHA_CO_MW_DEFAULT: float = 4.3

#: Milky Way CO-to-H2 column density conversion factor :math:`X_{\\mathrm{CO}}`
#: [:math:`\\mathrm{cm^{-2}\\,(K\\,km\\,s^{-1})^{-1}}`]
#: (Bolatto, Wolfire & Leroy 2013, ARA&A, 51, 207).
X_CO_MW_DEFAULT: float = 2.0e20

#: Kennicutt (1998, ApJ, 498, 541, Eq. 4) amplitude :math:`A_{\\mathrm{KS}}`
#: [:math:`M_\\odot\\,\\mathrm{yr}^{-1}\\,\\mathrm{kpc}^{-2}`].
KENNICUTT_SCHMIDT_A_DEFAULT: float = 2.5e-4

#: Kennicutt (1998, ApJ, 498, 541, Eq. 4) power-law index :math:`N_{\\mathrm{KS}}`.
KENNICUTT_SCHMIDT_N_DEFAULT: float = 1.4

#: Years per gigayear.
YR_PER_GYR: float = 1.0e9

#: Gravitational constant in :math:`\\mathrm{pc\\,(km\\,s^{-1})^2\\,M_\\odot^{-1}}`
#: derived from IAU 2015 Resolution B3 nominal :math:`GM_\\odot`.
G_PC_KMS2_MSUN: float = 4.300_917_270_036_28e-3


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


def co_luminosity_prime_k_kms_pc2(
    s_co_dv_jy_kms: float,
    nu_obs_ghz: float,
    luminosity_distance_mpc: float,
    *,
    redshift: float = 0.0,
) -> float:
    """Compute CO line luminosity :math:`L'_{\\mathrm{CO}}` in :math:`\\mathrm{K\\,km\\,s^{-1}\\,pc^2}`.

    Evaluates Solomon & Vanden Bout (2005, ARA&A, 43, 677, Eq. 3):

    .. math::

        L'_{\\mathrm{CO}} = 3.25 \\times 10^7 \\, S_{\\mathrm{CO}} \\Delta v \\,
        \\nu_{\\mathrm{obs}}^{-2} \\, D_L^2 \\, (1 + z)^{-3}
        \\; [\\mathrm{K\\,km\\,s^{-1}\\,pc^2}].

    Parameters
    ----------
    s_co_dv_jy_kms:
        Velocity-integrated CO line flux :math:`S_{\\mathrm{CO}}\\Delta v` in
        :math:`\\mathrm{Jy\\,km\\,s^{-1}}` (non-negative).
    nu_obs_ghz:
        Observed line frequency :math:`\\nu_{\\mathrm{obs}}` in GHz
        (strictly positive).
    luminosity_distance_mpc:
        Luminosity distance :math:`D_L` in Mpc (non-negative).
    redshift:
        Cosmological redshift :math:`z` (default ``0.0``, non-negative).

    Returns
    -------
    float
        CO line luminosity :math:`L'_{\\mathrm{CO}}` in
        :math:`\\mathrm{K\\,km\\,s^{-1}\\,pc^2}`.

    Raises
    ------
    ValueError
        If any argument is boolean, non-numeric, non-finite, or outside its
        physical domain.
    """
    s_co_dv = _validate_non_negative(s_co_dv_jy_kms, "s_co_dv_jy_kms")
    nu_obs = _validate_positive(nu_obs_ghz, "nu_obs_ghz")
    d_l = _validate_non_negative(luminosity_distance_mpc, "luminosity_distance_mpc")
    z = _validate_non_negative(redshift, "redshift")

    one_plus_z = 1.0 + z
    denom = (nu_obs * nu_obs) * (one_plus_z * one_plus_z * one_plus_z)
    return SOLOMON_VANDEN_BOUT_COEFF * s_co_dv * (d_l * d_l) / denom


def molecular_gas_mass_msun(
    l_prime_co: float,
    *,
    alpha_co: float = ALPHA_CO_MW_DEFAULT,
) -> float:
    """Compute molecular gas mass :math:`M_{\\mathrm{mol}}` in solar masses.

    Evaluates :math:`M_{\\mathrm{mol}} = \\alpha_{\\mathrm{CO}} L'_{\\mathrm{CO}}`,
    using the Bolatto, Wolfire & Leroy (2013, ARA&A, 51, 207) Milky Way
    default :math:`\\alpha_{\\mathrm{CO}} = 4.3\\,M_\\odot\\,(\\mathrm{K\\,km\\,s^{-1}\\,pc^2})^{-1}`
    (which includes a factor of 1.36 for helium).

    Parameters
    ----------
    l_prime_co:
        CO(1-0) line luminosity :math:`L'_{\\mathrm{CO}}` in
        :math:`\\mathrm{K\\,km\\,s^{-1}\\,pc^2}` (non-negative).
    alpha_co:
        CO-to-H2 mass conversion factor :math:`\\alpha_{\\mathrm{CO}}` in
        :math:`M_\\odot\\,(\\mathrm{K\\,km\\,s^{-1}\\,pc^2})^{-1}`
        (default ``4.3``, strictly positive).

    Returns
    -------
    float
        Total molecular gas mass :math:`M_{\\mathrm{mol}}` in :math:`M_\\odot`.

    Raises
    ------
    ValueError
        If any argument is boolean, non-numeric, non-finite, or outside its
        physical domain.
    """
    l_prime = _validate_non_negative(l_prime_co, "l_prime_co")
    alpha = _validate_positive(alpha_co, "alpha_co")
    return alpha * l_prime


def h2_column_from_co_cm2(
    i_co_k_kms: float,
    *,
    x_co: float = X_CO_MW_DEFAULT,
) -> float:
    """Compute H2 column density :math:`N(\\mathrm{H}_2)` in :math:`\\mathrm{cm^{-2}}` from CO intensity.

    Evaluates :math:`N(\\mathrm{H}_2) = X_{\\mathrm{CO}} I_{\\mathrm{CO}}`
    with the Bolatto, Wolfire & Leroy (2013, ARA&A, 51, 207) Milky Way
    default :math:`X_{\\mathrm{CO}} = 2.0 \\times 10^{20}\\,\\mathrm{cm^{-2}\\,(K\\,km\\,s^{-1})^{-1}}`.

    Parameters
    ----------
    i_co_k_kms:
        Velocity-integrated CO(1-0) brightness temperature :math:`I_{\\mathrm{CO}}`
        in :math:`\\mathrm{K\\,km\\,s^{-1}}` (non-negative).
    x_co:
        CO-to-H2 column density conversion factor :math:`X_{\\mathrm{CO}}` in
        :math:`\\mathrm{cm^{-2}\\,(K\\,km\\,s^{-1})^{-1}}`
        (default ``2.0e20``, strictly positive).

    Returns
    -------
    float
        Molecular hydrogen column density :math:`N(\\mathrm{H}_2)` in
        :math:`\\mathrm{cm^{-2}}`.

    Raises
    ------
    ValueError
        If any argument is boolean, non-numeric, non-finite, or outside its
        physical domain.
    """
    i_co = _validate_non_negative(i_co_k_kms, "i_co_k_kms")
    x_factor = _validate_positive(x_co, "x_co")
    return x_factor * i_co


def kennicutt_schmidt_sigma_sfr(
    sigma_gas_msun_pc2: float,
    *,
    a_ks: float = KENNICUTT_SCHMIDT_A_DEFAULT,
    n_ks: float = KENNICUTT_SCHMIDT_N_DEFAULT,
) -> float:
    """Compute star-formation rate surface density via the Kennicutt-Schmidt law.

    Evaluates Kennicutt (1998, ApJ, 498, 541, Eq. 4):

    .. math::

        \\Sigma_{\\mathrm{SFR}} = A_{\\mathrm{KS}}
        \\left(\\frac{\\Sigma_{\\mathrm{gas}}}{1\\,M_\\odot\\,\\mathrm{pc}^{-2}}\\right)^{N_{\\mathrm{KS}}}
        \\; [M_\\odot\\,\\mathrm{yr}^{-1}\\,\\mathrm{kpc}^{-2}].

    Parameters
    ----------
    sigma_gas_msun_pc2:
        Total (or molecular) gas surface density :math:`\\Sigma_{\\mathrm{gas}}`
        in :math:`M_\\odot\\,\\mathrm{pc}^{-2}` (non-negative).
    a_ks:
        Normalization :math:`A_{\\mathrm{KS}}` in
        :math:`M_\\odot\\,\\mathrm{yr}^{-1}\\,\\mathrm{kpc}^{-2}`
        (default ``2.5e-4``, strictly positive).
    n_ks:
        Power-law exponent :math:`N_{\\mathrm{KS}}` (default ``1.4``,
        strictly positive).

    Returns
    -------
    float
        Star-formation rate surface density :math:`\\Sigma_{\\mathrm{SFR}}` in
        :math:`M_\\odot\\,\\mathrm{yr}^{-1}\\,\\mathrm{kpc}^{-2}`.

    Raises
    ------
    ValueError
        If any argument is boolean, non-numeric, non-finite, or outside its
        physical domain.
    """
    sigma_gas = _validate_non_negative(sigma_gas_msun_pc2, "sigma_gas_msun_pc2")
    a = _validate_positive(a_ks, "a_ks")
    n = _validate_positive(n_ks, "n_ks")
    if sigma_gas == 0.0:
        return 0.0
    return a * math.pow(sigma_gas, n)


def gas_depletion_time_gyr(
    m_gas_msun: float,
    sfr_msun_yr: float,
) -> float:
    """Compute gas depletion timescale :math:`t_{\\mathrm{dep}} = M_{\\mathrm{gas}} / \\mathrm{SFR}` in Gyr.

    Parameters
    ----------
    m_gas_msun:
        Gas mass :math:`M_{\\mathrm{gas}}` in :math:`M_\\odot` (non-negative).
    sfr_msun_yr:
        Star-formation rate :math:`\\mathrm{SFR}` in
        :math:`M_\\odot\\,\\mathrm{yr}^{-1}` (strictly positive).

    Returns
    -------
    float
        Gas depletion time :math:`t_{\\mathrm{dep}}` in Gyr.

    Raises
    ------
    ValueError
        If any argument is boolean, non-numeric, non-finite, or outside its
        physical domain.
    """
    m_gas = _validate_non_negative(m_gas_msun, "m_gas_msun")
    sfr = _validate_positive(sfr_msun_yr, "sfr_msun_yr")
    return (m_gas / sfr) / YR_PER_GYR


def virial_parameter_alpha_vir(
    sigma_v_kms: float,
    radius_pc: float,
    mass_msun: float,
) -> float:
    """Compute the Bertoldi & McKee (1992) GMC virial parameter :math:`\\alpha_{\\mathrm{vir}}`.

    Evaluates Bertoldi & McKee (1992, ApJ, 395, 140, Eq. 2.8a) for a spherical,
    uniform-density cloud:

    .. math::

        \\alpha_{\\mathrm{vir}} = \\frac{5 \\sigma_v^2 R}{G M},

    where :math:`\\alpha_{\\mathrm{vir}} \\approx 1` corresponds to virial
    equilibrium and :math:`\\alpha_{\\mathrm{vir}} \\le 2` indicates a
    gravitationally bound cloud.

    Parameters
    ----------
    sigma_v_kms:
        One-dimensional velocity dispersion :math:`\\sigma_v` in
        :math:`\\mathrm{km\\,s^{-1}}` (non-negative).
    radius_pc:
        Cloud radius :math:`R` in pc (strictly positive).
    mass_msun:
        Cloud mass :math:`M` in :math:`M_\\odot` (strictly positive).

    Returns
    -------
    float
        Dimensionless virial parameter :math:`\\alpha_{\\mathrm{vir}}`.

    Raises
    ------
    ValueError
        If any argument is boolean, non-numeric, non-finite, or outside its
        physical domain.
    """
    sigma_v = _validate_non_negative(sigma_v_kms, "sigma_v_kms")
    r_pc = _validate_positive(radius_pc, "radius_pc")
    m_msun = _validate_positive(mass_msun, "mass_msun")
    return (5.0 * sigma_v * sigma_v * r_pc) / (G_PC_KMS2_MSUN * m_msun)
