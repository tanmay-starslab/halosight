"""Pure-Python stellar-to-halo mass relation (SHMR), baryon conversion efficiency & halo mass inversion.

Zero-dependency, offline utilities implementing canonical abundance-matching
stellar-to-halo mass relations (SHMR) and baryon conversion diagnostics
without requiring ``astropy`` or ``scipy``:

- **Moster, Naab & White (2013)** redshift-evolving double-power-law SHMR
  :math:`M_\\star / M_h(M_h, z)` (MNRAS, 428, 3121, Eqs. 2, 11–14 & Table 1),
  evaluated in log-space for numerical stability across arbitrary halo masses.
- **Analytical peak-efficiency halo mass** :math:`M_{h,\\mathrm{peak}}(z)`
  maximizing :math:`M_\\star / M_h` for Moster et al. (2013).
- **Exact halo-mass inversion** :math:`M_h(M_\\star, z)` via bracketed
  bisection in :math:`\\log_{10} M_h` exploiting the strict monotonicity of
  :math:`M_\\star(M_h)` (:math:`1 - \\gamma(z) > 0`).
- **Behroozi, Wechsler & Conroy (2013)** redshift-evolving SHMR
  :math:`M_\\star(M_h, z)` (ApJ, 770, 57, Section 5, Eqs. 3–4 & Table 2).
- **Integrated baryon conversion efficiency**
  :math:`\\epsilon_{\\mathrm{bar}} = M_\\star / (f_b M_h)` using the Planck
  2018 cosmic baryon fraction :math:`f_b = \\Omega_b / \\Omega_m \\approx 0.1573`.

References
----------
- Moster, B. P., Naab, T., & White, S. D. M. (2013), MNRAS, 428, 3121,
  Eqs. 2, 11–14, Table 1 (calibrated over :math:`0 \\le z \\le 4`).
- Behroozi, P. S., Wechsler, R. H., & Conroy, C. (2013), ApJ, 770, 57,
  Section 5, Eqs. 3–4, Table 2 (calibrated over :math:`0 \\le z \\le 8`).
- Wechsler, R. H., & Tinker, J. L. (2018), ARA&A, 56, 435
  (review of the galaxy–halo connection).
- Planck Collaboration VI (2020), A&A, 641, A6, Table 2
  (:math:`f_b = \\Omega_b / \\Omega_m \\approx 0.1573`).
"""

from __future__ import annotations

import math
from dataclasses import dataclass
from typing import Any

__all__ = [
    "Behroozi13Params",
    "DEFAULT_COSMIC_BARYON_FRACTION",
    "Moster13Params",
    "baryon_conversion_efficiency",
    "behroozi13_params",
    "behroozi13_shmr_ratio",
    "behroozi13_stellar_mass_msun",
    "moster13_halo_mass_from_stellar_mass_msun",
    "moster13_params",
    "moster13_peak_efficiency_halo_mass_msun",
    "moster13_shmr_ratio",
    "moster13_stellar_mass_msun",
]

#: Default Planck 2018 cosmic baryon fraction f_b = Omega_b / Omega_m.
DEFAULT_COSMIC_BARYON_FRACTION: float = 0.1573

#: Natural logarithm of 10, precomputed for log10 <-> ln conversions.
_LN_10: float = math.log(10.0)

#: Maximum exponent for exp(x) without float64 overflow (~709.78).
_MAX_EXP_ARG: float = 700.0

#: Maximum log10(M_h / Msun) representable in IEEE-754 float64.
_MAX_LOG10_FLOAT64: float = 308.0

#: Minimum log10(M_h / Msun) safely representable as a normal IEEE-754 float64.
_MIN_LOG10_FLOAT64: float = -307.0

#: Maximum bisection iterations for halo-mass inversion.
_MAX_BISECTION_ITERS: int = 200


# ---------------------------------------------------------------------------
# Input validation helpers
# ---------------------------------------------------------------------------


def _is_bool_like(value: Any) -> bool:
    return isinstance(value, bool) or type(value).__name__ == "bool_"


def _require_finite_float(value: Any, name: str) -> float:
    if _is_bool_like(value) or not isinstance(value, (int, float)):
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


def _validate_unit_interval_upper_inclusive(value: float, name: str) -> float:
    out = _require_finite_float(value, name)
    if out <= 0.0 or out > 1.0:
        raise ValueError(f"{name} must satisfy 0 < {name} <= 1, got {value!r}")
    return out


def _validate_rtol(rtol: float) -> float:
    out = _require_finite_float(rtol, "rtol")
    if out <= 0.0 or out >= 1.0:
        raise ValueError(f"rtol must satisfy 0 < rtol < 1, got {rtol!r}")
    return out


def _softplus(x: float) -> float:
    """Numerically stable log(1 + exp(x)) avoiding overflow for large x."""
    if x > 50.0:
        return x
    if x < -_MAX_EXP_ARG:
        return 0.0
    if x >= 0.0:
        return x + math.log1p(math.exp(-x))
    return math.log1p(math.exp(x))


# ---------------------------------------------------------------------------
# Moster, Naab & White (2013) SHMR
# ---------------------------------------------------------------------------


@dataclass(frozen=True)
class Moster13Params:
    """Redshift-dependent parameters of the Moster, Naab & White (2013) SHMR.

    Attributes
    ----------
    redshift:
        Cosmological redshift :math:`z \\ge 0`.
    log10_m1_msun:
        Characteristic halo mass :math:`\\log_{10}(M_1(z) / M_\\odot)`.
    m1_msun:
        Characteristic halo mass :math:`M_1(z) = 10^{\\log_{10} M_1(z)}`
        [:math:`M_\\odot`].
    n_norm:
        Normalization parameter :math:`N(z)` (dimensionless).
    beta:
        Low-mass power-law slope :math:`\\beta(z) > 0` (dimensionless).
    gamma:
        High-mass power-law slope :math:`\\gamma(z) > 0` (dimensionless).
    """

    redshift: float
    log10_m1_msun: float
    m1_msun: float
    n_norm: float
    beta: float
    gamma: float


def moster13_params(redshift: float = 0.0) -> Moster13Params:
    """Evaluate Moster, Naab & White (2013) SHMR parameters at redshift :math:`z`.

    Implements Eqs. 11–14 and Table 1 of Moster, Naab & White (2013, MNRAS,
    428, 3121) using :math:`x = z / (1 + z)`:

    .. math::
        \\log_{10} M_1(z) = 11.590 + 1.195\\,x

    .. math::
        N(z) = 0.0351 - 0.0247\\,x

    .. math::
        \\beta(z) = 1.376 - 0.826\\,x

    .. math::
        \\gamma(z) = 0.608 + 0.329\\,x

    The empirical fit is calibrated for :math:`0 \\le z \\le 4`, and remains
    mathematically well-defined with :math:`N(z) > 0`, :math:`\\beta(z) > 0`,
    and :math:`0 < \\gamma(z) < 0.937 < 1` for all :math:`z \\ge 0`.

    Parameters
    ----------
    redshift:
        Cosmological redshift :math:`z \\ge 0` (dimensionless).

    Returns
    -------
    Moster13Params
        Frozen dataclass containing the evaluated SHMR parameters.
    """
    z_val = _validate_non_negative(redshift, "redshift")
    x = z_val / (1.0 + z_val)

    log10_m1 = 11.590 + 1.195 * x
    n_norm = 0.0351 - 0.0247 * x
    beta = 1.376 - 0.826 * x
    gamma = 0.608 + 0.329 * x

    return Moster13Params(
        redshift=z_val,
        log10_m1_msun=log10_m1,
        m1_msun=math.pow(10.0, log10_m1),
        n_norm=n_norm,
        beta=beta,
        gamma=gamma,
    )


def _moster13_log_shmr_ratio_from_log10_mh(
    log10_mh: float,
    params: Moster13Params,
) -> float:
    """Compute :math:`\\ln(M_\\star / M_h)` stably in log-space."""
    delta = log10_mh - params.log10_m1_msun
    a = -params.beta * delta * _LN_10
    b = params.gamma * delta * _LN_10
    hi = a if a >= b else b
    diff = abs(a - b)
    log_denom = hi + (0.0 if diff > _MAX_EXP_ARG else math.log1p(math.exp(-diff)))
    return math.log(2.0 * params.n_norm) - log_denom


def _moster13_log_stellar_mass_from_log10_mh(
    log10_mh: float,
    params: Moster13Params,
) -> float:
    """Compute :math:`\\ln(M_\\star / M_\\odot)` stably in log-space."""
    return log10_mh * _LN_10 + _moster13_log_shmr_ratio_from_log10_mh(log10_mh, params)


def moster13_shmr_ratio(m_halo_msun: float, redshift: float = 0.0) -> float:
    """Stellar-to-halo mass ratio :math:`M_\\star / M_h` (Moster, Naab & White 2013).

    Evaluates Eq. 2 of Moster, Naab & White (2013, MNRAS, 428, 3121):

    .. math::
        \\frac{M_\\star}{M_h} = 2\\,N(z) \\left[
            \\left(\\frac{M_h}{M_1(z)}\\right)^{-\\beta(z)} +
            \\left(\\frac{M_h}{M_1(z)}\\right)^{\\gamma(z)}
        \\right]^{-1}

    Computed entirely in log-space via log-sum-exp so extreme halo masses
    never overflow intermediate exponentials.

    Parameters
    ----------
    m_halo_msun:
        Dark-matter halo mass :math:`M_h > 0` [:math:`M_\\odot`].
    redshift:
        Cosmological redshift :math:`z \\ge 0` (dimensionless).

    Returns
    -------
    float
        Dimensionless stellar-to-halo mass ratio :math:`M_\\star / M_h`.
    """
    mh_val = _validate_positive(m_halo_msun, "m_halo_msun")
    params = moster13_params(redshift)
    log_ratio = _moster13_log_shmr_ratio_from_log10_mh(math.log10(mh_val), params)
    return math.exp(log_ratio)


def moster13_stellar_mass_msun(m_halo_msun: float, redshift: float = 0.0) -> float:
    """Central galaxy stellar mass :math:`M_\\star(M_h, z)` (Moster, Naab & White 2013).

    Computes :math:`M_\\star = M_h \\cdot (M_\\star / M_h)` directly in
    log-space to prevent intermediate underflow at extreme halo masses.
    Because :math:`1 - \\gamma(z) > 0` for all :math:`z \\ge 0`,
    :math:`M_\\star(M_h)` is strictly monotonically increasing in :math:`M_h`.

    Parameters
    ----------
    m_halo_msun:
        Dark-matter halo mass :math:`M_h > 0` [:math:`M_\\odot`].
    redshift:
        Cosmological redshift :math:`z \\ge 0` (dimensionless).

    Returns
    -------
    float
        Stellar mass :math:`M_\\star` [:math:`M_\\odot`].
    """
    mh_val = _validate_positive(m_halo_msun, "m_halo_msun")
    params = moster13_params(redshift)
    log_mstar = _moster13_log_stellar_mass_from_log10_mh(math.log10(mh_val), params)
    return math.exp(log_mstar)


def moster13_peak_efficiency_halo_mass_msun(redshift: float = 0.0) -> float:
    """Analytical halo mass maximizing :math:`M_\\star / M_h` (Moster et al. 2013).

    Setting :math:`\\frac{d}{dM_h}(M_\\star / M_h) = 0` yields the exact
    peak-efficiency halo mass:

    .. math::
        M_{h,\\mathrm{peak}}(z) = M_1(z) \\left(
            \\frac{\\beta(z)}{\\gamma(z)}
        \\right)^{\\frac{1}{\\beta(z) + \\gamma(z)}}

    At :math:`z = 0`, :math:`M_{h,\\mathrm{peak}} \\approx 5.87 \\times 10^{11}\\,M_\\odot`
    (:math:`\\log_{10} M_{h,\\mathrm{peak}} \\approx 11.77`).

    Parameters
    ----------
    redshift:
        Cosmological redshift :math:`z \\ge 0` (dimensionless).

    Returns
    -------
    float
        Peak-efficiency halo mass :math:`M_{h,\\mathrm{peak}}(z)` [:math:`M_\\odot`].
    """
    params = moster13_params(redshift)
    log10_peak = params.log10_m1_msun + math.log10(params.beta / params.gamma) / (
        params.beta + params.gamma
    )
    return math.pow(10.0, log10_peak)


def moster13_halo_mass_from_stellar_mass_msun(
    m_star_msun: float,
    redshift: float = 0.0,
    *,
    rtol: float = 1e-10,
) -> float:
    """Invert Moster et al. (2013) SHMR to obtain halo mass :math:`M_h(M_\\star, z)`.

    Uses exact bracketed bisection in :math:`\\log_{10} M_h` on the strictly
    monotonic relation :math:`\\ln M_\\star(\\log_{10} M_h)` (strictly
    increasing for all :math:`M_h > 0` and :math:`z \\ge 0`, since
    :math:`1 - \\gamma(z) > 0` everywhere, and in particular
    :math:`\\gamma(z) < 0.88` over the calibrated range :math:`0 \\le z \\le 4`).

    Parameters
    ----------
    m_star_msun:
        Galaxy stellar mass :math:`M_\\star > 0` [:math:`M_\\odot`].
    redshift:
        Cosmological redshift :math:`z \\ge 0` (dimensionless).
    rtol:
        Relative tolerance in :math:`M_h` and :math:`M_\\star`
        (:math:`0 < \\mathrm{rtol} < 1`, default ``1e-10``).

    Returns
    -------
    float
        Dark-matter halo mass :math:`M_h` [:math:`M_\\odot`].

    Raises
    ------
    ValueError
        If inputs are invalid or if the inverted halo mass falls outside the
        representable IEEE-754 float64 range.
    """
    mstar_val = _validate_positive(m_star_msun, "m_star_msun")
    rtol_val = _validate_rtol(rtol)
    params = moster13_params(redshift)

    target_log_mstar = math.log(mstar_val)

    lo = params.log10_m1_msun - 6.0
    hi = params.log10_m1_msun + 6.0

    step = 6.0
    while _moster13_log_stellar_mass_from_log10_mh(lo, params) > target_log_mstar:
        hi = lo
        lo -= step
        step *= 2.0
        if lo < _MIN_LOG10_FLOAT64:
            lo = _MIN_LOG10_FLOAT64
            if _moster13_log_stellar_mass_from_log10_mh(lo, params) > target_log_mstar:
                raise ValueError(
                    f"m_star_msun={mstar_val!r} implies a halo mass below float64 range"
                )
            break

    step = 6.0
    while _moster13_log_stellar_mass_from_log10_mh(hi, params) < target_log_mstar:
        lo = hi
        hi += step
        step *= 2.0
        if hi > _MAX_LOG10_FLOAT64:
            hi = _MAX_LOG10_FLOAT64
            if _moster13_log_stellar_mass_from_log10_mh(hi, params) < target_log_mstar:
                raise ValueError(
                    f"m_star_msun={mstar_val!r} implies a halo mass above float64 range"
                )
            break

    mid = 0.5 * (lo + hi)
    for _ in range(_MAX_BISECTION_ITERS):
        mid = 0.5 * (lo + hi)
        if mid == lo or mid == hi:
            break
        log_mstar_mid = _moster13_log_stellar_mass_from_log10_mh(mid, params)
        err = log_mstar_mid - target_log_mstar
        if abs(err) <= rtol_val and (hi - lo) * _LN_10 <= rtol_val:
            break
        if err < 0.0:
            lo = mid
        else:
            hi = mid

    return math.pow(10.0, mid)


# ---------------------------------------------------------------------------
# Behroozi, Wechsler & Conroy (2013) SHMR
# ---------------------------------------------------------------------------


@dataclass(frozen=True)
class Behroozi13Params:
    """Redshift-dependent parameters of the Behroozi, Wechsler & Conroy (2013) SHMR.

    Attributes
    ----------
    redshift:
        Cosmological redshift :math:`z \\ge 0`.
    scale_factor:
        Cosmic scale factor :math:`a = 1 / (1 + z)`.
    log10_m1_msun:
        Characteristic halo mass :math:`\\log_{10}(M_1(a) / M_\\odot)`.
    log10_epsilon:
        Characteristic stellar-to-halo mass ratio parameter
        :math:`\\log_{10} \\epsilon(a)`.
    alpha:
        Faint-end slope parameter :math:`\\alpha(a)`.
    delta:
        Massive-end strength parameter :math:`\\delta(a)`.
    gamma:
        Massive-end index parameter :math:`\\gamma(a)`.
    """

    redshift: float
    scale_factor: float
    log10_m1_msun: float
    log10_epsilon: float
    alpha: float
    delta: float
    gamma: float


def behroozi13_params(redshift: float = 0.0) -> Behroozi13Params:
    """Evaluate Behroozi, Wechsler & Conroy (2013) SHMR parameters at redshift :math:`z`.

    Implements the best-fit parametrization of Behroozi, Wechsler & Conroy
    (2013, ApJ, 770, 57, Section 5, Eq. 3 & Table 2) with
    :math:`a = 1 / (1 + z)` and :math:`\\nu(a) = \\exp(-4 a^2)`:

    .. math::
        \\log_{10} M_1(a) = 11.514 + (-1.793\\,(a - 1) - 0.251\\,z)\\,\\nu

    .. math::
        \\log_{10} \\epsilon(a) = -1.777 + (-0.006\\,(a - 1))\\,\\nu - 0.119\\,(a - 1)

    .. math::
        \\alpha(a) = -1.412 + (0.731\\,(a - 1))\\,\\nu

    .. math::
        \\delta(a) = 3.508 + (2.608\\,(a - 1) - 0.043\\,z)\\,\\nu

    .. math::
        \\gamma(a) = 0.316 + (1.319\\,(a - 1) + 0.279\\,z)\\,\\nu

    Calibrated over :math:`0 \\le z \\le 8` (Wechsler & Tinker 2018).

    Parameters
    ----------
    redshift:
        Cosmological redshift :math:`z \\ge 0` (dimensionless).

    Returns
    -------
    Behroozi13Params
        Frozen dataclass containing the evaluated SHMR parameters.
    """
    z_val = _validate_non_negative(redshift, "redshift")
    a = 1.0 / (1.0 + z_val)
    nu = math.exp(-4.0 * a * a)
    am1 = a - 1.0

    log10_m1 = 11.514 + (-1.793 * am1 - 0.251 * z_val) * nu
    log10_eps = -1.777 + (-0.006 * am1) * nu - 0.119 * am1
    alpha = -1.412 + (0.731 * am1) * nu
    delta = 3.508 + (2.608 * am1 - 0.043 * z_val) * nu
    gamma = 0.316 + (1.319 * am1 + 0.279 * z_val) * nu

    return Behroozi13Params(
        redshift=z_val,
        scale_factor=a,
        log10_m1_msun=log10_m1,
        log10_epsilon=log10_eps,
        alpha=alpha,
        delta=delta,
        gamma=gamma,
    )


def _behroozi13_f(x: float, params: Behroozi13Params) -> float:
    """Evaluate the Behroozi+13 Eq. 3 auxiliary function :math:`f(x)` stably."""
    # Term 1: -log10(10^(alpha * x) + 1) = -softplus(alpha * x * ln(10)) / ln(10)
    term1 = -_softplus(params.alpha * x * _LN_10) / _LN_10

    # Term 2: delta * (log10(1 + exp(x)))^gamma / (1 + exp(10^(-x)))
    neg_x = -x
    if neg_x > 2.84:
        # 10^(-x) > ~692 => exp(10^(-x)) overflows; term2 underflows to 0.
        term2 = 0.0
    else:
        base = _softplus(x) / _LN_10
        if base <= 0.0:
            term2 = 0.0
        else:
            pow10_neg_x = 0.0 if neg_x < -300.0 else math.pow(10.0, neg_x)
            denom = 1.0 + math.exp(pow10_neg_x)
            term2 = params.delta * math.pow(base, params.gamma) / denom

    return term1 + term2


def behroozi13_stellar_mass_msun(m_halo_msun: float, redshift: float = 0.0) -> float:
    """Central galaxy stellar mass :math:`M_\\star(M_h, z)` (Behroozi et al. 2013).

    Evaluates Eq. 3 of Behroozi, Wechsler & Conroy (2013, ApJ, 770, 57):

    .. math::
        \\log_{10} M_\\star(M_h) = \\log_{10}(\\epsilon M_1)
        + f\\!\\left(\\log_{10}\\frac{M_h}{M_1}\\right) - f(0)

    Parameters
    ----------
    m_halo_msun:
        Dark-matter halo mass :math:`M_h > 0` [:math:`M_\\odot`].
    redshift:
        Cosmological redshift :math:`z \\ge 0` (dimensionless).

    Returns
    -------
    float
        Stellar mass :math:`M_\\star` [:math:`M_\\odot`].
    """
    mh_val = _validate_positive(m_halo_msun, "m_halo_msun")
    params = behroozi13_params(redshift)
    x = math.log10(mh_val) - params.log10_m1_msun
    log10_mstar = (
        params.log10_epsilon
        + params.log10_m1_msun
        + _behroozi13_f(x, params)
        - _behroozi13_f(0.0, params)
    )
    return math.pow(10.0, log10_mstar)


def behroozi13_shmr_ratio(m_halo_msun: float, redshift: float = 0.0) -> float:
    """Stellar-to-halo mass ratio :math:`M_\\star / M_h` (Behroozi et al. 2013).

    Parameters
    ----------
    m_halo_msun:
        Dark-matter halo mass :math:`M_h > 0` [:math:`M_\\odot`].
    redshift:
        Cosmological redshift :math:`z \\ge 0` (dimensionless).

    Returns
    -------
    float
        Dimensionless stellar-to-halo mass ratio :math:`M_\\star / M_h`.
    """
    mh_val = _validate_positive(m_halo_msun, "m_halo_msun")
    params = behroozi13_params(redshift)
    log10_mh = math.log10(mh_val)
    x = log10_mh - params.log10_m1_msun
    log10_ratio = (
        params.log10_epsilon
        + params.log10_m1_msun
        + _behroozi13_f(x, params)
        - _behroozi13_f(0.0, params)
        - log10_mh
    )
    return math.pow(10.0, log10_ratio)


# ---------------------------------------------------------------------------
# Integrated baryon conversion efficiency
# ---------------------------------------------------------------------------


def baryon_conversion_efficiency(
    m_star_msun: float,
    m_halo_msun: float,
    *,
    cosmic_baryon_fraction: float = DEFAULT_COSMIC_BARYON_FRACTION,
) -> float:
    """Integrated baryon conversion efficiency :math:`\\epsilon_{\\mathrm{bar}}`.

    Computes the fraction of a halo's cosmic baryon budget converted into
    stars (e.g. Moster, Naab & White 2013; Behroozi, Wechsler & Conroy 2013;
    Wechsler & Tinker 2018):

    .. math::
        \\epsilon_{\\mathrm{bar}} = \\frac{M_\\star}{f_b\\,M_h}

    where :math:`f_b = \\Omega_b / \\Omega_m` defaults to the Planck 2018
    value ``0.1573``. For :math:`L^\\star` halos (:math:`M_h \\sim 10^{12}\\,M_\\odot`
    at :math:`z = 0`), :math:`\\epsilon_{\\mathrm{bar}}` peaks near
    :math:`\\sim 0.20\\text{--}0.24` (20–24%).

    Parameters
    ----------
    m_star_msun:
        Galaxy stellar mass :math:`M_\\star > 0` [:math:`M_\\odot`].
    m_halo_msun:
        Dark-matter halo mass :math:`M_h > 0` [:math:`M_\\odot`].
    cosmic_baryon_fraction:
        Cosmic baryon fraction :math:`f_b = \\Omega_b / \\Omega_m` satisfying
        :math:`0 < f_b \\le 1` (default Planck 2018 ``0.1573``).

    Returns
    -------
    float
        Dimensionless baryon conversion efficiency :math:`\\epsilon_{\\mathrm{bar}}`.
    """
    mstar_val = _validate_positive(m_star_msun, "m_star_msun")
    mh_val = _validate_positive(m_halo_msun, "m_halo_msun")
    fb_val = _validate_unit_interval_upper_inclusive(
        cosmic_baryon_fraction, "cosmic_baryon_fraction"
    )
    return mstar_val / (fb_val * mh_val)
