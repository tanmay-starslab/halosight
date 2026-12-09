"""Pure-Python parametric galaxy star formation history (SFH) models.

Zero-dependency, offline utilities for computing instantaneous star formation
rates (SFRs), cumulative formed stellar masses, and exact analytical
mass-weighted mean stellar ages for the three canonical parametric SFH families
used in galaxy spectral energy distribution (SED) fitting and evolutionary
modeling:

1. **Exponentially declining** (:math:`\\tau`) SFH (Bruzual & Charlot 2003):
   :math:`\\mathrm{SFR}(t) = \\mathrm{SFR}_0\\,e^{-t/\\tau}`.
2. **Delayed-**\\ :math:`\\tau` SFH (Carnall et al. 2019; Leja et al. 2019):
   :math:`\\mathrm{SFR}(t) = A\\,t\\,e^{-t/\\tau}`, peaking at
   :math:`t = \\tau` with :math:`\\mathrm{SFR}_{\\max} = A\\tau / e`.
3. **Log-normal** SFH (Gladders et al. 2013; Diemer et al. 2017):
   :math:`\\mathrm{SFR}(t) = \\frac{M_{\\mathrm{tot}} / 10^9}{\\sqrt{2\\pi}\\,\\tau_{\\ln}\\,t}`
   :math:`\\exp\\!\\left[-\\frac{(\\ln(t / t_0))^2}{2\\tau_{\\ln}^2}\\right]`.

All cumulative mass and mass-weighted age formulas use cancellation-free
analytical expressions (``-math.expm1``, high-order Taylor expansions in the
small-:math:`u = t_{\\mathrm{obs}}/\\tau` regime, and scaled complementary error
functions :math:`\\mathrm{erfcx}` in the log-normal tail) so that constant-SFR
and linear-SFR limits are exact to near machine precision without requiring
``numpy``, ``scipy``, or ``astropy``.

References
----------
- Bruzual, G., & Charlot, S. (2003), MNRAS, 344, 1000 (stellar population
  synthesis models and exponentially declining :math:`\\tau` star formation
  histories).
- Gladders, M. D., Oemler, A., Dressler, A., Poggianti, B., Vulcani, B., &
  Abramson, L. (2013), ApJ, 770, 64 (Eq. 1: log-normal parameterization of
  cosmic and individual galaxy star formation histories).
- Diemer, B., Sparre, M., Abramson, L. E., & Torrey, P. (2017), ApJ, 839, 26
  (log-normal SFH peak times, widths, and comparisons to cosmological
  hydrodynamic simulations).
- Carnall, A. C., Leja, J., Johnson, B. D., McLure, R. J., Dunlop, J. S., &
  Conroy, C. (2019), ApJ, 873, 44 (how to measure galaxy star formation
  histories; parametric :math:`\\tau`, delayed-:math:`\\tau`, and log-normal
  priors and mass-weighted stellar ages).
- Leja, J., Carnall, A. C., Johnson, B. D., Conroy, C., & Speagle, J. S.
  (2019), ApJ, 876, 3 (non-parametric vs. parametric SFH recovery and
  mass-weighted age biases).
"""

from __future__ import annotations

import math
from dataclasses import dataclass
from typing import Any

__all__ = [
    "DelayedTauSFH",
    "ExpTauSFH",
    "LogNormalSFH",
    "SFHSummary",
    "YR_PER_GYR",
    "delayed_tau_formed_mass_msun",
    "delayed_tau_mass_weighted_age_gyr",
    "delayed_tau_sfr",
    "exp_tau_formed_mass_msun",
    "exp_tau_mass_weighted_age_gyr",
    "exp_tau_sfr",
    "lognormal_sfh_formed_mass_msun",
    "lognormal_sfh_mass_weighted_age_gyr",
    "lognormal_sfh_peak_time_gyr",
    "lognormal_sfh_sfr",
]

#: Exact number of years per gigayear [yr Gyr^-1].
YR_PER_GYR: float = 1.0e9

_SQRT_2: float = math.sqrt(2.0)
_SQRT_2PI: float = math.sqrt(2.0 * math.pi)
_INV_SQRT_PI: float = 1.0 / math.sqrt(math.pi)

# Small-u thresholds for cancellation-free Taylor series.
_EXP_TAU_AGE_TAYLOR_U: float = 1.0e-4
_DELAYED_TAU_MASS_TAYLOR_U: float = 1.0e-3
_DELAYED_TAU_AGE_TAYLOR_U: float = 1.0e-2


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


def _validate_nonnegative(value: float, name: str) -> float:
    out = _require_finite_float(value, name)
    if out < 0.0:
        raise ValueError(f"{name} must be non-negative, got {value!r}")
    return out


def _erfcx_nonneg(z: float) -> float:
    """Compute scaled complementary error function :math:`e^{z^2}\\mathrm{erfc}(z)` for :math:`z \\ge 0`.

    Uses direct evaluation for :math:`0 \\le z < 5` and Laplace's continued
    fraction for :math:`z \\ge 5`, achieving full IEEE-754 double precision
    without overflow or underflow for arbitrarily large :math:`z`.
    """
    if z < 5.0:
        return math.exp(z * z) * math.erfc(z)
    # Laplace continued fraction:
    # erfcx(z) = (1/sqrt(pi)) * 1 / (z + (1/2) / (z + 1 / (z + (3/2) / (z + ...))))
    # Evaluated bottom-up over 16 levels (error < 1e-16 for all z >= 5).
    denom = z
    for k in range(16, 0, -1):
        denom = z + (0.5 * k) / denom
    return _INV_SQRT_PI / denom


def exp_tau_sfr(t_gyr: float, sfr0_msun_yr: float, tau_gyr: float) -> float:
    """Compute instantaneous SFR for an exponentially declining (:math:`\\tau`) SFH.

    Evaluates the Bruzual & Charlot (2003) exponentially declining star
    formation history:

    .. math::
        \\mathrm{SFR}(t) = \\mathrm{SFR}_0\\,e^{-t / \\tau}

    Parameters
    ----------
    t_gyr : float
        Time elapsed since onset of star formation in Gyr (:math:`t \\ge 0`).
    sfr0_msun_yr : float
        Initial star formation rate :math:`\\mathrm{SFR}_0` at :math:`t = 0` in
        :math:`M_\\odot\\,\\mathrm{yr}^{-1}` (:math:`> 0`).
    tau_gyr : float
        Exponential e-folding timescale :math:`\\tau` in Gyr (:math:`> 0`).

    Returns
    -------
    float
        Instantaneous star formation rate :math:`\\mathrm{SFR}(t)` in
        :math:`M_\\odot\\,\\mathrm{yr}^{-1}`.
    """
    t = _validate_nonnegative(t_gyr, "t_gyr")
    sfr0 = _validate_positive(sfr0_msun_yr, "sfr0_msun_yr")
    tau = _validate_positive(tau_gyr, "tau_gyr")
    return sfr0 * math.exp(-t / tau)


def exp_tau_formed_mass_msun(
    t_obs_gyr: float,
    sfr0_msun_yr: float,
    tau_gyr: float,
) -> float:
    """Compute cumulative stellar mass formed under an exponentially declining SFH.

    Evaluates the exact integral of :math:`\\mathrm{SFR}(t) = \\mathrm{SFR}_0 e^{-t/\\tau}`
    over :math:`[0, t_{\\mathrm{obs}}]`:

    .. math::
        M(t_{\\mathrm{obs}}) = \\mathrm{SFR}_0 \\cdot 10^9 \\cdot \\tau
        \\left(1 - e^{-t_{\\mathrm{obs}} / \\tau}\\right)

    Uses ``-math.expm1(-t_obs / tau)`` to avoid catastrophic cancellation in
    the constant-SFR limit :math:`\\tau \\gg t_{\\mathrm{obs}}`, where
    :math:`M(t_{\\mathrm{obs}}) \\to \\mathrm{SFR}_0 \\cdot 10^9 \\cdot t_{\\mathrm{obs}}`.

    Parameters
    ----------
    t_obs_gyr : float
        Observation time since onset of star formation in Gyr (:math:`\\ge 0`).
    sfr0_msun_yr : float
        Initial star formation rate :math:`\\mathrm{SFR}_0` in
        :math:`M_\\odot\\,\\mathrm{yr}^{-1}` (:math:`> 0`).
    tau_gyr : float
        Exponential e-folding timescale :math:`\\tau` in Gyr (:math:`> 0`).

    Returns
    -------
    float
        Cumulative formed stellar mass :math:`M(t_{\\mathrm{obs}})` in
        :math:`M_\\odot` (prior to stellar mass-loss / recycling).
    """
    t_obs = _validate_nonnegative(t_obs_gyr, "t_obs_gyr")
    sfr0 = _validate_positive(sfr0_msun_yr, "sfr0_msun_yr")
    tau = _validate_positive(tau_gyr, "tau_gyr")
    if t_obs == 0.0:
        return 0.0
    u = t_obs / tau
    return sfr0 * YR_PER_GYR * tau * (-math.expm1(-u))


def exp_tau_mass_weighted_age_gyr(t_obs_gyr: float, tau_gyr: float) -> float:
    """Compute exact analytical mass-weighted mean stellar age for an exp-:math:`\\tau` SFH.

    Evaluates the mass-weighted mean stellar age at observation time
    :math:`t_{\\mathrm{obs}}` (Carnall et al. 2019; Leja et al. 2019):

    .. math::
        \\langle a_\\star \\rangle = t_{\\mathrm{obs}}
        - \\frac{\\int_0^{t_{\\mathrm{obs}}} t\\,e^{-t/\\tau}\\,dt}
               {\\int_0^{t_{\\mathrm{obs}}} e^{-t/\\tau}\\,dt}
        = \\frac{t_{\\mathrm{obs}}}{1 - e^{-t_{\\mathrm{obs}}/\\tau}} - \\tau

    For :math:`u = t_{\\mathrm{obs}} / \\tau < 10^{-4}`, uses the exact Taylor
    series :math:`\\langle a_\\star \\rangle = t_{\\mathrm{obs}}(1/2 + u/12 - u^3/720)`
    to eliminate catastrophic cancellation and recover the exact constant-SFR
    limit :math:`\\langle a_\\star \\rangle \\to t_{\\mathrm{obs}} / 2` as
    :math:`\\tau \\to \\infty`.

    Parameters
    ----------
    t_obs_gyr : float
        Observation time since onset of star formation in Gyr (:math:`> 0`).
    tau_gyr : float
        Exponential e-folding timescale :math:`\\tau` in Gyr (:math:`> 0`).

    Returns
    -------
    float
        Mass-weighted mean stellar age :math:`\\langle a_\\star \\rangle` in Gyr.
    """
    t_obs = _validate_positive(t_obs_gyr, "t_obs_gyr")
    tau = _validate_positive(tau_gyr, "tau_gyr")
    u = t_obs / tau
    if u < _EXP_TAU_AGE_TAYLOR_U:
        return t_obs * (0.5 + u / 12.0 - (u * u * u) / 720.0)
    return t_obs / (-math.expm1(-u)) - tau


def delayed_tau_sfr(
    t_gyr: float,
    norm_msun_yr_per_gyr: float,
    tau_gyr: float,
) -> float:
    """Compute instantaneous SFR for a delayed-:math:`\\tau` SFH.

    Evaluates the delayed-exponential star formation history widely used in
    galaxy SED fitting (Carnall et al. 2019; Leja et al. 2019):

    .. math::
        \\mathrm{SFR}(t) = A\\,t\\,e^{-t / \\tau}

    which rises linearly from zero at :math:`t = 0`, reaches a peak
    :math:`\\mathrm{SFR}_{\\max} = A\\tau / e` at :math:`t = \\tau`, and
    declines exponentially at late times.

    Parameters
    ----------
    t_gyr : float
        Time elapsed since onset of star formation in Gyr (:math:`t \\ge 0`).
    norm_msun_yr_per_gyr : float
        Normalization amplitude :math:`A` in
        :math:`M_\\odot\\,\\mathrm{yr}^{-1}\\,\\mathrm{Gyr}^{-1}` (:math:`> 0`).
    tau_gyr : float
        Peak / e-folding timescale :math:`\\tau` in Gyr (:math:`> 0`).

    Returns
    -------
    float
        Instantaneous star formation rate :math:`\\mathrm{SFR}(t)` in
        :math:`M_\\odot\\,\\mathrm{yr}^{-1}`.
    """
    t = _validate_nonnegative(t_gyr, "t_gyr")
    norm = _validate_positive(norm_msun_yr_per_gyr, "norm_msun_yr_per_gyr")
    tau = _validate_positive(tau_gyr, "tau_gyr")
    if t == 0.0:
        return 0.0
    return norm * t * math.exp(-t / tau)


def delayed_tau_formed_mass_msun(
    t_obs_gyr: float,
    norm_msun_yr_per_gyr: float,
    tau_gyr: float,
) -> float:
    """Compute cumulative stellar mass formed under a delayed-:math:`\\tau` SFH.

    Evaluates the exact integral of :math:`\\mathrm{SFR}(t) = A\\,t\\,e^{-t/\\tau}`
    over :math:`[0, t_{\\mathrm{obs}}]`:

    .. math::
        M(t_{\\mathrm{obs}}) = A \\cdot 10^9 \\cdot \\tau^2
        \\left[1 - (1 + u)\\,e^{-u}\\right], \\qquad u = \\frac{t_{\\mathrm{obs}}}{\\tau}

    For :math:`u < 10^{-3}`, evaluates the bracket via its exact Taylor series
    :math:`\\frac{1}{2}u^2 - \\frac{1}{3}u^3 + \\frac{1}{8}u^4 - \\frac{1}{30}u^5`
    to eliminate catastrophic cancellation and recover the linear-SFR limit
    :math:`M(t_{\\mathrm{obs}}) \\to \\frac{1}{2} A \\cdot 10^9 \\cdot t_{\\mathrm{obs}}^2`.

    Parameters
    ----------
    t_obs_gyr : float
        Observation time since onset of star formation in Gyr (:math:`\\ge 0`).
    norm_msun_yr_per_gyr : float
        Normalization amplitude :math:`A` in
        :math:`M_\\odot\\,\\mathrm{yr}^{-1}\\,\\mathrm{Gyr}^{-1}` (:math:`> 0`).
    tau_gyr : float
        Peak / e-folding timescale :math:`\\tau` in Gyr (:math:`> 0`).

    Returns
    -------
    float
        Cumulative formed stellar mass :math:`M(t_{\\mathrm{obs}})` in
        :math:`M_\\odot`.
    """
    t_obs = _validate_nonnegative(t_obs_gyr, "t_obs_gyr")
    norm = _validate_positive(norm_msun_yr_per_gyr, "norm_msun_yr_per_gyr")
    tau = _validate_positive(tau_gyr, "tau_gyr")
    if t_obs == 0.0:
        return 0.0
    u = t_obs / tau
    if u < _DELAYED_TAU_MASS_TAYLOR_U:
        bracket = (u * u) * (0.5 - u / 3.0 + (u * u) / 8.0 - (u * u * u) / 30.0)
    else:
        bracket = -math.expm1(-u) - u * math.exp(-u)
    return norm * YR_PER_GYR * (tau * tau) * bracket


def delayed_tau_mass_weighted_age_gyr(t_obs_gyr: float, tau_gyr: float) -> float:
    """Compute exact analytical mass-weighted mean stellar age for a delayed-:math:`\\tau` SFH.

    Evaluates the mass-weighted mean stellar age at observation time
    :math:`t_{\\mathrm{obs}}` (Carnall et al. 2019; Leja et al. 2019):

    .. math::
        \\langle a_\\star \\rangle = t_{\\mathrm{obs}}
        - \\tau\\,\\frac{2 - (u^2 + 2u + 2)\\,e^{-u}}{1 - (1 + u)\\,e^{-u}},
        \\qquad u = \\frac{t_{\\mathrm{obs}}}{\\tau}

    For :math:`u < 10^{-2}`, uses the exact Taylor expansion
    :math:`\\langle a_\\star \\rangle = t_{\\mathrm{obs}}(1/3 + u/18 + u^2/270 - u^3/3240)`
    to avoid catastrophic cancellation and recover the exact rising linear-SFR
    limit :math:`\\langle a_\\star \\rangle \\to t_{\\mathrm{obs}} / 3` as
    :math:`\\tau \\to \\infty`.

    Parameters
    ----------
    t_obs_gyr : float
        Observation time since onset of star formation in Gyr (:math:`> 0`).
    tau_gyr : float
        Peak / e-folding timescale :math:`\\tau` in Gyr (:math:`> 0`).

    Returns
    -------
    float
        Mass-weighted mean stellar age :math:`\\langle a_\\star \\rangle` in Gyr.
    """
    t_obs = _validate_positive(t_obs_gyr, "t_obs_gyr")
    tau = _validate_positive(tau_gyr, "tau_gyr")
    u = t_obs / tau
    if u < _DELAYED_TAU_AGE_TAYLOR_U:
        return t_obs * (1.0 / 3.0 + u / 18.0 + (u * u) / 270.0 - (u * u * u) / 3240.0)
    exp_neg_u = math.exp(-u)
    numer = 2.0 - (u * u + 2.0 * u + 2.0) * exp_neg_u
    denom = -math.expm1(-u) - u * exp_neg_u
    return t_obs - tau * (numer / denom)


def lognormal_sfh_peak_time_gyr(t0_gyr: float, tau_ln: float) -> float:
    """Compute peak star formation time :math:`t_{\\mathrm{peak}}` of a log-normal SFH.

    For the Gladders et al. (2013) log-normal SFH parameterized by median time
    :math:`t_0` and logarithmic width :math:`\\tau_{\\ln}`, the instantaneous
    SFR peaks at (Diemer et al. 2017):

    .. math::
        t_{\\mathrm{peak}} = t_0\\,e^{-\\tau_{\\ln}^2}

    Parameters
    ----------
    t0_gyr : float
        Half-mass (median) cosmic time :math:`t_0` in Gyr (:math:`> 0`).
    tau_ln : float
        Dimensionless logarithmic width :math:`\\tau_{\\ln}` (:math:`> 0`).

    Returns
    -------
    float
        Time of maximum SFR :math:`t_{\\mathrm{peak}}` in Gyr.
    """
    t0 = _validate_positive(t0_gyr, "t0_gyr")
    sigma = _validate_positive(tau_ln, "tau_ln")
    return t0 * math.exp(-(sigma * sigma))


def lognormal_sfh_sfr(
    t_gyr: float,
    m_total_msun: float,
    t0_gyr: float,
    tau_ln: float,
) -> float:
    """Compute instantaneous SFR for a normalized log-normal SFH.

    Evaluates Gladders et al. (2013, ApJ, 770, 64, Eq. 1) normalized so that
    :math:`\\int_0^\\infty \\mathrm{SFR}(t)\\,10^9\\,dt = M_{\\mathrm{tot}}`:

    .. math::
        \\mathrm{SFR}(t) = \\frac{M_{\\mathrm{tot}} / 10^9}{\\sqrt{2\\pi}\\,\\tau_{\\ln}\\,t}
        \\exp\\!\\left[-\\frac{(\\ln(t / t_0))^2}{2\\tau_{\\ln}^2}\\right]

    Parameters
    ----------
    t_gyr : float
        Cosmic time :math:`t` in Gyr (:math:`t > 0`).
    m_total_msun : float
        Asymptotic total stellar mass formed over :math:`t \\in (0, \\infty)` in
        :math:`M_\\odot` (:math:`> 0`).
    t0_gyr : float
        Half-mass (median) time :math:`t_0` in Gyr (:math:`> 0`).
    tau_ln : float
        Dimensionless logarithmic width :math:`\\tau_{\\ln}` (:math:`> 0`).

    Returns
    -------
    float
        Instantaneous star formation rate :math:`\\mathrm{SFR}(t)` in
        :math:`M_\\odot\\,\\mathrm{yr}^{-1}`.
    """
    t = _validate_positive(t_gyr, "t_gyr")
    m_tot = _validate_positive(m_total_msun, "m_total_msun")
    t0 = _validate_positive(t0_gyr, "t0_gyr")
    sigma = _validate_positive(tau_ln, "tau_ln")
    ln_ratio = math.log(t / t0)
    exponent = -0.5 * (ln_ratio / sigma) ** 2
    return (m_tot / YR_PER_GYR) / (_SQRT_2PI * sigma * t) * math.exp(exponent)


def lognormal_sfh_formed_mass_msun(
    t_obs_gyr: float,
    m_total_msun: float,
    t0_gyr: float,
    tau_ln: float,
) -> float:
    """Compute exact analytical cumulative formed stellar mass for a log-normal SFH.

    Evaluates the exact cumulative integral of Gladders et al. (2013, Eq. 1)
    over :math:`(0, t_{\\mathrm{obs}}]`:

    .. math::
        M(< t_{\\mathrm{obs}}) = \\frac{M_{\\mathrm{tot}}}{2}\\,
        \\mathrm{erfc}\\!\\left(-\\frac{\\ln(t_{\\mathrm{obs}} / t_0)}
                                    {\\sqrt{2}\\,\\tau_{\\ln}}\\right)

    At :math:`t_{\\mathrm{obs}} = t_0`, this equals exactly
    :math:`\\frac{1}{2} M_{\\mathrm{tot}}`.

    Parameters
    ----------
    t_obs_gyr : float
        Observation cosmic time :math:`t_{\\mathrm{obs}}` in Gyr (:math:`\\ge 0`).
    m_total_msun : float
        Asymptotic total formed stellar mass :math:`M_{\\mathrm{tot}}` in
        :math:`M_\\odot` (:math:`> 0`).
    t0_gyr : float
        Half-mass (median) time :math:`t_0` in Gyr (:math:`> 0`).
    tau_ln : float
        Dimensionless logarithmic width :math:`\\tau_{\\ln}` (:math:`> 0`).

    Returns
    -------
    float
        Cumulative formed stellar mass :math:`M(< t_{\\mathrm{obs}})` in
        :math:`M_\\odot`.
    """
    t_obs = _validate_nonnegative(t_obs_gyr, "t_obs_gyr")
    m_tot = _validate_positive(m_total_msun, "m_total_msun")
    t0 = _validate_positive(t0_gyr, "t0_gyr")
    sigma = _validate_positive(tau_ln, "tau_ln")
    if t_obs == 0.0:
        return 0.0
    z = -math.log(t_obs / t0) / (_SQRT_2 * sigma)
    return 0.5 * m_tot * math.erfc(z)


def lognormal_sfh_mass_weighted_age_gyr(
    t_obs_gyr: float,
    t0_gyr: float,
    tau_ln: float,
) -> float:
    """Compute exact analytical mass-weighted mean stellar age for a log-normal SFH.

    Evaluates the truncated first moment of the Gladders et al. (2013)
    log-normal distribution on :math:`(0, t_{\\mathrm{obs}}]`:

    .. math::
        \\langle a_\\star \\rangle = t_{\\mathrm{obs}}
        - t_0\\,e^{\\tau_{\\ln}^2 / 2}\\,
        \\frac{\\mathrm{erfc}\\!\\left(\\frac{\\tau_{\\ln}^2 - \\ln(t_{\\mathrm{obs}}/t_0)}
                                             {\\sqrt{2}\\,\\tau_{\\ln}}\\right)}
              {\\mathrm{erfc}\\!\\left(-\\frac{\\ln(t_{\\mathrm{obs}}/t_0)}
                                              {\\sqrt{2}\\,\\tau_{\\ln}}\\right)}

    Rewrites the ratio via the scaled complementary error function
    :math:`\\mathrm{erfcx}(z) = e^{z^2}\\mathrm{erfc}(z)` whenever
    :math:`z_0 \\ge 0` or :math:`z_1 \\ge 0` so that deep-tail evaluations never
    overflow or suffer ``0 / 0`` underflow.

    Parameters
    ----------
    t_obs_gyr : float
        Observation cosmic time :math:`t_{\\mathrm{obs}}` in Gyr (:math:`> 0`).
    t0_gyr : float
        Half-mass (median) time :math:`t_0` in Gyr (:math:`> 0`).
    tau_ln : float
        Dimensionless logarithmic width :math:`\\tau_{\\ln}` (:math:`> 0`).

    Returns
    -------
    float
        Mass-weighted mean stellar age :math:`\\langle a_\\star \\rangle` in Gyr.
    """
    t_obs = _validate_positive(t_obs_gyr, "t_obs_gyr")
    t0 = _validate_positive(t0_gyr, "t0_gyr")
    sigma = _validate_positive(tau_ln, "tau_ln")

    ln_ratio = math.log(t_obs / t0)
    z0 = -ln_ratio / (_SQRT_2 * sigma)
    z1 = z0 + sigma / _SQRT_2

    if z0 >= 0.0:
        # Both z1 > z0 >= 0: t0 * exp(sigma^2/2) * erfc(z1)/erfc(z0)
        # == t_obs * erfcx(z1) / erfcx(z0).
        mean_t_form = t_obs * (_erfcx_nonneg(z1) / _erfcx_nonneg(z0))
    elif z1 >= 0.0:
        # z0 < 0 <= z1: erfc(z0) in (1, 2], and exp(sigma^2/2 - z1^2) = (t_obs/t0) * exp(-z0^2).
        mean_t_form = t_obs * math.exp(-(z0 * z0)) * (_erfcx_nonneg(z1) / math.erfc(z0))
    else:
        # Both z0 < z1 < 0: erfc values in (1, 2], and ln_ratio > sigma^2 so exp(sigma^2/2) is safe.
        mean_t_form = t0 * math.exp(0.5 * sigma * sigma) * (math.erfc(z1) / math.erfc(z0))

    return max(0.0, t_obs - mean_t_form)


@dataclass(frozen=True)
class SFHSummary:
    """Summary of galaxy star formation history properties at an observation epoch.

    Attributes
    ----------
    model : str
        Parametric SFH model identifier (``"exp_tau"``, ``"delayed_tau"``, or
        ``"lognormal"``).
    t_obs_gyr : float
        Observation epoch :math:`t_{\\mathrm{obs}}` in Gyr.
    sfr_msun_yr : float
        Instantaneous star formation rate :math:`\\mathrm{SFR}(t_{\\mathrm{obs}})`
        in :math:`M_\\odot\\,\\mathrm{yr}^{-1}`.
    formed_mass_msun : float
        Cumulative formed stellar mass :math:`M(t_{\\mathrm{obs}})` in
        :math:`M_\\odot`.
    mass_weighted_age_gyr : float
        Mass-weighted mean stellar age :math:`\\langle a_\\star \\rangle` in Gyr.
    specific_sfr_per_gyr : float
        Specific star formation rate
        :math:`\\mathrm{sSFR} = \\mathrm{SFR} \\cdot 10^9 / M` in
        :math:`\\mathrm{Gyr}^{-1}`.
    """

    model: str
    t_obs_gyr: float
    sfr_msun_yr: float
    formed_mass_msun: float
    mass_weighted_age_gyr: float
    specific_sfr_per_gyr: float


@dataclass(frozen=True)
class ExpTauSFH:
    """Frozen parameter container for an exponentially declining (:math:`\\tau`) SFH.

    Attributes
    ----------
    sfr0_msun_yr : float
        Initial star formation rate :math:`\\mathrm{SFR}_0` at :math:`t = 0` in
        :math:`M_\\odot\\,\\mathrm{yr}^{-1}` (:math:`> 0`).
    tau_gyr : float
        Exponential e-folding timescale :math:`\\tau` in Gyr (:math:`> 0`).
    """

    sfr0_msun_yr: float
    tau_gyr: float

    def __post_init__(self) -> None:
        sfr0 = _validate_positive(self.sfr0_msun_yr, "sfr0_msun_yr")
        tau = _validate_positive(self.tau_gyr, "tau_gyr")
        object.__setattr__(self, "sfr0_msun_yr", sfr0)
        object.__setattr__(self, "tau_gyr", tau)

    def sfr(self, t_gyr: float) -> float:
        """Evaluate :math:`\\mathrm{SFR}(t)` in :math:`M_\\odot\\,\\mathrm{yr}^{-1}`."""
        return exp_tau_sfr(t_gyr, self.sfr0_msun_yr, self.tau_gyr)

    def formed_mass_msun(self, t_obs_gyr: float) -> float:
        """Evaluate cumulative formed stellar mass :math:`M(t_{\\mathrm{obs}})` in :math:`M_\\odot`."""
        return exp_tau_formed_mass_msun(t_obs_gyr, self.sfr0_msun_yr, self.tau_gyr)

    def mass_weighted_age_gyr(self, t_obs_gyr: float) -> float:
        """Evaluate mass-weighted mean stellar age :math:`\\langle a_\\star \\rangle` in Gyr."""
        return exp_tau_mass_weighted_age_gyr(t_obs_gyr, self.tau_gyr)

    def summary(self, t_obs_gyr: float) -> SFHSummary:
        """Return an :class:`SFHSummary` evaluated at :math:`t_{\\mathrm{obs}} > 0`."""
        t_obs = _validate_positive(t_obs_gyr, "t_obs_gyr")
        sfr = self.sfr(t_obs)
        mass = self.formed_mass_msun(t_obs)
        age = self.mass_weighted_age_gyr(t_obs)
        ssfr = (sfr * YR_PER_GYR) / mass
        return SFHSummary(
            model="exp_tau",
            t_obs_gyr=t_obs,
            sfr_msun_yr=sfr,
            formed_mass_msun=mass,
            mass_weighted_age_gyr=age,
            specific_sfr_per_gyr=ssfr,
        )


@dataclass(frozen=True)
class DelayedTauSFH:
    """Frozen parameter container for a delayed-:math:`\\tau` SFH.

    Attributes
    ----------
    norm_msun_yr_per_gyr : float
        Normalization amplitude :math:`A` in
        :math:`M_\\odot\\,\\mathrm{yr}^{-1}\\,\\mathrm{Gyr}^{-1}` (:math:`> 0`).
    tau_gyr : float
        Peak / e-folding timescale :math:`\\tau` in Gyr (:math:`> 0`).
    """

    norm_msun_yr_per_gyr: float
    tau_gyr: float

    def __post_init__(self) -> None:
        norm = _validate_positive(self.norm_msun_yr_per_gyr, "norm_msun_yr_per_gyr")
        tau = _validate_positive(self.tau_gyr, "tau_gyr")
        object.__setattr__(self, "norm_msun_yr_per_gyr", norm)
        object.__setattr__(self, "tau_gyr", tau)

    @property
    def peak_sfr_msun_yr(self) -> float:
        """Peak star formation rate :math:`\\mathrm{SFR}_{\\max} = A\\tau / e` at :math:`t = \\tau`."""
        return self.norm_msun_yr_per_gyr * self.tau_gyr / math.e

    def sfr(self, t_gyr: float) -> float:
        """Evaluate :math:`\\mathrm{SFR}(t)` in :math:`M_\\odot\\,\\mathrm{yr}^{-1}`."""
        return delayed_tau_sfr(t_gyr, self.norm_msun_yr_per_gyr, self.tau_gyr)

    def formed_mass_msun(self, t_obs_gyr: float) -> float:
        """Evaluate cumulative formed stellar mass :math:`M(t_{\\mathrm{obs}})` in :math:`M_\\odot`."""
        return delayed_tau_formed_mass_msun(t_obs_gyr, self.norm_msun_yr_per_gyr, self.tau_gyr)

    def mass_weighted_age_gyr(self, t_obs_gyr: float) -> float:
        """Evaluate mass-weighted mean stellar age :math:`\\langle a_\\star \\rangle` in Gyr."""
        return delayed_tau_mass_weighted_age_gyr(t_obs_gyr, self.tau_gyr)

    def summary(self, t_obs_gyr: float) -> SFHSummary:
        """Return an :class:`SFHSummary` evaluated at :math:`t_{\\mathrm{obs}} > 0`."""
        t_obs = _validate_positive(t_obs_gyr, "t_obs_gyr")
        sfr = self.sfr(t_obs)
        mass = self.formed_mass_msun(t_obs)
        age = self.mass_weighted_age_gyr(t_obs)
        ssfr = (sfr * YR_PER_GYR) / mass
        return SFHSummary(
            model="delayed_tau",
            t_obs_gyr=t_obs,
            sfr_msun_yr=sfr,
            formed_mass_msun=mass,
            mass_weighted_age_gyr=age,
            specific_sfr_per_gyr=ssfr,
        )


@dataclass(frozen=True)
class LogNormalSFH:
    """Frozen parameter container for a normalized Gladders et al. (2013) log-normal SFH.

    Attributes
    ----------
    m_total_msun : float
        Asymptotic total formed stellar mass :math:`M_{\\mathrm{tot}}` in
        :math:`M_\\odot` (:math:`> 0`).
    t0_gyr : float
        Half-mass (median) cosmic time :math:`t_0` in Gyr (:math:`> 0`).
    tau_ln : float
        Dimensionless logarithmic width :math:`\\tau_{\\ln}` (:math:`> 0`).
    """

    m_total_msun: float
    t0_gyr: float
    tau_ln: float

    def __post_init__(self) -> None:
        m_tot = _validate_positive(self.m_total_msun, "m_total_msun")
        t0 = _validate_positive(self.t0_gyr, "t0_gyr")
        sigma = _validate_positive(self.tau_ln, "tau_ln")
        object.__setattr__(self, "m_total_msun", m_tot)
        object.__setattr__(self, "t0_gyr", t0)
        object.__setattr__(self, "tau_ln", sigma)

    @property
    def peak_time_gyr(self) -> float:
        """Peak star formation time :math:`t_{\\mathrm{peak}} = t_0 e^{-\\tau_{\\ln}^2}` in Gyr."""
        return lognormal_sfh_peak_time_gyr(self.t0_gyr, self.tau_ln)

    def sfr(self, t_gyr: float) -> float:
        """Evaluate :math:`\\mathrm{SFR}(t)` in :math:`M_\\odot\\,\\mathrm{yr}^{-1}`."""
        return lognormal_sfh_sfr(t_gyr, self.m_total_msun, self.t0_gyr, self.tau_ln)

    def formed_mass_msun(self, t_obs_gyr: float) -> float:
        """Evaluate cumulative formed stellar mass :math:`M(< t_{\\mathrm{obs}})` in :math:`M_\\odot`."""
        return lognormal_sfh_formed_mass_msun(
            t_obs_gyr, self.m_total_msun, self.t0_gyr, self.tau_ln
        )

    def mass_weighted_age_gyr(self, t_obs_gyr: float) -> float:
        """Evaluate mass-weighted mean stellar age :math:`\\langle a_\\star \\rangle` in Gyr."""
        return lognormal_sfh_mass_weighted_age_gyr(t_obs_gyr, self.t0_gyr, self.tau_ln)

    def summary(self, t_obs_gyr: float) -> SFHSummary:
        """Return an :class:`SFHSummary` evaluated at :math:`t_{\\mathrm{obs}} > 0`."""
        t_obs = _validate_positive(t_obs_gyr, "t_obs_gyr")
        sfr = self.sfr(t_obs)
        mass = self.formed_mass_msun(t_obs)
        age = self.mass_weighted_age_gyr(t_obs)
        if mass > 0.0:
            ssfr = (sfr * YR_PER_GYR) / mass
        else:
            z0 = -math.log(t_obs / self.t0_gyr) / (_SQRT_2 * self.tau_ln)
            ssfr = (_SQRT_2 * _INV_SQRT_PI) / (self.tau_ln * t_obs * _erfcx_nonneg(z0))
        return SFHSummary(
            model="lognormal",
            t_obs_gyr=t_obs,
            sfr_msun_yr=sfr,
            formed_mass_msun=mass,
            mass_weighted_age_gyr=age,
            specific_sfr_per_gyr=ssfr,
        )
