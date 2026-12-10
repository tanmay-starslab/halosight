"""Pure-Python galaxy-galaxy weak lensing Delta-Sigma & shear-noise utilities.

Zero-dependency, offline utilities implementing canonical galaxy-galaxy weak
gravitational lensing observables and survey shape-noise forecasts without
requiring ``astropy`` or ``scipy``:

- **Singular Isothermal Sphere (SIS)** excess surface mass density
  :math:`\\Delta\\Sigma_{\\mathrm{SIS}}(R) = \\Sigma_{\\mathrm{SIS}}(R) =
  \\sigma_v^2 / (2 G R)` in :math:`M_\\odot\\,\\mathrm{pc}^{-2}`.
- **Navarro-Frenk-White (NFW)** analytical excess surface mass density
  :math:`\\Delta\\Sigma(R) = \\bar{\\Sigma}(<R) - \\Sigma(R)` in
  :math:`M_\\odot\\,\\mathrm{pc}^{-2}` (Wright & Brainerd 2000), with smooth
  Taylor expansion across the removable singularity at :math:`x = R / r_s = 1`
  and cancellation-free small-:math:`x` evaluation.
- **Reduced shear** :math:`g = \\gamma_t / (1 - \\kappa)` with pole guard at
  :math:`\\kappa = 1`.
- **Tangential shear** :math:`\\gamma_t = \\Delta\\Sigma / \\Sigma_{\\mathrm{crit}}`.
- **Shape-noise uncertainty**
  :math:`\\sigma_{\\Delta\\Sigma} = \\Sigma_{\\mathrm{crit}} \\sigma_e /
  \\sqrt{N_{\\mathrm{pairs}}}` for Rubin/Euclid/Roman galaxy-galaxy lensing
  signal-to-noise forecasts.

All physical constants follow CODATA 2018 / SI 2019 and IAU 2015 conventions,
matching ``cgs_client.halo_profiles`` and ``cgs_client.gravitational_lensing``.

References
----------
- Wright, C. O., & Brainerd, T. G. (2000), ApJ, 534, 34 (analytic NFW
  projected surface mass density and tangential shear).
- Bartelmann, M., & Schneider, P. (2001), Phys. Rep., 340, 291 (weak
  gravitational lensing formalism and reduced shear).
- Mandelbaum, R., Seljak, U., Kauffmann, G., Hirata, C. M., & Brinkmann, J.
  (2006), MNRAS, 368, 715 (galaxy-galaxy lensing :math:`\\Delta\\Sigma(R)`
  measurements and shape-noise estimators).
"""

from __future__ import annotations

import math
import numbers
from typing import Any

__all__ = [
    "G_KPC_KMS2_MSUN",
    "PC2_PER_KPC2",
    "PC_PER_KPC",
    "nfw_excess_surface_density_msun_pc2",
    "reduced_shear",
    "shape_noise_delta_sigma_err_msun_pc2",
    "sis_excess_surface_density_msun_pc2",
    "tangential_shear_from_delta_sigma",
]

#: Gravitational constant G in kpc (km/s)^2 Msun^-1 (IAU 2015 / CODATA),
#: matching ``cgs_client.halo_profiles.G_KPC_KMS2_MSUN`` and
#: ``cgs_client.gravitational_lensing.G_KPC_KMS2_MSUN``.
G_KPC_KMS2_MSUN: float = 4.300_917_270_036_28e-6

#: Parsecs per kiloparsec.
PC_PER_KPC: float = 1_000.0

#: Square parsecs per square kiloparsec (1 kpc^2 = 10^6 pc^2).
PC2_PER_KPC2: float = 1_000_000.0

#: Threshold in |x^2 - 1| below which NFW Delta-Sigma uses an exact-to-float64
#: Taylor series around the removable singularity at x = 1.
_NFW_UNITY_U_THRESHOLD: float = 1.0e-2

#: Small-x threshold below which log1p(-y)/(-y) uses a cubic series in
#: _nfw_mean_sigma_unit to avoid underflow/cancellation.
_NFW_SMALL_X_THRESHOLD: float = 1.0e-6

#: Tolerance around kappa = 1 where reduced shear g = gamma_t / (1 - kappa)
#: has a pole and is guarded against division by zero / cancellation.
_REDUCED_SHEAR_POLE_TOL: float = 1.0e-12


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


def _validate_positive_int(value: Any, name: str) -> int:
    if _is_bool_like(value) or not isinstance(value, numbers.Integral):
        raise ValueError(f"{name} must be a strictly positive integer, got {type(value).__name__}")
    out = int(value)
    if out <= 0:
        raise ValueError(f"{name} must be strictly positive, got {value!r}")
    return out


def _nfw_f_c(c: float) -> float:
    """Dimensionless NFW mass function f(c) = ln(1 + c) - c / (1 + c)."""
    if c < 1.0e-4:
        return (c * c) * (
            0.5 - c * (2.0 / 3.0 - c * (0.75 - c * (0.8 - c * (5.0 / 6.0))))
        )
    return math.log1p(c) - c / (1.0 + c)


def _nfw_f_series(u: float) -> float:
    """Taylor series for F(x) = sum_{k>=0} (-u)^k / (2k + 1), where u = x^2 - 1."""
    w = -u
    acc = 0.0
    for k in range(8, -1, -1):
        acc = acc * w + (1.0 / (2 * k + 1))
    return acc


def _nfw_one_minus_f_over_u_series(u: float) -> float:
    """Taylor series for (1 - F(x)) / u = sum_{k>=0} (-u)^k / (2k + 3), u = x^2 - 1."""
    w = -u
    acc = 0.0
    for k in range(8, -1, -1):
        acc = acc * w + (1.0 / (2 * k + 3))
    return acc


def _nfw_f_and_sigma_unit(x: float) -> tuple[float, float]:
    """Return ``(F(x), Sigma(x) / (r_s * rho_s))`` for dimensionless radius ``x > 0``."""
    u = (x - 1.0) * (x + 1.0)
    if abs(u) < _NFW_UNITY_U_THRESHOLD:
        return _nfw_f_series(u), 2.0 * _nfw_one_minus_f_over_u_series(u)
    if x < 1.0:
        s = math.sqrt(-u)
        f_val = math.acosh(1.0 / x) / s
        return f_val, 2.0 * (f_val - 1.0) / (-u)
    t = math.sqrt(u)
    f_val = math.atan(t) / t
    return f_val, 2.0 * (1.0 - f_val) / u


def _nfw_mean_sigma_unit(x: float, f_val: float) -> float:
    """Return ``bar_Sigma(< x) / (r_s * rho_s) = (4 / x^2) * [ln(x/2) + F(x)]``.

    Uses an exact algebraic reorganization for ``x < 1`` away from ``x = 1`` so
    the logarithmic divergence in ``ln(x/2)`` and ``F(x)`` cancels analytically
    as ``x -> 0+``.
    """
    u = (x - 1.0) * (x + 1.0)
    if x < 1.0 and abs(u) >= _NFW_UNITY_U_THRESHOLD:
        s = math.sqrt(-u)
        one_plus_s = 1.0 + s
        term_log = math.log(2.0 / x) / (s * one_plus_s)
        y = (x * x) / (2.0 * one_plus_s)
        if x < _NFW_SMALL_X_THRESHOLD:
            term_corr = -(1.0 + y * (0.5 + y / 3.0)) / (2.0 * s * one_plus_s)
        else:
            term_corr = math.log1p(-y) / (s * x * x)
        return 4.0 * (term_log + term_corr)
    return (4.0 / (x * x)) * (math.log(0.5 * x) + f_val)


def sis_excess_surface_density_msun_pc2(
    r_kpc: float,
    sigma_v_kms: float,
) -> float:
    """Excess surface mass density :math:`\\Delta\\Sigma(R)` of a Singular Isothermal Sphere.

    For an SIS halo with 1D line-of-sight velocity dispersion :math:`\\sigma_v`,
    the projected surface mass density is
    :math:`\\Sigma_{\\mathrm{SIS}}(R) = \\sigma_v^2 / (2 G R)` and the mean
    enclosed surface density is :math:`\\bar{\\Sigma}(<R) = 2 \\Sigma(R)`, so

    .. math::
        \\Delta\\Sigma_{\\mathrm{SIS}}(R)
        = \\bar{\\Sigma}(<R) - \\Sigma(R)
        = \\Sigma_{\\mathrm{SIS}}(R)
        = \\frac{\\sigma_v^2}{2 G R}
        \\quad [M_\\odot\\,\\mathrm{pc}^{-2}].

    Parameters
    ----------
    r_kpc : float
        Projected radius :math:`R` in kpc (:math:`> 0`).
    sigma_v_kms : float
        One-dimensional velocity dispersion :math:`\\sigma_v` in
        :math:`\\mathrm{km\\,s^{-1}}` (:math:`> 0`).

    Returns
    -------
    float
        Excess surface mass density :math:`\\Delta\\Sigma_{\\mathrm{SIS}}(R)` in
        :math:`M_\\odot\\,\\mathrm{pc}^{-2}`.
    """
    r = _validate_positive(r_kpc, "r_kpc")
    sigma_v = _validate_positive(sigma_v_kms, "sigma_v_kms")
    sigma_kpc2 = (sigma_v * sigma_v) / (2.0 * G_KPC_KMS2_MSUN * r)
    out = sigma_kpc2 / PC2_PER_KPC2
    if not math.isfinite(out):
        raise ValueError(
            f"sis_excess_surface_density_msun_pc2 overflowed for r_kpc={r!r}, sigma_v_kms={sigma_v!r}"
        )
    return out


def nfw_excess_surface_density_msun_pc2(
    r_kpc: float,
    m200c_msun: float,
    r200c_kpc: float,
    concentration: float,
) -> float:
    """Analytic NFW excess surface mass density :math:`\\Delta\\Sigma(R)`.

    Implements Wright & Brainerd (2000, ApJ, 534, 34, Eqs. 13–16):

    .. math::
        \\Delta\\Sigma(R) = \\bar{\\Sigma}(<R) - \\Sigma(R)
        = r_s \\rho_s \\left[
            \\frac{4}{x^2}\\left(\\ln\\frac{x}{2} + F(x)\\right)
            - \\frac{2(1 - F(x))}{x^2 - 1}
        \\right],

    where :math:`r_s = R_{200c} / c`, :math:`x = R / r_s`,
    :math:`\\rho_s = M_{200c} / (4\\pi r_s^3 f(c))`,
    :math:`f(c) = \\ln(1 + c) - c / (1 + c)`, and

    .. math::
        F(x) = \\begin{cases}
            \\operatorname{arccosh}(1 / x) / \\sqrt{1 - x^2}, & 0 < x < 1, \\\\
            1, & x = 1, \\\\
            \\arctan(\\sqrt{x^2 - 1}) / \\sqrt{x^2 - 1}, & x > 1.
        \\end{cases}

    Note that :math:`\\operatorname{arccosh}(1/x) =
    2\\operatorname{arctanh}\\sqrt{(1-x)/(1+x)}` for :math:`0 < x < 1`, and the
    :math:`\\operatorname{arccosh}` form preserves full float64 precision as
    :math:`x \\to 0^+`. Uses an eighth-order Taylor expansion in :math:`u = x^2 - 1` for
    :math:`|x^2 - 1| < 10^{-2}` to evaluate smoothly across the removable
    singularity at :math:`x = 1`, where
    :math:`\\Delta\\Sigma(r_s) = r_s \\rho_s (\\frac{10}{3} + 4\\ln\\frac{1}{2})`,
    and cancellation-free evaluation as :math:`x \\to 0^+`
    (:math:`\\Delta\\Sigma(R) \\to r_s \\rho_s`).

    Parameters
    ----------
    r_kpc : float
        Projected radius :math:`R` in kpc (:math:`> 0`).
    m200c_msun : float
        Halo mass :math:`M_{200c}` in solar masses (:math:`> 0`).
    r200c_kpc : float
        Halo virial radius :math:`R_{200c}` in kpc (:math:`> 0`).
    concentration : float
        NFW concentration :math:`c = R_{200c} / r_s` (:math:`> 0`).

    Returns
    -------
    float
        Excess surface mass density :math:`\\Delta\\Sigma(R)` in
        :math:`M_\\odot\\,\\mathrm{pc}^{-2}`.
    """
    r = _validate_positive(r_kpc, "r_kpc")
    m200c = _validate_positive(m200c_msun, "m200c_msun")
    r200c = _validate_positive(r200c_kpc, "r200c_kpc")
    c = _validate_positive(concentration, "concentration")

    r_s = r200c / c
    x = (r / r200c) * c
    f_c = _nfw_f_c(c)
    sigma_s_kpc2 = m200c / (4.0 * math.pi * r_s * r_s * f_c)
    sigma_s_pc2 = sigma_s_kpc2 / PC2_PER_KPC2

    f_val, sigma_unit = _nfw_f_and_sigma_unit(x)
    mean_sigma_unit = _nfw_mean_sigma_unit(x, f_val)
    out = sigma_s_pc2 * (mean_sigma_unit - sigma_unit)
    if not math.isfinite(out):
        raise ValueError(
            "nfw_excess_surface_density_msun_pc2 overflowed for the given halo parameters"
        )
    return out


def reduced_shear(gamma_t: float, kappa: float) -> float:
    """Reduced gravitational shear :math:`g = \\gamma_t / (1 - \\kappa)`.

    In weak gravitational lensing (Bartelmann & Schneider 2001), galaxy shapes
    directly constrain the reduced shear :math:`g`, which reduces to the
    tangential shear :math:`\\gamma_t` in the weak-field limit
    :math:`|\\kappa| \\ll 1`.

    Raises ``ValueError`` at or within numerical tolerance of the critical-line
    pole :math:`\\kappa = 1`.

    Parameters
    ----------
    gamma_t : float
        Tangential gravitational shear :math:`\\gamma_t` (finite real).
    kappa : float
        Dimensionless lensing convergence :math:`\\kappa` (finite real,
        :math:`\\kappa \\ne 1`).

    Returns
    -------
    float
        Reduced shear :math:`g = \\gamma_t / (1 - \\kappa)`.
    """
    gamma = _require_finite_float(gamma_t, "gamma_t")
    k = _require_finite_float(kappa, "kappa")
    denom = 1.0 - k
    if abs(denom) <= _REDUCED_SHEAR_POLE_TOL:
        raise ValueError(f"reduced_shear has a pole at kappa = 1 (got kappa={k!r})")
    out = gamma / denom
    if not math.isfinite(out):
        raise ValueError(f"reduced_shear overflowed near kappa = 1 (got gamma_t={gamma!r}, kappa={k!r})")
    return out


def tangential_shear_from_delta_sigma(
    delta_sigma_msun_pc2: float,
    sigma_crit_msun_pc2: float,
) -> float:
    """Tangential gravitational shear :math:`\\gamma_t = \\Delta\\Sigma / \\Sigma_{\\mathrm{crit}}`.

    Parameters
    ----------
    delta_sigma_msun_pc2 : float
        Excess surface mass density :math:`\\Delta\\Sigma` in
        :math:`M_\\odot\\,\\mathrm{pc}^{-2}` (finite real; may be negative for
        voids or noisy stacked profiles).
    sigma_crit_msun_pc2 : float
        Critical surface mass density :math:`\\Sigma_{\\mathrm{crit}}` in
        :math:`M_\\odot\\,\\mathrm{pc}^{-2}` (:math:`> 0`).

    Returns
    -------
    float
        Dimensionless tangential shear :math:`\\gamma_t`.
    """
    ds = _require_finite_float(delta_sigma_msun_pc2, "delta_sigma_msun_pc2")
    sc = _validate_positive(sigma_crit_msun_pc2, "sigma_crit_msun_pc2")
    out = ds / sc
    if not math.isfinite(out):
        raise ValueError(
            f"tangential_shear_from_delta_sigma overflowed for delta_sigma={ds!r}, sigma_crit={sc!r}"
        )
    return out


def shape_noise_delta_sigma_err_msun_pc2(
    sigma_e: float,
    n_source_pairs: int,
    sigma_crit_msun_pc2: float,
) -> float:
    """Shape-noise uncertainty :math:`\\sigma_{\\Delta\\Sigma}` for galaxy-galaxy lensing.

    Computes the statistical shape-noise error per radial bin (Mandelbaum et al.
    2006) for forecasting galaxy-galaxy lensing signal-to-noise in Rubin,
    Euclid, or Roman surveys:

    .. math::
        \\sigma_{\\Delta\\Sigma} =
        \\frac{\\Sigma_{\\mathrm{crit}}\\,\\sigma_e}{\\sqrt{N_{\\mathrm{pairs}}}}
        \\quad [M_\\odot\\,\\mathrm{pc}^{-2}].

    Parameters
    ----------
    sigma_e : float
        Per-component RMS intrinsic galaxy ellipticity dispersion
        :math:`\\sigma_e` (:math:`\\ge 0`, typically :math:`\\sim 0.25\\text{--}0.35`).
    n_source_pairs : int
        Number of lens-source pairs :math:`N_{\\mathrm{pairs}}` in the radial
        bin (strictly positive integer).
    sigma_crit_msun_pc2 : float
        Effective critical surface mass density :math:`\\Sigma_{\\mathrm{crit}}`
        in :math:`M_\\odot\\,\\mathrm{pc}^{-2}` (:math:`> 0`).

    Returns
    -------
    float
        Shape-noise 1-sigma uncertainty :math:`\\sigma_{\\Delta\\Sigma}` in
        :math:`M_\\odot\\,\\mathrm{pc}^{-2}`.
    """
    se = _validate_non_negative(sigma_e, "sigma_e")
    n_pairs = _validate_positive_int(n_source_pairs, "n_source_pairs")
    sc = _validate_positive(sigma_crit_msun_pc2, "sigma_crit_msun_pc2")
    out = (sc * se) / math.sqrt(float(n_pairs))
    if not math.isfinite(out):
        raise ValueError(
            f"shape_noise_delta_sigma_err_msun_pc2 overflowed for sigma_e={se!r}, "
            f"n_source_pairs={n_pairs!r}, sigma_crit_msun_pc2={sc!r}"
        )
    return out
