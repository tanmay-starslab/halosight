"""Pure-Python dark-matter halo density profiles and overdensity conversions.

Zero-dependency, offline utilities implementing canonical cored, curved-slope,
and cuspy spherical dark-matter halo models without requiring ``astropy``,
``numpy``, or ``scipy``:

- **Burkert (1995) cored dark-matter profile**: density
  :math:`\\rho(r) = \\rho_0 / [(1 + x)(1 + x^2)]` and exact analytical enclosed
  mass :math:`M(<r)` with a cancellation-free small-radius Taylor expansion.
- **Einasto (1965) / Navarro et al. (2004) profile**: three-parameter curved
  logarithmic-slope density profile
  :math:`\\rho(r) = \\rho_{-2} \\exp\\{-(2 / \\alpha_e)[(r / r_{-2})^{\\alpha_e} - 1]\\}`
  and exact analytical logarithmic slope :math:`\\gamma(r) = -2 (r / r_{-2})^{\\alpha_e}`.
- **NFW peak circular velocity and radius** (Navarro, Frenk & White 1997):
  exact :math:`(V_{\\max}, R_{\\max})` from :math:`(M_{200}, R_{200}, c_{200})`.
- **NFW overdensity mass and concentration conversion** (Hu & Kravtsov 2003,
  Appendix C): exact bracketed log-space root-finding mapping
  :math:`(M_{\\Delta_1}, c_{\\Delta_1}) \\to (M_{\\Delta_2}, c_{\\Delta_2})`.

References
----------
- Einasto, J. (1965), Trudy Astrofizicheskogo Instituta Alma-Ata, 5, 87
  (three-parameter curved-slope density profile).
- Burkert, A. (1995), ApJ, 447, L25 (cored dark-matter halo profile for
  dwarf and spiral galaxies).
- Navarro, J. F., Frenk, C. S., & White, S. D. M. (1997), ApJ, 490, 493
  (universal NFW density profile, concentration, and circular velocity peak).
- Hu, W., & Kravtsov, A. V. (2003), ApJ, 584, 702, Appendix C (exact
  conversion of NFW halo mass and concentration between overdensity
  definitions).
- Navarro, J. F., Hayashi, E., Power, C., et al. (2004), MNRAS, 349, 1039
  (inner structure of :math:`\\Lambda`CDM haloes and Einasto parameterization).
- Diemer, B., & Kravtsov, A. V. (2015), ApJ, 799, 108 (concentration-mass
  relations and Einasto shape parameter across halo masses and redshifts).
"""

from __future__ import annotations

import math
from dataclasses import dataclass
from typing import Any

__all__ = [
    "DEFAULT_EINASTO_ALPHA",
    "G_KPC_KMS2_MSUN",
    "NFW_X_MAX",
    "BurkertHaloProfile",
    "EinastoHaloProfile",
    "NFWOverdensityConversion",
    "NFWVmaxSummary",
    "burkert95_density",
    "burkert95_enclosed_mass_msun",
    "einasto_density",
    "einasto_log_slope",
    "nfw_convert_overdensity_mass",
    "nfw_overdensity_conversion_summary",
    "nfw_vmax_and_rmax",
    "nfw_vmax_summary",
]

#: Gravitational constant G in kpc (km/s)^2 Msun^-1 (IAU 2015 / CODATA),
#: matching ``cgs_client.halo_profiles.G_KPC_KMS2_MSUN``.
G_KPC_KMS2_MSUN: float = 4.300_917_270_036_28e-6

#: Dimensionless radius x_max = R_max / r_s where the NFW circular velocity
#: peaks, solving ln(1 + x) = x (1 + 2x) / (1 + x)^2.
NFW_X_MAX: float = 2.162_581_587_064_609_8

#: Canonical Einasto shape parameter alpha_e for Milky Way- to group-scale
#: dark-matter haloes (Navarro et al. 2004; Diemer & Kravtsov 2015).
DEFAULT_EINASTO_ALPHA: float = 0.18

#: Small-radius threshold for Burkert enclosed-mass Taylor expansion.
_BURKERT_TAYLOR_X_MAX: float = 5.0e-2

#: Small-argument threshold for NFW f(c) Taylor expansion.
_NFW_TAYLOR_C_MAX: float = 1.0e-4

#: Maximum safe exponent for math.exp before float64 overflow.
_MAX_EXP_ARG: float = 709.78

#: Maximum safeguarded Newton-bisection iterations for Hu & Kravtsov (2003).
_HK03_MAX_ITER: int = 128

#: Convergence tolerance in log(c) for Hu & Kravtsov (2003) root finding.
_HK03_LOG_TOL: float = 1.0e-14


# ---------------------------------------------------------------------------
# Strict input validation helpers
# ---------------------------------------------------------------------------


def _is_bool_like(value: Any) -> bool:
    """Return True if *value* is a Python bool or NumPy-style bool scalar."""
    return isinstance(value, bool) or type(value).__name__ == "bool_"


def _require_finite_float(value: Any, name: str) -> float:
    """Validate that *value* is a finite real scalar (rejecting booleans)."""
    if _is_bool_like(value) or not isinstance(value, (int, float)):
        raise ValueError(f"{name} must be a finite real number, got {type(value).__name__}")
    out = float(value)
    if not math.isfinite(out):
        raise ValueError(f"{name} must be finite, got {value!r}")
    return out


def _validate_positive(value: float, name: str) -> float:
    """Validate that *value* is a finite, strictly positive real number."""
    out = _require_finite_float(value, name)
    if out <= 0.0:
        raise ValueError(f"{name} must be strictly positive, got {value!r}")
    return out


def _validate_non_negative(value: float, name: str) -> float:
    """Validate that *value* is a finite, non-negative real number."""
    out = _require_finite_float(value, name)
    if out < 0.0:
        raise ValueError(f"{name} must be non-negative, got {value!r}")
    return out


# ---------------------------------------------------------------------------
# Internal numerical helpers
# ---------------------------------------------------------------------------


def _log1p_square(u: float) -> float:
    """Compute ln(1 + u^2) accurately for small u and without overflow for large u."""
    if u <= 1.0:
        return math.log1p(u * u)
    return 2.0 * math.log(math.hypot(1.0, u))


def _nfw_f(c: float) -> float:
    """Dimensionless NFW enclosed-mass function f(c) = ln(1 + c) - c / (1 + c).

    Uses a 5-term Taylor series for c < 1e-4 to eliminate catastrophic
    cancellation between ln(1 + c) and c / (1 + c).
    """
    if c < _NFW_TAYLOR_C_MAX:
        # f(c) = sum_{n=2}^inf (-1)^n (1 - 1/n) c^n
        return (c * c) * (0.5 - c * (2.0 / 3.0 - c * (0.75 - c * (0.8 - c * (5.0 / 6.0)))))
    return math.log1p(c) - c / (1.0 + c)


def _nfw_log_g_and_dlog_g_dlog_c(c: float) -> tuple[float, float]:
    """Return (ln(f(c) / c^3), d ln(f(c) / c^3) / d ln c) without overflow/cancellation."""
    if c < _NFW_TAYLOR_C_MAX:
        # f(c) = c^2 * s(c), where s(c) = 1/2 - (2/3) c + (3/4) c^2 - (4/5) c^3 + (5/6) c^4
        s = 0.5 - c * (2.0 / 3.0 - c * (0.75 - c * (0.8 - c * (5.0 / 6.0))))
        log_g = math.log(s) - math.log(c)
        one_plus_c = 1.0 + c
        dlog_g = 1.0 / (one_plus_c * one_plus_c * s) - 3.0
        return (log_g, dlog_g)
    f_val = math.log1p(c) - c / (1.0 + c)
    log_g = math.log(f_val) - 3.0 * math.log(c)
    ratio = c / (1.0 + c)
    dlog_g = (ratio * ratio) / f_val - 3.0
    return (log_g, dlog_g)


#: Exact NFW f(x_max) / x_max evaluated at NFW_X_MAX.
_NFW_F_OVER_X_MAX: float = _nfw_f(NFW_X_MAX) / NFW_X_MAX


# ---------------------------------------------------------------------------
# Burkert (1995) cored dark-matter halo profile
# ---------------------------------------------------------------------------


def burkert95_density(
    r_kpc: float,
    rho0_msun_kpc3: float,
    r0_kpc: float,
) -> float:
    """Burkert (1995) cored dark-matter halo density profile.

    Computes

    .. math::
        \\rho(r) = \\frac{\\rho_0}{(1 + x)(1 + x^2)}, \\qquad x = \\frac{r}{r_0}

    following Burkert (1995, ApJ, 447, L25, Eq. 2). The profile approaches a
    constant-density core :math:`\\rho(0) = \\rho_0`, equals
    :math:`\\rho_0 / 4` at :math:`r = r_0`, and falls off as
    :math:`\\rho(r) \\propto r^{-3}` for :math:`r \\gg r_0`.

    Parameters
    ----------
    r_kpc:
        Galactocentric radius in kpc (:math:`r \\ge 0`).
    rho0_msun_kpc3:
        Central core density :math:`\\rho_0` in :math:`M_\\odot\\,\\mathrm{kpc}^{-3}`
        (:math:`\\rho_0 > 0`).
    r0_kpc:
        Core scale radius :math:`r_0` in kpc (:math:`r_0 > 0`).

    Returns
    -------
    float
        Dark-matter mass density :math:`\\rho(r)` in
        :math:`M_\\odot\\,\\mathrm{kpc}^{-3}`.
    """
    r = _validate_non_negative(r_kpc, "r_kpc")
    rho0 = _validate_positive(rho0_msun_kpc3, "rho0_msun_kpc3")
    r0 = _validate_positive(r0_kpc, "r0_kpc")

    if r == 0.0:
        return rho0
    x = r / r0
    denom = (1.0 + x) * (1.0 + x * x)
    if math.isinf(denom):
        return 0.0
    return rho0 / denom


def burkert95_enclosed_mass_msun(
    r_kpc: float,
    rho0_msun_kpc3: float,
    r0_kpc: float,
) -> float:
    """Exact analytical enclosed mass of a Burkert (1995) cored dark-matter halo.

    Computes

    .. math::
        M(<r) = \\pi \\rho_0 r_0^3 \\left[
            \\ln(1 + x^2) + 2 \\ln(1 + x) - 2 \\arctan(x)
        \\right], \\qquad x = \\frac{r}{r_0}

    For :math:`x < 0.05` (including all :math:`x < 10^{-3}`), evaluates the
    exact small-radius Taylor expansion

    .. math::
        M(<r) = \\frac{4\\pi}{3} \\rho_0 r^3 \\left(
            1 - \\frac{3}{4} x + \\frac{3}{7} x^4 - \\frac{3}{8} x^5
            + \\frac{3}{11} x^8 - \\frac{3}{12} x^9
            + \\frac{3}{15} x^{12} - \\frac{3}{16} x^{13}
        \\right)

    (note that the :math:`x^2` and :math:`x^3` terms in the bracket vanish
    identically because :math:`[(1 + u)(1 + u^2)]^{-1} = (1 - u)/(1 - u^4)
    = 1 - u + u^4 - u^5 + \\cdots`), eliminating catastrophic cancellation
    while preserving full IEEE-754 float64 precision and exact continuity of
    :math:`dM/dr = 4\\pi r^2 \\rho(r)`.

    Parameters
    ----------
    r_kpc:
        Galactocentric radius in kpc (:math:`r \\ge 0`).
    rho0_msun_kpc3:
        Central core density :math:`\\rho_0` in :math:`M_\\odot\\,\\mathrm{kpc}^{-3}`
        (:math:`\\rho_0 > 0`).
    r0_kpc:
        Core scale radius :math:`r_0` in kpc (:math:`r_0 > 0`).

    Returns
    -------
    float
        Enclosed dark-matter mass :math:`M(<r)` in :math:`M_\\odot`.
    """
    r = _validate_non_negative(r_kpc, "r_kpc")
    rho0 = _validate_positive(rho0_msun_kpc3, "rho0_msun_kpc3")
    r0 = _validate_positive(r0_kpc, "r0_kpc")

    if r == 0.0:
        return 0.0
    x = r / r0
    if x < _BURKERT_TAYLOR_X_MAX:
        x4 = x * x * x * x
        series = (
            1.0 - 0.75 * x + x4 * ((3.0 / 7.0) - 0.375 * x + x4 * ((3.0 / 11.0) - 0.25 * x + x4 * (0.2 - 0.1875 * x)))
        )
        return (4.0 * math.pi / 3.0) * rho0 * (r * r * r) * series

    bracket = _log1p_square(x) + 2.0 * math.log1p(x) - 2.0 * math.atan(x)
    return math.pi * rho0 * (r0 * r0 * r0) * bracket


# ---------------------------------------------------------------------------
# Einasto (1965) / Navarro et al. (2004) curved-slope halo profile
# ---------------------------------------------------------------------------


def einasto_density(
    r_kpc: float,
    rho_minus2_msun_kpc3: float,
    r_minus2_kpc: float,
    *,
    alpha_e: float = DEFAULT_EINASTO_ALPHA,
) -> float:
    """Einasto (1965) / Navarro et al. (2004) dark-matter halo density profile.

    Computes

    .. math::
        \\rho(r) = \\rho_{-2} \\exp\\!\\left[
            -\\frac{2}{\\alpha_e} \\left(
                \\left(\\frac{r}{r_{-2}}\\right)^{\\alpha_e} - 1
            \\right)
        \\right]

    where :math:`r_{-2}` is the scale radius at which the logarithmic density
    slope equals :math:`-2`, :math:`\\rho_{-2} = \\rho(r_{-2})`, and
    :math:`\\alpha_e > 0` controls the rate at which the slope curves with
    radius (Einasto 1965; Navarro et al. 2004; Diemer & Kravtsov 2015).

    Parameters
    ----------
    r_kpc:
        Galactocentric radius in kpc (:math:`r > 0`).
    rho_minus2_msun_kpc3:
        Density at :math:`r = r_{-2}` in :math:`M_\\odot\\,\\mathrm{kpc}^{-3}`
        (:math:`\\rho_{-2} > 0`).
    r_minus2_kpc:
        Scale radius :math:`r_{-2}` in kpc (:math:`r_{-2} > 0`).
    alpha_e:
        Einasto shape parameter :math:`\\alpha_e > 0` (default ``0.18``).

    Returns
    -------
    float
        Dark-matter mass density :math:`\\rho(r)` in
        :math:`M_\\odot\\,\\mathrm{kpc}^{-3}`.
    """
    r = _validate_positive(r_kpc, "r_kpc")
    rho_m2 = _validate_positive(rho_minus2_msun_kpc3, "rho_minus2_msun_kpc3")
    r_m2 = _validate_positive(r_minus2_kpc, "r_minus2_kpc")
    alpha = _validate_positive(alpha_e, "alpha_e")

    if r == r_m2:
        return rho_m2

    exponent = -(2.0 / alpha) * math.expm1(alpha * math.log(r / r_m2))
    if exponent > _MAX_EXP_ARG:
        raise ValueError(f"Einasto density overflows float64 (exponent={exponent:.3g}) for the given parameters")
    return rho_m2 * math.exp(exponent)


def einasto_log_slope(
    r_kpc: float,
    r_minus2_kpc: float,
    *,
    alpha_e: float = DEFAULT_EINASTO_ALPHA,
) -> float:
    """Exact analytical logarithmic density slope of an Einasto (1965) profile.

    Computes

    .. math::
        \\gamma(r) = \\frac{d\\ln \\rho}{d\\ln r} = -2 \\left(\\frac{r}{r_{-2}}\\right)^{\\alpha_e}

    which equals ``-2.0`` identically at :math:`r = r_{-2}`, is shallower
    (:math:`-2 < \\gamma < 0`) at :math:`r < r_{-2}`, and steeper
    (:math:`\\gamma < -2`) at :math:`r > r_{-2}`.

    Parameters
    ----------
    r_kpc:
        Galactocentric radius in kpc (:math:`r > 0`).
    r_minus2_kpc:
        Scale radius :math:`r_{-2}` in kpc (:math:`r_{-2} > 0`).
    alpha_e:
        Einasto shape parameter :math:`\\alpha_e > 0` (default ``0.18``).

    Returns
    -------
    float
        Dimensionless logarithmic density slope :math:`d\\ln\\rho / d\\ln r < 0`.
    """
    r = _validate_positive(r_kpc, "r_kpc")
    r_m2 = _validate_positive(r_minus2_kpc, "r_minus2_kpc")
    alpha = _validate_positive(alpha_e, "alpha_e")

    if r == r_m2:
        return -2.0
    return -2.0 * math.pow(r / r_m2, alpha)


# ---------------------------------------------------------------------------
# NFW peak circular velocity and overdensity mass conversion
# ---------------------------------------------------------------------------


def nfw_vmax_and_rmax(
    m200_msun: float,
    r200_kpc: float,
    c200: float,
) -> tuple[float, float]:
    """Exact NFW maximum circular velocity :math:`V_{\\max}` and radius :math:`R_{\\max}`.

    For an NFW halo (Navarro, Frenk & White 1997, ApJ, 490, 493) with enclosed
    mass :math:`M_{200}`, virial radius :math:`R_{200}`, and concentration
    :math:`c_{200} = R_{200} / r_s`, the circular velocity peaks at

    .. math::
        R_{\\max} = x_{\\max} \\, r_s, \\qquad x_{\\max} \\approx 2.1625815870646098

    with peak value

    .. math::
        V_{\\max} = V_{200} \\sqrt{\\frac{c_{200} \\, f(x_{\\max})}{x_{\\max} \\, f(c_{200})}},
        \\qquad V_{200} = \\sqrt{\\frac{G M_{200}}{R_{200}}}

    where :math:`f(x) = \\ln(1 + x) - x / (1 + x)`. For every :math:`c_{200} > 0`,
    :math:`V_{\\max} \\ge V_{200}`, with exact equality at :math:`c_{200} = x_{\\max}`.

    Parameters
    ----------
    m200_msun:
        Halo mass :math:`M_{200}` in :math:`M_\\odot` (:math:`M_{200} > 0`).
    r200_kpc:
        Halo radius :math:`R_{200}` in kpc (:math:`R_{200} > 0`).
    c200:
        Halo concentration :math:`c_{200} = R_{200} / r_s` (:math:`c_{200} > 0`).

    Returns
    -------
    tuple[float, float]
        ``(v_max_kms, r_max_kpc)``: peak circular velocity in :math:`\\mathrm{km\\,s^{-1}}`
        and radius of the peak in kpc.
    """
    m200 = _validate_positive(m200_msun, "m200_msun")
    r200 = _validate_positive(r200_kpc, "r200_kpc")
    c = _validate_positive(c200, "c200")

    r_s = r200 / c
    r_max = NFW_X_MAX * r_s
    v200_sq = G_KPC_KMS2_MSUN * m200 / r200
    ratio_sq = (c * _NFW_F_OVER_X_MAX) / _nfw_f(c)
    # Guard against 1-ULP rounding below 1.0 right at c == NFW_X_MAX.
    if ratio_sq < 1.0:
        ratio_sq = 1.0
    v_max = math.sqrt(v200_sq * ratio_sq)
    return (v_max, r_max)


def nfw_convert_overdensity_mass(
    m_delta1_msun: float,
    c_delta1: float,
    delta1: float,
    delta2: float,
) -> tuple[float, float]:
    """Convert an NFW halo mass and concentration between overdensity definitions.

    Implements the exact Hu & Kravtsov (2003, ApJ, 584, 702, Appendix C)
    conversion for a spherical NFW halo with fixed scale radius :math:`r_s` and
    characteristic density :math:`\\rho_s` between two overdensities
    :math:`\\Delta_1` and :math:`\\Delta_2` defined relative to the same
    background reference density (e.g., :math:`\\rho_{\\mathrm{crit}}(z)` or
    :math:`\\rho_m(z)`).

    Solves the strictly monotonic equation

    .. math::
        \\frac{f(c_2)}{c_2^3} = \\frac{\\Delta_2}{\\Delta_1} \\frac{f(c_1)}{c_1^3},
        \\qquad f(x) = \\ln(1 + x) - \\frac{x}{1 + x}

    in log-concentration space using safeguarded Newton-Raphson with bracketed
    bisection fallback, then computes

    .. math::
        M(\\Delta_2) = M(\\Delta_1) \\frac{f(c_2)}{f(c_1)}
        = M(\\Delta_1) \\frac{\\Delta_2}{\\Delta_1} \\left(\\frac{c_2}{c_1}\\right)^3.

    Parameters
    ----------
    m_delta1_msun:
        Halo mass :math:`M(\\Delta_1)` in :math:`M_\\odot` (:math:`> 0`).
    c_delta1:
        Halo concentration :math:`c_{\\Delta_1} = R_{\\Delta_1} / r_s` (:math:`> 0`).
    delta1:
        Input overdensity threshold :math:`\\Delta_1` (e.g. ``200.0``; :math:`> 0`).
    delta2:
        Target overdensity threshold :math:`\\Delta_2` (e.g. ``500.0``; :math:`> 0`).

    Returns
    -------
    tuple[float, float]
        ``(m_delta2_msun, c_delta2)``: converted halo mass in :math:`M_\\odot`
        and concentration :math:`c_{\\Delta_2}`.
    """
    m1 = _validate_positive(m_delta1_msun, "m_delta1_msun")
    c1 = _validate_positive(c_delta1, "c_delta1")
    d1 = _validate_positive(delta1, "delta1")
    d2 = _validate_positive(delta2, "delta2")

    if d2 == d1:
        return (m1, c1)

    log_g1, _ = _nfw_log_g_and_dlog_g_dlog_c(c1)
    target_log_g = log_g1 + math.log(d2 / d1)

    u1 = math.log(c1)
    # log_g(exp(u)) is strictly decreasing in u with slope in (-3, -1).
    if d2 > d1:
        # target_log_g > log_g1 => c2 < c1 => u2 < u1
        u_hi = u1
        step = max(1.0, (target_log_g - log_g1))
        u_lo = u1 - step
        while _nfw_log_g_and_dlog_g_dlog_c(math.exp(u_lo))[0] < target_log_g:
            u_hi = u_lo
            step *= 2.0
            u_lo -= step
    else:
        # target_log_g < log_g1 => c2 > c1 => u2 > u1
        u_lo = u1
        step = max(1.0, (log_g1 - target_log_g))
        u_hi = u1 + step
        while _nfw_log_g_and_dlog_g_dlog_c(math.exp(u_hi))[0] > target_log_g:
            u_lo = u_hi
            step *= 2.0
            u_hi += step

    u = 0.5 * (u_lo + u_hi)
    for _ in range(_HK03_MAX_ITER):
        c_cur = math.exp(u)
        log_g, dlog_g = _nfw_log_g_and_dlog_g_dlog_c(c_cur)
        residual = log_g - target_log_g
        if residual > 0.0:
            u_lo = u
        elif residual < 0.0:
            u_hi = u
        else:
            break

        if abs(u_hi - u_lo) <= _HK03_LOG_TOL * (1.0 + abs(u)):
            break

        u_newton = u - residual / dlog_g
        if u_lo < u_newton < u_hi:
            u_next = u_newton
        else:
            u_next = 0.5 * (u_lo + u_hi)

        if abs(u_next - u) <= _HK03_LOG_TOL * (1.0 + abs(u_next)):
            u = u_next
            break
        u = u_next

    c2 = math.exp(u)
    m2 = m1 * (_nfw_f(c2) / _nfw_f(c1))
    return (m2, c2)


# ---------------------------------------------------------------------------
# Frozen dataclasses & structured summaries
# ---------------------------------------------------------------------------


@dataclass(frozen=True)
class BurkertHaloProfile:
    """Immutable parameter container for a Burkert (1995) cored dark-matter halo.

    Attributes
    ----------
    rho0_msun_kpc3:
        Central core density :math:`\\rho_0` in :math:`M_\\odot\\,\\mathrm{kpc}^{-3}`.
    r0_kpc:
        Core scale radius :math:`r_0` in kpc.
    """

    rho0_msun_kpc3: float
    r0_kpc: float

    def __post_init__(self) -> None:
        object.__setattr__(
            self,
            "rho0_msun_kpc3",
            _validate_positive(self.rho0_msun_kpc3, "rho0_msun_kpc3"),
        )
        object.__setattr__(
            self,
            "r0_kpc",
            _validate_positive(self.r0_kpc, "r0_kpc"),
        )

    def density(self, r_kpc: float) -> float:
        """Evaluate :math:`\\rho(r)` in :math:`M_\\odot\\,\\mathrm{kpc}^{-3}`."""
        return burkert95_density(r_kpc, self.rho0_msun_kpc3, self.r0_kpc)

    def enclosed_mass_msun(self, r_kpc: float) -> float:
        """Evaluate :math:`M(<r)` in :math:`M_\\odot`."""
        return burkert95_enclosed_mass_msun(r_kpc, self.rho0_msun_kpc3, self.r0_kpc)

    def circular_velocity_kms(self, r_kpc: float) -> float:
        """Evaluate circular velocity :math:`V_c(r) = \\sqrt{G M(<r) / r}` in km/s."""
        r = _validate_non_negative(r_kpc, "r_kpc")
        if r == 0.0:
            return 0.0
        m_enc = self.enclosed_mass_msun(r)
        return math.sqrt(G_KPC_KMS2_MSUN * m_enc / r)


@dataclass(frozen=True)
class EinastoHaloProfile:
    """Immutable parameter container for an Einasto (1965) dark-matter halo.

    Attributes
    ----------
    rho_minus2_msun_kpc3:
        Density at :math:`r = r_{-2}` in :math:`M_\\odot\\,\\mathrm{kpc}^{-3}`.
    r_minus2_kpc:
        Scale radius :math:`r_{-2}` in kpc where :math:`d\\ln\\rho/d\\ln r = -2`.
    alpha_e:
        Einasto shape parameter :math:`\\alpha_e > 0` (default ``0.18``).
    """

    rho_minus2_msun_kpc3: float
    r_minus2_kpc: float
    alpha_e: float = DEFAULT_EINASTO_ALPHA

    def __post_init__(self) -> None:
        object.__setattr__(
            self,
            "rho_minus2_msun_kpc3",
            _validate_positive(self.rho_minus2_msun_kpc3, "rho_minus2_msun_kpc3"),
        )
        object.__setattr__(
            self,
            "r_minus2_kpc",
            _validate_positive(self.r_minus2_kpc, "r_minus2_kpc"),
        )
        object.__setattr__(
            self,
            "alpha_e",
            _validate_positive(self.alpha_e, "alpha_e"),
        )

    def density(self, r_kpc: float) -> float:
        """Evaluate :math:`\\rho(r)` in :math:`M_\\odot\\,\\mathrm{kpc}^{-3}`."""
        return einasto_density(
            r_kpc,
            self.rho_minus2_msun_kpc3,
            self.r_minus2_kpc,
            alpha_e=self.alpha_e,
        )

    def log_slope(self, r_kpc: float) -> float:
        """Evaluate logarithmic density slope :math:`d\\ln\\rho/d\\ln r`."""
        return einasto_log_slope(r_kpc, self.r_minus2_kpc, alpha_e=self.alpha_e)


@dataclass(frozen=True)
class NFWVmaxSummary:
    """Structured summary of an NFW halo's circular velocity peak."""

    m200_msun: float
    r200_kpc: float
    c200: float
    r_s_kpc: float
    r_max_kpc: float
    v200_kms: float
    v_max_kms: float
    vmax_to_v200: float


def nfw_vmax_summary(
    m200_msun: float,
    r200_kpc: float,
    c200: float,
) -> NFWVmaxSummary:
    """Return a structured :class:`NFWVmaxSummary` for an NFW halo."""
    m200 = _validate_positive(m200_msun, "m200_msun")
    r200 = _validate_positive(r200_kpc, "r200_kpc")
    c = _validate_positive(c200, "c200")
    v_max, r_max = nfw_vmax_and_rmax(m200, r200, c)
    v200 = math.sqrt(G_KPC_KMS2_MSUN * m200 / r200)
    return NFWVmaxSummary(
        m200_msun=m200,
        r200_kpc=r200,
        c200=c,
        r_s_kpc=r200 / c,
        r_max_kpc=r_max,
        v200_kms=v200,
        v_max_kms=v_max,
        vmax_to_v200=v_max / v200,
    )


@dataclass(frozen=True)
class NFWOverdensityConversion:
    """Structured result of an NFW overdensity mass/concentration conversion."""

    m_delta1_msun: float
    c_delta1: float
    delta1: float
    m_delta2_msun: float
    c_delta2: float
    delta2: float
    mass_ratio: float
    radius_ratio: float


def nfw_overdensity_conversion_summary(
    m_delta1_msun: float,
    c_delta1: float,
    delta1: float,
    delta2: float,
) -> NFWOverdensityConversion:
    """Return a structured :class:`NFWOverdensityConversion` summary."""
    m1 = _validate_positive(m_delta1_msun, "m_delta1_msun")
    c1 = _validate_positive(c_delta1, "c_delta1")
    d1 = _validate_positive(delta1, "delta1")
    d2 = _validate_positive(delta2, "delta2")
    m2, c2 = nfw_convert_overdensity_mass(m1, c1, d1, d2)
    return NFWOverdensityConversion(
        m_delta1_msun=m1,
        c_delta1=c1,
        delta1=d1,
        m_delta2_msun=m2,
        c_delta2=c2,
        delta2=d2,
        mass_ratio=m2 / m1,
        radius_ratio=c2 / c1,
    )
