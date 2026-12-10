"""Pure-Python analytic dark-matter halo and CGM/ICM gas profile models for HaloSight.

Zero-dependency, offline utilities implementing canonical spherical halo and
circumgalactic / intracluster medium (CGM/ICM) profiles without requiring
``astropy`` or ``scipy``:

- **NFW dark-matter halo** (Navarro, Frenk & White 1996, ApJ, 462, 563;
  1997, ApJ, 490, 493): density, enclosed mass, circular velocity, escape
  velocity, and peak circular velocity :math:`v_{\\max}`.
- **Hernquist stellar bulge / galaxy profile** (Hernquist 1990, ApJ, 356, 359):
  density and enclosed mass.
- **Isothermal :math:`\\beta`-model gas profile** (Cavaliere & Fusco-Femiano
  1976, A&A, 49, 137): 3D electron density and Abel-projected X-ray surface
  brightness ratio.
"""

from __future__ import annotations

import math
import numbers
from typing import Any

__all__ = [
    "DEFAULT_BETA",
    "G_KPC_KMS2_MSUN",
    "NFW_X_MAX",
    "beta_model_ne_cm3",
    "beta_model_projected_sb_ratio",
    "hernquist_density_msun_kpc3",
    "hernquist_enclosed_mass_msun",
    "nfw_circular_velocity_kms",
    "nfw_density_msun_kpc3",
    "nfw_enclosed_mass_msun",
    "nfw_escape_velocity_kms",
    "nfw_f",
    "nfw_v_max_kms",
]

#: Gravitational constant G in kpc (km/s)^2 Msun^-1 (IAU 2015 / CODATA),
#: matching ``cgs_client.cosmology_utils.G_KPC_KMS2_MSUN``.
G_KPC_KMS2_MSUN: float = 4.300_917_270_036_28e-6

#: Dimensionless radius x_max = r_max / r_s where the NFW circular velocity peaks,
#: solving ln(1 + x) = x (1 + 2x) / (1 + x)^2.
NFW_X_MAX: float = 2.162_581_587_064_609_6

#: Canonical isothermal beta-model slope (Cavaliere & Fusco-Femiano 1976; Jones & Forman 1984).
DEFAULT_BETA: float = 2.0 / 3.0

#: Minimum beta for convergence of the Abel-projected X-ray surface brightness integral.
_BETA_PROJECTION_MIN: float = 1.0 / 6.0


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


def _log1p_square(u: float) -> float:
    """Compute ln(1 + u^2) accurately for small u and without overflow for large u."""
    if u <= 1.0:
        return math.log1p(u * u)
    return 2.0 * math.log(math.hypot(1.0, u))


# ---------------------------------------------------------------------------
# NFW dark-matter halo profile (Navarro, Frenk & White 1996, 1997)
# ---------------------------------------------------------------------------


def nfw_f(c: float) -> float:
    """Dimensionless NFW enclosed-mass function :math:`f(c) = \\ln(1 + c) - c / (1 + c)`.

    Uses a Taylor expansion for :math:`c < 10^{-4}` to avoid catastrophic
    cancellation between :math:`\\ln(1 + c)` and :math:`c / (1 + c)`.

    Parameters
    ----------
    c:
        Non-negative dimensionless radius or halo concentration.

    Returns
    -------
    float
        :math:`f(c) \\ge 0`.
    """
    c_val = _validate_non_negative(c, "c")
    if c_val == 0.0:
        return 0.0
    if c_val < 1.0e-4:
        # f(c) = sum_{n=2}^inf (-1)^n * (1 - 1/n) * c^n
        return (c_val * c_val) * (
            0.5 - c_val * (2.0 / 3.0 - c_val * (0.75 - c_val * (0.8 - c_val * (5.0 / 6.0))))
        )
    return math.log1p(c_val) - c_val / (1.0 + c_val)


def nfw_density_msun_kpc3(
    r_kpc: float,
    m200c_msun: float,
    r200c_kpc: float,
    concentration: float,
) -> float:
    """NFW 3D mass density :math:`\\rho(r)` in :math:`M_\\odot\\,\\mathrm{kpc}^{-3}`.

    .. math::
        \\rho(r) = \\frac{\\rho_s}{x (1 + x)^2}, \\qquad
        x = \\frac{r}{r_s}, \\quad r_s = \\frac{R_{200c}}{c}, \\quad
        \\rho_s = \\frac{M_{200c}}{4\\pi r_s^3 f(c)}.

    Parameters
    ----------
    r_kpc:
        Galactocentric radius :math:`r > 0` [kpc].
    m200c_msun:
        Halo mass :math:`M_{200c} > 0` [:math:`M_\\odot`].
    r200c_kpc:
        Halo virial radius :math:`R_{200c} > 0` [kpc].
    concentration:
        NFW concentration :math:`c = R_{200c} / r_s > 0`.

    Returns
    -------
    float
        Mass density :math:`\\rho(r)` [:math:`M_\\odot\\,\\mathrm{kpc}^{-3}`].
    """
    r = _validate_positive(r_kpc, "r_kpc")
    m200c = _validate_positive(m200c_msun, "m200c_msun")
    r200c = _validate_positive(r200c_kpc, "r200c_kpc")
    c = _validate_positive(concentration, "concentration")

    r_s = r200c / c
    x = (r / r200c) * c
    rho_s = m200c / (4.0 * math.pi * r_s * r_s * r_s * nfw_f(c))
    one_plus_x = 1.0 + x
    return ((rho_s / x) / one_plus_x) / one_plus_x


def nfw_enclosed_mass_msun(
    r_kpc: float,
    m200c_msun: float,
    r200c_kpc: float,
    concentration: float,
) -> float:
    """NFW enclosed mass :math:`M(<r)` in :math:`M_\\odot`.

    .. math::
        M(<r) = M_{200c} \\frac{f(r / r_s)}{f(c)}, \\qquad r_s = \\frac{R_{200c}}{c}.

    Satisfies :math:`M(R_{200c}) = M_{200c}` exactly and :math:`M(0) = 0`.

    Parameters
    ----------
    r_kpc:
        Galactocentric radius :math:`r \\ge 0` [kpc].
    m200c_msun:
        Halo mass :math:`M_{200c} > 0` [:math:`M_\\odot`].
    r200c_kpc:
        Halo virial radius :math:`R_{200c} > 0` [kpc].
    concentration:
        NFW concentration :math:`c = R_{200c} / r_s > 0`.

    Returns
    -------
    float
        Enclosed mass :math:`M(<r)` [:math:`M_\\odot`].
    """
    r = _validate_non_negative(r_kpc, "r_kpc")
    m200c = _validate_positive(m200c_msun, "m200c_msun")
    r200c = _validate_positive(r200c_kpc, "r200c_kpc")
    c = _validate_positive(concentration, "concentration")

    if r == 0.0:
        return 0.0
    x = (r / r200c) * c
    return m200c * (nfw_f(x) / nfw_f(c))


def nfw_circular_velocity_kms(
    r_kpc: float,
    m200c_msun: float,
    r200c_kpc: float,
    concentration: float,
) -> float:
    """NFW circular velocity :math:`v_c(r) = \\sqrt{G M(<r) / r}` in :math:`\\mathrm{km\\,s^{-1}}`.

    At :math:`r = 0`, :math:`M(<r) \\propto r^2`, so :math:`v_c(0) = 0`.

    Parameters
    ----------
    r_kpc:
        Galactocentric radius :math:`r \\ge 0` [kpc].
    m200c_msun:
        Halo mass :math:`M_{200c} > 0` [:math:`M_\\odot`].
    r200c_kpc:
        Halo virial radius :math:`R_{200c} > 0` [kpc].
    concentration:
        NFW concentration :math:`c = R_{200c} / r_s > 0`.

    Returns
    -------
    float
        Circular velocity :math:`v_c(r)` [:math:`\\mathrm{km\\,s^{-1}}`].
    """
    r = _validate_non_negative(r_kpc, "r_kpc")
    m200c = _validate_positive(m200c_msun, "m200c_msun")
    r200c = _validate_positive(r200c_kpc, "r200c_kpc")
    c = _validate_positive(concentration, "concentration")

    if r == 0.0:
        return 0.0
    m_enc = nfw_enclosed_mass_msun(r, m200c, r200c, c)
    return math.sqrt(G_KPC_KMS2_MSUN * m_enc / r)


def nfw_escape_velocity_kms(
    r_kpc: float,
    m200c_msun: float,
    r200c_kpc: float,
    concentration: float,
) -> float:
    """NFW escape velocity :math:`v_{\\mathrm{esc}}(r) = \\sqrt{-2\\Phi(r)}` in :math:`\\mathrm{km\\,s^{-1}}`.

    Uses the untruncated NFW gravitational potential with :math:`\\Phi(\\infty) = 0`:

    .. math::
        \\Phi(r) = -\\frac{G M_{200c}}{r_s f(c)} \\frac{\\ln(1 + x)}{x}, \\qquad x = \\frac{r}{r_s}.

    At :math:`r = 0`, :math:`\\lim_{x \\to 0^+} \\ln(1+x)/x = 1`, yielding a finite central
    escape velocity :math:`v_{\\mathrm{esc}}(0) = \\sqrt{2 G M_{200c} / (r_s f(c))}`.

    Parameters
    ----------
    r_kpc:
        Galactocentric radius :math:`r \\ge 0` [kpc].
    m200c_msun:
        Halo mass :math:`M_{200c} > 0` [:math:`M_\\odot`].
    r200c_kpc:
        Halo virial radius :math:`R_{200c} > 0` [kpc].
    concentration:
        NFW concentration :math:`c = R_{200c} / r_s > 0`.

    Returns
    -------
    float
        Escape velocity :math:`v_{\\mathrm{esc}}(r)` [:math:`\\mathrm{km\\,s^{-1}}`].
    """
    r = _validate_non_negative(r_kpc, "r_kpc")
    m200c = _validate_positive(m200c_msun, "m200c_msun")
    r200c = _validate_positive(r200c_kpc, "r200c_kpc")
    c = _validate_positive(concentration, "concentration")

    r_s = r200c / c
    x = (r / r200c) * c
    log_over_x = 1.0 if x == 0.0 else (math.log1p(x) / x)
    v_esc_sq = (2.0 * G_KPC_KMS2_MSUN * m200c / (r_s * nfw_f(c))) * log_over_x
    return math.sqrt(v_esc_sq)


def nfw_v_max_kms(
    m200c_msun: float,
    r200c_kpc: float,
    concentration: float,
) -> float:
    """Maximum NFW circular velocity :math:`v_{\\max}` in :math:`\\mathrm{km\\,s^{-1}}`.

    Evaluated at the exact peak radius :math:`r_{\\max} = x_{\\max} r_s` where
    :math:`x_{\\max} \\approx 2.162581587` solves
    :math:`\\ln(1 + x) = x(1 + 2x) / (1 + x)^2`.

    Parameters
    ----------
    m200c_msun:
        Halo mass :math:`M_{200c} > 0` [:math:`M_\\odot`].
    r200c_kpc:
        Halo virial radius :math:`R_{200c} > 0` [kpc].
    concentration:
        NFW concentration :math:`c = R_{200c} / r_s > 0`.

    Returns
    -------
    float
        Peak circular velocity :math:`v_{\\max}` [:math:`\\mathrm{km\\,s^{-1}}`].
    """
    m200c = _validate_positive(m200c_msun, "m200c_msun")
    r200c = _validate_positive(r200c_kpc, "r200c_kpc")
    c = _validate_positive(concentration, "concentration")

    r_s = r200c / c
    return math.sqrt((G_KPC_KMS2_MSUN * m200c / (r_s * nfw_f(c))) * (nfw_f(NFW_X_MAX) / NFW_X_MAX))


# ---------------------------------------------------------------------------
# Hernquist (1990) stellar bulge / galaxy profile
# ---------------------------------------------------------------------------


def hernquist_density_msun_kpc3(
    r_kpc: float,
    m_total_msun: float,
    a_kpc: float,
) -> float:
    """Hernquist (1990) 3D mass density :math:`\\rho(r)` in :math:`M_\\odot\\,\\mathrm{kpc}^{-3}`.

    .. math::
        \\rho(r) = \\frac{M_{\\mathrm{tot}}}{2\\pi} \\frac{a}{r (r + a)^3}.

    Parameters
    ----------
    r_kpc:
        Galactocentric radius :math:`r > 0` [kpc].
    m_total_msun:
        Total stellar / bulge mass :math:`M_{\\mathrm{tot}} > 0` [:math:`M_\\odot`].
    a_kpc:
        Hernquist scale length :math:`a > 0` [kpc].

    Returns
    -------
    float
        Mass density :math:`\\rho(r)` [:math:`M_\\odot\\,\\mathrm{kpc}^{-3}`].
    """
    r = _validate_positive(r_kpc, "r_kpc")
    m_tot = _validate_positive(m_total_msun, "m_total_msun")
    a = _validate_positive(a_kpc, "a_kpc")

    r_plus_a = r + a
    return ((((m_tot / (2.0 * math.pi)) * (a / r)) / r_plus_a) / r_plus_a) / r_plus_a


def hernquist_enclosed_mass_msun(
    r_kpc: float,
    m_total_msun: float,
    a_kpc: float,
) -> float:
    """Hernquist (1990) enclosed mass :math:`M(<r)` in :math:`M_\\odot`.

    .. math::
        M(<r) = M_{\\mathrm{tot}} \\frac{r^2}{(r + a)^2}.

    Has exact half-mass radius :math:`r_{1/2} = (1 + \\sqrt{2}) a`.

    Parameters
    ----------
    r_kpc:
        Galactocentric radius :math:`r \\ge 0` [kpc].
    m_total_msun:
        Total stellar / bulge mass :math:`M_{\\mathrm{tot}} > 0` [:math:`M_\\odot`].
    a_kpc:
        Hernquist scale length :math:`a > 0` [kpc].

    Returns
    -------
    float
        Enclosed mass :math:`M(<r)` [:math:`M_\\odot`].
    """
    r = _validate_non_negative(r_kpc, "r_kpc")
    m_tot = _validate_positive(m_total_msun, "m_total_msun")
    a = _validate_positive(a_kpc, "a_kpc")

    if r == 0.0:
        return 0.0
    frac = r / (r + a)
    return m_tot * frac * frac


# ---------------------------------------------------------------------------
# Cavaliere & Fusco-Femiano (1976) beta-model ICM/CGM gas profile
# ---------------------------------------------------------------------------


def beta_model_ne_cm3(
    r_kpc: float,
    n0_cm3: float,
    r_core_kpc: float,
    beta: float = DEFAULT_BETA,
) -> float:
    """Cavaliere & Fusco-Femiano (1976) 3D electron number density :math:`n_e(r)` in :math:`\\mathrm{cm}^{-3}`.

    .. math::
        n_e(r) = n_0 \\left[1 + \\left(\\frac{r}{r_c}\\right)^2\\right]^{-3\\beta / 2}.

    Parameters
    ----------
    r_kpc:
        Cluster / halo radius :math:`r \\ge 0` [kpc].
    n0_cm3:
        Central electron number density :math:`n_0 > 0` [:math:`\\mathrm{cm}^{-3}`].
    r_core_kpc:
        Core radius :math:`r_c > 0` [kpc].
    beta:
        Slope parameter :math:`\\beta > 0` (default :math:`2/3`).

    Returns
    -------
    float
        Electron density :math:`n_e(r)` [:math:`\\mathrm{cm}^{-3}`].
    """
    r = _validate_non_negative(r_kpc, "r_kpc")
    n0 = _validate_positive(n0_cm3, "n0_cm3")
    r_c = _validate_positive(r_core_kpc, "r_core_kpc")
    beta_val = _validate_positive(beta, "beta")

    if r == 0.0:
        return n0
    u = r / r_c
    return n0 * math.exp(-1.5 * beta_val * _log1p_square(u))


def beta_model_projected_sb_ratio(
    b_kpc: float,
    r_core_kpc: float,
    beta: float = DEFAULT_BETA,
) -> float:
    """Abel-projected X-ray surface brightness ratio :math:`S_X(b) / S_X(0)` for an isothermal :math:`\\beta`-model.

    For bremsstrahlung emissivity :math:`\\epsilon_X(r) \\propto n_e^2(r)`, the
    line-of-sight Abel projection converges for :math:`\\beta > 1/6` and gives:

    .. math::
        \\frac{S_X(b)}{S_X(0)} = \\left[1 + \\left(\\frac{b}{r_c}\\right)^2\\right]^{1/2 - 3\\beta}.

    Parameters
    ----------
    b_kpc:
        Projected impact parameter :math:`b \\ge 0` [kpc].
    r_core_kpc:
        Core radius :math:`r_c > 0` [kpc].
    beta:
        Slope parameter :math:`\\beta > 1/6` (default :math:`2/3`).

    Returns
    -------
    float
        Normalized projected surface brightness :math:`S_X(b) / S_X(0) \\in (0, 1]`.
    """
    b = _validate_non_negative(b_kpc, "b_kpc")
    r_c = _validate_positive(r_core_kpc, "r_core_kpc")
    beta_val = _validate_positive(beta, "beta")
    if beta_val <= _BETA_PROJECTION_MIN:
        raise ValueError(
            f"beta must be strictly greater than 1/6 for Abel projection convergence, got {beta!r}"
        )

    if b == 0.0:
        return 1.0
    u = b / r_c
    return math.exp((0.5 - 3.0 * beta_val) * _log1p_square(u))
