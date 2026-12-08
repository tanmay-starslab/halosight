"""Pure-Python weak-lensing cosmic shear, shape estimators, and intrinsic alignments.

Zero-dependency, offline utilities for cosmological weak gravitational lensing
(cosmic shear) and galaxy-galaxy lensing without requiring ``astropy`` or
``scipy``:

- Weak-lensing clustering amplitude :math:`S_8 = \\sigma_8 (\\Omega_m / 0.3)^{0.5}`
  (Planck Collaboration 2020).
- Exact spin-2 rotation from Cartesian shear :math:`(\\gamma_1, \\gamma_2)` to
  tangential and cross components :math:`(\\gamma_t, \\gamma_\\times)` around a
  lens position angle :math:`\\phi` (Bartelmann & Schneider 2001; Kilbinger 2015).
- Galaxy shape estimators from minor-to-major axis ratio :math:`q = b/a`:
  third flattening (reduced-shear estimator) :math:`|e| = (1 - q)/(1 + q)` and
  distortion :math:`|\\chi| = (1 - q^2)/(1 + q^2)` (Bartelmann & Schneider 2001;
  Mandelbaum 2018).
- Flat-universe weak-lensing geometric efficiency kernel
  :math:`W(\\chi_l, \\chi_s)` in :math:`\\mathrm{Mpc}^{-1}`
  (Bartelmann & Schneider 2001; Kilbinger 2015).
- Bridle & King (2007) Nonlinear Alignment (NLA) intrinsic alignment coupling
  :math:`C_1(z)`.
- Bernstein & Jarvis (2002) distortion-to-shear responsivity
  :math:`\\mathcal{R} = 1 - \\frac{1}{2}\\langle \\chi^2 \\rangle`.

References
----------
- Bartelmann, M., & Schneider, P. (2001), Phys. Rep., 340, 291
  (weak gravitational lensing formalism, spin-2 shear decomposition, third
  flattening, and lensing efficiency kernel).
- Bernstein, G. M., & Jarvis, M. (2002), AJ, 123, 583
  (shapes and shears, distortion-to-shear responsivity
  :math:`\\mathcal{R} = 1 - \\frac{1}{2}\\langle \\chi^2 \\rangle`).
- Bridle, S., & King, L. (2007), New J. Phys., 9, 444
  (Nonlinear Alignment model for intrinsic galaxy alignments,
  :math:`C_1 \\rho_{\\mathrm{crit}} \\approx 0.0134`).
- Kilbinger, M. (2015), Rep. Prog. Phys., 78, 086901
  (cosmology with cosmic shear observations, shear rotation, and lensing
  efficiency kernel).
- Mandelbaum, R. (2018), ARA&A, 56, 393
  (weak lensing for precision cosmology, ellipticity vs. distortion
  conventions, and shear responsivity).
- Planck Collaboration (2020), A&A, 641, A6
  (Planck 2018 cosmological parameters: :math:`\\Omega_m = 0.3111`,
  :math:`H_0 = 67.66\\,\\mathrm{km\\,s^{-1}\\,Mpc^{-1}}`,
  :math:`\\sigma_8 = 0.8102`).
"""

from __future__ import annotations

import math
from dataclasses import dataclass
from typing import Any

__all__ = [
    "BRIDLE_KING07_C1_RHO_CRIT",
    "DEFAULT_S8_EXPONENT",
    "DEFAULT_S8_PIVOT_OMEGA_M",
    "PLANCK18_H0_KMS_MPC",
    "PLANCK18_OMEGA_M",
    "PLANCK18_SIGMA8",
    "SPEED_OF_LIGHT_KMS",
    "CosmicShearSummary",
    "ShearComponents",
    "decompose_shear",
    "distortion_from_axis_ratio",
    "ellipticity_from_axis_ratio_third_flattening",
    "lensing_efficiency_kernel_mpc_inv",
    "nla_intrinsic_alignment_coupling",
    "s8_clustering_amplitude",
    "shear_response_from_distortion",
    "summarize_cosmic_shear",
    "tangential_cross_shear",
]

#: Speed of light in vacuum [km s^-1] (exact SI definition).
SPEED_OF_LIGHT_KMS: float = 299_792.458

#: Planck 2018 total matter density parameter (TT,TE,EE+lowE+lensing+BAO; Planck Collaboration 2020).
PLANCK18_OMEGA_M: float = 0.3111

#: Planck 2018 Hubble constant [km s^-1 Mpc^-1] (Planck Collaboration 2020).
PLANCK18_H0_KMS_MPC: float = 67.66

#: Planck 2018 linear matter fluctuation amplitude on 8 h^-1 Mpc scales (Planck Collaboration 2020).
PLANCK18_SIGMA8: float = 0.8102

#: Standard weak-lensing pivot matter density parameter for S_8.
DEFAULT_S8_PIVOT_OMEGA_M: float = 0.30

#: Standard weak-lensing S_8 exponent alpha in S_8 = sigma_8 (Omega_m / 0.3)^alpha.
DEFAULT_S8_EXPONENT: float = 0.5

#: Standard NLA normalization C_1 * rho_crit (Bridle & King 2007, NJP 9, 444).
BRIDLE_KING07_C1_RHO_CRIT: float = 0.0134


@dataclass(frozen=True)
class ShearComponents:
    """Spin-2 tangential and cross shear decomposition around a lens.

    Attributes
    ----------
    gamma_t : float
        Tangential shear component :math:`\\gamma_t`.
    gamma_x : float
        Cross (45-degree rotated) shear component :math:`\\gamma_\\times`.
    magnitude : float
        Invariant shear amplitude :math:`|\\gamma| = \\sqrt{\\gamma_t^2 + \\gamma_\\times^2}`.
    position_angle_deg : float
        Lens-source position angle :math:`\\phi` in degrees.
    """

    gamma_t: float
    gamma_x: float
    magnitude: float
    position_angle_deg: float


@dataclass(frozen=True)
class CosmicShearSummary:
    """Summary of derived weak-lensing cosmic shear quantities.

    Attributes
    ----------
    s8 : float
        Weak-lensing clustering amplitude :math:`S_8`.
    sigma8 : float
        Linear fluctuation amplitude :math:`\\sigma_8`.
    omega_m : float
        Total matter density parameter :math:`\\Omega_m`.
    shear : ShearComponents
        Tangential and cross shear decomposition around the lens.
    third_flattening : float
        Galaxy third flattening :math:`|e| = (1 - q)/(1 + q)`.
    distortion : float
        Galaxy distortion :math:`|\\chi| = (1 - q^2)/(1 + q^2)`.
    lensing_kernel_mpc_inv : float
        Flat-universe weak-lensing geometric kernel :math:`W(\\chi_l, \\chi_s)`
        in :math:`\\mathrm{Mpc}^{-1}`.
    nla_c1 : float
        Bridle & King (2007) NLA intrinsic alignment coupling :math:`C_1(z)`.
    shear_responsivity : float
        Bernstein & Jarvis (2002) distortion-to-shear responsivity
        :math:`\\mathcal{R}`.
    """

    s8: float
    sigma8: float
    omega_m: float
    shear: ShearComponents
    third_flattening: float
    distortion: float
    lensing_kernel_mpc_inv: float
    nla_c1: float
    shear_responsivity: float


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


def _validate_axis_ratio(q: float, name: str = "q") -> float:
    out = _require_finite_float(q, name)
    if out <= 0.0 or out > 1.0:
        raise ValueError(f"{name} must lie in (0, 1], got {q!r}")
    return out


def _ensure_finite_result(value: float, label: str) -> float:
    if not math.isfinite(value):
        raise ValueError(f"Computed {label} overflowed to {value!r}")
    return value


def s8_clustering_amplitude(
    sigma8: float,
    omega_m: float,
    *,
    pivot_omega_m: float = DEFAULT_S8_PIVOT_OMEGA_M,
    exponent: float = DEFAULT_S8_EXPONENT,
) -> float:
    """Compute the weak-lensing clustering amplitude :math:`S_8`.

    Evaluates the standard cosmic-shear parameter combination that breaks the
    :math:`\\sigma_8`--:math:`\\Omega_m` degeneracy (Kilbinger 2015;
    Planck Collaboration 2020):

    .. math::
        S_8 = \\sigma_8 \\left(\\frac{\\Omega_m}{\\Omega_{m,\\mathrm{pivot}}}\\right)^{\\alpha}

    Parameters
    ----------
    sigma8 : float
        Linear rms matter fluctuation amplitude on :math:`8\\,h^{-1}\\,\\mathrm{Mpc}`
        scales, strictly positive.
    omega_m : float
        Total matter density parameter :math:`\\Omega_m`, strictly positive.
    pivot_omega_m : float, optional
        Pivot matter density parameter :math:`\\Omega_{m,\\mathrm{pivot}}`
        (default ``0.30``). Must be strictly positive.
    exponent : float, optional
        Power-law exponent :math:`\\alpha` (default ``0.5``).

    Returns
    -------
    float
        Weak-lensing clustering amplitude :math:`S_8`. Equals ``sigma8``
        exactly when ``omega_m == pivot_omega_m``.

    Raises
    ------
    ValueError
        If any input is non-finite, boolean, or outside its valid domain, or
        if the result overflows/underflows to a non-finite or non-positive value.
    """
    s8_in = _validate_positive(sigma8, "sigma8")
    om = _validate_positive(omega_m, "omega_m")
    pivot = _validate_positive(pivot_omega_m, "pivot_omega_m")
    exp = _require_finite_float(exponent, "exponent")

    if om == pivot:
        return s8_in

    try:
        factor = math.pow(om / pivot, exp)
    except OverflowError as exc:
        raise ValueError(f"Computed S_8 overflowed for omega_m={om!r}, pivot={pivot!r}, exponent={exp!r}") from exc

    result = s8_in * factor
    if not math.isfinite(result) or result <= 0.0:
        raise ValueError(f"Computed S_8 overflowed or underflowed to {result!r}")
    return result


def tangential_cross_shear(
    gamma1: float,
    gamma2: float,
    position_angle_deg: float,
) -> tuple[float, float]:
    """Rotate Cartesian shear :math:`(\\gamma_1, \\gamma_2)` to tangential and cross components.

    Applies the exact spin-2 rotation around a lens at position angle
    :math:`\\phi` (Bartelmann & Schneider 2001, Eq. 2.13; Kilbinger 2015,
    Eq. 25; Mandelbaum 2018):

    .. math::
        \\gamma_t = -(\\gamma_1 \\cos 2\\phi + \\gamma_2 \\sin 2\\phi), \\qquad
        \\gamma_\\times = \\gamma_1 \\sin 2\\phi - \\gamma_2 \\cos 2\\phi

    This transformation strictly preserves the shear norm
    :math:`\\gamma_t^2 + \\gamma_\\times^2 = \\gamma_1^2 + \\gamma_2^2` and is
    periodic in :math:`\\phi` with period :math:`180^\\circ`.

    Parameters
    ----------
    gamma1 : float
        First Cartesian shear component :math:`\\gamma_1`.
    gamma2 : float
        Second Cartesian shear component :math:`\\gamma_2`.
    position_angle_deg : float
        Position angle :math:`\\phi` from lens to source in degrees.

    Returns
    -------
    tuple[float, float]
        ``(gamma_t, gamma_x)`` tangential and cross shear components.

    Raises
    ------
    ValueError
        If any input is non-finite or boolean.
    """
    g1 = _require_finite_float(gamma1, "gamma1")
    g2 = _require_finite_float(gamma2, "gamma2")
    phi_deg = _require_finite_float(position_angle_deg, "position_angle_deg")

    # Reduce modulo 180 deg before doubling to preserve exact spin-2 periodicity
    # and prevent trigonometric precision loss for large angles.
    two_phi_rad = math.radians(2.0 * (phi_deg % 180.0))
    cos_2phi = math.cos(two_phi_rad)
    sin_2phi = math.sin(two_phi_rad)

    gamma_t = -(g1 * cos_2phi + g2 * sin_2phi)
    gamma_x = g1 * sin_2phi - g2 * cos_2phi
    return (
        _ensure_finite_result(gamma_t, "gamma_t"),
        _ensure_finite_result(gamma_x, "gamma_x"),
    )


def decompose_shear(
    gamma1: float,
    gamma2: float,
    position_angle_deg: float,
) -> ShearComponents:
    """Return a frozen :class:`ShearComponents` summary of tangential/cross shear.

    Parameters
    ----------
    gamma1 : float
        First Cartesian shear component :math:`\\gamma_1`.
    gamma2 : float
        Second Cartesian shear component :math:`\\gamma_2`.
    position_angle_deg : float
        Position angle :math:`\\phi` from lens to source in degrees.

    Returns
    -------
    ShearComponents
        Frozen dataclass containing ``gamma_t``, ``gamma_x``, ``magnitude``,
        and ``position_angle_deg``.
    """
    phi_deg = _require_finite_float(position_angle_deg, "position_angle_deg")
    gamma_t, gamma_x = tangential_cross_shear(gamma1, gamma2, phi_deg)
    magnitude = _ensure_finite_result(math.hypot(gamma_t, gamma_x), "shear magnitude")
    return ShearComponents(
        gamma_t=gamma_t,
        gamma_x=gamma_x,
        magnitude=magnitude,
        position_angle_deg=phi_deg,
    )


def ellipticity_from_axis_ratio_third_flattening(q: float) -> float:
    """Compute third-flattening ellipticity :math:`|e|` from axis ratio :math:`q`.

    The third flattening (often denoted :math:`|\\varepsilon|` or :math:`|e|`)
    is an unbiased estimator of the reduced shear :math:`g = \\gamma / (1 - \\kappa)`
    for intrinsically round or isotropically oriented sources (Bartelmann &
    Schneider 2001, Sect. 4.3; Mandelbaum 2018):

    .. math::
        |e| = \\frac{1 - q}{1 + q} \\in [0, 1)

    Parameters
    ----------
    q : float
        Minor-to-major isophotal axis ratio :math:`q = b/a` with :math:`0 < q \\le 1`.

    Returns
    -------
    float
        Third flattening :math:`|e| \\in [0, 1)`.

    Raises
    ------
    ValueError
        If ``q`` is non-finite, boolean, or outside :math:`(0, 1]`.
    """
    q_val = _validate_axis_ratio(q, "q")
    return (1.0 - q_val) / (1.0 + q_val)


def distortion_from_axis_ratio(q: float) -> float:
    """Compute distortion :math:`|\\chi|` from axis ratio :math:`q`.

    The distortion (also called :math:`\\chi`-ellipticity; Bernstein & Jarvis
    2002; Mandelbaum 2018) is related to the third flattening :math:`|e|` by
    :math:`|\\chi| = 2|e| / (1 + |e|^2)`:

    .. math::
        |\\chi| = \\frac{1 - q^2}{1 + q^2} \\in [0, 1)

    Parameters
    ----------
    q : float
        Minor-to-major isophotal axis ratio :math:`q = b/a` with :math:`0 < q \\le 1`.

    Returns
    -------
    float
        Distortion :math:`|\\chi| \\in [0, 1)`.

    Raises
    ------
    ValueError
        If ``q`` is non-finite, boolean, or outside :math:`(0, 1]`.
    """
    q_val = _validate_axis_ratio(q, "q")
    q_sq = q_val * q_val
    return (1.0 - q_sq) / (1.0 + q_sq)


def lensing_efficiency_kernel_mpc_inv(
    chi_lens_mpc: float,
    chi_source_mpc: float,
    z_lens: float,
    *,
    omega_m: float = PLANCK18_OMEGA_M,
    h0_kms_mpc: float = PLANCK18_H0_KMS_MPC,
) -> float:
    """Compute the flat-universe weak-lensing geometric efficiency kernel.

    Evaluates the lensing weight :math:`W(\\chi_l, \\chi_s)` entering the Limber
    projection of matter density fluctuations into convergence :math:`\\kappa`
    (Bartelmann & Schneider 2001, Eq. 6.23; Kilbinger 2015, Eq. 31):

    .. math::
        W(\\chi_l, \\chi_s) = \\frac{3 H_0^2 \\Omega_m}{2 c^2}
        (1 + z_l)\\,\\chi_l \\left(1 - \\frac{\\chi_l}{\\chi_s}\\right)

    Parameters
    ----------
    chi_lens_mpc : float
        Comoving distance to the lens :math:`\\chi_l` in :math:`\\mathrm{Mpc}`,
        satisfying :math:`0 \\le \\chi_l \\le \\chi_s`.
    chi_source_mpc : float
        Comoving distance to the source :math:`\\chi_s` in :math:`\\mathrm{Mpc}`,
        strictly positive.
    z_lens : float
        Lens redshift :math:`z_l \\ge 0`.
    omega_m : float, optional
        Total matter density parameter :math:`\\Omega_m` (default ``0.3111``,
        Planck Collaboration 2020). Must be strictly positive.
    h0_kms_mpc : float, optional
        Hubble constant :math:`H_0` in :math:`\\mathrm{km\\,s^{-1}\\,Mpc^{-1}}`
        (default ``67.66``, Planck Collaboration 2020). Must be strictly positive.

    Returns
    -------
    float
        Weak-lensing geometric efficiency kernel :math:`W(\\chi_l, \\chi_s)` in
        :math:`\\mathrm{Mpc}^{-1}`. Returns exact ``0.0`` when
        ``chi_lens_mpc == 0.0`` or ``chi_lens_mpc == chi_source_mpc``.

    Raises
    ------
    ValueError
        If any input is non-finite, boolean, outside its physical domain, or
        if ``chi_lens_mpc > chi_source_mpc``.
    """
    chi_l = _validate_non_negative(chi_lens_mpc, "chi_lens_mpc")
    chi_s = _validate_positive(chi_source_mpc, "chi_source_mpc")
    if chi_l > chi_s:
        raise ValueError(f"chi_lens_mpc ({chi_l!r}) must not exceed chi_source_mpc ({chi_s!r})")
    z_l = _validate_non_negative(z_lens, "z_lens")
    om = _validate_positive(omega_m, "omega_m")
    h0 = _validate_positive(h0_kms_mpc, "h0_kms_mpc")

    if chi_l == 0.0 or chi_l == chi_s:
        return 0.0

    h0_over_c = h0 / SPEED_OF_LIGHT_KMS
    prefactor = 1.5 * (h0_over_c * h0_over_c) * om
    kernel = prefactor * (1.0 + z_l) * chi_l * (1.0 - chi_l / chi_s)
    return _ensure_finite_result(kernel, "lensing efficiency kernel")


def nla_intrinsic_alignment_coupling(
    z: float,
    growth_d_z: float,
    *,
    a_ia: float = 1.0,
    omega_m: float = PLANCK18_OMEGA_M,
    c1_rho_crit: float = BRIDLE_KING07_C1_RHO_CRIT,
) -> float:
    """Compute the Bridle & King (2007) NLA intrinsic alignment coupling :math:`C_1(z)`.

    Evaluates the dimensionless Nonlinear Alignment (NLA) coupling amplitude
    relating intrinsic galaxy shapes to the tidal field (Bridle & King 2007,
    New J. Phys., 9, 444, Eq. 5; Kilbinger 2015, Sect. 7.3):

    .. math::
        C_1(z) = -A_{\\mathrm{IA}} \\, (C_1 \\rho_{\\mathrm{crit}}) \\,
        \\frac{\\Omega_m}{D(z)}

    A positive :math:`A_{\\mathrm{IA}}` yields a negative coupling, corresponding
    to galaxies preferentially aligning radially toward matter overdensities
    (anti-correlated with tangential gravitational lensing shear).

    Parameters
    ----------
    z : float
        Redshift :math:`z \\ge 0`.
    growth_d_z : float
        Linear growth factor :math:`D(z)` normalized to :math:`D(0) = 1`,
        strictly positive.
    a_ia : float, optional
        Dimensionless intrinsic alignment amplitude :math:`A_{\\mathrm{IA}}`
        (default ``1.0``).
    omega_m : float, optional
        Total matter density parameter :math:`\\Omega_m` (default ``0.3111``).
        Must be strictly positive.
    c1_rho_crit : float, optional
        Dimensionless normalization :math:`C_1 \\rho_{\\mathrm{crit}}`
        (default ``0.0134``, Bridle & King 2007). Must be strictly positive.

    Returns
    -------
    float
        Dimensionless NLA coupling :math:`C_1(z)`.

    Raises
    ------
    ValueError
        If any input is non-finite, boolean, or outside its valid domain.
    """
    _validate_non_negative(z, "z")
    d_z = _validate_positive(growth_d_z, "growth_d_z")
    a_val = _require_finite_float(a_ia, "a_ia")
    om = _validate_positive(omega_m, "omega_m")
    c1_norm = _validate_positive(c1_rho_crit, "c1_rho_crit")

    if a_val == 0.0:
        return 0.0

    coupling = -a_val * c1_norm * (om / d_z)
    return _ensure_finite_result(coupling, "NLA intrinsic alignment coupling")


def shear_response_from_distortion(rms_distortion_sq: float) -> float:
    """Compute the Bernstein & Jarvis (2002) distortion-to-shear responsivity.

    Evaluates the ensemble shear responsivity :math:`\\mathcal{R}` converting
    mean distortion :math:`\\langle \\chi \\rangle` to an unbiased weak-lensing
    shear estimate :math:`\\hat{\\gamma} = \\langle \\chi \\rangle / (2 \\mathcal{R})`
    (Bernstein & Jarvis 2002, AJ, 123, 583, Eq. 5.33; Mandelbaum 2018):

    .. math::
        \\mathcal{R} = 1 - \\frac{1}{2} \\langle \\chi^2 \\rangle

    Parameters
    ----------
    rms_distortion_sq : float
        Mean squared galaxy distortion :math:`\\langle \\chi^2 \\rangle`
        satisfying :math:`0 \\le \\langle \\chi^2 \\rangle < 2`.

    Returns
    -------
    float
        Shear responsivity :math:`\\mathcal{R} \\in (0, 1]`.

    Raises
    ------
    ValueError
        If ``rms_distortion_sq`` is non-finite, boolean, or outside :math:`[0, 2)`.
    """
    chi_sq = _require_finite_float(rms_distortion_sq, "rms_distortion_sq")
    if chi_sq < 0.0 or chi_sq >= 2.0:
        raise ValueError(f"rms_distortion_sq must lie in [0, 2), got {rms_distortion_sq!r}")
    return 1.0 - 0.5 * chi_sq


def summarize_cosmic_shear(
    *,
    sigma8: float = PLANCK18_SIGMA8,
    omega_m: float = PLANCK18_OMEGA_M,
    h0_kms_mpc: float = PLANCK18_H0_KMS_MPC,
    gamma1: float,
    gamma2: float,
    position_angle_deg: float,
    axis_ratio_q: float,
    chi_lens_mpc: float,
    chi_source_mpc: float,
    z_lens: float,
    growth_d_z: float,
    rms_distortion_sq: float,
    a_ia: float = 1.0,
) -> CosmicShearSummary:
    """Compute a consolidated :class:`CosmicShearSummary` for a lensing configuration.

    Parameters
    ----------
    sigma8 : float, optional
        Linear fluctuation amplitude :math:`\\sigma_8` (default Planck 2018).
    omega_m : float, optional
        Total matter density parameter :math:`\\Omega_m` (default Planck 2018).
    h0_kms_mpc : float, optional
        Hubble constant in :math:`\\mathrm{km\\,s^{-1}\\,Mpc^{-1}}` (default Planck 2018).
    gamma1 : float
        First Cartesian shear component :math:`\\gamma_1`.
    gamma2 : float
        Second Cartesian shear component :math:`\\gamma_2`.
    position_angle_deg : float
        Lens-source position angle :math:`\\phi` in degrees.
    axis_ratio_q : float
        Source minor-to-major axis ratio :math:`q = b/a \\in (0, 1]`.
    chi_lens_mpc : float
        Lens comoving distance :math:`\\chi_l` in :math:`\\mathrm{Mpc}`.
    chi_source_mpc : float
        Source comoving distance :math:`\\chi_s` in :math:`\\mathrm{Mpc}`.
    z_lens : float
        Lens redshift :math:`z_l \\ge 0`.
    growth_d_z : float
        Linear growth factor :math:`D(z_l) > 0`.
    rms_distortion_sq : float
        Mean squared galaxy distortion :math:`\\langle \\chi^2 \\rangle \\in [0, 2)`.
    a_ia : float, optional
        NLA intrinsic alignment amplitude :math:`A_{\\mathrm{IA}}` (default ``1.0``).

    Returns
    -------
    CosmicShearSummary
        Frozen summary dataclass containing all derived weak-lensing metrics.
    """
    s8_val = s8_clustering_amplitude(sigma8, omega_m)
    shear_comp = decompose_shear(gamma1, gamma2, position_angle_deg)
    third_flat = ellipticity_from_axis_ratio_third_flattening(axis_ratio_q)
    dist = distortion_from_axis_ratio(axis_ratio_q)
    kernel = lensing_efficiency_kernel_mpc_inv(
        chi_lens_mpc,
        chi_source_mpc,
        z_lens,
        omega_m=omega_m,
        h0_kms_mpc=h0_kms_mpc,
    )
    c1_val = nla_intrinsic_alignment_coupling(
        z_lens,
        growth_d_z,
        a_ia=a_ia,
        omega_m=omega_m,
    )
    resp = shear_response_from_distortion(rms_distortion_sq)
    return CosmicShearSummary(
        s8=s8_val,
        sigma8=float(sigma8),
        omega_m=float(omega_m),
        shear=shear_comp,
        third_flattening=third_flat,
        distortion=dist,
        lensing_kernel_mpc_inv=kernel,
        nla_c1=c1_val,
        shear_responsivity=resp,
    )
