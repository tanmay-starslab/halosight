"""Pure-Python cosmological distance-duality, curvature D_M(z), and comoving volume utilities.

Zero-dependency, offline utilities implementing the foundational kinematic and
geometric cosmological distance relations:

- Etherington (1933) distance-duality (reciprocity) relation
  :math:`D_L = (1 + z)^2 D_A` and its exact inverse, valid in any metric theory
  of gravity where photons travel on unique null geodesics and photon number is
  conserved (Ellis 2007).
- Observational distance-duality diagnostic
  :math:`\\eta_{\\rm DDR} = D_L / [(1 + z)^2 D_A]`, which equals unity when
  Etherington reciprocity holds and quantifies departures from photon
  conservation or metric gravity.
- Hogg (1999, Eq. 16) transverse comoving distance :math:`D_M(z)` for flat
  (:math:`\\Omega_k = 0`), open (:math:`\\Omega_k > 0`), and closed
  (:math:`\\Omega_k < 0`) Friedmann--Lemaître--Robertson--Walker (FLRW)
  geometries, with a smooth Taylor expansion near flatness
  (:math:`|\\Omega_k| (D_C / D_H)^2 < 10^{-8}`) to eliminate catastrophic
  cancellation.
- Hogg (1999, Eq. 28) differential comoving volume element
  :math:`dV_c / (dz\\,d\\Omega) = D_H D_M(z)^2 / E(z)` in both
  :math:`\\mathrm{Mpc}^3\\,\\mathrm{sr}^{-1}` and
  :math:`\\mathrm{Mpc}^3\\,\\mathrm{deg}^{-2}`.
- Exact bolometric distance modulus
  :math:`\\mu = 5 \\log_{10}(D_L / \\mathrm{Mpc}) + 25` and its inverse.
- Cosmological time dilation :math:`\\Delta t_{\\rm obs} = (1 + z)\\Delta t_{\\rm rest}`.

References
----------
- Etherington, I. M. H. (1933), Philosophical Magazine, 15, 761 (on the
  definition of distance in general relativity; distance-duality theorem).
- Hogg, D. W. (1999), arXiv:astro-ph/9905116 ("Distance measures in cosmology",
  Eqs. 4, 14, 16, 18, 21, 25, 28).
- Ellis, G. F. R. (2007), General Relativity and Gravitation, 39, 1047
  (reprint and commentary on Etherington 1933 reciprocity theorem).
- Planck Collaboration (2020), A&A, 641, A6 (Planck 2018 cosmological
  parameters, Table 2, TT,TE,EE+lowE+lensing+BAO:
  :math:`H_0 = 67.66\\,\\mathrm{km\\,s^{-1}\\,Mpc^{-1}}`,
  :math:`\\Omega_m = 0.3111`, :math:`\\Omega_\\Lambda = 0.6889`).
"""

from __future__ import annotations

import math
from dataclasses import dataclass
from typing import Any

__all__ = [
    "C_KM_S",
    "CURVATURE_TAYLOR_THRESHOLD",
    "DISTANCE_MODULUS_ZERO_POINT_MPC",
    "FULL_SKY_DEG2",
    "FULL_SKY_SR",
    "PLANCK18_H0_KMS_MPC",
    "PLANCK18_OMEGA_K",
    "PLANCK18_OMEGA_LAMBDA",
    "PLANCK18_OMEGA_M",
    "SR_PER_DEG2",
    "DistanceDualityDiagnostic",
    "DistanceDualitySnapshot",
    "cosmological_time_dilation",
    "differential_comoving_volume_mpc3_deg2",
    "differential_comoving_volume_mpc3_sr",
    "dimensionless_hubble_e",
    "distance_duality_eta",
    "distance_duality_snapshot",
    "distance_modulus_from_dl_mpc",
    "dl_mpc_from_distance_modulus",
    "etherington_da_from_dl_mpc",
    "etherington_dl_from_da_mpc",
    "evaluate_distance_duality",
    "hubble_distance_mpc",
    "transverse_comoving_distance_mpc",
]

#: Exact speed of light in vacuum [km s^-1] (SI 2019 / CODATA 2018).
C_KM_S: float = 299_792.458

#: Planck 2018 Hubble constant :math:`H_0` [km s^-1 Mpc^-1]
#: (Planck Collaboration 2020, A&A, 641, A6, Table 2, TT,TE,EE+lowE+lensing+BAO).
PLANCK18_H0_KMS_MPC: float = 67.66

#: Planck 2018 total matter density parameter :math:`\\Omega_m`.
PLANCK18_OMEGA_M: float = 0.3111

#: Planck 2018 dark-energy density parameter :math:`\\Omega_\\Lambda`.
PLANCK18_OMEGA_LAMBDA: float = 0.6889

#: Planck 2018 spatial curvature density parameter :math:`\\Omega_k` (flat).
PLANCK18_OMEGA_K: float = 0.0

#: Steradians per square degree :math:`(\\pi / 180)^2` [sr deg^-2].
SR_PER_DEG2: float = (math.pi / 180.0) ** 2

#: Solid angle of the full sky :math:`4\\pi` [sr].
FULL_SKY_SR: float = 4.0 * math.pi

#: Solid angle of the full sky [deg^2] (:math:`4\\pi / (\\pi / 180)^2`).
FULL_SKY_DEG2: float = FULL_SKY_SR / SR_PER_DEG2

#: Reference distance for zero distance modulus :math:`10\\,\\mathrm{pc} = 10^{-5}\\,\\mathrm{Mpc}`.
DISTANCE_MODULUS_ZERO_POINT_MPC: float = 1.0e-5

#: Threshold in :math:`|\\Omega_k| (D_C / D_H)^2` below which the smooth Taylor
#: expansion is used for :math:`D_M` to avoid floating-point cancellation near flatness.
CURVATURE_TAYLOR_THRESHOLD: float = 1.0e-8


def _is_bool_like(value: Any) -> bool:
    return isinstance(value, bool) or type(value).__name__ == "bool_"


def _require_finite_float(value: Any, name: str) -> float:
    if _is_bool_like(value) or not isinstance(value, (int, float)):
        raise TypeError(f"{name} must be a real number, got {type(value).__name__}")
    val = float(value)
    if not math.isfinite(val):
        raise ValueError(f"{name} must be finite, got {value!r}")
    return val


def _require_positive_float(value: Any, name: str) -> float:
    val = _require_finite_float(value, name)
    if val <= 0.0:
        raise ValueError(f"{name} must be strictly positive, got {val!r}")
    return val


def _require_non_negative_float(value: Any, name: str) -> float:
    val = _require_finite_float(value, name)
    if val < 0.0:
        raise ValueError(f"{name} must be non-negative, got {val!r}")
    return val


@dataclass(frozen=True)
class DistanceDualityDiagnostic:
    """Observational diagnostic comparing luminosity and angular-diameter distances.

    Attributes
    ----------
    redshift : float
        Cosmological redshift :math:`z \\ge 0`.
    d_l_mpc : float
        Measured luminosity distance :math:`D_L` [Mpc].
    d_a_mpc : float
        Measured angular-diameter distance :math:`D_A` [Mpc].
    d_l_expected_mpc : float
        Luminosity distance predicted by Etherington reciprocity from
        ``d_a_mpc``, :math:`(1 + z)^2 D_A` [Mpc].
    d_a_expected_mpc : float
        Angular-diameter distance predicted by Etherington reciprocity from
        ``d_l_mpc``, :math:`D_L / (1 + z)^2` [Mpc].
    eta_ddr : float
        Distance-duality ratio :math:`\\eta_{\\rm DDR} = D_L / [(1 + z)^2 D_A]`.
    delta_eta : float
        Fractional deviation from exact reciprocity, :math:`\\eta_{\\rm DDR} - 1`.
    distance_modulus_mag : float
        Bolometric distance modulus :math:`\\mu` [mag] corresponding to ``d_l_mpc``.
    """

    redshift: float
    d_l_mpc: float
    d_a_mpc: float
    d_l_expected_mpc: float
    d_a_expected_mpc: float
    eta_ddr: float
    delta_eta: float
    distance_modulus_mag: float


@dataclass(frozen=True)
class DistanceDualitySnapshot:
    """Self-consistent cosmological distance and differential volume snapshot at redshift *z*.

    Attributes
    ----------
    redshift : float
        Cosmological redshift :math:`z \\ge 0`.
    d_c_mpc : float
        Line-of-sight comoving distance :math:`D_C(z)` [Mpc].
    d_m_mpc : float
        Transverse comoving distance :math:`D_M(z)` [Mpc].
    d_a_mpc : float
        Angular-diameter distance :math:`D_A(z) = D_M(z) / (1 + z)` [Mpc].
    d_l_mpc : float
        Luminosity distance :math:`D_L(z) = (1 + z)^2 D_A(z)` [Mpc].
    eta_ddr : float
        Etherington distance-duality ratio (identically ``1.0``).
    distance_modulus_mag : float | None
        Bolometric distance modulus :math:`\\mu` [mag], or ``None`` when
        :math:`D_L = 0`.
    dv_c_dz_dsr_mpc3_sr : float
        Differential comoving volume :math:`dV_c / (dz\\,d\\Omega)` [Mpc^3 sr^-1].
    dv_c_dz_ddeg2_mpc3_deg2 : float
        Differential comoving volume :math:`dV_c / (dz\\,d\\Omega)` [Mpc^3 deg^-2].
    time_dilation_factor : float
        Cosmological time dilation factor :math:`1 + z`.
    h0_kms_mpc : float
        Hubble constant :math:`H_0` [km s^-1 Mpc^-1].
    omega_m : float
        Matter density parameter :math:`\\Omega_m`.
    omega_lambda : float
        Dark-energy density parameter :math:`\\Omega_\\Lambda`.
    omega_k : float
        Curvature density parameter :math:`\\Omega_k = 1 - \\Omega_m - \\Omega_\\Lambda`.
    """

    redshift: float
    d_c_mpc: float
    d_m_mpc: float
    d_a_mpc: float
    d_l_mpc: float
    eta_ddr: float
    distance_modulus_mag: float | None
    dv_c_dz_dsr_mpc3_sr: float
    dv_c_dz_ddeg2_mpc3_deg2: float
    time_dilation_factor: float
    h0_kms_mpc: float
    omega_m: float
    omega_lambda: float
    omega_k: float


def hubble_distance_mpc(h0_kms_mpc: float = PLANCK18_H0_KMS_MPC) -> float:
    """Compute the Hubble distance :math:`D_H = c / H_0` [Mpc] (Hogg 1999, Eq. 4).

    Parameters
    ----------
    h0_kms_mpc : float, optional
        Hubble constant :math:`H_0` in km s^-1 Mpc^-1. Defaults to Planck 2018
        (:data:`PLANCK18_H0_KMS_MPC` = 67.66 km s^-1 Mpc^-1).

    Returns
    -------
    float
        Hubble distance :math:`D_H` in Mpc.
    """
    h0 = _require_positive_float(h0_kms_mpc, "h0_kms_mpc")
    return C_KM_S / h0


def dimensionless_hubble_e(
    redshift: float,
    *,
    omega_m: float = PLANCK18_OMEGA_M,
    omega_lambda: float = PLANCK18_OMEGA_LAMBDA,
    omega_k: float | None = None,
) -> float:
    """Compute the dimensionless Hubble expansion rate :math:`E(z) = H(z) / H_0`.

    Implements Hogg (1999, Eq. 14):

    .. math::

        E(z) = \\sqrt{\\Omega_m (1 + z)^3 + \\Omega_k (1 + z)^2 + \\Omega_\\Lambda}

    where :math:`\\Omega_k = 1 - \\Omega_m - \\Omega_\\Lambda` when ``omega_k`` is
    omitted.

    Parameters
    ----------
    redshift : float
        Cosmological redshift :math:`z \\ge 0`.
    omega_m : float, optional
        Present-day matter density parameter :math:`\\Omega_m \\ge 0`.
    omega_lambda : float, optional
        Present-day cosmological constant density parameter :math:`\\Omega_\\Lambda`.
    omega_k : float | None, optional
        Spatial curvature density parameter :math:`\\Omega_k`. When ``None``
        (default), computed as :math:`1 - \\Omega_m - \\Omega_\\Lambda`.

    Returns
    -------
    float
        Dimensionless expansion rate :math:`E(z) > 0`.

    Raises
    ------
    ValueError
        If :math:`E^2(z) \\le 0` at the requested redshift or any input is invalid.
    """
    z = _require_non_negative_float(redshift, "redshift")
    om = _require_non_negative_float(omega_m, "omega_m")
    ol = _require_finite_float(omega_lambda, "omega_lambda")
    ok = (1.0 - (om + ol)) if omega_k is None else _require_finite_float(omega_k, "omega_k")

    one_plus_z = 1.0 + z
    e_sq = om * (one_plus_z**3) + ok * (one_plus_z**2) + ol
    if not math.isfinite(e_sq) or e_sq <= 0.0:
        raise ValueError(
            f"Non-positive or non-finite E(z)^2 = {e_sq!r} at z={z!r} "
            f"for (omega_m={om!r}, omega_k={ok!r}, omega_lambda={ol!r})"
        )
    return math.sqrt(e_sq)


def etherington_dl_from_da_mpc(d_a_mpc: float, redshift: float) -> float:
    """Convert angular-diameter distance to luminosity distance via Etherington (1933).

    Implements the exact Etherington (1933) / Ellis (2007) distance-duality
    reciprocity relation (also Hogg 1999, Eq. 21):

    .. math::

        D_L(z) = (1 + z)^2 D_A(z)

    Parameters
    ----------
    d_a_mpc : float
        Angular-diameter distance :math:`D_A` in Mpc (:math:`\\ge 0`).
    redshift : float
        Cosmological redshift :math:`z \\ge 0`.

    Returns
    -------
    float
        Luminosity distance :math:`D_L` in Mpc.
    """
    d_a = _require_non_negative_float(d_a_mpc, "d_a_mpc")
    z = _require_non_negative_float(redshift, "redshift")
    one_plus_z = 1.0 + z
    return (one_plus_z * one_plus_z) * d_a


def etherington_da_from_dl_mpc(d_l_mpc: float, redshift: float) -> float:
    """Convert luminosity distance to angular-diameter distance via Etherington (1933).

    Exact inverse of :func:`etherington_dl_from_da_mpc`:

    .. math::

        D_A(z) = \\frac{D_L(z)}{(1 + z)^2}

    Parameters
    ----------
    d_l_mpc : float
        Luminosity distance :math:`D_L` in Mpc (:math:`\\ge 0`).
    redshift : float
        Cosmological redshift :math:`z \\ge 0`.

    Returns
    -------
    float
        Angular-diameter distance :math:`D_A` in Mpc.
    """
    d_l = _require_non_negative_float(d_l_mpc, "d_l_mpc")
    z = _require_non_negative_float(redshift, "redshift")
    one_plus_z = 1.0 + z
    return d_l / (one_plus_z * one_plus_z)


def distance_duality_eta(d_l_mpc: float, d_a_mpc: float, redshift: float) -> float:
    """Compute the Etherington distance-duality violation diagnostic :math:`\\eta_{\\rm DDR}`.

    .. math::

        \\eta_{\\rm DDR}(z) = \\frac{D_L(z)}{(1 + z)^2 D_A(z)}

    In any metric theory of gravity with photon-number conservation along null
    geodesics (Etherington 1933; Ellis 2007), :math:`\\eta_{\\rm DDR} = 1`
    identically at all redshifts.

    Parameters
    ----------
    d_l_mpc : float
        Observed luminosity distance :math:`D_L` in Mpc (:math:`> 0`).
    d_a_mpc : float
        Observed angular-diameter distance :math:`D_A` in Mpc (:math:`> 0`).
    redshift : float
        Cosmological redshift :math:`z \\ge 0`.

    Returns
    -------
    float
        Dimensionless distance-duality ratio :math:`\\eta_{\\rm DDR}`.
    """
    d_l = _require_positive_float(d_l_mpc, "d_l_mpc")
    d_a = _require_positive_float(d_a_mpc, "d_a_mpc")
    z = _require_non_negative_float(redshift, "redshift")
    one_plus_z = 1.0 + z
    return d_l / ((one_plus_z * one_plus_z) * d_a)


def transverse_comoving_distance_mpc(
    d_c_mpc: float,
    *,
    omega_k: float = PLANCK18_OMEGA_K,
    h0_kms_mpc: float = PLANCK18_H0_KMS_MPC,
) -> float:
    """Compute transverse comoving distance :math:`D_M` from line-of-sight :math:`D_C`.

    Implements Hogg (1999, Eq. 16) across all three FLRW spatial geometries:

    .. math::

        D_M = \\begin{cases}
            \\dfrac{D_H}{\\sqrt{\\Omega_k}} \\sinh\\!\\left(\\sqrt{\\Omega_k}\\,\\dfrac{D_C}{D_H}\\right), & \\Omega_k > 0, \\\\[8pt]
            D_C, & \\Omega_k = 0, \\\\[6pt]
            \\dfrac{D_H}{\\sqrt{|\\Omega_k|}} \\sin\\!\\left(\\sqrt{|\\Omega_k|}\\,\\dfrac{D_C}{D_H}\\right), & \\Omega_k < 0,
        \\end{cases}

    where :math:`D_H = c / H_0`. For near-flat regimes with
    :math:`|\\Omega_k| (D_C / D_H)^2 < 10^{-8}` (:data:`CURVATURE_TAYLOR_THRESHOLD`),
    evaluates the smooth Taylor series
    :math:`D_M = D_C (1 + \\frac{1}{6} u + \\frac{1}{120} u^2)` with
    :math:`u = \\Omega_k (D_C / D_H)^2`, ensuring machine-precision continuity
    and zero catastrophic cancellation around :math:`\\Omega_k = 0`.

    Parameters
    ----------
    d_c_mpc : float
        Line-of-sight comoving distance :math:`D_C` in Mpc (:math:`\\ge 0`).
    omega_k : float, optional
        Spatial curvature density parameter :math:`\\Omega_k`. Defaults to
        ``0.0`` (spatially flat).
    h0_kms_mpc : float, optional
        Hubble constant :math:`H_0` in km s^-1 Mpc^-1. Defaults to Planck 2018
        (:data:`PLANCK18_H0_KMS_MPC` = 67.66).

    Returns
    -------
    float
        Transverse comoving distance :math:`D_M` in Mpc.

    Raises
    ------
    ValueError
        If inputs are invalid or if the hyperbolic branch overflows floating-point
        range.
    """
    d_c = _require_non_negative_float(d_c_mpc, "d_c_mpc")
    ok = _require_finite_float(omega_k, "omega_k")
    d_h = hubble_distance_mpc(h0_kms_mpc)

    if d_c == 0.0 or ok == 0.0:
        return d_c

    x = d_c / d_h
    u = ok * x * x
    if abs(u) < CURVATURE_TAYLOR_THRESHOLD:
        return d_c * (1.0 + u / 6.0 + (u * u) / 120.0)

    if ok > 0.0:
        sqrt_ok = math.sqrt(ok)
        arg = sqrt_ok * x
        try:
            dm = (d_h / sqrt_ok) * math.sinh(arg)
        except OverflowError as exc:
            raise ValueError(
                f"transverse_comoving_distance_mpc overflowed for omega_k={ok!r}, d_c_mpc={d_c!r}"
            ) from exc
        if not math.isfinite(dm):
            raise ValueError(
                f"transverse_comoving_distance_mpc produced non-finite result for "
                f"omega_k={ok!r}, d_c_mpc={d_c!r}"
            )
        return dm

    sqrt_abs_ok = math.sqrt(-ok)
    return (d_h / sqrt_abs_ok) * math.sin(sqrt_abs_ok * x)


def differential_comoving_volume_mpc3_sr(
    redshift: float,
    d_m_mpc: float,
    *,
    h0_kms_mpc: float = PLANCK18_H0_KMS_MPC,
    omega_m: float = PLANCK18_OMEGA_M,
    omega_lambda: float = PLANCK18_OMEGA_LAMBDA,
) -> float:
    """Compute the differential comoving volume :math:`dV_c / (dz\\,d\\Omega)` [Mpc^3 sr^-1].

    Implements Hogg (1999, Eq. 28):

    .. math::

        \\frac{dV_c}{dz\\,d\\Omega} = D_H \\frac{D_M(z)^2}{E(z)}

    where :math:`D_H = c / H_0` and
    :math:`E(z) = \\sqrt{\\Omega_m (1 + z)^3 + \\Omega_k (1 + z)^2 + \\Omega_\\Lambda}`
    with :math:`\\Omega_k = 1 - \\Omega_m - \\Omega_\\Lambda`.

    Parameters
    ----------
    redshift : float
        Cosmological redshift :math:`z \\ge 0`.
    d_m_mpc : float
        Transverse comoving distance :math:`D_M(z)` in Mpc (:math:`\\ge 0`).
    h0_kms_mpc : float, optional
        Hubble constant :math:`H_0` in km s^-1 Mpc^-1 (default: Planck 2018).
    omega_m : float, optional
        Matter density parameter :math:`\\Omega_m \\ge 0` (default: Planck 2018).
    omega_lambda : float, optional
        Dark-energy density parameter :math:`\\Omega_\\Lambda` (default: Planck 2018).

    Returns
    -------
    float
        Differential comoving volume per unit redshift per steradian
        [:math:`\\mathrm{Mpc}^3\\,\\mathrm{sr}^{-1}`].
    """
    d_m = _require_non_negative_float(d_m_mpc, "d_m_mpc")
    d_h = hubble_distance_mpc(h0_kms_mpc)
    e_z = dimensionless_hubble_e(
        redshift,
        omega_m=omega_m,
        omega_lambda=omega_lambda,
    )
    return d_h * (d_m * d_m) / e_z


def differential_comoving_volume_mpc3_deg2(
    redshift: float,
    d_m_mpc: float,
    *,
    h0_kms_mpc: float = PLANCK18_H0_KMS_MPC,
    omega_m: float = PLANCK18_OMEGA_M,
    omega_lambda: float = PLANCK18_OMEGA_LAMBDA,
) -> float:
    """Compute the differential comoving volume :math:`dV_c / (dz\\,d\\Omega)` [Mpc^3 deg^-2].

    Converts :func:`differential_comoving_volume_mpc3_sr` from steradians to
    square degrees by multiplying by :math:`(\\pi / 180)^2` (:data:`SR_PER_DEG2`).

    Parameters
    ----------
    redshift : float
        Cosmological redshift :math:`z \\ge 0`.
    d_m_mpc : float
        Transverse comoving distance :math:`D_M(z)` in Mpc (:math:`\\ge 0`).
    h0_kms_mpc : float, optional
        Hubble constant :math:`H_0` in km s^-1 Mpc^-1 (default: Planck 2018).
    omega_m : float, optional
        Matter density parameter :math:`\\Omega_m \\ge 0` (default: Planck 2018).
    omega_lambda : float, optional
        Dark-energy density parameter :math:`\\Omega_\\Lambda` (default: Planck 2018).

    Returns
    -------
    float
        Differential comoving volume per unit redshift per square degree
        [:math:`\\mathrm{Mpc}^3\\,\\mathrm{deg}^{-2}`].
    """
    dv_sr = differential_comoving_volume_mpc3_sr(
        redshift,
        d_m_mpc,
        h0_kms_mpc=h0_kms_mpc,
        omega_m=omega_m,
        omega_lambda=omega_lambda,
    )
    return dv_sr * SR_PER_DEG2


def distance_modulus_from_dl_mpc(d_l_mpc: float) -> float:
    """Compute the bolometric distance modulus :math:`\\mu` [mag] from :math:`D_L` [Mpc].

    Implements Hogg (1999, Eq. 25):

    .. math::

        \\mu = 5 \\log_{10}\\!\\left(\\frac{D_L}{\\mathrm{Mpc}}\\right) + 25

    Yields exact ``0.0`` at :math:`D_L = 10\\,\\mathrm{pc} = 10^{-5}\\,\\mathrm{Mpc}`
    and exact ``25.0`` at :math:`D_L = 1\\,\\mathrm{Mpc}`.

    Parameters
    ----------
    d_l_mpc : float
        Luminosity distance :math:`D_L` in Mpc (:math:`> 0`).

    Returns
    -------
    float
        Distance modulus :math:`\\mu = m - M` in magnitudes.
    """
    d_l = _require_positive_float(d_l_mpc, "d_l_mpc")
    return 5.0 * math.log10(d_l) + 25.0


def dl_mpc_from_distance_modulus(mu_mag: float) -> float:
    """Compute luminosity distance :math:`D_L` [Mpc] from distance modulus :math:`\\mu` [mag].

    Exact inverse of :func:`distance_modulus_from_dl_mpc`:

    .. math::

        D_L = 10^{(\\mu - 25) / 5}\\,\\mathrm{Mpc}

    Parameters
    ----------
    mu_mag : float
        Distance modulus :math:`\\mu = m - M` in magnitudes (finite real number).

    Returns
    -------
    float
        Luminosity distance :math:`D_L` in Mpc.

    Raises
    ------
    ValueError
        If ``mu_mag`` is non-finite or overflows floating-point exponentiation.
    """
    mu = _require_finite_float(mu_mag, "mu_mag")
    exponent = (mu - 25.0) / 5.0
    try:
        d_l = math.pow(10.0, exponent)
    except OverflowError as exc:
        raise ValueError(
            f"dl_mpc_from_distance_modulus overflowed for mu_mag={mu!r}"
        ) from exc
    if not math.isfinite(d_l) or d_l <= 0.0:
        raise ValueError(
            f"dl_mpc_from_distance_modulus underflowed or overflowed for mu_mag={mu!r}"
        )
    return d_l


def cosmological_time_dilation(dt_rest: float, redshift: float) -> float:
    """Compute observed-frame duration from rest-frame duration via cosmological time dilation.

    .. math::

        \\Delta t_{\\rm obs} = (1 + z)\\,\\Delta t_{\\rm rest}

    Applies to any consistent time unit (seconds, days, years) for supernova
    light curves, GRB durations, and quasar variability.

    Parameters
    ----------
    dt_rest : float
        Rest-frame time interval :math:`\\Delta t_{\\rm rest} \\ge 0`.
    redshift : float
        Cosmological redshift :math:`z \\ge 0`.

    Returns
    -------
    float
        Observed-frame time interval :math:`\\Delta t_{\\rm obs}` in the same units
        as ``dt_rest``.
    """
    dt = _require_non_negative_float(dt_rest, "dt_rest")
    z = _require_non_negative_float(redshift, "redshift")
    return (1.0 + z) * dt


def evaluate_distance_duality(
    d_l_mpc: float,
    d_a_mpc: float,
    redshift: float,
) -> DistanceDualityDiagnostic:
    """Evaluate Etherington distance-duality consistency for an observed distance pair.

    Parameters
    ----------
    d_l_mpc : float
        Observed luminosity distance :math:`D_L` in Mpc (:math:`> 0`).
    d_a_mpc : float
        Observed angular-diameter distance :math:`D_A` in Mpc (:math:`> 0`).
    redshift : float
        Cosmological redshift :math:`z \\ge 0`.

    Returns
    -------
    DistanceDualityDiagnostic
        Frozen diagnostic bundle with predicted distances, :math:`\\eta_{\\rm DDR}`,
        fractional deviation :math:`\\eta_{\\rm DDR} - 1`, and distance modulus.
    """
    d_l = _require_positive_float(d_l_mpc, "d_l_mpc")
    d_a = _require_positive_float(d_a_mpc, "d_a_mpc")
    z = _require_non_negative_float(redshift, "redshift")

    d_l_exp = etherington_dl_from_da_mpc(d_a, z)
    d_a_exp = etherington_da_from_dl_mpc(d_l, z)
    eta = distance_duality_eta(d_l, d_a, z)
    mu = distance_modulus_from_dl_mpc(d_l)
    return DistanceDualityDiagnostic(
        redshift=z,
        d_l_mpc=d_l,
        d_a_mpc=d_a,
        d_l_expected_mpc=d_l_exp,
        d_a_expected_mpc=d_a_exp,
        eta_ddr=eta,
        delta_eta=eta - 1.0,
        distance_modulus_mag=mu,
    )


def distance_duality_snapshot(
    redshift: float,
    d_c_mpc: float,
    *,
    h0_kms_mpc: float = PLANCK18_H0_KMS_MPC,
    omega_m: float = PLANCK18_OMEGA_M,
    omega_lambda: float = PLANCK18_OMEGA_LAMBDA,
) -> DistanceDualitySnapshot:
    """Build a self-consistent distance and differential volume snapshot at redshift *z*.

    Given a line-of-sight comoving distance :math:`D_C(z)` and background
    cosmology :math:`(H_0, \\Omega_m, \\Omega_\\Lambda)` with
    :math:`\\Omega_k = 1 - \\Omega_m - \\Omega_\\Lambda`, derives:

    - :math:`D_M(z)` via :func:`transverse_comoving_distance_mpc`,
    - :math:`D_A(z) = D_M(z) / (1 + z)`,
    - :math:`D_L(z) = (1 + z)^2 D_A(z)` via :func:`etherington_dl_from_da_mpc`,
    - :math:`\\mu(z)` via :func:`distance_modulus_from_dl_mpc` (when :math:`D_L > 0`),
    - :math:`dV_c / (dz\\,d\\Omega)` in both :math:`\\mathrm{Mpc}^3\\,\\mathrm{sr}^{-1}`
      and :math:`\\mathrm{Mpc}^3\\,\\mathrm{deg}^{-2}`.

    Parameters
    ----------
    redshift : float
        Cosmological redshift :math:`z \\ge 0`.
    d_c_mpc : float
        Line-of-sight comoving distance :math:`D_C(z)` in Mpc (:math:`\\ge 0`).
    h0_kms_mpc : float, optional
        Hubble constant :math:`H_0` in km s^-1 Mpc^-1 (default: Planck 2018).
    omega_m : float, optional
        Matter density parameter :math:`\\Omega_m \\ge 0` (default: Planck 2018).
    omega_lambda : float, optional
        Dark-energy density parameter :math:`\\Omega_\\Lambda` (default: Planck 2018).

    Returns
    -------
    DistanceDualitySnapshot
        Frozen dataclass containing all derived distance and volume quantities.
    """
    z = _require_non_negative_float(redshift, "redshift")
    d_c = _require_non_negative_float(d_c_mpc, "d_c_mpc")
    h0 = _require_positive_float(h0_kms_mpc, "h0_kms_mpc")
    om = _require_non_negative_float(omega_m, "omega_m")
    ol = _require_finite_float(omega_lambda, "omega_lambda")
    ok = 1.0 - (om + ol)

    d_m = transverse_comoving_distance_mpc(d_c, omega_k=ok, h0_kms_mpc=h0)
    if d_m < 0.0:
        raise ValueError(
            f"Transverse comoving distance D_M={d_m!r} is negative (past closed-universe antipode)"
        )
    d_a = d_m / (1.0 + z)
    d_l = etherington_dl_from_da_mpc(d_a, z)
    eta = distance_duality_eta(d_l, d_a, z) if d_a > 0.0 else 1.0
    mu = distance_modulus_from_dl_mpc(d_l) if d_l > 0.0 else None
    dv_sr = differential_comoving_volume_mpc3_sr(
        z,
        d_m,
        h0_kms_mpc=h0,
        omega_m=om,
        omega_lambda=ol,
    )
    dv_deg2 = dv_sr * SR_PER_DEG2

    return DistanceDualitySnapshot(
        redshift=z,
        d_c_mpc=d_c,
        d_m_mpc=d_m,
        d_a_mpc=d_a,
        d_l_mpc=d_l,
        eta_ddr=eta,
        distance_modulus_mag=mu,
        dv_c_dz_dsr_mpc3_sr=dv_sr,
        dv_c_dz_ddeg2_mpc3_deg2=dv_deg2,
        time_dilation_factor=1.0 + z,
        h0_kms_mpc=h0,
        omega_m=om,
        omega_lambda=ol,
        omega_k=ok,
    )
