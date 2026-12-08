"""Pure-Python spectroscopic analysis utilities for HaloSight spectra.

Provides zero-dependency (Python 3.9+ stdlib-only) numerical routines for
analyzing continuum-normalized synthetic absorption spectra returned by
``CgsClient.hosted_raycast(...)`` and ``CgsClient.cast_ray(...)``:

* Relativistic and non-relativistic wavelength <-> velocity conversions.
* Apparent Optical Depth (AOD) column density integration following
  Savage & Sembach (1991, ApJ, 379, 245).
* Trapezoidal rest-frame equivalent width (:math:`W_r` in mA) with 1-sigma
  uncertainty propagation and detection significance.
"""

from __future__ import annotations

import math
import numbers
from dataclasses import dataclass
from typing import Any, Dict, List, Optional, Sequence, Tuple, Union, overload

# Physical constants (CODATA 2018, Gaussian CGS / km s^-1)
SPEED_OF_LIGHT_KMS: float = 299_792.458  # km s^-1 (exact)
SPEED_OF_LIGHT_CMS: float = 2.99792458e10  # cm s^-1 (exact)
ELECTRON_MASS_G: float = 9.1093837015e-28  # g
ELECTRON_CHARGE_ESU: float = 4.803204712570263e-10  # statC (esu)

# Savage & Sembach (1991, ApJ, 379, 245, Eq. 8) AOD prefactor:
#   (m_e * c) / (pi * e^2) * 1e13  [cm^-2 (km s^-1)^-1 Angstrom]
# such that N_a(v) [cm^-2 (km s^-1)^-1] = AOD_PREFACTOR_CM2_KMS_A / (f * lambda_A) * tau_a(v).
# Numerically ~ 3.767885e14 cm^-2 (km s^-1)^-1 Angstrom.
AOD_PREFACTOR_CM2_KMS_A: float = (
    (ELECTRON_MASS_G * SPEED_OF_LIGHT_CMS)
    / (math.pi * ELECTRON_CHARGE_ESU * ELECTRON_CHARGE_ESU)
    * 1.0e13
)

__all__ = [
    "AOD_PREFACTOR_CM2_KMS_A",
    "ELECTRON_CHARGE_ESU",
    "ELECTRON_MASS_G",
    "SPEED_OF_LIGHT_CMS",
    "SPEED_OF_LIGHT_KMS",
    "AodColumnResult",
    "EquivalentWidthResult",
    "apparent_optical_depth_column",
    "rest_equivalent_width_ma",
    "velocity_to_wavelength_a",
    "wavelength_to_velocity_kms",
]


@dataclass(frozen=True)
class AodColumnResult:
    """Result of a Savage & Sembach (1991) Apparent Optical Depth integration.

    Attributes:
        velocity_kms: Sorted velocity grid within the integration window (km s^-1).
        tau_a: Apparent optical depth per pixel, ``tau_a(v) = -ln(max(F(v), flux_floor))``.
        n_a_profile: Apparent column density per unit velocity, ``N_a(v)`` in
            ``cm^-2 (km s^-1)^-1``.
        n_a_profile_err: 1-sigma uncertainty on ``N_a(v)`` per pixel, or ``None``
            when ``flux_err`` was not supplied.
        column_density_cm2: Trapezoidally integrated apparent column density ``N_a``
            in ``cm^-2``.
        column_density_err_cm2: Propagated 1-sigma uncertainty ``sigma_{N_a}`` in
            ``cm^-2``, or ``None`` when ``flux_err`` was not supplied.
        log10_column_density: ``log10(N_a)``, or ``None`` when ``N_a <= 0``.
        log10_column_density_err: Propagated 1-sigma uncertainty
            ``sigma_{N_a} / (N_a * ln 10)``, or ``None`` when unavailable or
            ``N_a <= 0``.
        saturated: ``True`` if any pixel in the integration window had
            ``flux <= flux_floor`` (indicating ``N_a`` is a lower limit).
        saturated_pixel_count: Number of pixels in the window with
            ``flux <= flux_floor``.
        v_min_kms: Minimum velocity included in the integration window (km s^-1).
        v_max_kms: Maximum velocity included in the integration window (km s^-1).
        pixel_count: Number of pixels included in the integration window.
        rest_wavelength_a: Rest-frame transition wavelength (Angstrom).
        f_osc: Transition oscillator strength (dimensionless).
        flux_floor: Positive flux floor applied before taking ``-ln(F)``.
    """

    velocity_kms: Tuple[float, ...]
    tau_a: Tuple[float, ...]
    n_a_profile: Tuple[float, ...]
    n_a_profile_err: Optional[Tuple[float, ...]]
    column_density_cm2: float
    column_density_err_cm2: Optional[float]
    log10_column_density: Optional[float]
    log10_column_density_err: Optional[float]
    saturated: bool
    saturated_pixel_count: int
    v_min_kms: float
    v_max_kms: float
    pixel_count: int
    rest_wavelength_a: float
    f_osc: float
    flux_floor: float

    def to_dict(self) -> Dict[str, Any]:
        """Serialize the result into a JSON-compatible dictionary."""
        return {
            "velocity_kms": list(self.velocity_kms),
            "tau_a": list(self.tau_a),
            "n_a_profile": list(self.n_a_profile),
            "n_a_profile_err": (
                list(self.n_a_profile_err)
                if self.n_a_profile_err is not None
                else None
            ),
            "column_density_cm2": self.column_density_cm2,
            "column_density_err_cm2": self.column_density_err_cm2,
            "log10_column_density": self.log10_column_density,
            "log10_column_density_err": self.log10_column_density_err,
            "saturated": self.saturated,
            "saturated_pixel_count": self.saturated_pixel_count,
            "v_min_kms": self.v_min_kms,
            "v_max_kms": self.v_max_kms,
            "pixel_count": self.pixel_count,
            "rest_wavelength_a": self.rest_wavelength_a,
            "f_osc": self.f_osc,
            "flux_floor": self.flux_floor,
        }


@dataclass(frozen=True)
class EquivalentWidthResult:
    """Result of a trapezoidal rest-frame equivalent width measurement.

    Attributes:
        ew_rest_ma: Rest-frame equivalent width ``W_r`` in milli-Angstroms (mA).
        ew_rest_err_ma: Propagated 1-sigma uncertainty ``sigma_{W_r}`` in mA,
            or ``None`` when ``flux_err`` was not supplied.
        ew_obs_ma: Observed-frame equivalent width ``W_obs = (1 + z) * W_r`` in mA.
        ew_obs_err_ma: Propagated 1-sigma uncertainty ``sigma_{W_obs}`` in mA,
            or ``None`` when ``flux_err`` was not supplied.
        significance: Detection significance ``W_r / sigma_{W_r}``, or ``None``
            when ``flux_err`` was not supplied or ``sigma_{W_r} == 0``.
        redshift: Absorber redshift ``z`` used for rest-frame scaling.
        lam_min_a: Minimum observed-frame wavelength in the integration window (A).
        lam_max_a: Maximum observed-frame wavelength in the integration window (A).
        pixel_count: Number of pixels included in the integration window.
    """

    ew_rest_ma: float
    ew_rest_err_ma: Optional[float]
    ew_obs_ma: float
    ew_obs_err_ma: Optional[float]
    significance: Optional[float]
    redshift: float
    lam_min_a: float
    lam_max_a: float
    pixel_count: int

    def to_dict(self) -> Dict[str, Any]:
        """Serialize the result into a JSON-compatible dictionary."""
        return {
            "ew_rest_ma": self.ew_rest_ma,
            "ew_rest_err_ma": self.ew_rest_err_ma,
            "ew_obs_ma": self.ew_obs_ma,
            "ew_obs_err_ma": self.ew_obs_err_ma,
            "significance": self.significance,
            "redshift": self.redshift,
            "lam_min_a": self.lam_min_a,
            "lam_max_a": self.lam_max_a,
            "pixel_count": self.pixel_count,
        }


def _is_real_scalar(value: Any) -> bool:
    return isinstance(value, numbers.Real) and not isinstance(value, bool)


def _as_finite_float(value: Any, name: str) -> float:
    if not _is_real_scalar(value):
        raise ValueError(f"{name} must be a finite real number, got {value!r}.")
    result = float(value)
    if not math.isfinite(result):
        raise ValueError(f"{name} must be finite, got {value!r}.")
    return result


def _as_finite_float_list(values: Sequence[float], name: str) -> List[float]:
    if isinstance(values, (str, bytes, bytearray)):
        raise ValueError(f"{name} must be a numeric sequence, not {type(values).__name__}.")
    try:
        iterator = iter(values)
    except TypeError as exc:
        raise ValueError(f"{name} must be a sequence of finite real numbers.") from exc
    result: List[float] = []
    for idx, item in enumerate(iterator):
        result.append(_as_finite_float(item, f"{name}[{idx}]"))
    return result


def _validate_rest_wavelength_and_redshift(
    rest_wavelength_a: float, redshift: float
) -> Tuple[float, float]:
    lam0 = _as_finite_float(rest_wavelength_a, "rest_wavelength_a")
    if lam0 <= 0.0:
        raise ValueError(f"rest_wavelength_a must be positive, got {lam0!r}.")
    z = _as_finite_float(redshift, "redshift")
    if z <= -1.0:
        raise ValueError(f"redshift must be greater than -1.0, got {z!r}.")
    return lam0, z


def _trapezoid_weights(x: Sequence[float]) -> List[float]:
    """Compute exact trapezoidal quadrature weights for a sorted 1D grid ``x``.

    For ``n >= 2`` points ``x_0 <= x_1 <= ... <= x_{n-1}``, the trapezoidal
    integral ``sum_{i=0}^{n-2} 0.5 * (y_i + y_{i+1}) * (x_{i+1} - x_i)`` equals
    ``sum_{i=0}^{n-1} w_i * y_i`` with::

        w_0     = 0.5 * (x_1 - x_0)
        w_i     = 0.5 * (x_{i+1} - x_{i-1})   for 1 <= i <= n - 2
        w_{n-1} = 0.5 * (x_{n-1} - x_{n-2})
    """
    n = len(x)
    if n < 2:
        raise ValueError(f"At least 2 grid points are required for integration, got {n}.")
    weights = [0.0] * n
    weights[0] = 0.5 * (x[1] - x[0])
    for i in range(1, n - 1):
        weights[i] = 0.5 * (x[i + 1] - x[i - 1])
    weights[n - 1] = 0.5 * (x[n - 1] - x[n - 2])
    return weights


def _wavelength_scalar_to_velocity_kms(
    wavelength_a: float,
    lam_ref_a: float,
    *,
    relativistic: bool,
) -> float:
    lam = _as_finite_float(wavelength_a, "wavelength_a")
    if lam <= 0.0:
        raise ValueError(f"wavelength_a must be positive, got {lam!r}.")
    ratio = lam / lam_ref_a
    if relativistic:
        ratio_sq = ratio * ratio
        return SPEED_OF_LIGHT_KMS * (ratio_sq - 1.0) / (ratio_sq + 1.0)
    return SPEED_OF_LIGHT_KMS * (ratio - 1.0)


def _velocity_scalar_to_wavelength_a(
    velocity_kms: float,
    lam_ref_a: float,
    *,
    relativistic: bool,
) -> float:
    vel = _as_finite_float(velocity_kms, "velocity_kms")
    beta = vel / SPEED_OF_LIGHT_KMS
    if relativistic:
        if abs(beta) >= 1.0:
            raise ValueError(
                f"Relativistic velocity_kms must satisfy |v| < c ({SPEED_OF_LIGHT_KMS} km/s), "
                f"got {vel!r}."
            )
        return lam_ref_a * math.sqrt((1.0 + beta) / (1.0 - beta))
    if beta <= -1.0:
        raise ValueError(
            f"Non-relativistic velocity_kms must satisfy v > -c ({-SPEED_OF_LIGHT_KMS} km/s), "
            f"got {vel!r}."
        )
    return lam_ref_a * (1.0 + beta)


@overload
def wavelength_to_velocity_kms(
    wavelength_a: float,
    rest_wavelength_a: float,
    redshift: float = 0.0,
    *,
    relativistic: bool = True,
) -> float: ...


@overload
def wavelength_to_velocity_kms(
    wavelength_a: Sequence[float],
    rest_wavelength_a: float,
    redshift: float = 0.0,
    *,
    relativistic: bool = True,
) -> List[float]: ...


def wavelength_to_velocity_kms(
    wavelength_a: Union[float, Sequence[float]],
    rest_wavelength_a: float,
    redshift: float = 0.0,
    *,
    relativistic: bool = True,
) -> Union[float, List[float]]:
    """Convert observed-frame wavelength(s) in Angstroms to velocity in km s^-1.

    Relative to a transition with rest wavelength :math:`\\lambda_0` at absorber
    redshift :math:`z`, let :math:`r = \\lambda / [\\lambda_0 (1 + z)]`.

    * **Relativistic (default, ``relativistic=True``)**:
      Exact special-relativistic longitudinal Doppler relation:

      .. math::

          v = c \\frac{r^2 - 1}{r^2 + 1}

    * **Non-relativistic optical convention (``relativistic=False``)**:
      First-order optical Doppler approximation (accurate to ``O((v/c)^2)``):

      .. math::

          v = c (r - 1)

    Args:
        wavelength_a: Scalar or sequence of observed-frame wavelengths in Angstroms.
        rest_wavelength_a: Rest-frame transition wavelength in Angstroms (must be > 0).
        redshift: Absorber systemic redshift ``z`` (must be > -1). Defaults to ``0.0``.
        relativistic: If ``True`` (default), use the exact special-relativistic
            Doppler formula; if ``False``, use the linear optical approximation.

    Returns:
        Velocity in ``km s^-1`` (``float`` for scalar input, ``list[float]`` for
        sequence input).
    """
    lam0, z = _validate_rest_wavelength_and_redshift(rest_wavelength_a, redshift)
    lam_ref = lam0 * (1.0 + z)
    if isinstance(wavelength_a, (bool, str, bytes, bytearray)):
        raise ValueError(
            f"wavelength_a must be a finite real number or numeric sequence, not {type(wavelength_a).__name__}."
        )
    if isinstance(wavelength_a, (int, float)):
        return _wavelength_scalar_to_velocity_kms(
            float(wavelength_a), lam_ref, relativistic=relativistic
        )
    if isinstance(wavelength_a, numbers.Real):
        return _wavelength_scalar_to_velocity_kms(
            float(wavelength_a), lam_ref, relativistic=relativistic
        )
    try:
        iterator = iter(wavelength_a)
    except TypeError as exc:
        raise ValueError(
            f"wavelength_a must be a finite real number or numeric sequence, not {type(wavelength_a).__name__}."
        ) from exc
    return [
        _wavelength_scalar_to_velocity_kms(lam, lam_ref, relativistic=relativistic)
        for lam in iterator
    ]


@overload
def velocity_to_wavelength_a(
    velocity_kms: float,
    rest_wavelength_a: float,
    redshift: float = 0.0,
    *,
    relativistic: bool = True,
) -> float: ...


@overload
def velocity_to_wavelength_a(
    velocity_kms: Sequence[float],
    rest_wavelength_a: float,
    redshift: float = 0.0,
    *,
    relativistic: bool = True,
) -> List[float]: ...


def velocity_to_wavelength_a(
    velocity_kms: Union[float, Sequence[float]],
    rest_wavelength_a: float,
    redshift: float = 0.0,
    *,
    relativistic: bool = True,
) -> Union[float, List[float]]:
    """Convert velocity(ies) in km s^-1 to observed-frame wavelength(s) in Angstroms.

    Exact inverse of :func:`wavelength_to_velocity_kms` for a transition with
    rest wavelength :math:`\\lambda_0` at absorber redshift :math:`z`:

    * **Relativistic (default, ``relativistic=True``)**:

      .. math::

          \\lambda = \\lambda_0 (1 + z) \\sqrt{\\frac{1 + v/c}{1 - v/c}}

    * **Non-relativistic optical convention (``relativistic=False``)**:

      .. math::

          \\lambda = \\lambda_0 (1 + z) \\left(1 + \\frac{v}{c}\\right)

    Args:
        velocity_kms: Scalar or sequence of velocities in ``km s^-1``.
        rest_wavelength_a: Rest-frame transition wavelength in Angstroms (must be > 0).
        redshift: Absorber systemic redshift ``z`` (must be > -1). Defaults to ``0.0``.
        relativistic: If ``True`` (default), use the exact special-relativistic
            Doppler formula; if ``False``, use the linear optical approximation.

    Returns:
        Observed-frame wavelength in Angstroms (``float`` for scalar input,
        ``list[float]`` for sequence input).
    """
    lam0, z = _validate_rest_wavelength_and_redshift(rest_wavelength_a, redshift)
    lam_ref = lam0 * (1.0 + z)
    if isinstance(velocity_kms, (bool, str, bytes, bytearray)):
        raise ValueError(
            f"velocity_kms must be a finite real number or numeric sequence, not {type(velocity_kms).__name__}."
        )
    if isinstance(velocity_kms, (int, float)):
        return _velocity_scalar_to_wavelength_a(
            float(velocity_kms), lam_ref, relativistic=relativistic
        )
    if isinstance(velocity_kms, numbers.Real):
        return _velocity_scalar_to_wavelength_a(
            float(velocity_kms), lam_ref, relativistic=relativistic
        )
    try:
        iterator = iter(velocity_kms)
    except TypeError as exc:
        raise ValueError(
            f"velocity_kms must be a finite real number or numeric sequence, not {type(velocity_kms).__name__}."
        ) from exc
    return [
        _velocity_scalar_to_wavelength_a(vel, lam_ref, relativistic=relativistic)
        for vel in iterator
    ]


def apparent_optical_depth_column(
    velocity_kms: Sequence[float],
    flux: Sequence[float],
    flux_err: Optional[Sequence[float]] = None,
    *,
    rest_wavelength_a: float,
    f_osc: float,
    v_min: Optional[float] = None,
    v_max: Optional[float] = None,
    flux_floor: float = 1e-3,
) -> AodColumnResult:
    """Compute Apparent Optical Depth (AOD) column density (Savage & Sembach 1991).

    Implements the Apparent Optical Depth method of Savage & Sembach (1991,
    ApJ, 379, 245):

    .. math::

        \\tau_a(v) = -\\ln F_{\\mathrm{eff}}(v), \\qquad
        F_{\\mathrm{eff}}(v) = \\max(F(v), F_{\\mathrm{floor}})

    .. math::

        N_a(v) = \\frac{m_e c}{\\pi e^2 f \\lambda_0} \\tau_a(v)
        \\approx \\frac{3.768 \\times 10^{14}}{f \\lambda_0(\\text{\\AA})} \\tau_a(v)
        \\quad [\\mathrm{cm}^{-2}\\,(\\mathrm{km}\\,\\mathrm{s}^{-1})^{-1}]

    Total apparent column density :math:`N_a = \\int_{v_{\\min}}^{v_{\\max}} N_a(v)\\,dv`
    is evaluated via exact trapezoidal quadrature. First-order Gaussian error
    propagation yields per-pixel :math:`\\sigma_{\\tau_a}(v) = \\sigma_F(v) / F_{\\mathrm{eff}}(v)`
    and integrated :math:`\\sigma_{N_a} = \\sqrt{\\sum_i (w_i \\sigma_{N_a,i})^2}`,
    where :math:`w_i` are the trapezoidal quadrature weights.

    Pixels with ``flux <= flux_floor`` are clamped to ``flux_floor`` and set
    ``saturated=True`` on the returned :class:`AodColumnResult` to indicate
    that the integrated :math:`N_a` should be treated as a lower limit.

    Args:
        velocity_kms: Velocity grid in ``km s^-1``.
        flux: Continuum-normalized flux ``F(v)`` (same length as ``velocity_kms``).
        flux_err: Optional 1-sigma flux uncertainty ``sigma_F(v)`` (same length
            as ``velocity_kms``, non-negative).
        rest_wavelength_a: Rest-frame transition wavelength in Angstroms (> 0).
        f_osc: Transition oscillator strength (> 0).
        v_min: Optional lower velocity integration bound in ``km s^-1`` (inclusive).
        v_max: Optional upper velocity integration bound in ``km s^-1`` (inclusive).
        flux_floor: Positive lower clamp on flux before taking ``-ln(F)``
            (must satisfy ``0 < flux_floor < 1``). Defaults to ``1e-3``.

    Returns:
        :class:`AodColumnResult` with per-pixel profiles, integrated ``N_a``,
        ``log10(N_a)``, 1-sigma uncertainties, and saturation metadata.
    """
    lam0 = _as_finite_float(rest_wavelength_a, "rest_wavelength_a")
    if lam0 <= 0.0:
        raise ValueError(f"rest_wavelength_a must be positive, got {lam0!r}.")
    f_val = _as_finite_float(f_osc, "f_osc")
    if f_val <= 0.0:
        raise ValueError(f"f_osc must be positive, got {f_val!r}.")
    floor = _as_finite_float(flux_floor, "flux_floor")
    if not (0.0 < floor < 1.0):
        raise ValueError(f"flux_floor must satisfy 0 < flux_floor < 1, got {floor!r}.")

    v_min_val = _as_finite_float(v_min, "v_min") if v_min is not None else None
    v_max_val = _as_finite_float(v_max, "v_max") if v_max is not None else None
    if v_min_val is not None and v_max_val is not None and v_min_val >= v_max_val:
        raise ValueError(
            f"v_min ({v_min_val}) must be strictly less than v_max ({v_max_val})."
        )

    vel_list = _as_finite_float_list(velocity_kms, "velocity_kms")
    flux_list = _as_finite_float_list(flux, "flux")
    if len(vel_list) != len(flux_list):
        raise ValueError(
            f"velocity_kms and flux must have equal length, got {len(vel_list)} and {len(flux_list)}."
        )

    err_list: Optional[List[float]] = None
    if flux_err is not None:
        err_list = _as_finite_float_list(flux_err, "flux_err")
        if len(err_list) != len(vel_list):
            raise ValueError(
                f"flux_err must match velocity_kms length, got {len(err_list)} and {len(vel_list)}."
            )
        for idx, sigma in enumerate(err_list):
            if sigma < 0.0:
                raise ValueError(f"flux_err[{idx}] must be non-negative, got {sigma!r}.")

    # Select pixels within [v_min, v_max] and sort by ascending velocity.
    selected_indices: List[int] = [
        idx
        for idx, v in enumerate(vel_list)
        if (v_min_val is None or v >= v_min_val)
        and (v_max_val is None or v <= v_max_val)
    ]
    if len(selected_indices) < 2:
        raise ValueError(
            f"At least 2 pixels are required inside the velocity window, got {len(selected_indices)}."
        )
    selected_indices.sort(key=lambda i: vel_list[i])

    v_sel = [vel_list[i] for i in selected_indices]
    f_sel = [flux_list[i] for i in selected_indices]
    e_sel = [err_list[i] for i in selected_indices] if err_list is not None else None

    coeff = AOD_PREFACTOR_CM2_KMS_A / (f_val * lam0)

    tau_a_vals: List[float] = []
    n_a_vals: List[float] = []
    n_a_err_vals: Optional[List[float]] = [] if e_sel is not None else None
    saturated_count = 0

    for idx, f_pix in enumerate(f_sel):
        if f_pix <= floor:
            saturated_count += 1
            f_eff = floor
        else:
            f_eff = f_pix
        tau_pix = -math.log(f_eff)
        tau_a_vals.append(tau_pix)
        n_a_vals.append(coeff * tau_pix)
        if e_sel is not None and n_a_err_vals is not None:
            n_a_err_vals.append(coeff * (e_sel[idx] / f_eff))

    weights = _trapezoid_weights(v_sel)
    total_n_a = math.fsum(w * n_v for w, n_v in zip(weights, n_a_vals))

    total_n_a_err: Optional[float] = None
    if n_a_err_vals is not None:
        variance = math.fsum(
            (w * sigma_n) ** 2 for w, sigma_n in zip(weights, n_a_err_vals)
        )
        total_n_a_err = math.sqrt(variance)

    log10_n_a: Optional[float] = None
    log10_n_a_err: Optional[float] = None
    if total_n_a > 0.0:
        log10_n_a = math.log10(total_n_a)
        if total_n_a_err is not None:
            log10_n_a_err = total_n_a_err / (total_n_a * math.log(10.0))

    return AodColumnResult(
        velocity_kms=tuple(v_sel),
        tau_a=tuple(tau_a_vals),
        n_a_profile=tuple(n_a_vals),
        n_a_profile_err=tuple(n_a_err_vals) if n_a_err_vals is not None else None,
        column_density_cm2=total_n_a,
        column_density_err_cm2=total_n_a_err,
        log10_column_density=log10_n_a,
        log10_column_density_err=log10_n_a_err,
        saturated=saturated_count > 0,
        saturated_pixel_count=saturated_count,
        v_min_kms=v_sel[0],
        v_max_kms=v_sel[-1],
        pixel_count=len(v_sel),
        rest_wavelength_a=lam0,
        f_osc=f_val,
        flux_floor=floor,
    )


def rest_equivalent_width_ma(
    wavelength_a: Sequence[float],
    flux: Sequence[float],
    flux_err: Optional[Sequence[float]] = None,
    *,
    redshift: float = 0.0,
    lam_min: Optional[float] = None,
    lam_max: Optional[float] = None,
) -> EquivalentWidthResult:
    """Compute trapezoidal rest-frame equivalent width ``W_r`` in milli-Angstroms.

    Evaluates the observed-frame equivalent width via trapezoidal integration
    and divides by ``(1 + z)`` to obtain the rest-frame equivalent width:

    .. math::

        W_{\\mathrm{obs}} = \\int_{\\lambda_{\\min}}^{\\lambda_{\\max}}
            \\left(1 - F(\\lambda)\\right) d\\lambda, \\qquad
        W_r\\,[\\mathrm{m\\AA}] = 1000 \\cdot \\frac{W_{\\mathrm{obs}}}{1 + z}

    When ``flux_err`` is supplied, propagates pixel-wise 1-sigma uncertainties
    through the exact trapezoidal quadrature weights ``w_i``:

    .. math::

        \\sigma_{W_r}\\,[\\mathrm{m\\AA}] =
            \\frac{1000}{1 + z} \\sqrt{\\sum_i (w_i \\sigma_{F,i})^2}

    and reports the detection significance ``W_r / sigma_{W_r}``.

    Args:
        wavelength_a: Observed-frame wavelength grid in Angstroms.
        flux: Continuum-normalized flux ``F(lambda)`` (same length as ``wavelength_a``).
        flux_err: Optional 1-sigma flux uncertainty ``sigma_F(lambda)`` (same
            length as ``wavelength_a``, non-negative).
        redshift: Absorber redshift ``z`` (must be > -1). Defaults to ``0.0``.
        lam_min: Optional lower observed-frame wavelength bound in Angstroms (inclusive).
        lam_max: Optional upper observed-frame wavelength bound in Angstroms (inclusive).

    Returns:
        :class:`EquivalentWidthResult` containing ``ew_rest_ma``, ``ew_rest_err_ma``,
        ``ew_obs_ma``, ``ew_obs_err_ma``, and ``significance``.
    """
    z = _as_finite_float(redshift, "redshift")
    if z <= -1.0:
        raise ValueError(f"redshift must be greater than -1.0, got {z!r}.")

    lam_min_val = _as_finite_float(lam_min, "lam_min") if lam_min is not None else None
    lam_max_val = _as_finite_float(lam_max, "lam_max") if lam_max is not None else None
    if (
        lam_min_val is not None
        and lam_max_val is not None
        and lam_min_val >= lam_max_val
    ):
        raise ValueError(
            f"lam_min ({lam_min_val}) must be strictly less than lam_max ({lam_max_val})."
        )

    lam_list = _as_finite_float_list(wavelength_a, "wavelength_a")
    flux_list = _as_finite_float_list(flux, "flux")
    if len(lam_list) != len(flux_list):
        raise ValueError(
            f"wavelength_a and flux must have equal length, got {len(lam_list)} and {len(flux_list)}."
        )
    for idx, lam in enumerate(lam_list):
        if lam <= 0.0:
            raise ValueError(f"wavelength_a[{idx}] must be positive, got {lam!r}.")

    err_list: Optional[List[float]] = None
    if flux_err is not None:
        err_list = _as_finite_float_list(flux_err, "flux_err")
        if len(err_list) != len(lam_list):
            raise ValueError(
                f"flux_err must match wavelength_a length, got {len(err_list)} and {len(lam_list)}."
            )
        for idx, sigma in enumerate(err_list):
            if sigma < 0.0:
                raise ValueError(f"flux_err[{idx}] must be non-negative, got {sigma!r}.")

    selected_indices: List[int] = [
        idx
        for idx, lam in enumerate(lam_list)
        if (lam_min_val is None or lam >= lam_min_val)
        and (lam_max_val is None or lam <= lam_max_val)
    ]
    if len(selected_indices) < 2:
        raise ValueError(
            f"At least 2 pixels are required inside the wavelength window, got {len(selected_indices)}."
        )
    selected_indices.sort(key=lambda i: lam_list[i])

    lam_sel = [lam_list[i] for i in selected_indices]
    f_sel = [flux_list[i] for i in selected_indices]
    e_sel = [err_list[i] for i in selected_indices] if err_list is not None else None

    weights = _trapezoid_weights(lam_sel)
    ew_obs_a = math.fsum(w * (1.0 - f_pix) for w, f_pix in zip(weights, f_sel))
    ew_obs_ma = 1000.0 * ew_obs_a
    scale = 1.0 + z
    ew_rest_ma = ew_obs_ma / scale

    ew_obs_err_ma: Optional[float] = None
    ew_rest_err_ma: Optional[float] = None
    significance: Optional[float] = None
    if e_sel is not None:
        ew_obs_err_a = math.sqrt(
            math.fsum((w * sigma_f) ** 2 for w, sigma_f in zip(weights, e_sel))
        )
        ew_obs_err_ma = 1000.0 * ew_obs_err_a
        ew_rest_err_ma = ew_obs_err_ma / scale
        if ew_rest_err_ma > 0.0:
            significance = ew_rest_ma / ew_rest_err_ma

    return EquivalentWidthResult(
        ew_rest_ma=ew_rest_ma,
        ew_rest_err_ma=ew_rest_err_ma,
        ew_obs_ma=ew_obs_ma,
        ew_obs_err_ma=ew_obs_err_ma,
        significance=significance,
        redshift=z,
        lam_min_a=lam_sel[0],
        lam_max_a=lam_sel[-1],
        pixel_count=len(lam_sel),
    )
