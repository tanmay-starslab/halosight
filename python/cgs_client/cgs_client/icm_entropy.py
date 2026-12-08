"""Pure-Python cool-core ICM entropy & Vikhlinin+ (2006) cluster profiles for HaloSight.

Zero-dependency, offline utilities for intracluster medium (ICM) entropy
profiles, cool-core classification, non-radiative gravitational baseline
entropy, Vikhlinin et al. (2006) 3D cluster temperature profiles, and exact
ICM entropy-pressure-temperature thermodynamic identities without requiring
``astropy`` or ``scipy``.

In X-ray cluster astrophysics, the astrophysical entropy index (or
pseudo-entropy) is defined as

.. math::

    K \\equiv k_B T \\, n_e^{-2/3} \\quad [\\mathrm{keV\\,cm^2}],

from which the electron thermal pressure and temperature follow directly as
:math:`P_e = n_e k_B T = K n_e^{5/3}` and :math:`k_B T = K n_e^{2/3}`.

References
----------
- Cavagnolo, K. W., Donahue, M., Voit, G. M., & Sun, M. (2009), ApJS, 182, 12
  (ACCEPT cluster entropy profiles, Eq. 5; cool-core :math:`K_0` threshold).
- Hudson, D. S., Mittal, R., Reiprich, T. H., Nulsen, P. E. J., Andernach, H.,
  & Sarazin, C. L. (2010), A&A, 513, A37 (strong/weak/non-cool-core
  classification via central entropy :math:`K_0`).
- Voit, G. M., Kay, S. T., & Bryan, G. L. (2005), MNRAS, 364, 909
  (non-radiative gravity-only baseline entropy profile :math:`K(r) = 1.32 K_{200}
  (r/R_{200})^{1.1}`).
- Vikhlinin, A., Kravtsov, A., Forman, W., Jones, C., Markevitch, M.,
  Murray, S. S., & Van Speybroeck, L. (2006), ApJ, 640, 691 (3D cluster
  temperature profile, Eqs. 4-6).
"""

from __future__ import annotations

import math
import numbers
from typing import Any

__all__ = [
    "CAVAGNOLO09_R_REF_KPC",
    "DEFAULT_CAVAGNOLO09_ALPHA",
    "STRONG_COOL_CORE_K0_MAX_KEV_CM2",
    "VOIT05_NORMALIZATION",
    "VOIT05_SLOPE",
    "WEAK_COOL_CORE_K0_MAX_KEV_CM2",
    "cavagnolo09_entropy_kev_cm2",
    "classify_cool_core_k0",
    "icm_pressure_kev_cm3_from_entropy",
    "icm_temp_kev_from_entropy",
    "vikhlinin06_temperature_profile_kev",
    "voit05_baseline_entropy_kev_cm2",
]

#: Reference radius in kpc for the Cavagnolo et al. (2009, Eq. 5) entropy profile.
CAVAGNOLO09_R_REF_KPC: float = 100.0

#: Fiducial outer entropy power-law slope alpha for Cavagnolo et al. (2009).
DEFAULT_CAVAGNOLO09_ALPHA: float = 1.1

#: Upper K_0 threshold [keV cm^2] for strong cool-core clusters (ACCEPT / Hudson+10).
STRONG_COOL_CORE_K0_MAX_KEV_CM2: float = 30.0

#: Upper K_0 threshold [keV cm^2] for weak cool-core clusters (Hudson+10).
WEAK_COOL_CORE_K0_MAX_KEV_CM2: float = 100.0

#: Voit, Kay & Bryan (2005) non-radiative baseline entropy normalization.
VOIT05_NORMALIZATION: float = 1.32

#: Voit, Kay & Bryan (2005) non-radiative baseline entropy radial power-law slope.
VOIT05_SLOPE: float = 1.1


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


def cavagnolo09_entropy_kev_cm2(
    r_kpc: float,
    k0_kev_cm2: float,
    k100_kev_cm2: float,
    *,
    alpha: float = DEFAULT_CAVAGNOLO09_ALPHA,
) -> float:
    """Return the Cavagnolo et al. (2009) ACCEPT cluster entropy profile :math:`K(r)`.

    Evaluates Eq. (5) of Cavagnolo et al. (2009, ApJS, 182, 12):

    .. math::

        K(r) = K_0 + K_{100} \\left(\\frac{r}{100\\,\\mathrm{kpc}}\\right)^\\alpha

    Satisfies the exact limits :math:`K(0) = K_0` and
    :math:`K(100\\,\\mathrm{kpc}) = K_0 + K_{100}`.

    Parameters
    ----------
    r_kpc:
        Clustercentric radius :math:`r` in kpc (non-negative).
    k0_kev_cm2:
        Core entropy floor :math:`K_0` in :math:`\\mathrm{keV\\,cm^2}` (non-negative).
    k100_kev_cm2:
        Entropy normalization :math:`K_{100}` at :math:`r = 100\\,\\mathrm{kpc}`
        in :math:`\\mathrm{keV\\,cm^2}` (non-negative).
    alpha:
        Outer power-law slope :math:`\\alpha` (default ``1.1``; strictly positive).

    Returns
    -------
    float
        ICM entropy :math:`K(r)` in :math:`\\mathrm{keV\\,cm^2}`.
    """
    r = _validate_non_negative(r_kpc, "r_kpc")
    k0 = _validate_non_negative(k0_kev_cm2, "k0_kev_cm2")
    k100 = _validate_non_negative(k100_kev_cm2, "k100_kev_cm2")
    slope = _validate_positive(alpha, "alpha")

    if r == 0.0:
        return k0

    try:
        result = k0 + k100 * math.pow(r / CAVAGNOLO09_R_REF_KPC, slope)
    except OverflowError as exc:
        raise ValueError("cavagnolo09_entropy_kev_cm2 overflowed to a non-finite value") from exc
    if not math.isfinite(result):
        raise ValueError("cavagnolo09_entropy_kev_cm2 overflowed to a non-finite value")
    return result


def classify_cool_core_k0(k0_kev_cm2: float) -> str:
    """Classify a galaxy cluster's cool-core state from its central entropy :math:`K_0`.

    Follows the standard ACCEPT (Cavagnolo et al. 2009) and Hudson et al. (2010)
    classification thresholds:

    - ``"strong_cool_core"`` for :math:`K_0 \\le 30\\,\\mathrm{keV\\,cm^2}`
    - ``"weak_cool_core"`` for :math:`30 < K_0 \\le 100\\,\\mathrm{keV\\,cm^2}`
    - ``"non_cool_core"`` for :math:`K_0 > 100\\,\\mathrm{keV\\,cm^2}`

    Parameters
    ----------
    k0_kev_cm2:
        Central entropy floor :math:`K_0` in :math:`\\mathrm{keV\\,cm^2}` (non-negative).

    Returns
    -------
    str
        One of ``"strong_cool_core"``, ``"weak_cool_core"``, or ``"non_cool_core"``.
    """
    k0 = _validate_non_negative(k0_kev_cm2, "k0_kev_cm2")
    if k0 <= STRONG_COOL_CORE_K0_MAX_KEV_CM2:
        return "strong_cool_core"
    if k0 <= WEAK_COOL_CORE_K0_MAX_KEV_CM2:
        return "weak_cool_core"
    return "non_cool_core"


def voit05_baseline_entropy_kev_cm2(
    r_over_r200: float,
    k200_kev_cm2: float,
) -> float:
    """Return the Voit, Kay & Bryan (2005) gravity-only baseline entropy profile.

    Evaluates the non-radiative self-similar baseline entropy scaling of
    Voit, Kay & Bryan (2005, MNRAS, 364, 909):

    .. math::

        K(r) = 1.32 \\, K_{200} \\left(\\frac{r}{R_{200}}\\right)^{1.1}

    Parameters
    ----------
    r_over_r200:
        Dimensionless radius :math:`r / R_{200}` (non-negative).
    k200_kev_cm2:
        Characteristic virial entropy scale :math:`K_{200}` in
        :math:`\\mathrm{keV\\,cm^2}` (strictly positive).

    Returns
    -------
    float
        Baseline entropy :math:`K(r)` in :math:`\\mathrm{keV\\,cm^2}`.
    """
    x = _validate_non_negative(r_over_r200, "r_over_r200")
    k200 = _validate_positive(k200_kev_cm2, "k200_kev_cm2")

    if x == 0.0:
        return 0.0

    try:
        result = VOIT05_NORMALIZATION * k200 * math.pow(x, VOIT05_SLOPE)
    except OverflowError as exc:
        raise ValueError(
            "voit05_baseline_entropy_kev_cm2 overflowed to a non-finite value"
        ) from exc
    if not math.isfinite(result):
        raise ValueError("voit05_baseline_entropy_kev_cm2 overflowed to a non-finite value")
    return result


def vikhlinin06_temperature_profile_kev(
    r_kpc: float,
    t0_kev: float,
    *,
    r_cool_kpc: float = 70.0,
    t_min_ratio: float = 0.45,
    a_cool: float = 1.9,
    r_t_kpc: float = 1000.0,
    a_out: float = 0.0,
    b_out: float = 2.0,
    c_out: float = 0.9,
) -> float:
    """Return the Vikhlinin et al. (2006) 3D cluster temperature profile :math:`T_{3D}(r)`.

    Evaluates Eqs. (4)-(6) of Vikhlinin et al. (2006, ApJ, 640, 691):

    .. math::

        t_{\\mathrm{cool}}(r) = \\frac{(r / r_{\\mathrm{cool}})^{a_{\\mathrm{cool}}} + t_{\\min}}
                                     {(r / r_{\\mathrm{cool}})^{a_{\\mathrm{cool}}} + 1},

        t(r) = \\frac{(r / r_t)^{-a_{\\mathrm{out}}}}
                    {[1 + (r / r_t)^{b_{\\mathrm{out}}}]^{c_{\\mathrm{out}} / b_{\\mathrm{out}}}},

        T_{3\\mathrm{D}}(r) = T_0 \\, t_{\\mathrm{cool}}(r) \\, t(r).

    When ``a_out == 0.0``, satisfies the exact central cool-core limit
    :math:`T_{\\mathrm{3D}}(0) = t_{\\min} T_0`.

    Parameters
    ----------
    r_kpc:
        Clustercentric radius :math:`r` in kpc (non-negative; must be strictly
        positive if ``a_out > 0``).
    t0_kev:
        Temperature normalization :math:`T_0` in keV (strictly positive).
    r_cool_kpc:
        Cool-core transition radius :math:`r_{\\mathrm{cool}}` in kpc
        (default ``70.0``; strictly positive).
    t_min_ratio:
        Central-to-normalization temperature ratio :math:`T_{\\min} / T_0`
        (default ``0.45``; strictly positive).
    a_cool:
        Cool-core transition steepness :math:`a_{\\mathrm{cool}}`
        (default ``1.9``; strictly positive).
    r_t_kpc:
        Outer temperature break radius :math:`r_t` in kpc
        (default ``1000.0``; strictly positive).
    a_out:
        Inner-to-intermediate outer power-law slope :math:`a`
        (default ``0.0``; finite real).
    b_out:
        Outer break transition sharpness :math:`b`
        (default ``2.0``; strictly positive).
    c_out:
        Outer asymptotic decline slope :math:`c`
        (default ``0.9``; non-negative).

    Returns
    -------
    float
        3D ICM temperature :math:`T_{\\mathrm{3D}}(r)` in keV.
    """
    r = _validate_non_negative(r_kpc, "r_kpc")
    t0 = _validate_positive(t0_kev, "t0_kev")
    r_cool = _validate_positive(r_cool_kpc, "r_cool_kpc")
    t_min = _validate_positive(t_min_ratio, "t_min_ratio")
    a_c = _validate_positive(a_cool, "a_cool")
    r_t = _validate_positive(r_t_kpc, "r_t_kpc")
    a_o = _require_finite_float(a_out, "a_out")
    b_o = _validate_positive(b_out, "b_out")
    c_o = _validate_non_negative(c_out, "c_out")

    if r == 0.0:
        if a_o > 0.0:
            raise ValueError("r_kpc must be strictly positive when a_out > 0")
        if a_o < 0.0:
            return 0.0
        return t_min * t0

    try:
        x_cool_pow = math.pow(r / r_cool, a_c)
        t_cool = (x_cool_pow + t_min) / (x_cool_pow + 1.0)

        x_t = r / r_t
        outer_num = 1.0 if a_o == 0.0 else math.pow(x_t, -a_o)
        outer_den = math.pow(1.0 + math.pow(x_t, b_o), c_o / b_o)
        t_outer = outer_num / outer_den

        result = t0 * t_cool * t_outer
    except OverflowError as exc:
        raise ValueError(
            "vikhlinin06_temperature_profile_kev overflowed to a non-finite value"
        ) from exc
    if not math.isfinite(result):
        raise ValueError("vikhlinin06_temperature_profile_kev overflowed to a non-finite value")
    return result


def icm_pressure_kev_cm3_from_entropy(
    k_kev_cm2: float,
    n_e_cm3: float,
) -> float:
    """Return the ICM electron pressure :math:`P_e = K n_e^{5/3}` in keV cm^-3.

    Exact thermodynamic identity from :math:`K = k_B T n_e^{-2/3}` and
    :math:`P_e = n_e k_B T`.

    Parameters
    ----------
    k_kev_cm2:
        ICM entropy :math:`K` in :math:`\\mathrm{keV\\,cm^2}` (non-negative).
    n_e_cm3:
        Electron number density :math:`n_e` in :math:`\\mathrm{cm^{-3}}` (non-negative).

    Returns
    -------
    float
        Electron thermal pressure :math:`P_e` in :math:`\\mathrm{keV\\,cm^{-3}}`.
    """
    k_val = _validate_non_negative(k_kev_cm2, "k_kev_cm2")
    n_e = _validate_non_negative(n_e_cm3, "n_e_cm3")

    if k_val == 0.0 or n_e == 0.0:
        return 0.0

    try:
        result = k_val * math.pow(n_e, 5.0 / 3.0)
    except OverflowError as exc:
        raise ValueError(
            "icm_pressure_kev_cm3_from_entropy overflowed to a non-finite value"
        ) from exc
    if not math.isfinite(result):
        raise ValueError("icm_pressure_kev_cm3_from_entropy overflowed to a non-finite value")
    return result


def icm_temp_kev_from_entropy(
    k_kev_cm2: float,
    n_e_cm3: float,
) -> float:
    """Return the ICM electron temperature :math:`k_B T = K n_e^{2/3}` in keV.

    Exact thermodynamic identity from :math:`K = k_B T n_e^{-2/3}`.

    Parameters
    ----------
    k_kev_cm2:
        ICM entropy :math:`K` in :math:`\\mathrm{keV\\,cm^2}` (non-negative).
    n_e_cm3:
        Electron number density :math:`n_e` in :math:`\\mathrm{cm^{-3}}` (non-negative).

    Returns
    -------
    float
        ICM temperature :math:`k_B T` in keV.
    """
    k_val = _validate_non_negative(k_kev_cm2, "k_kev_cm2")
    n_e = _validate_non_negative(n_e_cm3, "n_e_cm3")

    if k_val == 0.0 or n_e == 0.0:
        return 0.0

    try:
        result = k_val * math.pow(n_e, 2.0 / 3.0)
    except OverflowError as exc:
        raise ValueError("icm_temp_kev_from_entropy overflowed to a non-finite value") from exc
    if not math.isfinite(result):
        raise ValueError("icm_temp_kev_from_entropy overflowed to a non-finite value")
    return result
