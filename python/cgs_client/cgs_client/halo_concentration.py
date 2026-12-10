"""Pure-Python dark-matter halo concentration-mass, virial overdensity, splashback & spin utilities.

Zero-dependency, offline utilities implementing canonical dark-matter halo
structural relations without requiring ``astropy`` or ``scipy``:

- **NFW concentration-mass relation** :math:`c_{200c}(M_{200c}, z)`
  (Dutton & Macciò 2014, MNRAS, 441, 3359, Eqs. 7, 10–11, Planck cosmology).
- **Flat-:math:`\\Lambda`CDM virial overdensity** :math:`\\Delta_{\\mathrm{vir}}(z)`
  (Bryan & Norman 1998, ApJ, 495, 80, Eq. 6).
- **Splashback radius ratio** :math:`R_{\\mathrm{sp}} / R_{200m}`
  (More, Diemer & Kravtsov 2015, ApJ, 810, 36, Eq. 5).
- **Halo spin parameter** :math:`\\lambda'`
  (Bullock et al. 2001, ApJ, 555, 240, Eq. 5).
- **NFW scale radius** :math:`r_s = R_{200c} / c_{200c}`.

References
----------
- Planck Collaboration VI (2020), A&A, 641, A6, Table 2
  (:math:`h = 0.6766`, :math:`\\Omega_{m,0} = 0.3111`, :math:`\\Omega_{\\Lambda,0} = 0.6889`).
- Dutton, A. A., & Macciò, A. V. (2014), MNRAS, 441, 3359, Eqs. 7, 10–11.
- Bryan, G. L., & Norman, M. L. (1998), ApJ, 495, 80, Eq. 6.
- More, S., Diemer, B., & Kravtsov, A. V. (2015), ApJ, 810, 36, Eq. 5.
- Bullock, J. S., et al. (2001), ApJ, 555, 240, Eq. 5.
"""

from __future__ import annotations

import math
import numbers
from typing import Any

__all__ = [
    "BRYAN_NORMAN_EDS_DELTA_VIR",
    "DEFAULT_H",
    "DEFAULT_OMEGA_LAMBDA0",
    "DEFAULT_OMEGA_M0",
    "bryan_norman98_delta_vir",
    "bullock01_spin_parameter",
    "dutton_maccio14_c200c",
    "more15_splashback_radius_ratio",
    "nfw_scale_radius_kpc",
]

#: Default Planck 2018 dimensionless Hubble parameter h = H_0 / (100 km s^-1 Mpc^-1).
DEFAULT_H: float = 0.6766

#: Default Planck 2018 present-day matter density parameter (TT,TE,EE+lowE+lensing+BAO).
DEFAULT_OMEGA_M0: float = 0.3111

#: Default Planck 2018 present-day dark energy density parameter (1 - Omega_m0).
DEFAULT_OMEGA_LAMBDA0: float = 0.6889

#: Einstein-de Sitter spherical-collapse virial overdensity 18 * pi^2 (~177.65288).
BRYAN_NORMAN_EDS_DELTA_VIR: float = 18.0 * math.pi * math.pi

#: Flatness tolerance |omega_m0 + omega_lambda0 - 1| matching cosmology_utils.py.
_FLATNESS_TOL: float = 1.0e-3

#: Precomputed sqrt(2) for Bullock et al. (2001) halo spin parameter.
_SQRT_2: float = math.sqrt(2.0)

#: Redshift cutoff above which exp(-0.617 * z^1.21) underflows to 0.0 in float64.
_DM14_EXP_UNDERFLOW_Z: float = 1.0e3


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


def _validate_flat_density_params(omega_m0: float, omega_lambda0: float) -> tuple[float, float]:
    om0 = _validate_positive(omega_m0, "omega_m0")
    ol0 = _validate_non_negative(omega_lambda0, "omega_lambda0")
    if abs((om0 + ol0) - 1.0) > _FLATNESS_TOL:
        raise ValueError(
            f"flat Lambda-CDM requires |omega_m0 + omega_lambda0 - 1| <= {_FLATNESS_TOL:g}, "
            f"got omega_m0={om0!r}, omega_lambda0={ol0!r} (sum={om0 + ol0!r})"
        )
    return om0, ol0


# ---------------------------------------------------------------------------
# NFW concentration-mass relation (Dutton & Macciò 2014)
# ---------------------------------------------------------------------------


def dutton_maccio14_c200c(
    m200c_msun: float,
    redshift: float = 0.0,
    *,
    h: float = DEFAULT_H,
) -> float:
    """NFW halo concentration :math:`c_{200c}(M_{200c}, z)` (Dutton & Macciò 2014).

    Implements the Planck-cosmology NFW concentration-mass relation of
    Dutton & Macciò (2014, MNRAS, 441, 3359, Eqs. 7, 10–11):

    .. math::
        \\log_{10} c_{200c} = a(z) + b(z) \\log_{10}\\!\\left(
            \\frac{M_{200c}}{10^{12} h^{-1} M_\\odot}
        \\right)

    where

    .. math::
        b(z) = -0.101 + 0.026\\,z, \\qquad
        a(z) = 0.520 + (0.905 - 0.520)\\exp\\!\\left(-0.617\\,z^{1.21}\\right).

    Parameters
    ----------
    m200c_msun:
        Halo mass :math:`M_{200c} > 0` [:math:`M_\\odot`].
    redshift:
        Cosmological redshift :math:`z \\ge 0` (dimensionless).
    h:
        Dimensionless Hubble parameter
        :math:`h = H_0 / (100\\,\\mathrm{km\\,s^{-1}\\,Mpc^{-1}}) > 0`.
        Defaults to Planck 2018 :math:`h = 0.6766`.

    Returns
    -------
    float
        Dimensionless NFW concentration :math:`c_{200c} = R_{200c} / r_s > 0`.
    """
    m_val = _validate_positive(m200c_msun, "m200c_msun")
    z_val = _validate_non_negative(redshift, "redshift")
    h_val = _validate_positive(h, "h")

    b_z = -0.101 + 0.026 * z_val
    if z_val == 0.0:
        exp_term = 1.0
    elif z_val > _DM14_EXP_UNDERFLOW_Z:
        exp_term = 0.0
    else:
        exp_term = math.exp(-0.617 * math.pow(z_val, 1.21))
    a_z = 0.520 + (0.905 - 0.520) * exp_term

    # log10(M_200c / (10^12 h^-1 Msun)) = log10(M_200c * h / 10^12)
    log10_m_norm = math.log10(m_val) + math.log10(h_val) - 12.0
    log10_c = a_z + b_z * log10_m_norm
    if not math.isfinite(log10_c) or log10_c > 308.0:
        raise ValueError(
            f"dutton_maccio14_c200c overflowed float64 for m200c_msun={m_val!r}, "
            f"redshift={z_val!r}, h={h_val!r}"
        )
    return math.pow(10.0, log10_c)


# ---------------------------------------------------------------------------
# Flat-LCDM virial overdensity (Bryan & Norman 1998)
# ---------------------------------------------------------------------------


def bryan_norman98_delta_vir(
    redshift: float,
    *,
    omega_m0: float = DEFAULT_OMEGA_M0,
    omega_lambda0: float = DEFAULT_OMEGA_LAMBDA0,
) -> float:
    """Flat-:math:`\\Lambda`CDM virial overdensity :math:`\\Delta_{\\mathrm{vir}}(z)`.

    Evaluates the spherical-collapse fitting formula of Bryan & Norman (1998,
    ApJ, 495, 80, Eq. 6) relative to the critical density :math:`\\rho_{\\mathrm{crit}}(z)`:

    .. math::
        \\Delta_{\\mathrm{vir}}(z) = 18\\pi^2 + 82 x - 39 x^2, \\qquad
        x = \\Omega_m(z) - 1,

    with
    :math:`\\Omega_m(z) = \\Omega_{m,0}(1+z)^3 / [\\Omega_{m,0}(1+z)^3 + \\Omega_{\\Lambda,0}]`.
    For Planck 2018 cosmology, :math:`\\Delta_{\\mathrm{vir}}(0) \\approx 102.65` and
    :math:`\\Delta_{\\mathrm{vir}}(z \\to \\infty) \\to 18\\pi^2 \\approx 177.653`.

    Parameters
    ----------
    redshift:
        Cosmological redshift :math:`z \\ge 0`.
    omega_m0:
        Present-day matter density parameter :math:`\\Omega_{m,0} > 0`.
    omega_lambda0:
        Present-day dark energy density parameter :math:`\\Omega_{\\Lambda,0} \\ge 0`,
        satisfying :math:`|\\Omega_{m,0} + \\Omega_{\\Lambda,0} - 1| \\le 10^{-3}`.

    Returns
    -------
    float
        Virial overdensity :math:`\\Delta_{\\mathrm{vir}}(z)` relative to
        :math:`\\rho_{\\mathrm{crit}}(z)` (dimensionless).
    """
    z_val = _validate_non_negative(redshift, "redshift")
    om0, ol0 = _validate_flat_density_params(omega_m0, omega_lambda0)

    if ol0 == 0.0 or 3.0 * math.log1p(z_val) > 700.0:
        x = 0.0
    else:
        zp1 = 1.0 + z_val
        m_term = om0 * zp1 * zp1 * zp1
        # x = Omega_m(z) - 1 = -Omega_Lambda(z) avoids cancellation near Omega_m(z) -> 1
        x = -ol0 / (m_term + ol0)

    return BRYAN_NORMAN_EDS_DELTA_VIR + 82.0 * x - 39.0 * x * x


# ---------------------------------------------------------------------------
# Splashback radius ratio (More, Diemer & Kravtsov 2015)
# ---------------------------------------------------------------------------


def more15_splashback_radius_ratio(
    accretion_rate_gamma: float,
    *,
    omega_m_z: float = DEFAULT_OMEGA_M0,
) -> float:
    """Splashback radius ratio :math:`R_{\\mathrm{sp}} / R_{200m}` (More, Diemer & Kravtsov 2015).

    Implements Eq. 5 of More, Diemer & Kravtsov (2015, ApJ, 810, 36):

    .. math::
        \\frac{R_{\\mathrm{sp}}}{R_{200m}} =
            0.54\\,\\left[1 + 0.53\\,\\Omega_m(z)\\right]
            \\left(1 + 1.36\\,e^{-\\Gamma / 3.04}\\right)

    where :math:`\\Gamma = d\\ln M / d\\ln a` is the halo mass accretion rate.
    Rapidly accreting halos (higher :math:`\\Gamma`) have smaller splashback
    radii relative to :math:`R_{200m}`.

    Parameters
    ----------
    accretion_rate_gamma:
        Halo mass accretion rate :math:`\\Gamma \\ge 0` (dimensionless).
    omega_m_z:
        Matter density parameter :math:`\\Omega_m(z) \\in (0, 1]` at the halo's
        redshift. Defaults to Planck 2018 :math:`\\Omega_{m,0} = 0.3111`.

    Returns
    -------
    float
        Dimensionless splashback radius ratio :math:`R_{\\mathrm{sp}} / R_{200m} > 0`.
    """
    gamma_val = _validate_non_negative(accretion_rate_gamma, "accretion_rate_gamma")
    om_z = _validate_positive(omega_m_z, "omega_m_z")
    if om_z > 1.0:
        raise ValueError(f"omega_m_z must be in (0, 1], got {omega_m_z!r}")

    return 0.54 * (1.0 + 0.53 * om_z) * (1.0 + 1.36 * math.exp(-gamma_val / 3.04))


# ---------------------------------------------------------------------------
# Halo spin parameter (Bullock et al. 2001) & NFW scale radius
# ---------------------------------------------------------------------------


def bullock01_spin_parameter(
    j_spec_kpc_kms: float,
    r_vir_kpc: float,
    v_vir_kms: float,
) -> float:
    """Dimensionless halo spin parameter :math:`\\lambda'` (Bullock et al. 2001).

    Implements Eq. 5 of Bullock et al. (2001, ApJ, 555, 240):

    .. math::
        \\lambda' = \\frac{j}{\\sqrt{2}\\,V_{\\mathrm{vir}}\\,R_{\\mathrm{vir}}}

    where :math:`j` is the specific angular momentum within :math:`R_{\\mathrm{vir}}`
    and :math:`V_{\\mathrm{vir}} = \\sqrt{G M_{\\mathrm{vir}} / R_{\\mathrm{vir}}}` is
    the virial circular velocity. Typical dark-matter halos follow a log-normal
    distribution peaking near :math:`\\lambda' \\approx 0.035`.

    Parameters
    ----------
    j_spec_kpc_kms:
        Specific angular momentum :math:`j \\ge 0` [:math:`\\mathrm{kpc\\,km\\,s^{-1}}`].
    r_vir_kpc:
        Halo virial radius :math:`R_{\\mathrm{vir}} > 0` [kpc].
    v_vir_kms:
        Halo virial circular velocity :math:`V_{\\mathrm{vir}} > 0` [:math:`\\mathrm{km\\,s^{-1}}`].

    Returns
    -------
    float
        Dimensionless spin parameter :math:`\\lambda' \\ge 0`.
    """
    j_val = _validate_non_negative(j_spec_kpc_kms, "j_spec_kpc_kms")
    r_val = _validate_positive(r_vir_kpc, "r_vir_kpc")
    v_val = _validate_positive(v_vir_kms, "v_vir_kms")

    out = (j_val / r_val) / (_SQRT_2 * v_val)
    if not math.isfinite(out):
        raise ValueError(
            f"bullock01_spin_parameter overflowed float64 for j_spec_kpc_kms={j_val!r}, "
            f"r_vir_kpc={r_val!r}, v_vir_kms={v_val!r}"
        )
    return out


def nfw_scale_radius_kpc(r200c_kpc: float, c200c: float) -> float:
    """NFW scale radius :math:`r_s = R_{200c} / c_{200c}` [kpc].

    Parameters
    ----------
    r200c_kpc:
        Halo radius :math:`R_{200c} > 0` [kpc].
    c200c:
        NFW concentration :math:`c_{200c} > 0` (dimensionless).

    Returns
    -------
    float
        NFW scale radius :math:`r_s > 0` [kpc].
    """
    r_val = _validate_positive(r200c_kpc, "r200c_kpc")
    c_val = _validate_positive(c200c, "c200c")

    out = r_val / c_val
    if not math.isfinite(out):
        raise ValueError(
            f"nfw_scale_radius_kpc overflowed float64 for r200c_kpc={r_val!r}, c200c={c_val!r}"
        )
    return out
