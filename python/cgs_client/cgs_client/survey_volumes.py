"""Pure-Python cosmological survey comoving volumes and Schechter functions.

Zero-dependency, offline utilities for survey volume planning, luminosity
functions, stellar/halo mass functions, and order-of-magnitude cosmic-variance
estimates in flat :math:`\\Lambda`CDM without requiring ``astropy`` or ``scipy``.

Default cosmological parameters follow flat Planck 2018
(Planck Collaboration VI 2020, Table 2, TT,TE,EE+lowE+lensing+BAO):
:math:`H_0 = 67.66\\,\\mathrm{km\\,s^{-1}\\,Mpc^{-1}}`,
:math:`\\Omega_m = 0.3111`, :math:`\\Omega_\\Lambda = 0.6889`.

References
----------
- Hogg, D. W. (1999), arXiv:astro-ph/9905116, Eqs. 28-29
  (differential and integrated comoving volume elements in flat cosmology).
- Schechter, P. (1976), ApJ, 203, 297
  (analytic galaxy luminosity function in luminosity and magnitude space).
- Baldry, I. K., et al. (2012), MNRAS, 421, 621
  (Schechter stellar mass function in :math:`\\mathrm{Mpc}^{-3}\\,\\mathrm{dex}^{-1}`).
- Driver, S. P., & Robotham, A. S. G. (2010), MNRAS, 407, 2131
  (fractional cosmic variance scaling with survey volume and independent fields).
- Planck Collaboration VI (2020), A&A, 641, A6, Table 2
  (default flat :math:`\\Lambda`CDM cosmological parameters).
"""

from __future__ import annotations

import math
import numbers
from typing import Any

__all__ = [
    "C_KMS",
    "DEFAULT_H0_KMS_MPC",
    "DEFAULT_OMEGA_LAMBDA",
    "DEFAULT_OMEGA_M",
    "DEG2_PER_SR",
    "DRIVER10_REF_CV",
    "DRIVER10_REF_VOLUME_MPC3",
    "DRIVER10_VOLUME_EXPONENT",
    "FULL_SKY_DEG2",
    "SR_PER_DEG2",
    "cosmic_variance_approx_driver10",
    "differential_comoving_volume_mpc3_sr",
    "schechter_dn_dl",
    "schechter_dn_dlog10m",
    "schechter_dn_dmag",
    "survey_comoving_volume_mpc3",
]

#: Exact speed of light in vacuum [km/s].
C_KMS: float = 299_792.458

#: Default Planck 2018 Hubble constant [km/s/Mpc] (TT,TE,EE+lowE+lensing+BAO).
DEFAULT_H0_KMS_MPC: float = 67.66

#: Default Planck 2018 matter density parameter.
DEFAULT_OMEGA_M: float = 0.3111

#: Default Planck 2018 dark energy density parameter (1 - Omega_m).
DEFAULT_OMEGA_LAMBDA: float = 0.6889

#: Steradians per square degree, (pi / 180)^2.
SR_PER_DEG2: float = (math.pi / 180.0) * (math.pi / 180.0)

#: Square degrees per steradian, (180 / pi)^2.
DEG2_PER_SR: float = (180.0 / math.pi) * (180.0 / math.pi)

#: Full celestial sphere solid angle in square degrees (4*pi sr = 129600/pi deg^2).
FULL_SKY_DEG2: float = 4.0 * math.pi * DEG2_PER_SR

#: Driver & Robotham (2010) reference fractional cosmic variance for a 10^6 Mpc^3 cube.
DRIVER10_REF_CV: float = 0.25

#: Driver & Robotham (2010) reference cubic survey volume [Mpc^3].
DRIVER10_REF_VOLUME_MPC3: float = 1.0e6

#: Driver & Robotham (2010) cosmic variance power-law exponent with survey volume.
DRIVER10_VOLUME_EXPONENT: float = -0.32

#: Flatness tolerance |omega_m + omega_lambda - 1| matching cosmology_utils.py.
_FLATNESS_TOL: float = 1.0e-3

#: Small tolerance above FULL_SKY_DEG2 to accommodate rounded full-sky inputs.
_FULL_SKY_TOL_DEG2: float = 1.0e-6

#: Natural logarithm of 10.
_LN10: float = math.log(10.0)

#: Magnitude-space Schechter Jacobian prefactor 0.4 * ln(10).
_LN10_TIMES_0P4: float = 0.4 * _LN10

#: Threshold in x = L / L_* above which exp(-x) underflows cleanly to 0.0.
_EXP_UNDERFLOW_X: float = 700.0

#: Equivalent threshold in log10(x) above which exp(-10^delta) underflows to 0.0.
_LOG10_EXP_UNDERFLOW_X: float = math.log10(_EXP_UNDERFLOW_X)

#: Threshold in log10(x) below which 10^delta underflows in float64.
_LOG10_FLOAT64_UNDERFLOW: float = -308.0

#: Positive half of 16-point Gauss-Legendre quadrature nodes on [-1, 1].
_GL16_HALF_X: tuple[float, ...] = (
    0.095_012_509_837_637_44,
    0.281_603_550_779_258_9,
    0.458_016_777_657_227_4,
    0.617_876_244_402_643_8,
    0.755_404_408_355_003,
    0.865_631_202_387_831_8,
    0.944_575_023_073_232_6,
    0.989_400_934_991_649_9,
)

#: Corresponding 16-point Gauss-Legendre quadrature weights on [-1, 1].
_GL16_HALF_W: tuple[float, ...] = (
    0.189_450_610_455_068_5,
    0.182_603_415_044_923_58,
    0.169_156_519_395_002_54,
    0.149_595_988_816_576_74,
    0.124_628_971_255_533_88,
    0.095_158_511_682_492_79,
    0.062_253_523_938_647_894,
    0.027_152_459_411_754_096,
)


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
        raise ValueError(f"{name} must be a positive integer, got {type(value).__name__}")
    out = int(value)
    if out < 1:
        raise ValueError(f"{name} must be >= 1, got {value!r}")
    return out


def _validate_flat_cosmology(
    h0_kms_mpc: float,
    omega_m: float,
    omega_lambda: float,
) -> tuple[float, float, float]:
    h0 = _validate_positive(h0_kms_mpc, "h0_kms_mpc")
    om = _validate_non_negative(omega_m, "omega_m")
    ol = _validate_non_negative(omega_lambda, "omega_lambda")
    if om + ol <= 0.0:
        raise ValueError("omega_m + omega_lambda must be strictly positive")
    if abs((om + ol) - 1.0) > _FLATNESS_TOL:
        raise ValueError(
            f"flat Lambda-CDM requires |omega_m + omega_lambda - 1| <= {_FLATNESS_TOL:g}, "
            f"got omega_m={om!r}, omega_lambda={ol!r} (sum={om + ol!r})"
        )
    return h0, om, ol


def _comoving_dimensionless_gl16(z_pos: float, omega_m: float, omega_lambda: float) -> float:
    """Evaluate :math:`\\int_0^z dz'/E(z')` via 16-point Gauss-Legendre quadrature.

    Uses the bounded substitution :math:`w = (1 + z')^{-1/2} \\in [(1+z)^{-1/2}, 1]`,
    matching ``cosmology_utils.py`` and ``crates/cgs-core/src/cosmology.rs``:

    .. math::
        \\int_0^z \\frac{dz'}{\\sqrt{\\Omega_m (1+z')^3 + \\Omega_\\Lambda}}
        = \\int_{(1+z)^{-1/2}}^1 \\frac{2\\,dw}{\\sqrt{\\Omega_m + \\Omega_\\Lambda w^6}}.
    """
    if omega_m == 0.0:
        return z_pos / math.sqrt(omega_lambda)

    sqrt_zp1 = math.sqrt(1.0 + z_pos)
    w_lo = 1.0 / sqrt_zp1
    one_minus_w_lo = (1.0 - w_lo) if z_pos > 1.0e100 else (z_pos / (sqrt_zp1 * (sqrt_zp1 + 1.0)))
    w_half = 0.5 * one_minus_w_lo
    w_mid = 0.5 * (1.0 + w_lo)

    total = 0.0
    for x_node, weight in zip(_GL16_HALF_X, _GL16_HALF_W):
        dw = w_half * x_node
        wm = w_mid - dw
        wp = w_mid + dw
        wm2 = wm * wm
        wp2 = wp * wp
        sm = math.sqrt(omega_m + omega_lambda * wm2 * wm2 * wm2)
        sp = math.sqrt(omega_m + omega_lambda * wp2 * wp2 * wp2)
        total += weight * ((sm + sp) / (sm * sp))

    return 2.0 * w_half * total


def _comoving_distance_mpc(z_val: float, h0: float, om: float, ol: float) -> float:
    if z_val == 0.0:
        return 0.0
    return (C_KMS / h0) * _comoving_dimensionless_gl16(z_val, om, ol)


def _hubble_e(z_val: float, om: float, ol: float) -> float:
    zp1 = 1.0 + z_val
    if om > 0.0 and zp1 > 1.0e100:
        return math.sqrt(om) * math.pow(zp1, 1.5)
    return math.sqrt(om * zp1 * zp1 * zp1 + ol)


def differential_comoving_volume_mpc3_sr(
    redshift: float,
    *,
    h0_kms_mpc: float = DEFAULT_H0_KMS_MPC,
    omega_m: float = DEFAULT_OMEGA_M,
    omega_lambda: float = DEFAULT_OMEGA_LAMBDA,
) -> float:
    """Differential comoving volume :math:`dV_C / (dz\\,d\\Omega)` in :math:`\\mathrm{Mpc}^3\\,\\mathrm{sr}^{-1}`.

    In flat :math:`\\Lambda`CDM (Hogg 1999, Eq. 28), the transverse comoving
    distance equals the line-of-sight comoving distance :math:`D_C(z)`, giving

    .. math::
        \\frac{dV_C}{dz\\,d\\Omega} = \\frac{c}{H_0} \\frac{D_C(z)^2}{E(z)},

    where :math:`E(z) = \\sqrt{\\Omega_m (1+z)^3 + \\Omega_\\Lambda}` and
    :math:`D_C(z)` is computed via 16-point Gauss-Legendre quadrature.

    Parameters
    ----------
    redshift:
        Cosmological redshift :math:`z \\ge 0`.
    h0_kms_mpc:
        Hubble constant :math:`H_0` in :math:`\\mathrm{km\\,s^{-1}\\,Mpc^{-1}}`.
    omega_m:
        Present-day matter density parameter :math:`\\Omega_m \\ge 0`.
    omega_lambda:
        Present-day dark-energy density parameter :math:`\\Omega_\\Lambda \\ge 0`.

    Returns
    -------
    float
        Differential comoving volume in :math:`\\mathrm{Mpc}^3\\,\\mathrm{sr}^{-1}`.
    """
    z_val = _validate_non_negative(redshift, "redshift")
    h0, om, ol = _validate_flat_cosmology(h0_kms_mpc, omega_m, omega_lambda)
    if z_val == 0.0:
        return 0.0
    dc = _comoving_distance_mpc(z_val, h0, om, ol)
    ez = _hubble_e(z_val, om, ol)
    return (C_KMS / h0) * (dc * dc) / ez


def survey_comoving_volume_mpc3(
    z_min: float,
    z_max: float,
    area_deg2: float,
    *,
    h0_kms_mpc: float = DEFAULT_H0_KMS_MPC,
    omega_m: float = DEFAULT_OMEGA_M,
    omega_lambda: float = DEFAULT_OMEGA_LAMBDA,
) -> float:
    """Comoving survey shell volume :math:`V_C` in :math:`\\mathrm{Mpc}^3`.

    In flat :math:`\\Lambda`CDM (Hogg 1999, Eq. 29), integrating
    :math:`\\Omega\\, dV_C / (dz\\,d\\Omega)` over :math:`[z_{\\min}, z_{\\max}]`
    yields the exact closed-form shell volume

    .. math::
        V_C = \\frac{\\Omega_{\\mathrm{sr}}}{3}
              \\left[ D_C(z_{\\max})^3 - D_C(z_{\\min})^3 \\right],

    where :math:`\\Omega_{\\mathrm{sr}} = \\mathrm{area\\_deg2}\\,(\\pi / 180)^2`.
    Evaluated in factored form :math:`(D_2 - D_1)(D_2^2 + D_2 D_1 + D_1^2)` to
    avoid catastrophic cancellation for narrow redshift slices.

    Parameters
    ----------
    z_min:
        Lower redshift bound (:math:`z_{\\min} \\ge 0`).
    z_max:
        Upper redshift bound (:math:`z_{\\max} \\ge z_{\\min}`).
    area_deg2:
        Survey sky area in square degrees (:math:`0 \\le \\text{area\\_deg2} \\le 4\\pi\\,\\mathrm{sr}`).
    h0_kms_mpc:
        Hubble constant :math:`H_0` in :math:`\\mathrm{km\\,s^{-1}\\,Mpc^{-1}}`.
    omega_m:
        Present-day matter density parameter :math:`\\Omega_m \\ge 0`.
    omega_lambda:
        Present-day dark-energy density parameter :math:`\\Omega_\\Lambda \\ge 0`.

    Returns
    -------
    float
        Comoving shell volume in :math:`\\mathrm{Mpc}^3`.
    """
    z_lo = _validate_non_negative(z_min, "z_min")
    z_hi = _validate_non_negative(z_max, "z_max")
    if z_hi < z_lo:
        raise ValueError(f"z_max must be >= z_min, got z_min={z_lo!r}, z_max={z_hi!r}")
    area = _validate_non_negative(area_deg2, "area_deg2")
    if area > FULL_SKY_DEG2 + _FULL_SKY_TOL_DEG2:
        raise ValueError(
            f"area_deg2 cannot exceed full sky ({FULL_SKY_DEG2:.6f} deg^2), got {area!r}"
        )
    h0, om, ol = _validate_flat_cosmology(h0_kms_mpc, omega_m, omega_lambda)

    if z_hi == z_lo or area == 0.0:
        return 0.0

    omega_sr = area * SR_PER_DEG2
    dc_lo = _comoving_distance_mpc(z_lo, h0, om, ol)
    dc_hi = _comoving_distance_mpc(z_hi, h0, om, ol)
    return (omega_sr / 3.0) * (dc_hi - dc_lo) * (dc_hi * dc_hi + dc_hi * dc_lo + dc_lo * dc_lo)


def schechter_dn_dl(
    lum: float,
    l_star: float,
    phi_star: float,
    alpha: float,
) -> float:
    """Schechter (1976) luminosity function :math:`\\Phi(L) = dn / dL`.

    .. math::
        \\Phi(L) = \\frac{\\phi_*}{L_*} \\left(\\frac{L}{L_*}\\right)^\\alpha
                   \\exp\\left(-\\frac{L}{L_*}\\right).

    Returns ``0.0`` cleanly when :math:`L / L_* > 700` to avoid exponential
    underflow or power overflow in the bright-end tail.

    Parameters
    ----------
    lum:
        Luminosity :math:`L > 0` (same units as ``l_star``).
    l_star:
        Characteristic knee luminosity :math:`L_* > 0`.
    phi_star:
        Normalization density :math:`\\phi_* > 0` (e.g. :math:`\\mathrm{Mpc}^{-3}`).
    alpha:
        Faint-end power-law slope :math:`\\alpha`.

    Returns
    -------
    float
        Differential number density :math:`dn / dL` in units of ``phi_star / l_star``.
    """
    l_val = _validate_positive(lum, "lum")
    ls_val = _validate_positive(l_star, "l_star")
    ps_val = _validate_positive(phi_star, "phi_star")
    alpha_val = _require_finite_float(alpha, "alpha")

    x = l_val / ls_val
    if x > _EXP_UNDERFLOW_X:
        return 0.0
    return (ps_val / ls_val) * math.pow(x, alpha_val) * math.exp(-x)


def schechter_dn_dmag(
    mag: float,
    m_star: float,
    phi_star: float,
    alpha: float,
) -> float:
    """Schechter (1976) luminosity function in absolute magnitude space :math:`\\Phi(M) = dn / dM`.

    .. math::
        \\Phi(M) = 0.4\\,\\ln(10)\\,\\phi_*
                   \\left[10^{0.4(M_* - M)}\\right]^{\\alpha + 1}
                   \\exp\\left(-10^{0.4(M_* - M)}\\right).

    Satisfies the exact Jacobian identity
    :math:`\\Phi(M) = 0.4\\,\\ln(10)\\,L\\,\\Phi(L)` where
    :math:`L / L_* = 10^{0.4(M_* - M)}`.

    Parameters
    ----------
    mag:
        Absolute magnitude :math:`M`.
    m_star:
        Characteristic knee magnitude :math:`M_*`.
    phi_star:
        Normalization density :math:`\\phi_* > 0` (e.g. :math:`\\mathrm{Mpc}^{-3}`).
    alpha:
        Faint-end power-law slope :math:`\\alpha`.

    Returns
    -------
    float
        Differential number density :math:`dn / dM` in units of ``phi_star`` per magnitude.
    """
    mag_val = _require_finite_float(mag, "mag")
    ms_val = _require_finite_float(m_star, "m_star")
    ps_val = _validate_positive(phi_star, "phi_star")
    alpha_val = _require_finite_float(alpha, "alpha")

    delta = 0.4 * (ms_val - mag_val)
    if delta > _LOG10_EXP_UNDERFLOW_X:
        return 0.0
    ap1 = alpha_val + 1.0
    if delta < _LOG10_FLOAT64_UNDERFLOW:
        if ap1 > 0.0:
            return 0.0
        if ap1 == 0.0:
            return _LN10_TIMES_0P4 * ps_val
        return _LN10_TIMES_0P4 * ps_val * math.pow(10.0, delta * ap1)

    x = math.pow(10.0, delta)
    return _LN10_TIMES_0P4 * ps_val * math.pow(x, ap1) * math.exp(-x)


def schechter_dn_dlog10m(
    log10_m: float,
    log10_m_star: float,
    phi_star: float,
    alpha: float,
) -> float:
    """Schechter stellar/halo mass function :math:`\\Phi(\\log_{10} M) = dn / d\\log_{10} M`.

    .. math::
        \\Phi(\\log_{10} M) = \\ln(10)\\,\\phi_*
                              \\left[10^{\\Delta}\\right]^{\\alpha + 1}
                              \\exp\\left(-10^{\\Delta}\\right),
        \\quad \\Delta = \\log_{10} M - \\log_{10} M_*.

    Satisfies the exact Jacobian identity
    :math:`dn / d\\log_{10} M = \\ln(10)\\,M\\,(dn / dM)`. For :math:`\\alpha > -1`,
    the function peaks at :math:`10^\\Delta = \\alpha + 1`.

    Parameters
    ----------
    log10_m:
        Base-10 logarithm of stellar or halo mass, :math:`\\log_{10}(M / M_\\odot)`.
    log10_m_star:
        Base-10 logarithm of characteristic knee mass, :math:`\\log_{10}(M_* / M_\\odot)`.
    phi_star:
        Normalization density :math:`\\phi_* > 0` in :math:`\\mathrm{Mpc}^{-3}`.
    alpha:
        Low-mass power-law slope :math:`\\alpha`.

    Returns
    -------
    float
        Differential number density in :math:`\\mathrm{Mpc}^{-3}\\,\\mathrm{dex}^{-1}`.
    """
    lm_val = _require_finite_float(log10_m, "log10_m")
    lms_val = _require_finite_float(log10_m_star, "log10_m_star")
    ps_val = _validate_positive(phi_star, "phi_star")
    alpha_val = _require_finite_float(alpha, "alpha")

    delta = lm_val - lms_val
    if delta > _LOG10_EXP_UNDERFLOW_X:
        return 0.0
    ap1 = alpha_val + 1.0
    if delta < _LOG10_FLOAT64_UNDERFLOW:
        if ap1 > 0.0:
            return 0.0
        if ap1 == 0.0:
            return _LN10 * ps_val
        return _LN10 * ps_val * math.pow(10.0, delta * ap1)

    x = math.pow(10.0, delta)
    return _LN10 * ps_val * math.pow(x, ap1) * math.exp(-x)


def cosmic_variance_approx_driver10(
    volume_mpc3: float,
    *,
    n_fields: int = 1,
) -> float:
    """Order-of-magnitude fractional cosmic variance scaling (Driver & Robotham 2010).

    Evaluates the approximate power-law scaling for a roughly cubic survey
    volume :math:`V` split across :math:`N_{\\mathrm{fields}}` widely separated
    (independent) fields:

    .. math::
        \\sigma_{\\mathrm{cv}}(V, N_{\\mathrm{fields}})
        \\approx 0.25 \\left(\\frac{V}{10^6\\,\\mathrm{Mpc}^3}\\right)^{-0.32}
        N_{\\mathrm{fields}}^{-1/2}.

    .. note::
        This is an **order-of-magnitude survey-planning scaling** calibrated to
        cubic volumes (:math:`10^4\\text{--}10^8\\,\\mathrm{Mpc}^3`) from
        Driver & Robotham (2010, MNRAS, 407, 2131). High-aspect-ratio
        pencil-beam surveys, non-linear galaxy bias variations, and redshift
        evolution require geometry- and sample-specific modeling.

    Parameters
    ----------
    volume_mpc3:
        Comoving survey volume per field (or total single-field volume when
        ``n_fields=1``) in :math:`\\mathrm{Mpc}^3` (:math:`V > 0`).
    n_fields:
        Number of independent, widely separated survey fields (integer :math:`\\ge 1`).

    Returns
    -------
    float
        Approximate fractional cosmic variance :math:`\\sigma_{\\mathrm{cv}}` (dimensionless).
    """
    vol = _validate_positive(volume_mpc3, "volume_mpc3")
    n_val = _validate_positive_int(n_fields, "n_fields")
    return (
        DRIVER10_REF_CV
        * math.pow(vol / DRIVER10_REF_VOLUME_MPC3, DRIVER10_VOLUME_EXPONENT)
        / math.sqrt(float(n_val))
    )
