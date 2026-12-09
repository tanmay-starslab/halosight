"""Pure-Python 2D IFU galaxy spin parameter and stellar kinematics module.

Zero-dependency, offline utilities for integral-field unit (IFU) galaxy
kinematics analysis, implementing the SAURON / ATLAS3D / SAMI / MaNGA
formalism for projected stellar angular momentum, aperture velocity-to-dispersion
ratios, fast/slow rotator classification, kinematic-photometric position-angle
misalignment, and edge-on oblate rotator benchmarks without requiring ``numpy``,
``scipy``, or ``astropy``.

References
----------
- Binney, J. (1978), MNRAS, 183, 501 (oblate rotating spheroids and the
  :math:`(V/\\sigma, \\epsilon)` diagram).
- Kormendy, J. (1982), ApJ, 257, 75 (isotropic oblate rotator benchmark).
- Franx, M., Illingworth, G., & de Zeeuw, T. (1991), ApJ, 383, 112
  (kinematic misalignment angle :math:`\\Psi_{\\mathrm{mis}}` in triaxial
  elliptical galaxies).
- Binney, J. (2005), MNRAS, 363, 937 (revising the :math:`(V/\\sigma, \\epsilon)`
  diagram for integral-field spectroscopy, Eq. 20 and Eq. 26).
- Cappellari, M., et al. (2007), MNRAS, 379, 418 (SAURON Paper X: orbital
  anisotropy, aperture :math:`(V/\\sigma)_e`, and :math:`\\alpha \\approx 0.15`,
  Eq. 10 and Eq. 11).
- Emsellem, E., et al. (2007), MNRAS, 379, 401 (SAURON Paper IX: definition of
  the dimensionless specific angular momentum proxy :math:`\\lambda_R`, Eq. 6
  and Appendix B).
- Emsellem, E., et al. (2011), MNRAS, 414, 888 (ATLAS3D Paper III: fast vs.
  slow rotator classification :math:`\\lambda_{R_e} = 0.31\\sqrt{\\epsilon}`,
  Eq. 3).
- Krajnović, D., et al. (2011), MNRAS, 414, 2923 (ATLAS3D Paper II: kinemetry
  and kinematic misalignment :math:`\\Psi_{\\mathrm{mis}}`, Eq. 5).
- Cappellari, M. (2016), ARA&A, 54, 597 (structure and kinematics of early-type
  galaxies from IFU surveys; oblate rotator relation Eq. 14 and refined
  slow-rotator box Eq. 19).
- Graham, M. T., et al. (2018), MNRAS, 477, 4711 (SDSS-IV MaNGA:
  :math:`\\lambda_{R_e}`-ellipticity distribution and slow-rotator demographics).
"""

from __future__ import annotations

import math
from collections.abc import Sequence
from dataclasses import dataclass
from typing import Any

__all__ = [
    "BINNEY05_ALPHA",
    "CAPPELLARI16_LAMBDA_INTERCEPT",
    "CAPPELLARI16_LAMBDA_SLOPE",
    "CAPPELLARI16_MAX_ELLIPTICITY",
    "EMSELLEM07_KAPPA",
    "EMSELLEM11_LAMBDA_COEFF",
    "FAST_ROTATOR",
    "SLOW_ROTATOR",
    "IFUKinematicsSummary",
    "analyze_ifu_kinematics",
    "cappellari16_slow_rotator_box",
    "emsellem11_fast_slow_rotator",
    "flux_weighted_v_over_sigma",
    "isotropic_rotator_v_over_sigma",
    "kinematic_misalignment_deg",
    "lambda_r_from_v_over_sigma",
    "lambda_r_spin_parameter",
]

#: Classification label for fast rotators.
FAST_ROTATOR: str = "fast_rotator"

#: Classification label for slow rotators.
SLOW_ROTATOR: str = "slow_rotator"

#: Emsellem et al. (2011, Eq. 3) fast/slow rotator dividing coefficient
#: :math:`\\lambda_{R_e} = 0.31 \\sqrt{\\epsilon}`.
EMSELLEM11_LAMBDA_COEFF: float = 0.31

#: Cappellari (2016, Eq. 19) slow-rotator box intercept.
CAPPELLARI16_LAMBDA_INTERCEPT: float = 0.08

#: Cappellari (2016, Eq. 19) slow-rotator box ellipticity slope (:math:`1/4`).
CAPPELLARI16_LAMBDA_SLOPE: float = 0.25

#: Cappellari (2016, Eq. 19) slow-rotator box maximum ellipticity.
CAPPELLARI16_MAX_ELLIPTICITY: float = 0.4

#: Cappellari et al. (2007) / Cappellari (2016, Eq. 14) projection parameter
#: :math:`\\alpha \\approx 0.15` relating intrinsic and projected velocity moments.
BINNEY05_ALPHA: float = 0.15

#: Emsellem et al. (2007, 2011, Appendix B) empirical scaling factor
#: :math:`\\kappa \\approx 1.1` linking :math:`(V/\\sigma)_e` to :math:`\\lambda_{R_e}`.
EMSELLEM07_KAPPA: float = 1.1

#: Small-eccentricity threshold below which the exact rational Taylor series for
#: :math:`\\Omega(e)` is used to avoid catastrophic cancellation.
_OMEGA_SERIES_E_THRESHOLD: float = 0.02


@dataclass(frozen=True)
class IFUKinematicsSummary:
    """Summary of 2D IFU stellar kinematics and rotator classification.

    Attributes
    ----------
    lambda_re : float
        Flux-weighted dimensionless spin parameter :math:`\\lambda_{R_e} \\in [0, 1]`
        (Emsellem et al. 2007, Eq. 6).
    v_over_sigma : float
        Flux-weighted aperture ratio :math:`(V / \\sigma)_e \\ge 0`
        (Binney 2005; Cappellari et al. 2007, Eq. 10).
    ellipticity : float
        Projected photometric ellipticity :math:`\\epsilon = 1 - b/a \\in [0, 1)`.
    emsellem11_class : str
        ATLAS3D fast/slow rotator class (``"fast_rotator"`` or ``"slow_rotator"``)
        from Emsellem et al. (2011, Eq. 3).
    cappellari16_class : str
        Refined fast/slow rotator class (``"fast_rotator"`` or ``"slow_rotator"``)
        from Cappellari (2016, Eq. 19).
    isotropic_v_over_sigma : float
        Edge-on oblate isotropic rotator benchmark :math:`(V / \\sigma)_{\\mathrm{iso}}`
        at the given ellipticity (Binney 2005; Cappellari 2016, Eq. 14).
    kinematic_misalignment_deg : float | None
        Acute misalignment angle :math:`\\Psi_{\\mathrm{mis}} \\in [0^\\circ, 90^\\circ]`
        between kinematic and photometric position angles, or ``None`` if position
        angles were not supplied.
    n_spaxels : int
        Number of IFU spaxels included in the aperture measurement.
    """

    lambda_re: float
    v_over_sigma: float
    ellipticity: float
    emsellem11_class: str
    cappellari16_class: str
    isotropic_v_over_sigma: float
    kinematic_misalignment_deg: float | None
    n_spaxels: int


def _is_bool_like(value: Any) -> bool:
    return isinstance(value, bool) or type(value).__name__ == "bool_"


def _require_finite_float(value: Any, name: str) -> float:
    if _is_bool_like(value) or not isinstance(value, (int, float)):
        raise ValueError(f"{name} must be a finite real number, got {type(value).__name__}")
    out = float(value)
    if not math.isfinite(out):
        raise ValueError(f"{name} must be finite, got {value!r}")
    return out


def _validate_non_negative(value: Any, name: str) -> float:
    out = _require_finite_float(value, name)
    if out < 0.0:
        raise ValueError(f"{name} must be non-negative, got {value!r}")
    return out


def _validate_positive(value: Any, name: str) -> float:
    out = _require_finite_float(value, name)
    if out <= 0.0:
        raise ValueError(f"{name} must be strictly positive, got {value!r}")
    return out


def _validate_lambda_re(value: Any, name: str = "lambda_re") -> float:
    out = _require_finite_float(value, name)
    if out < 0.0 or out > 1.0:
        raise ValueError(f"{name} must lie in [0, 1], got {value!r}")
    return out


def _validate_ellipticity(value: Any, name: str = "ellipticity") -> float:
    out = _require_finite_float(value, name)
    if out < 0.0 or out >= 1.0:
        raise ValueError(f"{name} must lie in [0, 1), got {value!r}")
    return out


def _validate_float_sequence(
    values: Sequence[float],
    name: str,
    *,
    non_negative: bool = False,
) -> list[float]:
    if isinstance(values, (str, bytes, bytearray)) or not isinstance(values, Sequence):
        raise ValueError(f"{name} must be a non-empty sequence of finite real numbers")
    if len(values) == 0:
        raise ValueError(f"{name} must be non-empty")
    out: list[float] = []
    for idx, item in enumerate(values):
        val = (
            _validate_non_negative(item, f"{name}[{idx}]")
            if non_negative
            else _require_finite_float(item, f"{name}[{idx}]")
        )
        out.append(val)
    return out


def _oblate_tensor_virial_omega(ellipticity: float) -> float:
    """Compute the oblate spheroid tensor virial ratio :math:`\\Omega(e) = W_{xx} / W_{zz}`.

    Follows Binney (2005, Eq. 20) and Binney & Tremaine (2008, Eq. 4.248) for
    an oblate spheroid with axial ratio :math:`q = 1 - \\epsilon` and
    eccentricity :math:`e = \\sqrt{1 - q^2}`. Uses the exact rational power
    series in :math:`e^2` for :math:`e < 0.02` to avoid catastrophic
    cancellation near :math:`\\epsilon = 0`.
    """
    if ellipticity == 0.0:
        return 1.0
    q = 1.0 - ellipticity
    e2 = ellipticity * (2.0 - ellipticity)
    e = math.sqrt(e2)
    if e < _OMEGA_SERIES_E_THRESHOLD:
        return 1.0 + e2 * ((2.0 / 5.0) + e2 * ((52.0 / 175.0) + e2 * ((216.0 / 875.0) + e2 * (72656.0 / 336875.0))))
    asin_over_e = math.asin(e) / e
    numerator = 0.5 * (asin_over_e - q)
    denominator = q * (1.0 - q * asin_over_e)
    return numerator / denominator


def lambda_r_spin_parameter(
    fluxes: Sequence[float],
    radii: Sequence[float],
    velocities_kms: Sequence[float],
    dispersions_kms: Sequence[float],
) -> float:
    """Compute the flux-weighted dimensionless galaxy spin parameter :math:`\\lambda_R`.

    Implements Emsellem et al. (2007, MNRAS 379, 401, Eq. 6), used across the
    SAURON, ATLAS3D (Emsellem et al. 2011), SAMI, and SDSS-IV MaNGA
    (Graham et al. 2018) IFU surveys:

    .. math::
        \\lambda_R = \\frac{\\sum_{i=1}^{N} F_i R_i |V_i|}{
            \\sum_{i=1}^{N} F_i R_i \\sqrt{V_i^2 + \\sigma_i^2}} \\in [0, 1]

    Weights are normalized internally by :math:`\\max(F_i)` and :math:`\\max(R_i)`
    and summed with :func:`math.fsum`, ensuring exact scale invariance in both
    flux and radius units even across extreme dynamic ranges.

    Parameters
    ----------
    fluxes : Sequence[float]
        Spaxel fluxes :math:`F_i \\ge 0` (arbitrary linear units).
    radii : Sequence[float]
        Projected galactocentric radii :math:`R_i \\ge 0` (arbitrary linear
        length units, e.g. arcsec or kpc).
    velocities_kms : Sequence[float]
        Line-of-sight mean stellar velocities :math:`V_i` relative to systemic
        in :math:`\\mathrm{km\\,s^{-1}}`.
    dispersions_kms : Sequence[float]
        Line-of-sight stellar velocity dispersions :math:`\\sigma_i \\ge 0` in
        :math:`\\mathrm{km\\,s^{-1}}`.

    Returns
    -------
    float
        Dimensionless spin parameter :math:`\\lambda_R \\in [0, 1]`. Returns
        exact ``0.0`` when all :math:`V_i = 0` and exact ``1.0`` when all
        :math:`\\sigma_i = 0` with non-zero weighted rotation.

    Raises
    ------
    ValueError
        If any sequence is empty, sequence lengths mismatch, any element is
        non-finite/boolean/out-of-domain, or the denominator vanishes.
    """
    f_vals = _validate_float_sequence(fluxes, "fluxes", non_negative=True)
    r_vals = _validate_float_sequence(radii, "radii", non_negative=True)
    v_vals = _validate_float_sequence(velocities_kms, "velocities_kms", non_negative=False)
    s_vals = _validate_float_sequence(dispersions_kms, "dispersions_kms", non_negative=True)

    n = len(f_vals)
    if not (len(r_vals) == n and len(v_vals) == n and len(s_vals) == n):
        raise ValueError(
            "fluxes, radii, velocities_kms, and dispersions_kms must have the same length, "
            f"got ({len(f_vals)}, {len(r_vals)}, {len(v_vals)}, {len(s_vals)})"
        )

    f_max = max(f_vals)
    r_max = max(r_vals)
    if f_max == 0.0 or r_max == 0.0:
        raise ValueError("denominator sum(F_i * R_i * sqrt(V_i^2 + sigma_i^2)) must be strictly positive")

    weights = [(f / f_max) * (r / r_max) for f, r in zip(f_vals, r_vals)]
    numerator = math.fsum(w * abs(v) for w, v in zip(weights, v_vals))
    denominator = math.fsum(w * math.hypot(v, s) for w, v, s in zip(weights, v_vals, s_vals))

    if denominator <= 0.0 or not math.isfinite(denominator):
        raise ValueError("denominator sum(F_i * R_i * sqrt(V_i^2 + sigma_i^2)) must be strictly positive")
    if numerator == 0.0:
        return 0.0
    if numerator >= denominator:
        return 1.0
    return numerator / denominator


def flux_weighted_v_over_sigma(
    fluxes: Sequence[float],
    velocities_kms: Sequence[float],
    dispersions_kms: Sequence[float],
) -> float:
    """Compute the flux-weighted IFU aperture velocity-to-dispersion ratio :math:`(V/\\sigma)_e`.

    Implements the integral-field estimator of Binney (2005, MNRAS 363, 937,
    Eq. 26) and Cappellari et al. (2007, MNRAS 379, 418, Eq. 10):

    .. math::
        \\left(\\frac{V}{\\sigma}\\right)_e =
        \\sqrt{\\frac{\\sum_{i=1}^{N} F_i V_i^2}{\\sum_{i=1}^{N} F_i \\sigma_i^2}}

    Parameters
    ----------
    fluxes : Sequence[float]
        Spaxel fluxes :math:`F_i \\ge 0` (arbitrary linear units).
    velocities_kms : Sequence[float]
        Line-of-sight mean stellar velocities :math:`V_i` relative to systemic
        in :math:`\\mathrm{km\\,s^{-1}}`.
    dispersions_kms : Sequence[float]
        Line-of-sight stellar velocity dispersions :math:`\\sigma_i \\ge 0` in
        :math:`\\mathrm{km\\,s^{-1}}`.

    Returns
    -------
    float
        Flux-weighted aperture :math:`(V/\\sigma)_e \\ge 0`.

    Raises
    ------
    ValueError
        If any sequence is empty, lengths mismatch, inputs are non-finite or
        out of domain, or :math:`\\sum_i F_i \\sigma_i^2 \\le 0`.
    """
    f_vals = _validate_float_sequence(fluxes, "fluxes", non_negative=True)
    v_vals = _validate_float_sequence(velocities_kms, "velocities_kms", non_negative=False)
    s_vals = _validate_float_sequence(dispersions_kms, "dispersions_kms", non_negative=True)

    n = len(f_vals)
    if not (len(v_vals) == n and len(s_vals) == n):
        raise ValueError(
            "fluxes, velocities_kms, and dispersions_kms must have the same length, "
            f"got ({len(f_vals)}, {len(v_vals)}, {len(s_vals)})"
        )

    f_max = max(f_vals)
    if f_max == 0.0:
        raise ValueError("denominator sum(F_i * sigma_i^2) must be strictly positive")

    vel_scale = max(max(abs(v) for v in v_vals), max(s_vals))
    if vel_scale == 0.0:
        raise ValueError("denominator sum(F_i * sigma_i^2) must be strictly positive")

    wf = [f / f_max for f in f_vals]
    denominator = math.fsum(w * (s / vel_scale) ** 2 for w, s in zip(wf, s_vals))
    if denominator <= 0.0 or not math.isfinite(denominator):
        raise ValueError("denominator sum(F_i * sigma_i^2) must be strictly positive")

    numerator = math.fsum(w * (v / vel_scale) ** 2 for w, v in zip(wf, v_vals))
    if numerator == 0.0:
        return 0.0
    return math.sqrt(numerator / denominator)


def emsellem11_fast_slow_rotator(lambda_re: float, ellipticity: float) -> str:
    """Classify a galaxy as a fast or slow rotator using Emsellem et al. (2011).

    Implements the ATLAS3D empirical boundary (Emsellem et al. 2011, MNRAS
    414, 888, Eq. 3):

    .. math::
        \\text{fast rotator} \\iff \\lambda_{R_e} > 0.31 \\sqrt{\\epsilon}

    Parameters
    ----------
    lambda_re : float
        Dimensionless spin parameter within one effective radius
        :math:`\\lambda_{R_e} \\in [0, 1]`.
    ellipticity : float
        Projected ellipticity :math:`\\epsilon = 1 - b/a \\in [0, 1)`.

    Returns
    -------
    str
        ``"fast_rotator"`` if :math:`\\lambda_{R_e} > 0.31\\sqrt{\\epsilon}`,
        otherwise ``"slow_rotator"``.

    Raises
    ------
    ValueError
        If ``lambda_re`` is outside ``[0, 1]`` or ``ellipticity`` is outside
        ``[0, 1)``.
    """
    lam = _validate_lambda_re(lambda_re)
    eps = _validate_ellipticity(ellipticity)
    threshold = EMSELLEM11_LAMBDA_COEFF * math.sqrt(eps)
    return FAST_ROTATOR if lam > threshold else SLOW_ROTATOR


def cappellari16_slow_rotator_box(lambda_re: float, ellipticity: float) -> str:
    """Classify a galaxy using the Cappellari (2016) refined slow-rotator box.

    Implements the revised slow-rotator selection region of Cappellari (2016,
    ARA&A 54, 597, Eq. 19; also adopted in Graham et al. 2018 for SDSS-IV
    MaNGA):

    .. math::
        \\text{slow rotator} \\iff
        \\left(\\lambda_{R_e} < 0.08 + \\frac{\\epsilon}{4}\\right)
        \\;\\land\\; (\\epsilon < 0.4)

    Parameters
    ----------
    lambda_re : float
        Dimensionless spin parameter within one effective radius
        :math:`\\lambda_{R_e} \\in [0, 1]`.
    ellipticity : float
        Projected ellipticity :math:`\\epsilon = 1 - b/a \\in [0, 1)`.

    Returns
    -------
    str
        ``"slow_rotator"`` if inside the Cappellari (2016) slow-rotator box,
        otherwise ``"fast_rotator"``.

    Raises
    ------
    ValueError
        If ``lambda_re`` is outside ``[0, 1]`` or ``ellipticity`` is outside
        ``[0, 1)``.
    """
    lam = _validate_lambda_re(lambda_re)
    eps = _validate_ellipticity(ellipticity)
    threshold = CAPPELLARI16_LAMBDA_INTERCEPT + CAPPELLARI16_LAMBDA_SLOPE * eps
    if lam < threshold and eps < CAPPELLARI16_MAX_ELLIPTICITY:
        return SLOW_ROTATOR
    return FAST_ROTATOR


def kinematic_misalignment_deg(pa_kin_deg: float, pa_phot_deg: float) -> float:
    """Compute the acute kinematic-photometric misalignment angle :math:`\\Psi_{\\mathrm{mis}}`.

    Implements Franx, Illingworth & de Zeeuw (1991, ApJ 383, 112) and
    Krajnović et al. (2011, MNRAS 414, 2923, Eq. 5):

    .. math::
        \\Psi_{\\mathrm{mis}} = \\arcsin\\left|
            \\sin(\\mathrm{PA}_{\\mathrm{kin}} - \\mathrm{PA}_{\\mathrm{phot}})
        \\right| \\in [0^\\circ, 90^\\circ]

    Evaluated via exact modular folding onto :math:`[0^\\circ, 90^\\circ]` so
    that aligned (:math:`\\Delta\\mathrm{PA} \\equiv 0^\\circ \\pmod{180^\\circ}`)
    and counter-rotating (:math:`180^\\circ`) axes return exact ``0.0`` and
    orthogonal/polar axes (:math:`90^\\circ, 270^\\circ`) return exact ``90.0``.

    Parameters
    ----------
    pa_kin_deg : float
        Kinematic position angle :math:`\\mathrm{PA}_{\\mathrm{kin}}` in degrees.
    pa_phot_deg : float
        Photometric major-axis position angle :math:`\\mathrm{PA}_{\\mathrm{phot}}`
        in degrees.

    Returns
    -------
    float
        Acute kinematic misalignment angle :math:`\\Psi_{\\mathrm{mis}}` in
        degrees, within ``[0.0, 90.0]``.

    Raises
    ------
    ValueError
        If either position angle is non-finite or boolean.
    """
    pa_kin = _require_finite_float(pa_kin_deg, "pa_kin_deg")
    pa_phot = _require_finite_float(pa_phot_deg, "pa_phot_deg")
    delta = (pa_kin - pa_phot) % 180.0
    if delta > 90.0:
        delta = 180.0 - delta
    if delta == 0.0:
        return 0.0
    return min(90.0, max(0.0, delta))


def isotropic_rotator_v_over_sigma(
    ellipticity: float,
    *,
    anisotropy_delta: float = 0.0,
) -> float:
    """Compute the edge-on oblate rotator :math:`(V/\\sigma)` benchmark curve.

    Implements the tensor virial relation for an edge-on axisymmetric oblate
    spheroid with intrinsic ellipticity :math:`\\epsilon = 1 - q` and vertical
    orbital anisotropy :math:`\\delta = 1 - \\Pi_{zz}/\\Pi_{xx}` from Binney
    (2005, MNRAS 363, 937, Eq. 26), Cappellari et al. (2007, MNRAS 379, 418,
    Eq. 11), and Cappellari (2016, ARA&A 54, 597, Eq. 14):

    .. math::
        \\left(\\frac{V}{\\sigma}\\right)^2 =
        \\frac{(1 - \\delta)\\,\\Omega(e) - 1}{
            \\alpha\\,(1 - \\delta)\\,\\Omega(e) + 1}

    where :math:`e = \\sqrt{1 - (1 - \\epsilon)^2}` is the eccentricity,
    :math:`\\Omega(e) = W_{xx}/W_{zz}` is the oblate potential-energy tensor
    ratio (Binney 2005, Eq. 20), and :math:`\\alpha = 0.15` (Cappellari et al.
    2007; Cappellari 2016). For an isotropic rotator (:math:`\\delta = 0`),
    :math:`(V/\\sigma)_{\\mathrm{iso}} = 0` exactly at :math:`\\epsilon = 0`
    and increases strictly with :math:`\\epsilon \\in [0, 1)`.

    Parameters
    ----------
    ellipticity : float
        Intrinsic edge-on ellipticity :math:`\\epsilon \\in [0, 1)`.
    anisotropy_delta : float, optional
        Vertical velocity-dispersion anisotropy parameter
        :math:`\\delta = 1 - \\Pi_{zz}/\\Pi_{xx} < 1` (default ``0.0`` for an
        isotropic oblate rotator).

    Returns
    -------
    float
        Edge-on oblate rotator :math:`(V/\\sigma)` ratio (:math:`\\ge 0`).

    Raises
    ------
    ValueError
        If ``ellipticity`` is outside ``[0, 1)``, ``anisotropy_delta >= 1``,
        or ``anisotropy_delta`` exceeds the maximum oblate anisotropy
        :math:`1 - 1/\\Omega(e)` supported by ``ellipticity``.
    """
    eps = _validate_ellipticity(ellipticity)
    delta = _require_finite_float(anisotropy_delta, "anisotropy_delta")
    if delta >= 1.0:
        raise ValueError(f"anisotropy_delta must be < 1, got {anisotropy_delta!r}")

    if eps == 0.0 and delta == 0.0:
        return 0.0

    omega = _oblate_tensor_virial_omega(eps)
    term = (1.0 - delta) * omega
    numerator = term - 1.0
    if numerator < 0.0:
        max_delta = 1.0 - (1.0 / omega)
        raise ValueError(
            f"anisotropy_delta={anisotropy_delta!r} exceeds maximum oblate anisotropy "
            f"{max_delta:.6f} for ellipticity={ellipticity!r}"
        )
    if numerator == 0.0:
        return 0.0
    denominator = BINNEY05_ALPHA * term + 1.0
    return math.sqrt(numerator / denominator)


def lambda_r_from_v_over_sigma(
    v_over_sigma: float,
    *,
    kappa: float = EMSELLEM07_KAPPA,
) -> float:
    """Convert aperture :math:`(V/\\sigma)_e` to approximate :math:`\\lambda_{R_e}`.

    Implements the tight empirical relation of Emsellem et al. (2007, MNRAS
    379, 401, Appendix B) and Emsellem et al. (2011, MNRAS 414, 888, Eq. B1):

    .. math::
        \\lambda_R \\approx \\frac{\\kappa\\,(V/\\sigma)}{
            \\sqrt{1 + \\kappa^2 (V/\\sigma)^2}}

    with :math:`\\kappa \\approx 1.1` for early-type galaxies within :math:`1 R_e`.

    Parameters
    ----------
    v_over_sigma : float
        Aperture velocity-to-dispersion ratio :math:`(V/\\sigma)_e \\ge 0`.
    kappa : float, optional
        Empirical proportionality constant :math:`\\kappa > 0`
        (default ``1.1``).

    Returns
    -------
    float
        Approximate spin parameter :math:`\\lambda_R \\in [0, 1]`.

    Raises
    ------
    ValueError
        If ``v_over_sigma < 0`` or ``kappa <= 0`` or inputs are non-finite.
    """
    vs = _validate_non_negative(v_over_sigma, "v_over_sigma")
    k = _validate_positive(kappa, "kappa")
    if vs == 0.0:
        return 0.0
    kv = k * vs
    return kv / math.hypot(1.0, kv)


def analyze_ifu_kinematics(
    fluxes: Sequence[float],
    radii: Sequence[float],
    velocities_kms: Sequence[float],
    dispersions_kms: Sequence[float],
    ellipticity: float,
    *,
    pa_kin_deg: float | None = None,
    pa_phot_deg: float | None = None,
) -> IFUKinematicsSummary:
    """Run a complete 2D IFU stellar kinematics and rotator-class analysis.

    Combines :func:`lambda_r_spin_parameter`, :func:`flux_weighted_v_over_sigma`,
    :func:`emsellem11_fast_slow_rotator`, :func:`cappellari16_slow_rotator_box`,
    :func:`isotropic_rotator_v_over_sigma`, and (optionally)
    :func:`kinematic_misalignment_deg` into a single frozen
    :class:`IFUKinematicsSummary`.

    Parameters
    ----------
    fluxes : Sequence[float]
        Spaxel fluxes :math:`F_i \\ge 0`.
    radii : Sequence[float]
        Projected galactocentric radii :math:`R_i \\ge 0`.
    velocities_kms : Sequence[float]
        Line-of-sight stellar velocities :math:`V_i` in :math:`\\mathrm{km\\,s^{-1}}`.
    dispersions_kms : Sequence[float]
        Line-of-sight stellar velocity dispersions :math:`\\sigma_i \\ge 0` in
        :math:`\\mathrm{km\\,s^{-1}}`.
    ellipticity : float
        Projected ellipticity :math:`\\epsilon \\in [0, 1)`.
    pa_kin_deg : float | None, optional
        Kinematic position angle in degrees. Must be provided together with
        ``pa_phot_deg`` (or both omitted).
    pa_phot_deg : float | None, optional
        Photometric major-axis position angle in degrees. Must be provided
        together with ``pa_kin_deg`` (or both omitted).

    Returns
    -------
    IFUKinematicsSummary
        Frozen dataclass containing all derived kinematic diagnostics.

    Raises
    ------
    ValueError
        If any input fails validation or only one of ``pa_kin_deg`` /
        ``pa_phot_deg`` is provided.
    """
    if (pa_kin_deg is None) != (pa_phot_deg is None):
        raise ValueError("pa_kin_deg and pa_phot_deg must either both be provided or both be None")

    eps = _validate_ellipticity(ellipticity)
    lam = lambda_r_spin_parameter(fluxes, radii, velocities_kms, dispersions_kms)
    vs = flux_weighted_v_over_sigma(fluxes, velocities_kms, dispersions_kms)
    e11 = emsellem11_fast_slow_rotator(lam, eps)
    c16 = cappellari16_slow_rotator_box(lam, eps)
    iso = isotropic_rotator_v_over_sigma(eps)
    mis: float | None = (
        kinematic_misalignment_deg(pa_kin_deg, pa_phot_deg)
        if pa_kin_deg is not None and pa_phot_deg is not None
        else None
    )
    return IFUKinematicsSummary(
        lambda_re=lam,
        v_over_sigma=vs,
        ellipticity=eps,
        emsellem11_class=e11,
        cappellari16_class=c16,
        isotropic_v_over_sigma=iso,
        kinematic_misalignment_deg=mis,
        n_spaxels=len(fluxes),
    )
