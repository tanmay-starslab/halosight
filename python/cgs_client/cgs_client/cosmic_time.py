"""Pure-Python cosmic age, lookback time, and Sandage-Loeb redshift-drift utilities.

Zero-dependency, offline flat-:math:`\\Lambda`CDM cosmological time utilities for
evaluating the Hubble time :math:`t_H`, lookback time :math:`t_L(z)`, age of the
Universe :math:`t(z)`, elapsed cosmic time between redshifts, and the
Sandage-Loeb cosmological redshift drift :math:`\\Delta v / \\Delta t_0` without
requiring ``astropy`` or ``scipy``.

Default cosmological parameters follow flat Planck 2018
(Planck Collaboration VI 2020, A&A, 641, A6, Table 2, TT,TE,EE+lowE+lensing+BAO):
:math:`H_0 = 67.66\\,\\mathrm{km\\,s^{-1}\\,Mpc^{-1}}`,
:math:`\\Omega_m = 0.3111`, :math:`\\Omega_\\Lambda = 0.6889`.

References
----------
- Planck Collaboration VI (2020), A&A, 641, A6, Table 2
  (Planck 2018 flat-:math:`\\Lambda`CDM parameters).
- Hogg, D. W. (1999), arXiv:astro-ph/9905116, Section 10
  (lookback time and age of the Universe).
- Carroll, S. M., Press, W. H., & Turner, E. L. (1992), ARA&A, 30, 499, Eq. 17
  (exact closed-form ``asinh`` cosmic age in flat :math:`\\Lambda`CDM).
- Sandage, A. (1962), ApJ, 136, 319; Loeb, A. (1998), ApJ, 499, L111;
  Liske, J. et al. (2008), MNRAS, 386, 1192
  (cosmological redshift drift / Sandage-Loeb test).
"""

from __future__ import annotations

import math
import numbers
from typing import Any

__all__ = [
    "AU_KM",
    "C_CM_S",
    "DECADE_S",
    "DEFAULT_H0_KMS_MPC",
    "DEFAULT_OMEGA_LAMBDA",
    "DEFAULT_OMEGA_M",
    "GYR_S",
    "JULIAN_YEAR_S",
    "MPC_KM",
    "cosmic_age_gyr",
    "hubble_time_gyr",
    "lookback_time_gyr",
    "sandage_loeb_velocity_drift_cm_s_decade",
    "time_between_redshifts_gyr",
]

#: Exact speed of light in vacuum [cm/s] (SI definition).
C_CM_S: float = 2.997_924_58e10

#: Exact IAU 2012 astronomical unit [km].
AU_KM: float = 149_597_870.7

#: Exact IAU 2015 megaparsec [km] (1e6 * 648000 / pi * AU).
MPC_KM: float = 1.0e6 * (648_000.0 / math.pi) * AU_KM

#: Exact IAU Julian year [s] (365.25 * 86400).
JULIAN_YEAR_S: float = 31_557_600.0

#: Gigayear in seconds [s] (1e9 Julian years).
GYR_S: float = 1.0e9 * JULIAN_YEAR_S

#: Decade in seconds [s] (10 Julian years).
DECADE_S: float = 10.0 * JULIAN_YEAR_S

#: Default Planck 2018 Hubble constant [km/s/Mpc] (TT,TE,EE+lowE+lensing+BAO).
DEFAULT_H0_KMS_MPC: float = 67.66

#: Default Planck 2018 matter density parameter.
DEFAULT_OMEGA_M: float = 0.3111

#: Default Planck 2018 dark energy density parameter (1 - Omega_m).
DEFAULT_OMEGA_LAMBDA: float = 0.6889

#: Flatness tolerance |omega_m + omega_lambda - 1| matching cosmology_utils.py.
_FLATNESS_TOL: float = 1.0e-3

#: Log-threshold above which exp(-x) underflows to 0.0 in IEEE-754 float64.
_EXP_UNDERFLOW_LOG: float = 745.0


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


def _validate_flat_density_params(omega_m: float, omega_lambda: float) -> tuple[float, float]:
    om = _validate_non_negative(omega_m, "omega_m")
    ol = _validate_non_negative(omega_lambda, "omega_lambda")
    if om + ol <= 0.0:
        raise ValueError("omega_m + omega_lambda must be strictly positive")
    if abs((om + ol) - 1.0) > _FLATNESS_TOL:
        raise ValueError(
            f"flat Lambda-CDM requires |omega_m + omega_lambda - 1| <= {_FLATNESS_TOL:g}, "
            f"got omega_m={om!r}, omega_lambda={ol!r} (sum={om + ol!r})"
        )
    return om, ol


def _one_plus_z_pow_neg_three_halves(z: float) -> float:
    """Evaluate :math:`(1 + z)^{-3/2}` without overflow for arbitrarily large ``z``."""
    log_term = 1.5 * math.log1p(z)
    if log_term >= _EXP_UNDERFLOW_LOG:
        return 0.0
    if z <= 1.0e100:
        return math.pow(1.0 + z, -1.5)
    return math.exp(-log_term)


def _one_minus_inv_cube(delta: float) -> float:
    """Evaluate :math:`1 - (1 + \\delta)^{-3}` for :math:`\\delta \\ge 0` without cancellation."""
    if delta == 0.0:
        return 0.0
    if delta <= 1.0:
        dp1 = 1.0 + delta
        return delta * (3.0 + delta * (3.0 + delta)) / (dp1 * dp1 * dp1)
    log_term = 3.0 * math.log1p(delta)
    if log_term >= _EXP_UNDERFLOW_LOG:
        return 1.0
    return 1.0 - math.exp(-log_term)


def _asinh_diff_from_u(u_hi: float, u_lo: float, delta_ratio: float) -> float:
    """Evaluate :math:`\\operatorname{asinh}(u_{\\mathrm{hi}}) - \\operatorname{asinh}(u_{\\mathrm{lo}})` stably.

    Here :math:`u_{\\mathrm{hi}} \\ge u_{\\mathrm{lo}} \\ge 0` with
    :math:`u_{\\mathrm{lo}} = u_{\\mathrm{hi}} (1 + \\delta)^{-3/2}` so that
    :math:`u_{\\mathrm{hi}}^2 - u_{\\mathrm{lo}}^2 = u_{\\mathrm{hi}}^2 [1 - (1 + \\delta)^{-3}]`.
    Uses the exact identity:

    .. math::
        \\operatorname{asinh}(a) - \\operatorname{asinh}(b)
        = \\operatorname{asinh}\\!\\left(
            \\frac{a^2 - b^2}{a\\sqrt{1 + b^2} + b\\sqrt{1 + a^2}}
          \\right).
    """
    if delta_ratio == 0.0 or u_hi == 0.0:
        return 0.0
    if u_lo == 0.0:
        return math.asinh(u_hi)
    # Cancel common factor u_hi so tiny u_hi (extreme z) never underflows via u_hi**2.
    ratio = u_lo / u_hi
    numer = u_hi * _one_minus_inv_cube(delta_ratio)
    denom = math.hypot(1.0, u_lo) + ratio * math.hypot(1.0, u_hi)
    return math.asinh(numer / denom)


def _elapsed_time_validated_gyr(
    z_lo: float,
    z_hi: float,
    t_h: float,
    om: float,
    ol: float,
) -> float:
    """Evaluate exact elapsed cosmic time :math:`t(z_{\\mathrm{lo}}) - t(z_{\\mathrm{hi}})` in Gyr."""
    if z_lo == z_hi:
        return 0.0

    # Relative redshift step delta = (z_hi - z_lo) / (1 + z_lo) >= 0.
    delta = (z_hi - z_lo) / (1.0 + z_lo)

    # Pure de Sitter limit (Omega_m == 0, Omega_Lambda > 0):
    # t_L(z_hi) - t_L(z_lo) = (t_H / sqrt(Omega_Lambda)) * ln((1 + z_hi) / (1 + z_lo)).
    if om == 0.0:
        return (t_h / math.sqrt(ol)) * math.log1p(delta)

    # Einstein-de Sitter limit (Omega_m > 0, Omega_Lambda == 0):
    # t(z_lo) - t(z_hi) = (2 t_H / (3 sqrt(Omega_m))) * (1 + z_lo)^(-3/2) * [1 - (1 + delta)^(-3/2)].
    if ol == 0.0:
        scale = _one_plus_z_pow_neg_three_halves(z_lo)
        if scale == 0.0:
            return 0.0
        if delta <= 1.0:
            dp1_32 = math.pow(1.0 + delta, 1.5)
            bracket = (delta * (3.0 + delta * (3.0 + delta))) / (dp1_32 * (dp1_32 + 1.0))
        else:
            bracket = 1.0 - _one_plus_z_pow_neg_three_halves(delta)
        return (2.0 * t_h / (3.0 * math.sqrt(om))) * scale * bracket

    # General flat Lambda-CDM (Omega_m > 0, Omega_Lambda > 0):
    # t(z_lo) - t(z_hi) = (2 t_H / (3 sqrt(Omega_Lambda))) * [asinh(u(z_lo)) - asinh(u(z_hi))].
    u0 = math.sqrt(ol / om)
    u_lo_z = u0 * _one_plus_z_pow_neg_three_halves(z_lo)
    u_hi_z = u0 * _one_plus_z_pow_neg_three_halves(z_hi)
    return (2.0 * t_h / (3.0 * math.sqrt(ol))) * _asinh_diff_from_u(u_lo_z, u_hi_z, delta)


def hubble_time_gyr(*, h0_kms_mpc: float = DEFAULT_H0_KMS_MPC) -> float:
    """Hubble time :math:`t_H = 1 / H_0` in gigayears (Gyr).

    Uses exact IAU 2012/2015 definitions for the megaparsec and Julian year
    (:math:`t_H \\approx 14.452\\,\\mathrm{Gyr}` for Planck 2018
    :math:`H_0 = 67.66\\,\\mathrm{km\\,s^{-1}\\,Mpc^{-1}}`).

    Parameters
    ----------
    h0_kms_mpc:
        Present-day Hubble constant :math:`H_0 > 0` in :math:`\\mathrm{km\\,s^{-1}\\,Mpc^{-1}}`.

    Returns
    -------
    float
        Hubble time :math:`t_H` in Gyr.
    """
    h0 = _validate_positive(h0_kms_mpc, "h0_kms_mpc")
    return MPC_KM / (h0 * GYR_S)


def lookback_time_gyr(
    redshift: float,
    *,
    h0_kms_mpc: float = DEFAULT_H0_KMS_MPC,
    omega_m: float = DEFAULT_OMEGA_M,
    omega_lambda: float = DEFAULT_OMEGA_LAMBDA,
) -> float:
    """Cosmological lookback time :math:`t_L(z)` in Gyr for flat :math:`\\Lambda`CDM.

    Evaluates the exact closed-form integral

    .. math::
        t_L(z) = t_H \\int_0^z \\frac{dz'}{(1 + z') \\sqrt{\\Omega_m (1 + z')^3 + \\Omega_\\Lambda}}

    with exact branches for:

    - Flat :math:`\\Lambda`CDM (:math:`\\Omega_m > 0, \\Omega_\\Lambda > 0`):
      :math:`\\frac{2 t_H}{3\\sqrt{\\Omega_\\Lambda}} [\\operatorname{asinh}(u_0) - \\operatorname{asinh}(u_z)]`
      where :math:`u_0 = \\sqrt{\\Omega_\\Lambda / \\Omega_m}` and
      :math:`u_z = u_0 (1 + z)^{-3/2}`.
    - Einstein-de Sitter (:math:`\\Omega_m > 0, \\Omega_\\Lambda = 0`):
      :math:`\\frac{2 t_H}{3\\sqrt{\\Omega_m}} [1 - (1 + z)^{-3/2}]`.
    - Pure de Sitter (:math:`\\Omega_m = 0, \\Omega_\\Lambda > 0`):
      :math:`\\frac{t_H}{\\sqrt{\\Omega_\\Lambda}} \\ln(1 + z)`.

    Parameters
    ----------
    redshift:
        Cosmological redshift :math:`z \\ge 0`.
    h0_kms_mpc:
        Present-day Hubble constant :math:`H_0 > 0` in :math:`\\mathrm{km\\,s^{-1}\\,Mpc^{-1}}`.
    omega_m:
        Present-day matter density parameter :math:`\\Omega_m \\ge 0`.
    omega_lambda:
        Present-day dark energy density parameter :math:`\\Omega_\\Lambda \\ge 0`,
        satisfying :math:`|\\Omega_m + \\Omega_\\Lambda - 1| \\le 10^{-3}`.

    Returns
    -------
    float
        Lookback time :math:`t_L(z) \\ge 0` in Gyr.
    """
    z_val = _validate_non_negative(redshift, "redshift")
    t_h = hubble_time_gyr(h0_kms_mpc=h0_kms_mpc)
    om, ol = _validate_flat_density_params(omega_m, omega_lambda)
    return _elapsed_time_validated_gyr(0.0, z_val, t_h, om, ol)


def cosmic_age_gyr(
    redshift: float,
    *,
    h0_kms_mpc: float = DEFAULT_H0_KMS_MPC,
    omega_m: float = DEFAULT_OMEGA_M,
    omega_lambda: float = DEFAULT_OMEGA_LAMBDA,
) -> float:
    """Age of the Universe :math:`t(z)` in Gyr for flat :math:`\\Lambda`CDM.

    Evaluates the exact closed-form integral

    .. math::
        t(z) = t_H \\int_z^\\infty \\frac{dz'}{(1 + z') \\sqrt{\\Omega_m (1 + z')^3 + \\Omega_\\Lambda}}

    satisfying :math:`t(z) + t_L(z) = t(0)` identically (with Planck 2018
    :math:`t(0) \\approx 13.792\\,\\mathrm{Gyr}`).

    Parameters
    ----------
    redshift:
        Cosmological redshift :math:`z \\ge 0`.
    h0_kms_mpc:
        Present-day Hubble constant :math:`H_0 > 0` in :math:`\\mathrm{km\\,s^{-1}\\,Mpc^{-1}}`.
    omega_m:
        Present-day matter density parameter :math:`\\Omega_m > 0`.
        A pure de Sitter universe (:math:`\\Omega_m = 0`) has no Big Bang
        singularity and raises :class:`ValueError`.
    omega_lambda:
        Present-day dark energy density parameter :math:`\\Omega_\\Lambda \\ge 0`,
        satisfying :math:`|\\Omega_m + \\Omega_\\Lambda - 1| \\le 10^{-3}`.

    Returns
    -------
    float
        Age of the Universe :math:`t(z) \\ge 0` in Gyr.
    """
    z_val = _validate_non_negative(redshift, "redshift")
    t_h = hubble_time_gyr(h0_kms_mpc=h0_kms_mpc)
    om, ol = _validate_flat_density_params(omega_m, omega_lambda)
    if om == 0.0:
        raise ValueError(
            "cosmic_age_gyr requires omega_m > 0; a pure de Sitter universe has no Big Bang"
        )

    zp1_m32 = _one_plus_z_pow_neg_three_halves(z_val)
    if ol == 0.0:
        return (2.0 * t_h / (3.0 * math.sqrt(om))) * zp1_m32

    u_z = math.sqrt(ol / om) * zp1_m32
    return (2.0 * t_h / (3.0 * math.sqrt(ol))) * math.asinh(u_z)


def time_between_redshifts_gyr(
    z_low: float,
    z_high: float,
    *,
    h0_kms_mpc: float = DEFAULT_H0_KMS_MPC,
    omega_m: float = DEFAULT_OMEGA_M,
    omega_lambda: float = DEFAULT_OMEGA_LAMBDA,
) -> float:
    """Elapsed cosmic time :math:`\\Delta t = t(z_{\\mathrm{low}}) - t(z_{\\mathrm{high}})` in Gyr.

    Equals :math:`t_L(z_{\\mathrm{high}}) - t_L(z_{\\mathrm{low}})` and remains
    well-defined and finite in all flat limits (including pure de Sitter).

    Parameters
    ----------
    z_low:
        Lower redshift bound :math:`0 \\le z_{\\mathrm{low}} \\le z_{\\mathrm{high}}`.
    z_high:
        Upper redshift bound :math:`z_{\\mathrm{high}} \\ge z_{\\mathrm{low}}`.
    h0_kms_mpc:
        Present-day Hubble constant :math:`H_0 > 0` in :math:`\\mathrm{km\\,s^{-1}\\,Mpc^{-1}}`.
    omega_m:
        Present-day matter density parameter :math:`\\Omega_m \\ge 0`.
    omega_lambda:
        Present-day dark energy density parameter :math:`\\Omega_\\Lambda \\ge 0`,
        satisfying :math:`|\\Omega_m + \\Omega_\\Lambda - 1| \\le 10^{-3}`.

    Returns
    -------
    float
        Elapsed cosmic time :math:`\\Delta t \\ge 0` in Gyr.
    """
    z_lo = _validate_non_negative(z_low, "z_low")
    z_hi = _validate_non_negative(z_high, "z_high")
    if z_lo > z_hi:
        raise ValueError(f"z_low must be <= z_high, got z_low={z_low!r}, z_high={z_high!r}")
    t_h = hubble_time_gyr(h0_kms_mpc=h0_kms_mpc)
    om, ol = _validate_flat_density_params(omega_m, omega_lambda)
    return _elapsed_time_validated_gyr(z_lo, z_hi, t_h, om, ol)


def sandage_loeb_velocity_drift_cm_s_decade(
    redshift: float,
    *,
    h0_kms_mpc: float = DEFAULT_H0_KMS_MPC,
    omega_m: float = DEFAULT_OMEGA_M,
    omega_lambda: float = DEFAULT_OMEGA_LAMBDA,
) -> float:
    """Sandage (1962) / Loeb (1998) cosmological redshift drift :math:`\\Delta v / \\Delta t_0`.

    Evaluates the secular spectroscopic velocity drift of a comoving source at
    redshift :math:`z` per decade of observer time :math:`t_0`:

    .. math::
        \\frac{\\Delta v}{\\Delta t_0}
        = \\frac{c}{1 + z} \\frac{dz}{dt_0}
        = c H_0 \\left[1 - \\frac{E(z)}{1 + z}\\right]

    where :math:`E(z) = \\sqrt{\\Omega_m (1 + z)^3 + \\Omega_\\Lambda}`. In flat
    Planck 2018 :math:`\\Lambda`CDM, the drift is positive (accelerating
    expansion) for :math:`0 < z \\lesssim 1.96` and negative (matter-dominated
    deceleration) for :math:`z \\gtrsim 1.96`.

    Parameters
    ----------
    redshift:
        Cosmological redshift :math:`z \\ge 0`.
    h0_kms_mpc:
        Present-day Hubble constant :math:`H_0 > 0` in :math:`\\mathrm{km\\,s^{-1}\\,Mpc^{-1}}`.
    omega_m:
        Present-day matter density parameter :math:`\\Omega_m \\ge 0`.
    omega_lambda:
        Present-day dark energy density parameter :math:`\\Omega_\\Lambda \\ge 0`,
        satisfying :math:`|\\Omega_m + \\Omega_\\Lambda - 1| \\le 10^{-3}`.

    Returns
    -------
    float
        Apparent velocity drift in :math:`\\mathrm{cm\\,s^{-1}\\,decade^{-1}}`.
    """
    z_val = _validate_non_negative(redshift, "redshift")
    h0 = _validate_positive(h0_kms_mpc, "h0_kms_mpc")
    om, ol = _validate_flat_density_params(omega_m, omega_lambda)

    zp1 = 1.0 + z_val
    # E(z) / (1 + z) = sqrt(Omega_m * (1 + z) + Omega_Lambda / (1 + z)^2) avoids (1 + z)^3 overflow.
    inv_zp1 = 1.0 / zp1
    e_over_zp1 = math.sqrt(om * zp1 + ol * inv_zp1 * inv_zp1)
    h0_s_inv = h0 / MPC_KM
    return C_CM_S * h0_s_inv * DECADE_S * (1.0 - e_over_zp1)
