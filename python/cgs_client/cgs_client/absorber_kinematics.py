"""Pure-Python QSO absorption-line kinematics and optical-depth diagnostics.

Zero-dependency, offline utilities implementing canonical analytical and
non-parametric diagnostics for circumgalactic and intergalactic absorption-line
systems observed in quasar spectra, without requiring ``numpy``, ``scipy``, or
``astropy``:

* **Apparent Optical Depth (AOD) method** (Savage & Sembach 1991, ApJ, 379,
  245, Eq. 8): converts continuum-normalized flux :math:`F(v)` into apparent
  optical depth :math:`\\tau_a(v) = -\\ln(\\max(F, F_{\\min}))`, velocity-resolved
  apparent column density :math:`N_a(v)`, and integrated total column density
  :math:`N_a = \\int N_a(v)\\,dv`.
* **Velocity width** :math:`\\Delta v_{90} = v_{95} - v_{5}` (Prochaska &
  Wolfe 1997, ApJ, 487, 73; Ledoux et al. 2006, A&A, 457, 71): non-parametric
  kinematic breadth spanning the central 90% of the cumulative integrated
  optical depth.
* **Optical-depth-weighted kinematic moments**: centroid velocity
  :math:`\\bar{v}`, velocity dispersion :math:`\\sigma_v`, and dimensionless
  skewness/asymmetry :math:`\\gamma_1` of :math:`\\tau(v)`.
* **Doublet ratio saturation diagnostic** (Charlton & Churchill 2000, ApJ, 534,
  594; Savage & Sembach 1991): classifies resonant doublets (e.g.,
  Mg II :math:`\\lambda\\lambda 2796, 2803`, C IV :math:`\\lambda\\lambda 1548, 1550`,
  O VI :math:`\\lambda\\lambda 1031, 1037`) into optically thin, intermediate,
  saturated, or unphysical/blended regimes from :math:`DR = W_{\\rm strong} / W_{\\rm weak}`.

All physical constants follow CODATA 2018 / SI 2019 exact CGS Gaussian values.
"""

from __future__ import annotations

from dataclasses import dataclass
import math
from typing import Any, Final, Literal, Sequence

__all__ = [
    "ANGSTROM_CM",
    "AOD_PREFACTOR_CM2_PER_KMS_ANGSTROM",
    "ELECTRON_MASS_G",
    "ELEMENTARY_CHARGE_ESU",
    "KM_CM",
    "MEC_OVER_PI_E2_CGS",
    "SPEED_OF_LIGHT_CMS",
    "DoubletRatioResult",
    "DoubletRegime",
    "KinematicsSummary",
    "aod_column_density_per_kms",
    "apparent_optical_depth",
    "delta_v90_kms",
    "doublet_ratio_diagnostic",
    "doublet_ratio_result",
    "integrate_aod_column_density",
    "summarize_absorber_kinematics",
    "tau_weighted_kinematics",
]

#: Electron rest mass :math:`m_e` [g] (CODATA 2018).
ELECTRON_MASS_G: Final[float] = 9.109_383_7015e-28

#: Exact speed of light in vacuum :math:`c` [cm s^-1] (SI 2019).
SPEED_OF_LIGHT_CMS: Final[float] = 2.997_924_58e10

#: Elementary charge :math:`e` in CGS electrostatic units [statC] (SI 2019 exact
#: :math:`e_{\\rm SI} \\cdot c_{\\rm SI} \\cdot 10`).
ELEMENTARY_CHARGE_ESU: Final[float] = 4.803_204_712_570_263e-10

#: Exact Angstrom in centimeters [cm].
ANGSTROM_CM: Final[float] = 1.0e-8

#: Exact kilometer in centimeters [cm].
KM_CM: Final[float] = 1.0e5

#: Fundamental CGS absorption constant :math:`m_e c / (\\pi e^2)` [cm^-2 s].
MEC_OVER_PI_E2_CGS: Final[float] = (ELECTRON_MASS_G * SPEED_OF_LIGHT_CMS) / (
    math.pi * ELEMENTARY_CHARGE_ESU * ELEMENTARY_CHARGE_ESU
)

#: Savage & Sembach (1991, ApJ, 379, 245, Eq. 8) AOD prefactor
#: :math:`(m_e c / (\\pi e^2)) \\times 10^{13} \\approx 3.768 \\times 10^{14}`
#: [cm^-2 (km s^-1)^-1 Angstrom].
AOD_PREFACTOR_CM2_PER_KMS_ANGSTROM: Final[float] = MEC_OVER_PI_E2_CGS * (KM_CM / ANGSTROM_CM)

#: Saturation classification returned by :func:`doublet_ratio_diagnostic`.
DoubletRegime = Literal["optically_thin", "intermediate", "saturated", "unphysical_blend"]


@dataclass(frozen=True)
class KinematicsSummary:
    """Frozen summary of AOD column density and velocity-profile kinematics.

    Attributes:
        column_density_cm2: Integrated apparent column density :math:`N_a` [cm^-2].
        log10_column_density: Base-10 logarithm :math:`\\log_{10}(N_a / \\mathrm{cm}^{-2})`.
        total_tau_kms: Velocity-integrated optical depth :math:`\\int \\tau_a(v)\\,dv` [km s^-1].
        delta_v90_kms: Prochaska & Wolfe (1997) 90% velocity width :math:`v_{95} - v_5` [km s^-1].
        v05_kms: 5th-percentile velocity of cumulative optical depth [km s^-1].
        v95_kms: 95th-percentile velocity of cumulative optical depth [km s^-1].
        v_centroid_kms: Optical-depth-weighted velocity centroid :math:`\\bar{v}` [km s^-1].
        v_sigma_kms: Optical-depth-weighted velocity dispersion :math:`\\sigma_v` [km s^-1].
        asymmetry: Dimensionless skewness :math:`\\gamma_1` of the optical-depth profile.
    """

    column_density_cm2: float
    log10_column_density: float
    total_tau_kms: float
    delta_v90_kms: float
    v05_kms: float
    v95_kms: float
    v_centroid_kms: float
    v_sigma_kms: float
    asymmetry: float


@dataclass(frozen=True)
class DoubletRatioResult:
    """Frozen result of a resonant-doublet saturation diagnostic.

    Attributes:
        ratio: Measured equivalent-width ratio :math:`DR = W_{\\rm strong} / W_{\\rm weak}`.
        regime: Saturation classification string.
        f_ratio: Theoretical optically-thin oscillator-strength ratio
            :math:`f_{\\rm strong} / f_{\\rm weak}`.
        ew_strong_angstrom: Equivalent width of the stronger doublet member [Angstrom].
        ew_weak_angstrom: Equivalent width of the weaker doublet member [Angstrom].
    """

    ratio: float
    regime: DoubletRegime
    f_ratio: float
    ew_strong_angstrom: float
    ew_weak_angstrom: float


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


def _validate_min_flux(min_flux: float) -> float:
    out = _require_finite_float(min_flux, "min_flux")
    if out <= 0.0 or out > 1.0:
        raise ValueError(f"min_flux must be in (0, 1], got {min_flux!r}")
    return out


def _validate_velocity_grid(vel_kms: Sequence[float]) -> list[float]:
    if isinstance(vel_kms, (str, bytes, bytearray)):
        raise ValueError("vel_kms must be a sequence of finite real numbers")
    if len(vel_kms) < 2:
        raise ValueError(f"vel_kms must contain at least 2 points, got {len(vel_kms)}")
    grid: list[float] = []
    prev: float | None = None
    for idx, val in enumerate(vel_kms):
        v = _require_finite_float(val, f"vel_kms[{idx}]")
        if prev is not None and v <= prev:
            raise ValueError(
                f"vel_kms must be strictly increasing, got vel_kms[{idx - 1}]={prev!r} >= vel_kms[{idx}]={v!r}"
            )
        grid.append(v)
        prev = v
    return grid


def _validate_profile(
    profile: Sequence[float],
    expected_len: int,
    name: str,
    *,
    non_negative: bool = False,
) -> list[float]:
    if isinstance(profile, (str, bytes, bytearray)):
        raise ValueError(f"{name} must be a sequence of finite real numbers")
    if len(profile) != expected_len:
        raise ValueError(f"{name} must have the same length as vel_kms ({expected_len}), got {len(profile)}")
    values: list[float] = []
    for idx, val in enumerate(profile):
        item = (
            _validate_non_negative(val, f"{name}[{idx}]")
            if non_negative
            else _require_finite_float(val, f"{name}[{idx}]")
        )
        values.append(item)
    return values


def _trapz(xs: Sequence[float], ys: Sequence[float]) -> float:
    total = 0.0
    for i in range(1, len(xs)):
        total += 0.5 * (ys[i - 1] + ys[i]) * (xs[i] - xs[i - 1])
    return total


def _cumulative_trapz(xs: Sequence[float], ys: Sequence[float]) -> list[float]:
    cum = [0.0] * len(xs)
    running = 0.0
    for i in range(1, len(xs)):
        running += 0.5 * (ys[i - 1] + ys[i]) * (xs[i] - xs[i - 1])
        cum[i] = running
    return cum


def _interp_cumulative_quantile(
    vel: Sequence[float],
    cum: Sequence[float],
    target: float,
) -> float:
    for i in range(1, len(cum)):
        c_lo = cum[i - 1]
        c_hi = cum[i]
        if c_hi >= target and c_hi > c_lo:
            frac = (target - c_lo) / (c_hi - c_lo)
            return vel[i - 1] + frac * (vel[i] - vel[i - 1])
    return vel[-1]


def apparent_optical_depth(norm_flux: float, *, min_flux: float = 1e-4) -> float:
    """Compute apparent optical depth :math:`\\tau_a` from continuum-normalized flux.

    Implements the Savage & Sembach (1991, ApJ, 379, 245) apparent optical depth
    definition:

    .. math::
        \\tau_a = \\max\\bigl(0,\\; -\\ln(\\max(F, F_{\\min}))\\bigr)

    where :math:`F` is the continuum-normalized flux and :math:`F_{\\min}` is a
    strictly positive flux floor that prevents singularities in noisy saturated
    line cores. Flux values at or above the continuum (:math:`F \\ge 1`) are
    clamped to :math:`\\tau_a = 0`.

    Args:
        norm_flux: Continuum-normalized flux :math:`F(v)`. May be :math:`\\le 0`
            in noisy saturated pixels, in which case it is floored at ``min_flux``.
        min_flux: Strictly positive flux floor in ``(0, 1]`` (default ``1e-4``).

    Returns:
        Non-negative apparent optical depth :math:`\\tau_a` (dimensionless).

    Raises:
        ValueError: If ``norm_flux`` is not a finite real number or ``min_flux``
            is outside ``(0, 1]``.
    """
    flux = _require_finite_float(norm_flux, "norm_flux")
    floor = _validate_min_flux(min_flux)
    if flux >= 1.0:
        return 0.0
    clamped = flux if flux > floor else floor
    tau_a = -math.log(clamped)
    return 0.0 if tau_a <= 0.0 else tau_a


def aod_column_density_per_kms(
    tau_a: float,
    lambda_rest_angstrom: float,
    f_osc: float,
) -> float:
    """Convert apparent optical depth to apparent column density per km s^-1.

    Implements Savage & Sembach (1991, ApJ, 379, 245, Eq. 8):

    .. math::
        N_a(v) = \\frac{m_e c}{\\pi e^2} \\frac{\\tau_a(v)}{f \\lambda_0}
               \\approx \\frac{3.768 \\times 10^{14}}{f \\, (\\lambda_0 / \\text{\\AA})}
               \\tau_a(v) \\quad [\\mathrm{cm}^{-2}\\,(\\mathrm{km}\\,\\mathrm{s}^{-1})^{-1}]

    Args:
        tau_a: Non-negative apparent optical depth :math:`\\tau_a(v)`.
        lambda_rest_angstrom: Rest-frame transition wavelength :math:`\\lambda_0` [Angstrom].
        f_osc: Absorption oscillator strength :math:`f` (dimensionless, strictly positive).

    Returns:
        Apparent column density per unit velocity :math:`N_a(v)`
        [:math:`\\mathrm{cm}^{-2}\\,(\\mathrm{km}\\,\\mathrm{s}^{-1})^{-1}`].

    Raises:
        ValueError: If ``tau_a < 0``, ``lambda_rest_angstrom <= 0``, ``f_osc <= 0``,
            or any input is non-finite or boolean.
    """
    tau = _validate_non_negative(tau_a, "tau_a")
    lam = _validate_positive(lambda_rest_angstrom, "lambda_rest_angstrom")
    osc = _validate_positive(f_osc, "f_osc")
    result = (AOD_PREFACTOR_CM2_PER_KMS_ANGSTROM / (osc * lam)) * tau
    if not math.isfinite(result):
        raise ValueError("aod_column_density_per_kms overflowed to non-finite value")
    return result


def integrate_aod_column_density(
    vel_kms: Sequence[float],
    norm_flux: Sequence[float],
    lambda_rest_angstrom: float,
    f_osc: float,
    *,
    min_flux: float = 1e-4,
) -> float:
    """Integrate the apparent column density :math:`N_a = \\int N_a(v)\\,dv`.

    Computes the apparent optical depth at each pixel via
    :func:`apparent_optical_depth` and integrates :math:`N_a(v)` over the
    strictly increasing velocity grid using the composite trapezoidal rule
    (Savage & Sembach 1991, ApJ, 379, 245).

    Args:
        vel_kms: Strictly increasing velocity grid [km s^-1] (length ``>= 2``).
        norm_flux: Continuum-normalized flux samples matching ``vel_kms``.
        lambda_rest_angstrom: Rest-frame transition wavelength :math:`\\lambda_0` [Angstrom].
        f_osc: Absorption oscillator strength :math:`f` (strictly positive).
        min_flux: Positive flux floor in ``(0, 1]`` passed to
            :func:`apparent_optical_depth` (default ``1e-4``).

    Returns:
        Total integrated apparent column density :math:`N_a` [cm^-2].

    Raises:
        ValueError: If inputs fail validation or the result overflows.
    """
    vel = _validate_velocity_grid(vel_kms)
    flux = _validate_profile(norm_flux, len(vel), "norm_flux", non_negative=False)
    lam = _validate_positive(lambda_rest_angstrom, "lambda_rest_angstrom")
    osc = _validate_positive(f_osc, "f_osc")
    floor = _validate_min_flux(min_flux)

    tau_profile = [apparent_optical_depth(f, min_flux=floor) for f in flux]
    total_tau_kms = _trapz(vel, tau_profile)
    result = (AOD_PREFACTOR_CM2_PER_KMS_ANGSTROM / (osc * lam)) * total_tau_kms
    if not math.isfinite(result):
        raise ValueError("integrate_aod_column_density overflowed to non-finite value")
    return result


def delta_v90_kms(
    vel_kms: Sequence[float],
    tau_profile: Sequence[float],
) -> tuple[float, float, float]:
    """Compute the Prochaska & Wolfe (1997) :math:`\\Delta v_{90}` velocity width.

    Evaluates the cumulative trapezoidal integral
    :math:`C(v) = \\int_{v_{\\min}}^{v} \\tau(v')\\,dv'` and finds the exact
    linearly interpolated velocities :math:`v_5` and :math:`v_{95}` where
    :math:`C(v)` reaches 5% and 95% of the total integrated optical depth
    (Prochaska & Wolfe 1997, ApJ, 487, 73; Ledoux et al. 2006, A&A, 457, 71).

    Args:
        vel_kms: Strictly increasing velocity grid [km s^-1] (length ``>= 2``).
        tau_profile: Non-negative optical-depth profile :math:`\\tau(v)` matching
            ``vel_kms``, with strictly positive integrated optical depth.

    Returns:
        Tuple ``(dv90, v05, v95)`` in km s^-1, where ``dv90 = v95 - v05``.

    Raises:
        ValueError: If ``vel_kms`` is not strictly increasing, lengths differ or
            are ``< 2``, any ``tau_profile`` entry is negative/non-finite, or the
            total optical-depth integral is not strictly positive.
    """
    vel = _validate_velocity_grid(vel_kms)
    tau = _validate_profile(tau_profile, len(vel), "tau_profile", non_negative=True)
    cum = _cumulative_trapz(vel, tau)
    total = cum[-1]
    if not math.isfinite(total) or total <= 0.0:
        raise ValueError("tau_profile must have a strictly positive velocity integral")

    v05 = _interp_cumulative_quantile(vel, cum, 0.05 * total)
    v95 = _interp_cumulative_quantile(vel, cum, 0.95 * total)
    return (v95 - v05, v05, v95)


def tau_weighted_kinematics(
    vel_kms: Sequence[float],
    tau_profile: Sequence[float],
) -> tuple[float, float, float]:
    """Compute optical-depth-weighted velocity centroid, dispersion, and skewness.

    Using composite trapezoidal integration over ``vel_kms``:

    .. math::
        \\bar{v} = \\frac{\\int v\\,\\tau(v)\\,dv}{\\int \\tau(v)\\,dv}, \\qquad
        \\sigma_v = \\sqrt{\\frac{\\int (v - \\bar{v})^2\\,\\tau(v)\\,dv}{\\int \\tau(v)\\,dv}}, \\qquad
        \\gamma_1 = \\frac{\\int (v - \\bar{v})^3\\,\\tau(v)\\,dv}{\\sigma_v^3 \\int \\tau(v)\\,dv}

    Args:
        vel_kms: Strictly increasing velocity grid [km s^-1] (length ``>= 2``).
        tau_profile: Non-negative optical-depth profile :math:`\\tau(v)` matching
            ``vel_kms``, with strictly positive integrated optical depth.

    Returns:
        Tuple ``(v_centroid, v_sigma, asymmetry)`` where ``v_centroid`` and
        ``v_sigma`` are in km s^-1 and ``asymmetry`` is dimensionless skewness
        (``0.0`` for symmetric profiles or degenerate zero-width profiles).

    Raises:
        ValueError: If inputs fail validation or total optical depth is not
            strictly positive.
    """
    vel = _validate_velocity_grid(vel_kms)
    tau = _validate_profile(tau_profile, len(vel), "tau_profile", non_negative=True)
    total_tau = _trapz(vel, tau)
    if not math.isfinite(total_tau) or total_tau <= 0.0:
        raise ValueError("tau_profile must have a strictly positive velocity integral")

    v_centroid = _trapz(vel, [v * t for v, t in zip(vel, tau)]) / total_tau
    variance = _trapz(vel, [((v - v_centroid) ** 2) * t for v, t in zip(vel, tau)]) / total_tau
    v_sigma = math.sqrt(variance) if variance > 0.0 else 0.0
    if v_sigma == 0.0:
        asymmetry = 0.0
    else:
        third_moment = _trapz(vel, [((v - v_centroid) ** 3) * t for v, t in zip(vel, tau)]) / total_tau
        asymmetry = third_moment / (v_sigma**3)
    return (v_centroid, v_sigma, asymmetry)


def doublet_ratio_diagnostic(
    ew_strong_angstrom: float,
    ew_weak_angstrom: float,
    *,
    f_ratio: float = 2.0,
    tol: float = 0.01,
) -> tuple[float, DoubletRegime]:
    """Compute the resonant doublet ratio :math:`DR` and saturation regime.

    Evaluates :math:`DR = W_{\\rm strong} / W_{\\rm weak}` for a resonant doublet
    (e.g., Mg II :math:`\\lambda\\lambda 2796, 2803`, C IV
    :math:`\\lambda\\lambda 1548, 1550`, O VI :math:`\\lambda\\lambda 1031, 1037`;
    Charlton & Churchill 2000, ApJ, 534, 594):

    * ``"unphysical_blend"`` if :math:`DR < 1 - \\mathrm{tol}` or
      :math:`DR > f_{\\rm ratio}(1 + \\mathrm{tol})` (indicates line blending,
      continuum placement error, or noise beyond ``tol``).
    * ``"optically_thin"`` if :math:`DR \\ge 0.9 \\, f_{\\rm ratio}` (linear
      curve-of-growth regime).
    * ``"saturated"`` if :math:`DR \\le 1.15` (flat/saturated curve-of-growth
      regime where hidden saturation makes AOD column densities lower limits).
    * ``"intermediate"`` otherwise.

    The default relative tolerance ``tol=0.01`` (1%) accommodates small
    real-world departures of resonance doublets from the nominal rounded
    ``f_ratio=2.0`` (for example, optically thin Mg II
    :math:`\\lambda\\lambda 2796, 2803` has :math:`W_{2796}/W_{2803} \\approx 2.002`).
    Pass ``tol=0.0`` for strict ``[1.0, f_ratio]`` bounds.

    Args:
        ew_strong_angstrom: Equivalent width of the stronger transition [Angstrom]
            (strictly positive).
        ew_weak_angstrom: Equivalent width of the weaker transition [Angstrom]
            (strictly positive).
        f_ratio: Theoretical optically-thin oscillator-strength ratio
            :math:`f_{\\rm strong} / f_{\\rm weak}` (strictly ``> 1.0``, default ``2.0``).
        tol: Non-negative fractional tolerance in ``[0, 1)`` applied to the
            ``[1.0, f_ratio]`` physical bounds (default ``0.01``).

    Returns:
        Tuple ``(doublet_ratio, regime)``.

    Raises:
        ValueError: If equivalent widths are not strictly positive, ``f_ratio <= 1.0``,
            ``tol`` is outside ``[0, 1)``, or any input is non-finite or boolean.
    """
    ew_s = _validate_positive(ew_strong_angstrom, "ew_strong_angstrom")
    ew_w = _validate_positive(ew_weak_angstrom, "ew_weak_angstrom")
    fr = _require_finite_float(f_ratio, "f_ratio")
    if fr <= 1.0:
        raise ValueError(f"f_ratio must be strictly greater than 1.0, got {f_ratio!r}")
    rel_tol = _validate_non_negative(tol, "tol")
    if rel_tol >= 1.0:
        raise ValueError(f"tol must be in [0, 1), got {tol!r}")

    dr = ew_s / ew_w
    if not math.isfinite(dr):
        raise ValueError("doublet ratio overflowed to non-finite value")

    lower_bound = 1.0 - rel_tol
    upper_bound = fr * (1.0 + rel_tol)

    regime: DoubletRegime
    if dr < lower_bound or dr > upper_bound:
        regime = "unphysical_blend"
    elif dr >= 0.9 * fr:
        regime = "optically_thin"
    elif dr <= 1.15:
        regime = "saturated"
    else:
        regime = "intermediate"
    return (dr, regime)


def doublet_ratio_result(
    ew_strong_angstrom: float,
    ew_weak_angstrom: float,
    *,
    f_ratio: float = 2.0,
    tol: float = 0.01,
) -> DoubletRatioResult:
    """Return a frozen :class:`DoubletRatioResult` for a resonant doublet.

    Args:
        ew_strong_angstrom: Equivalent width of the stronger transition [Angstrom].
        ew_weak_angstrom: Equivalent width of the weaker transition [Angstrom].
        f_ratio: Theoretical oscillator-strength ratio (default ``2.0``).
        tol: Non-negative fractional tolerance in ``[0, 1)`` (default ``0.01``).

    Returns:
        Frozen :class:`DoubletRatioResult` instance.
    """
    dr, regime = doublet_ratio_diagnostic(
        ew_strong_angstrom,
        ew_weak_angstrom,
        f_ratio=f_ratio,
        tol=tol,
    )
    return DoubletRatioResult(
        ratio=dr,
        regime=regime,
        f_ratio=float(f_ratio),
        ew_strong_angstrom=float(ew_strong_angstrom),
        ew_weak_angstrom=float(ew_weak_angstrom),
    )


def summarize_absorber_kinematics(
    vel_kms: Sequence[float],
    norm_flux: Sequence[float],
    lambda_rest_angstrom: float,
    f_osc: float,
    *,
    min_flux: float = 1e-4,
) -> KinematicsSummary:
    """Compute a complete frozen :class:`KinematicsSummary` from a flux profile.

    Combines Savage & Sembach (1991) AOD column-density integration,
    Prochaska & Wolfe (1997) :math:`\\Delta v_{90}`, and optical-depth-weighted
    kinematic moments in a single validated call.

    Args:
        vel_kms: Strictly increasing velocity grid [km s^-1] (length ``>= 2``).
        norm_flux: Continuum-normalized flux samples matching ``vel_kms``.
        lambda_rest_angstrom: Rest-frame transition wavelength :math:`\\lambda_0` [Angstrom].
        f_osc: Absorption oscillator strength :math:`f` (strictly positive).
        min_flux: Positive flux floor in ``(0, 1]`` (default ``1e-4``).

    Returns:
        Frozen :class:`KinematicsSummary` instance.

    Raises:
        ValueError: If inputs fail validation or the resulting optical-depth
            profile has zero integrated absorption.
    """
    vel = _validate_velocity_grid(vel_kms)
    flux = _validate_profile(norm_flux, len(vel), "norm_flux", non_negative=False)
    lam = _validate_positive(lambda_rest_angstrom, "lambda_rest_angstrom")
    osc = _validate_positive(f_osc, "f_osc")
    floor = _validate_min_flux(min_flux)

    tau_profile = [apparent_optical_depth(f, min_flux=floor) for f in flux]
    total_tau_kms = _trapz(vel, tau_profile)
    if not math.isfinite(total_tau_kms) or total_tau_kms <= 0.0:
        raise ValueError("norm_flux produces zero integrated apparent optical depth")

    col_density = (AOD_PREFACTOR_CM2_PER_KMS_ANGSTROM / (osc * lam)) * total_tau_kms
    if not math.isfinite(col_density) or col_density <= 0.0:
        raise ValueError("column density overflowed to non-finite value")

    dv90, v05, v95 = delta_v90_kms(vel, tau_profile)
    v_centroid, v_sigma, asymmetry = tau_weighted_kinematics(vel, tau_profile)
    return KinematicsSummary(
        column_density_cm2=col_density,
        log10_column_density=math.log10(col_density),
        total_tau_kms=total_tau_kms,
        delta_v90_kms=dv90,
        v05_kms=v05,
        v95_kms=v95,
        v_centroid_kms=v_centroid,
        v_sigma_kms=v_sigma,
        asymmetry=asymmetry,
    )
