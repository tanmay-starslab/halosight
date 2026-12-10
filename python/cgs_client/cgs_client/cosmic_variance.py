"""Pure-Python extragalactic cosmic variance, Gehrels Poisson limits, and 1/V_max estimators.

Zero-dependency, offline utilities for extragalactic galaxy-survey error budgets
and number-density estimation without requiring ``astropy`` or ``scipy``:

- Analytical small-number Poisson confidence limits (Gehrels 1986, Eqs. 9, 11, 14).
- Empirical fractional cosmic variance for rectangular survey geometries and
  multiple independent sightlines (Driver & Robotham 2010, Eq. 4).
- Combined Poisson + cosmic-variance fractional error budgets
  (Trenti & Stiavelli 2008; Moster et al. 2011).
- Non-parametric :math:`1/V_{\\max}` luminosity / mass function estimator and
  its Poisson uncertainty (Schmidt 1968).
- Completeness-weighted effective survey volume.

References
----------
- Schmidt, M. (1968), ApJ, 151, 393
  (non-parametric :math:`1/V_{\\max}` luminosity function estimator).
- Gehrels, N. (1986), ApJ, 303, 336, Eqs. 9, 11, 14 & Table 3
  (Wilson-Hilferty analytical confidence limits for small-number Poisson counts).
- Trenti, M., & Stiavelli, M. (2008), ApJ, 676, 767
  (cosmic variance in deep pencil-beam galaxy surveys and total count variance).
- Driver, S. P., & Robotham, A. S. G. (2010), MNRAS, 407, 2131, Eq. 4
  (empirical cosmic variance for rectangular survey volumes and :math:`N`
  independent fields).
- Moster, B. P., Somerville, R. S., Newman, J. A., & Rix, H.-W. (2011), ApJ,
  731, 113 (cosmic variance cookbook for deep extragalactic surveys).
"""

from __future__ import annotations

from collections.abc import Sequence
from dataclasses import dataclass
import math
import numbers
from typing import Any

__all__ = [
    "DRIVER10_ASPECT_COEFF",
    "DRIVER10_MAX_REF_VOL_MPC3",
    "DRIVER10_MIN_REF_VOL_MPC3",
    "DRIVER10_POLY_C0",
    "DRIVER10_POLY_C1",
    "DRIVER10_POLY_C2",
    "DRIVER10_REF_DEPTH_MPC",
    "PoissonCountLimits",
    "SurveyVarianceBudget",
    "VMaxEstimate",
    "driver_robotham10_cosmic_variance_frac",
    "effective_survey_volume_mpc3",
    "evaluate_poisson_limits",
    "evaluate_survey_variance_budget",
    "evaluate_v_max_bin",
    "gehrels86_poisson_limits",
    "total_count_fractional_error",
    "v_max_luminosity_function",
]

#: Driver & Robotham (2010, Eq. 4) reference radial depth [h^{-1} Mpc].
DRIVER10_REF_DEPTH_MPC: float = 291.0

#: Driver & Robotham (2010, Eq. 4) transverse aspect-ratio reduction coefficient.
DRIVER10_ASPECT_COEFF: float = 0.03

#: Driver & Robotham (2010, Eq. 4) quadratic polynomial constant term [%].
DRIVER10_POLY_C0: float = 219.7

#: Driver & Robotham (2010, Eq. 4) quadratic polynomial linear coefficient [%].
DRIVER10_POLY_C1: float = -52.4

#: Driver & Robotham (2010, Eq. 4) quadratic polynomial quadratic coefficient [%].
DRIVER10_POLY_C2: float = 3.21

#: Lower validity bound for A * B * 291.0 in Driver & Robotham (2010, Eq. 4) [h^{-3} Mpc^3].
DRIVER10_MIN_REF_VOL_MPC3: float = 1.0e2

#: Upper validity bound for A * B * 291.0 in Driver & Robotham (2010, Eq. 4) [h^{-3} Mpc^3],
#: below the quadratic vertex at 10^8.162 where the polynomial turns upward.
DRIVER10_MAX_REF_VOL_MPC3: float = 1.0e8


def _is_bool_like(value: Any) -> bool:
    return isinstance(value, bool) or type(value).__name__ == "bool_"


def _require_finite_float(value: Any, name: str) -> float:
    if _is_bool_like(value) or not isinstance(value, numbers.Real):
        raise ValueError(f"{name} must be a finite real number, got {type(value).__name__}")
    out = float(value)
    if not math.isfinite(out):
        raise ValueError(f"{name} must be finite, got {value!r}")
    return out


def _require_positive_float(value: Any, name: str) -> float:
    out = _require_finite_float(value, name)
    if out <= 0.0:
        raise ValueError(f"{name} must be strictly positive, got {value!r}")
    return out


def _require_non_negative_float(value: Any, name: str) -> float:
    out = _require_finite_float(value, name)
    if out < 0.0:
        raise ValueError(f"{name} must be non-negative, got {value!r}")
    return out


def _require_int_ge(value: Any, name: str, minimum: int) -> int:
    if _is_bool_like(value) or not isinstance(value, numbers.Integral):
        raise ValueError(f"{name} must be an integer >= {minimum}, got {type(value).__name__}")
    out = int(value)
    if out < minimum:
        raise ValueError(f"{name} must be >= {minimum}, got {out}")
    return out


def _require_positive_float_sequence(values: Sequence[float], name: str) -> list[float]:
    if isinstance(values, (str, bytes, bytearray)) or not isinstance(values, Sequence):
        raise ValueError(f"{name} must be a non-empty sequence of positive real numbers, got {type(values).__name__}")
    if len(values) == 0:
        raise ValueError(f"{name} must be non-empty")
    return [_require_positive_float(v, f"{name}[{i}]") for i, v in enumerate(values)]


@dataclass(frozen=True)
class PoissonCountLimits:
    """Analytical Poisson confidence interval from Gehrels (1986).

    Attributes
    ----------
    n_counts : int
        Observed integer event count :math:`N \\ge 0`.
    sigma_level : float
        One-sided Gaussian-equivalent significance :math:`S > 0`
        (``1.0`` corresponds to 84.13% single-sided confidence).
    lower : float
        Lower confidence limit :math:`\\lambda_l` on the Poisson mean.
    upper : float
        Upper confidence limit :math:`\\lambda_u` on the Poisson mean.
    err_minus : float
        Lower error bar magnitude :math:`N - \\lambda_l`.
    err_plus : float
        Upper error bar magnitude :math:`\\lambda_u - N`.
    """

    n_counts: int
    sigma_level: float
    lower: float
    upper: float
    err_minus: float
    err_plus: float


@dataclass(frozen=True)
class SurveyVarianceBudget:
    """Combined Poisson and cosmic-variance fractional error budget.

    Attributes
    ----------
    side_a_mpc : float
        First transverse survey dimension :math:`A` [:math:`h^{-1}\\,\\mathrm{Mpc}`].
    side_b_mpc : float
        Second transverse survey dimension :math:`B` [:math:`h^{-1}\\,\\mathrm{Mpc}`].
    depth_c_mpc : float
        Radial comoving depth :math:`C` [:math:`h^{-1}\\,\\mathrm{Mpc}`].
    n_fields : int
        Number of independent survey sightlines :math:`N_{\\mathrm{fields}} \\ge 1`.
    volume_mpc3 : float
        Total survey volume :math:`N_{\\mathrm{fields}} A B C`
        [:math:`h^{-3}\\,\\mathrm{Mpc}^3`].
    n_counts : float
        Expected or observed galaxy count :math:`N > 0`.
    poisson_frac_error : float
        Fractional Poisson shot-noise error :math:`1 / \\sqrt{N}`.
    cosmic_variance_frac : float
        Fractional cosmic variance :math:`\\sigma_{\\mathrm{cv}}` from
        Driver & Robotham (2010, Eq. 4).
    total_frac_error : float
        Combined fractional error :math:`\\sqrt{1/N + \\sigma_{\\mathrm{cv}}^2}`.
    cv_dominated : bool
        ``True`` if cosmic variance exceeds Poisson shot noise.
    """

    side_a_mpc: float
    side_b_mpc: float
    depth_c_mpc: float
    n_fields: int
    volume_mpc3: float
    n_counts: float
    poisson_frac_error: float
    cosmic_variance_frac: float
    total_frac_error: float
    cv_dominated: bool


@dataclass(frozen=True)
class VMaxEstimate:
    """Schmidt (1968) :math:`1/V_{\\max}` luminosity/mass function bin estimate.

    Attributes
    ----------
    n_objects : int
        Number of objects contributing to the bin.
    bin_width : float
        Bin width :math:`\\Delta M` (magnitudes or dex).
    phi_mpc3_inv : float
        Estimated number density per bin width
        :math:`\\Phi = \\Delta M^{-1} \\sum_i V_{\\max,i}^{-1}`
        [:math:`\\mathrm{Mpc}^{-3}\\,\\Delta M^{-1}`].
    sigma_phi_mpc3_inv : float
        Poisson uncertainty
        :math:`\\sigma_\\Phi = \\Delta M^{-1} \\sqrt{\\sum_i V_{\\max,i}^{-2}}`
        [:math:`\\mathrm{Mpc}^{-3}\\,\\Delta M^{-1}`].
    effective_n : float
        Kish effective sample size :math:`(\\Phi / \\sigma_\\Phi)^2 \\le N`.
    """

    n_objects: int
    bin_width: float
    phi_mpc3_inv: float
    sigma_phi_mpc3_inv: float
    effective_n: float


def gehrels86_poisson_limits(
    n_counts: int,
    *,
    sigma_level: float = 1.0,
) -> tuple[float, float]:
    """Compute analytical Poisson lower and upper confidence limits (Gehrels 1986).

    Uses the Wilson-Hilferty cube-root approximation to the exact :math:`\\chi^2`
    Poisson confidence limits from Gehrels (1986, ApJ, 303, 336, Eqs. 9, 11, 14):

    .. math::

        \\lambda_u = (N + 1) \\left[1 - \\frac{1}{9(N + 1)} +
            \\frac{S}{3\\sqrt{N + 1}}\\right]^3

    .. math::

        \\lambda_l = \\begin{cases}
            0, & N = 0, \\\\
            N \\left[\\max\\!\\left(0,\\; 1 - \\frac{1}{9N} -
                \\frac{S}{3\\sqrt{N}}\\right)\\right]^3, & N \\ge 1,
        \\end{cases}

    where :math:`S` is ``sigma_level`` (e.g. ``1.0`` for 84.13% single-sided
    confidence, where Gehrels Table 3 has :math:`\\beta = 0, \\gamma = 0`).
    At :math:`N = 0, S = 1.0`, :math:`\\lambda_l = 0` and
    :math:`\\lambda_u \\approx 1.826` (within 0.9% of the exact 1.841); as
    :math:`N \\to \\infty`, the limits converge asymptotically to
    :math:`N \\pm S\\sqrt{N}`.

    Parameters
    ----------
    n_counts : int
        Non-negative integer count :math:`N \\ge 0`.
    sigma_level : float, optional
        Positive Gaussian-equivalent significance :math:`S > 0` (default ``1.0``).

    Returns
    -------
    tuple[float, float]
        ``(lambda_lower, lambda_upper)`` confidence limits on the Poisson mean.

    Raises
    ------
    ValueError
        If ``n_counts`` is not an integer :math:`\\ge 0` (booleans rejected)
        or ``sigma_level`` is not a strictly positive finite real number.
    """
    n = _require_int_ge(n_counts, "n_counts", 0)
    s = _require_positive_float(sigma_level, "sigma_level")

    np1 = float(n + 1)
    upper_term = 1.0 - 1.0 / (9.0 * np1) + s / (3.0 * math.sqrt(np1))
    lambda_u = np1 * (upper_term**3)

    if n == 0:
        lambda_l = 0.0
    else:
        nf = float(n)
        lower_term = max(0.0, 1.0 - 1.0 / (9.0 * nf) - s / (3.0 * math.sqrt(nf)))
        lambda_l = nf * (lower_term**3)

    return (lambda_l, lambda_u)


def driver_robotham10_cosmic_variance_frac(
    side_a_mpc: float,
    side_b_mpc: float,
    depth_c_mpc: float,
    *,
    n_fields: int = 1,
) -> float:
    """Compute empirical fractional cosmic variance for a rectangular survey volume.

    Implements Driver & Robotham (2010, MNRAS, 407, 2131, Eq. 4) for a
    rectangular comoving volume of transverse sides :math:`A, B` and radial
    depth :math:`C` (in :math:`h^{-1}\\,\\mathrm{Mpc}`), replicated across
    :math:`N_{\\mathrm{fields}}` independent sightlines:

    .. math::

        \\sigma_{\\mathrm{cv}} = \\frac{1}{100 \\sqrt{N_{\\mathrm{fields}} \\, C / 291}}
        \\left[1.00 - 0.03 \\sqrt{\\frac{\\max(A, B)}{\\min(A, B)} - 1}\\right]
        \\left[219.7 - 52.4 x + 3.21 x^2\\right]

    where :math:`x = \\log_{10}(A B \\times 291.0)`.

    The quadratic fit is valid and strictly monotonically decreasing over
    :math:`10^2 \\le A B \\times 291.0 \\le 10^8\\,h^{-3}\\,\\mathrm{Mpc}^3`
    (above :math:`10^{8.162}` the quadratic turns upward unphysically), and
    requires the transverse aspect ratio factor to remain strictly positive
    (:math:`\\max(A, B) / \\min(A, B) < 1112.1`).

    Parameters
    ----------
    side_a_mpc : float
        First transverse comoving dimension :math:`A > 0` [:math:`h^{-1}\\,\\mathrm{Mpc}`].
    side_b_mpc : float
        Second transverse comoving dimension :math:`B > 0` [:math:`h^{-1}\\,\\mathrm{Mpc}`].
    depth_c_mpc : float
        Radial comoving depth :math:`C > 0` [:math:`h^{-1}\\,\\mathrm{Mpc}`].
    n_fields : int, optional
        Number of independent survey fields :math:`N_{\\mathrm{fields}} \\ge 1`
        (default ``1``).

    Returns
    -------
    float
        Dimensionless fractional cosmic variance :math:`\\sigma_{\\mathrm{cv}}`
        (e.g. ``0.15`` for 15%).

    Raises
    ------
    ValueError
        If any dimension is not a strictly positive finite real number,
        ``n_fields`` is not an integer :math:`\\ge 1`, :math:`A B \\times 291`
        lies outside ``[1e2, 1e8]``, or the aspect-ratio factor is non-positive.
    """
    a = _require_positive_float(side_a_mpc, "side_a_mpc")
    b = _require_positive_float(side_b_mpc, "side_b_mpc")
    c = _require_positive_float(depth_c_mpc, "depth_c_mpc")
    n = _require_int_ge(n_fields, "n_fields", 1)

    ref_vol = a * b * DRIVER10_REF_DEPTH_MPC
    if not (DRIVER10_MIN_REF_VOL_MPC3 <= ref_vol <= DRIVER10_MAX_REF_VOL_MPC3):
        raise ValueError(
            f"A * B * {DRIVER10_REF_DEPTH_MPC:g} = {ref_vol:.3e} is outside the "
            f"Driver & Robotham (2010) Eq. 4 valid domain "
            f"[{DRIVER10_MIN_REF_VOL_MPC3:.0e}, {DRIVER10_MAX_REF_VOL_MPC3:.0e}]"
        )

    long_side = max(a, b)
    short_side = min(a, b)
    aspect_factor = 1.0 - DRIVER10_ASPECT_COEFF * math.sqrt(long_side / short_side - 1.0)
    if aspect_factor <= 0.0:
        raise ValueError(
            f"Transverse aspect ratio max(A, B)/min(A, B) = {long_side / short_side:.2f} "
            "produces a non-positive Driver & Robotham (2010) aspect-ratio factor"
        )

    log_vol = math.log10(ref_vol)
    cv_percent = (
        aspect_factor
        * (DRIVER10_POLY_C0 + DRIVER10_POLY_C1 * log_vol + DRIVER10_POLY_C2 * log_vol * log_vol)
        / math.sqrt(n * c / DRIVER10_REF_DEPTH_MPC)
    )
    return cv_percent / 100.0


def total_count_fractional_error(
    n_counts: float,
    cosmic_variance_frac: float,
) -> float:
    """Compute combined Poisson + cosmic-variance fractional error on galaxy counts.

    Combines independent Poisson shot noise and sample (cosmic) variance in
    quadrature (Trenti & Stiavelli 2008; Moster et al. 2011):

    .. math::

        \\frac{\\sigma_{\\mathrm{tot}}}{N} = \\sqrt{\\frac{1}{N} + \\sigma_{\\mathrm{cv}}^2}.

    Parameters
    ----------
    n_counts : float
        Positive expected or observed count :math:`N > 0`.
    cosmic_variance_frac : float
        Non-negative dimensionless fractional cosmic variance
        :math:`\\sigma_{\\mathrm{cv}} \\ge 0`.

    Returns
    -------
    float
        Combined dimensionless fractional uncertainty :math:`\\sigma_{\\mathrm{tot}} / N`.

    Raises
    ------
    ValueError
        If ``n_counts`` is not strictly positive finite or
        ``cosmic_variance_frac`` is not non-negative finite.
    """
    n = _require_positive_float(n_counts, "n_counts")
    sigma_cv = _require_non_negative_float(cosmic_variance_frac, "cosmic_variance_frac")
    return math.hypot(1.0 / math.sqrt(n), sigma_cv)


def v_max_luminosity_function(
    v_max_list_mpc3: Sequence[float],
    *,
    bin_width: float = 1.0,
) -> tuple[float, float]:
    """Estimate number density and Poisson error via Schmidt (1968) :math:`1/V_{\\max}`.

    Computes the non-parametric luminosity or mass function in a bin of width
    :math:`\\Delta M` from individual object maximum accessible volumes
    :math:`\\{V_{\\max,i}\\}_{i=1}^N`:

    .. math::

        \\Phi = \\frac{1}{\\Delta M} \\sum_{i=1}^{N} \\frac{1}{V_{\\max,i}},
        \\qquad
        \\sigma_\\Phi = \\frac{1}{\\Delta M} \\sqrt{\\sum_{i=1}^{N} \\frac{1}{V_{\\max,i}^2}}.

    When all :math:`N` objects share an identical volume :math:`V_{\\max,i} = V`,
    this reduces exactly to :math:`\\Phi = N / (V \\Delta M)` and
    :math:`\\sigma_\\Phi = \\sqrt{N} / (V \\Delta M)`.

    Parameters
    ----------
    v_max_list_mpc3 : Sequence[float]
        Non-empty sequence of strictly positive accessible comoving volumes
        :math:`V_{\\max,i} > 0` [:math:`\\mathrm{Mpc}^3`].
    bin_width : float, optional
        Strictly positive bin width :math:`\\Delta M > 0` (default ``1.0``).

    Returns
    -------
    tuple[float, float]
        ``(phi, sigma_phi)`` in [:math:`\\mathrm{Mpc}^{-3}\\,\\Delta M^{-1}`].

    Raises
    ------
    ValueError
        If ``v_max_list_mpc3`` is empty, not a sequence of strictly positive
        finite real numbers, or ``bin_width`` is not strictly positive finite.
    """
    volumes = _require_positive_float_sequence(v_max_list_mpc3, "v_max_list_mpc3")
    dm = _require_positive_float(bin_width, "bin_width")

    inv_vols = [1.0 / v for v in volumes]
    phi = math.fsum(inv_vols) / dm
    sigma_phi = math.hypot(*inv_vols) / dm
    return (phi, sigma_phi)


def effective_survey_volume_mpc3(
    comoving_volume_mpc3: float,
    completeness: float,
) -> float:
    """Compute completeness-weighted effective survey volume.

    .. math::

        V_{\\mathrm{eff}} = f_{\\mathrm{comp}} \\, V_{\\mathrm{comov}}.

    Parameters
    ----------
    comoving_volume_mpc3 : float
        Strictly positive geometric comoving survey volume :math:`V_{\\mathrm{comov}} > 0`
        [:math:`\\mathrm{Mpc}^3`].
    completeness : float
        Selection completeness fraction :math:`0 \\le f_{\\mathrm{comp}} \\le 1`.

    Returns
    -------
    float
        Effective survey volume :math:`V_{\\mathrm{eff}}` [:math:`\\mathrm{Mpc}^3`].

    Raises
    ------
    ValueError
        If ``comoving_volume_mpc3`` is not strictly positive finite or
        ``completeness`` is outside ``[0.0, 1.0]``.
    """
    vol = _require_positive_float(comoving_volume_mpc3, "comoving_volume_mpc3")
    comp = _require_finite_float(completeness, "completeness")
    if not (0.0 <= comp <= 1.0):
        raise ValueError(f"completeness must be in [0, 1], got {completeness!r}")
    return comp * vol


def evaluate_poisson_limits(
    n_counts: int,
    *,
    sigma_level: float = 1.0,
) -> PoissonCountLimits:
    """Evaluate Gehrels (1986) Poisson limits and return a structured summary.

    Parameters
    ----------
    n_counts : int
        Non-negative integer count :math:`N \\ge 0`.
    sigma_level : float, optional
        Positive Gaussian-equivalent significance :math:`S > 0` (default ``1.0``).

    Returns
    -------
    PoissonCountLimits
        Frozen dataclass containing bounds and asymmetric error bar magnitudes.
    """
    n = _require_int_ge(n_counts, "n_counts", 0)
    s = _require_positive_float(sigma_level, "sigma_level")
    lower, upper = gehrels86_poisson_limits(n, sigma_level=s)
    return PoissonCountLimits(
        n_counts=n,
        sigma_level=s,
        lower=lower,
        upper=upper,
        err_minus=float(n) - lower,
        err_plus=upper - float(n),
    )


def evaluate_survey_variance_budget(
    side_a_mpc: float,
    side_b_mpc: float,
    depth_c_mpc: float,
    n_counts: float,
    *,
    n_fields: int = 1,
) -> SurveyVarianceBudget:
    """Evaluate a complete rectangular-survey Poisson + cosmic-variance budget.

    Parameters
    ----------
    side_a_mpc : float
        First transverse comoving dimension :math:`A > 0` [:math:`h^{-1}\\,\\mathrm{Mpc}`].
    side_b_mpc : float
        Second transverse comoving dimension :math:`B > 0` [:math:`h^{-1}\\,\\mathrm{Mpc}`].
    depth_c_mpc : float
        Radial comoving depth :math:`C > 0` [:math:`h^{-1}\\,\\mathrm{Mpc}`].
    n_counts : float
        Positive expected or observed count :math:`N > 0`.
    n_fields : int, optional
        Number of independent survey sightlines :math:`N_{\\mathrm{fields}} \\ge 1`
        (default ``1``).

    Returns
    -------
    SurveyVarianceBudget
        Frozen dataclass summarizing volume, shot noise, cosmic variance,
        combined fractional error, and whether cosmic variance dominates.
    """
    a = _require_positive_float(side_a_mpc, "side_a_mpc")
    b = _require_positive_float(side_b_mpc, "side_b_mpc")
    c = _require_positive_float(depth_c_mpc, "depth_c_mpc")
    n_obj = _require_positive_float(n_counts, "n_counts")
    nf = _require_int_ge(n_fields, "n_fields", 1)

    sigma_cv = driver_robotham10_cosmic_variance_frac(a, b, c, n_fields=nf)
    sigma_p = 1.0 / math.sqrt(n_obj)
    sigma_tot = total_count_fractional_error(n_obj, sigma_cv)
    return SurveyVarianceBudget(
        side_a_mpc=a,
        side_b_mpc=b,
        depth_c_mpc=c,
        n_fields=nf,
        volume_mpc3=float(nf) * a * b * c,
        n_counts=n_obj,
        poisson_frac_error=sigma_p,
        cosmic_variance_frac=sigma_cv,
        total_frac_error=sigma_tot,
        cv_dominated=sigma_cv > sigma_p,
    )


def evaluate_v_max_bin(
    v_max_list_mpc3: Sequence[float],
    *,
    bin_width: float = 1.0,
) -> VMaxEstimate:
    """Evaluate a Schmidt (1968) :math:`1/V_{\\max}` bin and return a structured summary.

    Parameters
    ----------
    v_max_list_mpc3 : Sequence[float]
        Non-empty sequence of strictly positive accessible comoving volumes
        [:math:`\\mathrm{Mpc}^3`].
    bin_width : float, optional
        Strictly positive bin width :math:`\\Delta M > 0` (default ``1.0``).

    Returns
    -------
    VMaxEstimate
        Frozen dataclass containing :math:`\\Phi`, :math:`\\sigma_\\Phi`, and
        Kish effective sample size :math:`N_{\\mathrm{eff}}`.
    """
    volumes = _require_positive_float_sequence(v_max_list_mpc3, "v_max_list_mpc3")
    dm = _require_positive_float(bin_width, "bin_width")
    phi, sigma_phi = v_max_luminosity_function(volumes, bin_width=dm)
    eff_n = (phi / sigma_phi) ** 2
    return VMaxEstimate(
        n_objects=len(volumes),
        bin_width=dm,
        phi_mpc3_inv=phi,
        sigma_phi_mpc3_inv=sigma_phi,
        effective_n=eff_n,
    )
