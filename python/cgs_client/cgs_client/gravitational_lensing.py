"""Pure-Python analytic gravitational lensing utilities for HaloSight.

Zero-dependency, offline utilities implementing canonical strong- and
weak-lensing observables for point-mass, Singular Isothermal Sphere (SIS),
and Navarro-Frenk-White (NFW) dark-matter halo lenses without requiring
``astropy`` or ``scipy``:

- **Critical surface mass density** :math:`\\Sigma_{\\mathrm{crit}}` in
  :math:`M_\\odot\\,\\mathrm{kpc}^{-2}`.
- **Point-mass Einstein radius** :math:`\\theta_E` in arcsec.
- **Singular Isothermal Sphere (SIS)** Einstein radius :math:`\\theta_E` in
  arcsec and signed lensing magnification :math:`\\mu(\\theta)`.
- **NFW projected convergence and tangential shear** :math:`\\kappa(x)` and
  :math:`\\gamma_t(x)` (Wright & Brainerd 2000), with smooth Taylor expansions
  across the removable singularity at :math:`x = 1` and cancellation-free
  small-:math:`x` evaluation.

All physical constants follow CODATA 2018 / SI 2019 and IAU 2015 conventions,
matching ``cgs_client.halo_profiles`` and ``cgs_client.cosmology_utils``.

References
----------
- Narayan, R., & Bartelmann, M. (1996), *Lectures on Gravitational Lensing*,
  arXiv:astro-ph/9606001.
- Bartelmann, M. (1996), A&A, 313, 697 (analytic NFW lensing properties).
- Wright, C. O., & Brainerd, T. G. (2000), ApJ, 534, 34 (exact NFW convergence
  and tangential shear).
- Schneider, P., Kochanek, C., & Wambsganss, J. (2006), *Gravitational Lensing:
  Strong, Weak and Micro* (Springer).
"""

from __future__ import annotations

import math
import numbers
from typing import Any

__all__ = [
    "ARCSEC_PER_RAD",
    "C_KMS",
    "G_KPC_KMS2_MSUN",
    "KPC_PER_MPC",
    "critical_surface_density_msun_kpc2",
    "nfw_convergence_kappa",
    "nfw_tangential_shear",
    "point_mass_einstein_radius_arcsec",
    "sis_einstein_radius_arcsec",
    "sis_magnification",
]

#: Exact speed of light in vacuum [km s^-1] (SI 2019 / CODATA 2018).
C_KMS: float = 299_792.458

#: Gravitational constant G in kpc (km/s)^2 Msun^-1 (IAU 2015 / CODATA),
#: matching ``cgs_client.halo_profiles.G_KPC_KMS2_MSUN``.
G_KPC_KMS2_MSUN: float = 4.300_917_270_036_28e-6

#: Arcseconds per radian (180 * 3600 / pi).
ARCSEC_PER_RAD: float = (180.0 * 3600.0) / math.pi

#: Kiloparsecs per megaparsec.
KPC_PER_MPC: float = 1_000.0

#: Threshold in |x^2 - 1| below which NFW lensing uses an exact-to-float64
#: Taylor series around the removable singularity at x = 1.
_NFW_UNITY_U_THRESHOLD: float = 1.0e-2

#: Small-x threshold below which log1p(-y)/(-y) uses a cubic series in
#: _nfw_mean_kappa_over_kappa_s to avoid underflow/cancellation.
_NFW_SMALL_X_THRESHOLD: float = 1.0e-6

#: Relative tolerance around |theta| = theta_E where the SIS magnification pole
#: is guarded against division by zero / catastrophic cancellation.
_SIS_POLE_REL_TOL: float = 1.0e-12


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


def critical_surface_density_msun_kpc2(
    d_l_mpc: float,
    d_s_mpc: float,
    d_ls_mpc: float,
) -> float:
    """Critical surface mass density for gravitational lensing.

    Computes

    .. math::
        \\Sigma_{\\mathrm{crit}} = \\frac{c^2}{4\\pi G}
        \\frac{D_s}{D_l D_{ls}} \\quad [M_\\odot\\,\\mathrm{kpc}^{-2}],

    where :math:`D_l`, :math:`D_s`, and :math:`D_{ls}` are the observer-lens,
    observer-source, and lens-source angular-diameter distances.

    Parameters
    ----------
    d_l_mpc : float
        Angular-diameter distance to the lens in Mpc (:math:`> 0`).
    d_s_mpc : float
        Angular-diameter distance to the source in Mpc (:math:`> 0`).
    d_ls_mpc : float
        Angular-diameter distance from lens to source in Mpc (:math:`> 0`).

    Returns
    -------
    float
        Critical surface mass density :math:`\\Sigma_{\\mathrm{crit}}` in
        :math:`M_\\odot\\,\\mathrm{kpc}^{-2}`.
    """
    d_l = _validate_positive(d_l_mpc, "d_l_mpc")
    d_s = _validate_positive(d_s_mpc, "d_s_mpc")
    d_ls = _validate_positive(d_ls_mpc, "d_ls_mpc")
    c2_over_4pi_g = (C_KMS * C_KMS) / (4.0 * math.pi * G_KPC_KMS2_MSUN)
    return c2_over_4pi_g * (d_s / (KPC_PER_MPC * d_l * d_ls))


def point_mass_einstein_radius_arcsec(
    mass_msun: float,
    d_l_mpc: float,
    d_s_mpc: float,
    d_ls_mpc: float,
) -> float:
    """Einstein radius of a point-mass gravitational lens in arcseconds.

    Computes

    .. math::
        \\theta_E = \\sqrt{\\frac{4 G M}{c^2} \\frac{D_{ls}}{D_l D_s}}

    converted from radians to arcseconds.

    Parameters
    ----------
    mass_msun : float
        Point-lens mass in solar masses (:math:`> 0`).
    d_l_mpc : float
        Angular-diameter distance to the lens in Mpc (:math:`> 0`).
    d_s_mpc : float
        Angular-diameter distance to the source in Mpc (:math:`> 0`).
    d_ls_mpc : float
        Angular-diameter distance from lens to source in Mpc (:math:`> 0`).

    Returns
    -------
    float
        Einstein radius :math:`\\theta_E` in arcseconds.
    """
    mass = _validate_positive(mass_msun, "mass_msun")
    d_l = _validate_positive(d_l_mpc, "d_l_mpc")
    d_s = _validate_positive(d_s_mpc, "d_s_mpc")
    d_ls = _validate_positive(d_ls_mpc, "d_ls_mpc")
    schwarzschild_2x_kpc = (4.0 * G_KPC_KMS2_MSUN * mass) / (C_KMS * C_KMS)
    theta_e_rad = math.sqrt(schwarzschild_2x_kpc * (d_ls / (KPC_PER_MPC * d_l * d_s)))
    return theta_e_rad * ARCSEC_PER_RAD


def sis_einstein_radius_arcsec(
    sigma_v_kms: float,
    d_s_mpc: float,
    d_ls_mpc: float,
) -> float:
    """Einstein radius of a Singular Isothermal Sphere (SIS) lens in arcseconds.

    Computes

    .. math::
        \\theta_E = 4\\pi \\left(\\frac{\\sigma_v}{c}\\right)^2
        \\frac{D_{ls}}{D_s}

    converted from radians to arcseconds.

    Parameters
    ----------
    sigma_v_kms : float
        One-dimensional line-of-sight velocity dispersion :math:`\\sigma_v` in
        :math:`\\mathrm{km\\,s^{-1}}` (:math:`> 0`).
    d_s_mpc : float
        Angular-diameter distance to the source in Mpc (:math:`> 0`).
    d_ls_mpc : float
        Angular-diameter distance from lens to source in Mpc (:math:`> 0`).

    Returns
    -------
    float
        SIS Einstein radius :math:`\\theta_E` in arcseconds.
    """
    sigma_v = _validate_positive(sigma_v_kms, "sigma_v_kms")
    d_s = _validate_positive(d_s_mpc, "d_s_mpc")
    d_ls = _validate_positive(d_ls_mpc, "d_ls_mpc")
    beta = sigma_v / C_KMS
    theta_e_rad = 4.0 * math.pi * (beta * beta) * (d_ls / d_s)
    return theta_e_rad * ARCSEC_PER_RAD


def sis_magnification(theta_arcsec: float, theta_e_arcsec: float) -> float:
    """Signed gravitational-lensing magnification of a Singular Isothermal Sphere.

    Computes

    .. math::
        \\mu(\\theta) = \\left(1 - \\frac{\\theta_E}{|\\theta|}\\right)^{-1}.

    Images outside the Einstein radius (:math:`|\\theta| > \\theta_E`) have
    positive parity (:math:`\\mu > 1`), while counter-images inside the Einstein
    radius (:math:`0 < |\\theta| < \\theta_E`) have negative parity
    (:math:`\\mu < 0`). Raises ``ValueError`` at the central cusp
    (:math:`|\\theta| = 0`) and at the Einstein-ring caustic pole
    (:math:`|\\theta| = \\theta_E`).

    Parameters
    ----------
    theta_arcsec : float
        Signed angular image position :math:`\\theta` in arcseconds
        (:math:`\\theta \\ne 0`, :math:`|\\theta| \\ne \\theta_E`).
    theta_e_arcsec : float
        SIS Einstein radius :math:`\\theta_E` in arcseconds (:math:`> 0`).

    Returns
    -------
    float
        Signed lensing magnification :math:`\\mu(\\theta)`.
    """
    theta = _require_finite_float(theta_arcsec, "theta_arcsec")
    theta_e = _validate_positive(theta_e_arcsec, "theta_e_arcsec")
    abs_theta = abs(theta)
    if abs_theta == 0.0:
        raise ValueError("theta_arcsec must be non-zero (SIS center singularity at |theta| = 0)")
    if abs(abs_theta - theta_e) <= _SIS_POLE_REL_TOL * theta_e:
        raise ValueError(
            f"sis_magnification has a pole at |theta| = theta_E (got |theta|={abs_theta!r}, theta_E={theta_e!r})"
        )
    denom = 1.0 - (theta_e / abs_theta)
    if denom == 0.0:
        raise ValueError(
            f"sis_magnification has a pole at |theta| = theta_E (got |theta|={abs_theta!r}, theta_E={theta_e!r})"
        )
    mu = 1.0 / denom
    if not math.isfinite(mu):
        raise ValueError(
            f"sis_magnification overflowed near the pole |theta| = theta_E "
            f"(got |theta|={abs_theta!r}, theta_E={theta_e!r})"
        )
    return mu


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


def _nfw_f_and_kappa_unit(x: float) -> tuple[float, float]:
    """Return ``(F(x), kappa(x) / kappa_s)`` for dimensionless radius ``x > 0``."""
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


def _nfw_mean_kappa_unit(x: float, f_val: float) -> float:
    """Return mean convergence ``bar_kappa(< x) / kappa_s = (4 / x^2) * [ln(x/2) + F(x)]``.

    Uses an exact algebraic reorganization for ``x < 1`` away from ``x = 1`` so
    the logarithmic divergence in ``ln(x/2)`` and ``F(x)`` cancels analytically
    as ``x -> 0+``.
    """
    u = (x - 1.0) * (x + 1.0)
    if x < 1.0 and abs(u) >= _NFW_UNITY_U_THRESHOLD:
        s = math.sqrt(-u)
        one_plus_s = 1.0 + s
        term_log = math.log(2.0 / x) / (s * one_plus_s)
        if x < _NFW_SMALL_X_THRESHOLD:
            y = (x * x) / (2.0 * one_plus_s)
            term_corr = -(1.0 + y * (0.5 + y / 3.0)) / (2.0 * s * one_plus_s)
        else:
            y = (x * x) / (2.0 * one_plus_s)
            term_corr = math.log1p(-y) / (s * x * x)
        return 4.0 * (term_log + term_corr)
    return (4.0 / (x * x)) * (math.log(0.5 * x) + f_val)


def nfw_convergence_kappa(x: float, kappa_s: float) -> float:
    """Analytic NFW dimensionless lensing convergence :math:`\\kappa(x)`.

    Implements Wright & Brainerd (2000, ApJ, 534, 34, Eq. 11):

    .. math::
        \\kappa(x) = 2 \\kappa_s \\frac{1 - F(x)}{x^2 - 1},

    where :math:`x = R / r_s > 0` is the projected radius in units of the NFW
    scale radius, :math:`\\kappa_s = \\rho_s r_s / \\Sigma_{\\mathrm{crit}}` is
    the characteristic convergence, and

    .. math::
        F(x) = \\begin{cases}
            \\operatorname{arccosh}(1 / x) / \\sqrt{1 - x^2}, & 0 < x < 1, \\\\
            1, & x = 1, \\\\
            \\arctan(\\sqrt{x^2 - 1}) / \\sqrt{x^2 - 1}, & x > 1.
        \\end{cases}

    Uses an eighth-order Taylor expansion in :math:`u = x^2 - 1` for
    :math:`|x^2 - 1| < 10^{-2}` to evaluate smoothly across the removable
    singularity at :math:`x = 1`, where :math:`\\kappa(1) = \\frac{2}{3}\\kappa_s`.

    Parameters
    ----------
    x : float
        Dimensionless projected radius :math:`x = R / r_s > 0`.
    kappa_s : float
        Characteristic convergence :math:`\\kappa_s = \\rho_s r_s / \\Sigma_{\\mathrm{crit}} \\ge 0`.

    Returns
    -------
    float
        Dimensionless convergence :math:`\\kappa(x) \\ge 0`.
    """
    x_val = _validate_positive(x, "x")
    ks = _validate_non_negative(kappa_s, "kappa_s")
    if ks == 0.0:
        return 0.0
    _, kappa_unit = _nfw_f_and_kappa_unit(x_val)
    return ks * kappa_unit


def nfw_tangential_shear(x: float, kappa_s: float) -> float:
    """Analytic NFW tangential gravitational shear :math:`\\gamma_t(x)`.

    Implements Wright & Brainerd (2000, ApJ, 534, 34, Eqs. 13–16):

    .. math::
        \\gamma_t(x) = \\bar{\\kappa}(< x) - \\kappa(x)
        = \\kappa_s \\left[
            \\frac{4}{x^2}\\left(\\ln\\frac{x}{2} + F(x)\\right)
            - \\frac{2(1 - F(x))}{x^2 - 1}
        \\right],

    with smooth Taylor evaluation across the removable singularity at
    :math:`x = 1`, where
    :math:`\\gamma_t(1) = \\left(\\frac{10}{3} + 4\\ln\\frac{1}{2}\\right)\\kappa_s`,
    and cancellation-free evaluation as :math:`x \\to 0^+`
    (:math:`\\gamma_t(x) \\to \\kappa_s`).

    Parameters
    ----------
    x : float
        Dimensionless projected radius :math:`x = R / r_s > 0`.
    kappa_s : float
        Characteristic convergence :math:`\\kappa_s = \\rho_s r_s / \\Sigma_{\\mathrm{crit}} \\ge 0`.

    Returns
    -------
    float
        Dimensionless tangential shear :math:`\\gamma_t(x) \\ge 0`.
    """
    x_val = _validate_positive(x, "x")
    ks = _validate_non_negative(kappa_s, "kappa_s")
    if ks == 0.0:
        return 0.0
    f_val, kappa_unit = _nfw_f_and_kappa_unit(x_val)
    mean_kappa_unit = _nfw_mean_kappa_unit(x_val, f_val)
    return ks * (mean_kappa_unit - kappa_unit)
