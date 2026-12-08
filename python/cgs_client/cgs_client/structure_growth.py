"""Pure-Python cosmological linear structure growth and halo mass function utilities.

Zero-dependency, offline utilities for evaluating evolving flat-:math:`\\Lambda`CDM
density parameters, the Carroll, Press & Turner (1992) linear growth factor,
the Linder (2005) linear growth rate, the spherical top-hat Fourier window
function, and the Press & Schechter (1974) and Sheth & Tormen (1999) halo mass
function multiplicities without requiring ``astropy`` or ``scipy``.

References
----------
- Planck Collaboration VI (2020), A&A, 641, A6, Table 2
  (:math:`\\Omega_{m,0} = 0.3111`, :math:`\\Omega_{\\Lambda,0} = 0.6889`).
- Carroll, S. M., Press, W. H., & Turner, E. L. (1992), ARA&A, 30, 499, Eq. 29
  (linear growth suppression factor :math:`g(z)` and linear growth factor :math:`D(z)`).
- Linder, E. V. (2005), Phys. Rev. D, 72, 043529
  (linear growth rate parameterization :math:`f(z) = \\Omega_m(z)^\\gamma`).
- Peebles, P. J. E. (1980), *The Large-Scale Structure of the Universe*
  (spherical top-hat Fourier window function :math:`W(x)`).
- Press, W. H., & Schechter, P. (1974), ApJ, 187, 425
  (spherical-collapse halo multiplicity function :math:`f_{\\mathrm{PS}}(\\sigma)`).
- Sheth, R. K., & Tormen, G. (1999), MNRAS, 308, 119
  (ellipsoidal-collapse halo multiplicity function :math:`f_{\\mathrm{ST}}(\\sigma)`).
"""

from __future__ import annotations

import math
import numbers
from typing import Any

__all__ = [
    "DEFAULT_DELTA_C",
    "DEFAULT_GAMMA_LINDER",
    "DEFAULT_OMEGA_LAMBDA0",
    "DEFAULT_OMEGA_M0",
    "SHETH_TORMEN_A",
    "SHETH_TORMEN_A_SMALL",
    "SHETH_TORMEN_P",
    "growth_rate_f",
    "linear_growth_factor_cpt92",
    "omega_lambda_of_z",
    "omega_m_of_z",
    "press_schechter_multiplicity",
    "sheth_tormen_multiplicity",
    "tophat_window_fourier",
]

#: Default Planck 2018 present-day matter density parameter (TT,TE,EE+lowE+lensing+BAO).
DEFAULT_OMEGA_M0: float = 0.3111

#: Default Planck 2018 present-day dark energy density parameter (1 - Omega_m0).
DEFAULT_OMEGA_LAMBDA0: float = 0.6889

#: Default Linder (2005) growth index for flat Lambda-CDM (w = -1).
DEFAULT_GAMMA_LINDER: float = 0.55

#: Spherical-collapse linear overdensity threshold delta_c = (3/5)(3*pi/2)^(2/3).
DEFAULT_DELTA_C: float = 1.686

#: Sheth & Tormen (1999) multiplicity normalization parameter A.
SHETH_TORMEN_A: float = 0.3222

#: Sheth & Tormen (1999) ellipsoidal-collapse barrier scaling parameter a.
SHETH_TORMEN_A_SMALL: float = 0.707

#: Sheth & Tormen (1999) ellipsoidal-collapse shape parameter p.
SHETH_TORMEN_P: float = 0.3

#: Flatness tolerance |omega_m0 + omega_lambda0 - 1| matching cosmology_utils.py.
_FLATNESS_TOL: float = 1.0e-3

#: Cutoff |x| below which tophat_window_fourier uses its exact 4th-order Taylor series.
_TOPHAT_TAYLOR_THRESHOLD: float = 1.0e-2

#: Precomputed sqrt(2 / pi) for Press-Schechter and Sheth-Tormen multiplicities.
_SQRT_2_OVER_PI: float = math.sqrt(2.0 / math.pi)

#: Cutoff in peak height nu above which exp(-nu^2 / 2) underflows to 0.0 in float64.
_EXP_UNDERFLOW_NU: float = 40.0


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


def _validate_flat_density_params(omega_m0: float, omega_lambda0: float) -> tuple[float, float]:
    om0 = _validate_positive(omega_m0, "omega_m0")
    ol0 = _validate_non_negative(omega_lambda0, "omega_lambda0")
    if abs((om0 + ol0) - 1.0) > _FLATNESS_TOL:
        raise ValueError(
            f"flat Lambda-CDM requires |omega_m0 + omega_lambda0 - 1| <= {_FLATNESS_TOL:g}, "
            f"got omega_m0={om0!r}, omega_lambda0={ol0!r} (sum={om0 + ol0!r})"
        )
    return om0, ol0


def _density_params_at_z(
    z_val: float,
    om0: float,
    ol0: float,
) -> tuple[float, float]:
    """Return ``(Omega_m(z), Omega_Lambda(z))`` for validated flat-LCDM inputs."""
    if ol0 == 0.0:
        return 1.0, 0.0
    if 3.0 * math.log1p(z_val) > 700.0:
        return 1.0, 0.0
    zp1 = 1.0 + z_val
    m_term = om0 * zp1 * zp1 * zp1
    e2 = m_term + ol0
    return m_term / e2, ol0 / e2


def _cpt92_growth_suppression(om_z: float, ol_z: float) -> float:
    """Carroll, Press & Turner (1992, Eq. 29) growth suppression factor :math:`g(z)`."""
    denom = (
        math.pow(om_z, 4.0 / 7.0)
        - ol_z
        + (1.0 + 0.5 * om_z) * (1.0 + ol_z / 70.0)
    )
    return 2.5 * om_z / denom


def omega_m_of_z(
    redshift: float,
    *,
    omega_m0: float = DEFAULT_OMEGA_M0,
    omega_lambda0: float = DEFAULT_OMEGA_LAMBDA0,
) -> float:
    """Evolving flat-:math:`\\Lambda`CDM matter density parameter :math:`\\Omega_m(z)`.

    Evaluates

    .. math::
        \\Omega_m(z) = \\frac{\\Omega_{m,0}(1 + z)^3}{\\Omega_{m,0}(1 + z)^3 + \\Omega_{\\Lambda,0}}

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
        Dimensionless matter density parameter :math:`\\Omega_m(z) \\in (0, 1]`.
    """
    z_val = _validate_non_negative(redshift, "redshift")
    om0, ol0 = _validate_flat_density_params(omega_m0, omega_lambda0)
    om_z, _ = _density_params_at_z(z_val, om0, ol0)
    return om_z


def omega_lambda_of_z(
    redshift: float,
    *,
    omega_m0: float = DEFAULT_OMEGA_M0,
    omega_lambda0: float = DEFAULT_OMEGA_LAMBDA0,
) -> float:
    """Evolving flat-:math:`\\Lambda`CDM dark energy density parameter :math:`\\Omega_\\Lambda(z)`.

    Evaluates

    .. math::
        \\Omega_\\Lambda(z) = \\frac{\\Omega_{\\Lambda,0}}{\\Omega_{m,0}(1 + z)^3 + \\Omega_{\\Lambda,0}}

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
        Dimensionless dark energy density parameter :math:`\\Omega_\\Lambda(z) \\in [0, 1)`.
    """
    z_val = _validate_non_negative(redshift, "redshift")
    om0, ol0 = _validate_flat_density_params(omega_m0, omega_lambda0)
    _, ol_z = _density_params_at_z(z_val, om0, ol0)
    return ol_z


def linear_growth_factor_cpt92(
    redshift: float,
    *,
    omega_m0: float = DEFAULT_OMEGA_M0,
    omega_lambda0: float = DEFAULT_OMEGA_LAMBDA0,
    normalized_z0: bool = True,
) -> float:
    """Carroll, Press & Turner (1992, Eq. 29) linear growth factor :math:`D(z)`.

    Computes the linear perturbation growth factor using the Carroll, Press &
    Turner (1992, ARA&A, 30, 499, Eq. 29) approximation:

    .. math::
        g(z) = \\frac{5}{2}\\Omega_m(z)
        \\left[
            \\Omega_m(z)^{4/7} - \\Omega_\\Lambda(z)
            + \\left(1 + \\frac{\\Omega_m(z)}{2}\\right)
              \\left(1 + \\frac{\\Omega_\\Lambda(z)}{70}\\right)
        \\right]^{-1}

    With ``normalized_z0=True`` (default), returns :math:`D(z) = g(z) / [g(0)(1 + z)]`
    so that :math:`D(0) = 1.0`. With ``normalized_z0=False``, returns
    :math:`D(z) = g(z) / (1 + z)`, which approaches :math:`(1 + z)^{-1}` in the
    matter-dominated high-redshift regime. In the Einstein-de Sitter limit
    (:math:`\\Omega_{m,0} = 1, \\Omega_{\\Lambda,0} = 0`), :math:`g(z) = 1` and
    :math:`D(z) = (1 + z)^{-1}` exactly for both normalizations.

    Parameters
    ----------
    redshift:
        Cosmological redshift :math:`z \\ge 0`.
    omega_m0:
        Present-day matter density parameter :math:`\\Omega_{m,0} > 0`.
    omega_lambda0:
        Present-day dark energy density parameter :math:`\\Omega_{\\Lambda,0} \\ge 0`.
    normalized_z0:
        If ``True`` (default), normalize so that :math:`D(0) = 1.0`.

    Returns
    -------
    float
        Linear growth factor :math:`D(z) > 0`.
    """
    z_val = _validate_non_negative(redshift, "redshift")
    om0, ol0 = _validate_flat_density_params(omega_m0, omega_lambda0)
    if not isinstance(normalized_z0, bool):
        raise ValueError(
            f"normalized_z0 must be a bool, got {type(normalized_z0).__name__}"
        )

    om_z, ol_z = _density_params_at_z(z_val, om0, ol0)
    g_z = _cpt92_growth_suppression(om_z, ol_z)
    d_unnorm = g_z / (1.0 + z_val)
    if not normalized_z0:
        return d_unnorm

    om_0, ol_0 = _density_params_at_z(0.0, om0, ol0)
    g_0 = _cpt92_growth_suppression(om_0, ol_0)
    return d_unnorm / g_0


def growth_rate_f(
    redshift: float,
    *,
    omega_m0: float = DEFAULT_OMEGA_M0,
    omega_lambda0: float = DEFAULT_OMEGA_LAMBDA0,
    gamma_linder: float = DEFAULT_GAMMA_LINDER,
) -> float:
    """Linder (2005) linear growth rate :math:`f(z) = d\\ln D / d\\ln a \\approx \\Omega_m(z)^\\gamma`.

    Parameters
    ----------
    redshift:
        Cosmological redshift :math:`z \\ge 0`.
    omega_m0:
        Present-day matter density parameter :math:`\\Omega_{m,0} > 0`.
    omega_lambda0:
        Present-day dark energy density parameter :math:`\\Omega_{\\Lambda,0} \\ge 0`.
    gamma_linder:
        Growth index :math:`\\gamma > 0` (default ``0.55`` for flat :math:`\\Lambda`CDM).

    Returns
    -------
    float
        Linear growth rate :math:`f(z) \\in (0, 1]`.
    """
    z_val = _validate_non_negative(redshift, "redshift")
    om0, ol0 = _validate_flat_density_params(omega_m0, omega_lambda0)
    gamma = _validate_positive(gamma_linder, "gamma_linder")
    om_z, _ = _density_params_at_z(z_val, om0, ol0)
    return math.pow(om_z, gamma)


def tophat_window_fourier(x: float) -> float:
    """Spherical top-hat window function in Fourier space :math:`W(x)`.

    Evaluates

    .. math::
        W(x) = \\frac{3(\\sin x - x \\cos x)}{x^3}

    using the exact Taylor expansion :math:`1 - x^2 / 10 + x^4 / 280` for
    :math:`|x| < 10^{-2}` to eliminate catastrophic cancellation near :math:`x = 0`.

    Parameters
    ----------
    x:
        Dimensionless wavenumber-radius product :math:`x = k R` (any finite real).

    Returns
    -------
    float
        Fourier-space spherical top-hat filter value :math:`W(x)` with :math:`W(0) = 1`.
    """
    x_val = _require_finite_float(x, "x")
    abs_x = abs(x_val)
    if abs_x < _TOPHAT_TAYLOR_THRESHOLD:
        x2 = x_val * x_val
        return 1.0 - x2 / 10.0 + (x2 * x2) / 280.0
    if abs_x > 1.0e100:
        if abs_x > 1.0e154:
            return 0.0
        return 3.0 * (math.sin(x_val) / x_val - math.cos(x_val)) / (x_val * x_val)
    return 3.0 * (math.sin(x_val) - x_val * math.cos(x_val)) / (x_val * x_val * x_val)


def press_schechter_multiplicity(
    sigma: float,
    *,
    delta_c: float = DEFAULT_DELTA_C,
) -> float:
    """Press & Schechter (1974) halo mass function multiplicity :math:`f_{\\mathrm{PS}}(\\sigma)`.

    Evaluates

    .. math::
        f_{\\mathrm{PS}}(\\sigma)
        = \\sqrt{\\frac{2}{\\pi}} \\frac{\\delta_c}{\\sigma}
          \\exp\\left(-\\frac{\\delta_c^2}{2 \\sigma^2}\\right)

    Normalized such that
    :math:`\\int_0^\\infty f_{\\mathrm{PS}}(\\sigma)\\, d\\ln\\sigma^{-1} = 1`.

    Parameters
    ----------
    sigma:
        RMS linear density fluctuation :math:`\\sigma(M, z) > 0`.
    delta_c:
        Linear spherical-collapse overdensity threshold :math:`\\delta_c > 0`
        (default ``1.686``).

    Returns
    -------
    float
        Press-Schechter multiplicity :math:`f_{\\mathrm{PS}}(\\sigma) \\ge 0`.
    """
    sigma_val = _validate_positive(sigma, "sigma")
    dc_val = _validate_positive(delta_c, "delta_c")
    nu = dc_val / sigma_val
    if nu >= _EXP_UNDERFLOW_NU:
        return 0.0
    return _SQRT_2_OVER_PI * nu * math.exp(-0.5 * nu * nu)


def sheth_tormen_multiplicity(
    sigma: float,
    *,
    delta_c: float = DEFAULT_DELTA_C,
    a_st: float = SHETH_TORMEN_A,
    a_small: float = SHETH_TORMEN_A_SMALL,
    p_st: float = SHETH_TORMEN_P,
) -> float:
    """Sheth & Tormen (1999, MNRAS 308, 119) ellipsoidal-collapse multiplicity :math:`f_{\\mathrm{ST}}(\\sigma)`.

    Evaluates

    .. math::
        f_{\\mathrm{ST}}(\\sigma)
        = A \\sqrt{\\frac{2 a}{\\pi}}
          \\left[1 + \\left(\\frac{\\sigma^2}{a \\delta_c^2}\\right)^p\\right]
          \\frac{\\delta_c}{\\sigma}
          \\exp\\left(-\\frac{a \\delta_c^2}{2 \\sigma^2}\\right)

    Reduces identically to :func:`press_schechter_multiplicity` when
    ``a_st=0.5``, ``a_small=1.0``, and ``p_st=0.0``.

    Parameters
    ----------
    sigma:
        RMS linear density fluctuation :math:`\\sigma(M, z) > 0`.
    delta_c:
        Linear collapse overdensity threshold :math:`\\delta_c > 0` (default ``1.686``).
    a_st:
        Overall normalization :math:`A > 0` (default ``0.3222``).
    a_small:
        Barrier scaling parameter :math:`a > 0` (default ``0.707``).
    p_st:
        Shape parameter :math:`0 \\le p < 0.5` (default ``0.3``).

    Returns
    -------
    float
        Sheth-Tormen multiplicity :math:`f_{\\mathrm{ST}}(\\sigma) \\ge 0`.
    """
    sigma_val = _validate_positive(sigma, "sigma")
    dc_val = _validate_positive(delta_c, "delta_c")
    a_norm = _validate_positive(a_st, "a_st")
    a_bar = _validate_positive(a_small, "a_small")
    p_val = _validate_non_negative(p_st, "p_st")
    if p_val >= 0.5:
        raise ValueError(f"p_st must be strictly less than 0.5, got {p_st!r}")

    sqrt_a_nu = math.sqrt(a_bar) * (dc_val / sigma_val)
    if sqrt_a_nu >= _EXP_UNDERFLOW_NU:
        return 0.0

    # Algebraically identical to (1 + sqrt_a_nu^(-2p)) * sqrt_a_nu without tiny-x overflow.
    poly_term = sqrt_a_nu + math.pow(sqrt_a_nu, 1.0 - 2.0 * p_val)
    return a_norm * _SQRT_2_OVER_PI * poly_term * math.exp(-0.5 * sqrt_a_nu * sqrt_a_nu)
