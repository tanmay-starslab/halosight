"""Pure-Python analytic galactic disk and halo potential utilities for HaloSight.

Zero-dependency, offline utilities implementing canonical analytic galactic
potentials, circular-velocity curves, vertical restoring accelerations, and
closed-form orbital periods without requiring ``astropy`` or ``scipy``:

- **Miyamoto-Nagai axisymmetric disk** (Miyamoto & Nagai 1975, PASJ, 27, 533;
  Binney & Tremaine 2008, Eq. 2.69a): potential :math:`\\Phi(R, z)`, exact
  midplane circular velocity :math:`v_c(R)`, and exact vertical restoring
  acceleration :math:`a_z(R, z) = -\\partial\\Phi/\\partial z`. Reduces exactly
  to a Plummer sphere when :math:`a = 0` and to a Kuzmin razor-thin disk when
  :math:`b = 0`.
- **Cored logarithmic dark-matter halo** (Binney & Tremaine 2008, Section 2.3.2):
  circular velocity :math:`v_c(r) = v_0 r / \\sqrt{r^2 + r_c^2}`, transitioning
  smoothly from solid-body rotation (:math:`r \\ll r_c`) to a flat rotation
  curve (:math:`r \\gg r_c`).
- **Hénon isochrone potential** (Hénon 1959, Ann. d'Astrophys., 22, 126;
  Binney & Tremaine 2008, Eqs. 2.47 & 3.226): spherical potential
  :math:`\\Phi(r) = -G M / (b + \\sqrt{b^2 + r^2})` and exact closed-form radial
  oscillation period :math:`T_r = 2\\pi G M / (-2 E)^{3/2}` in Gyr, which is
  independent of orbital angular momentum :math:`L`.

References
----------
- Binney, J. & Tremaine, S. (2008), *Galactic Dynamics*, 2nd ed., Princeton
  University Press.
- Hénon, M. (1959), Annales d'Astrophysique, 22, 126.
- Miyamoto, M. & Nagai, R. (1975), PASJ, 27, 533.
"""

from __future__ import annotations

import math
import numbers
from typing import Any

__all__ = [
    "G_KPC_KMS2_MSUN",
    "KPC_PER_KMS_TO_GYR",
    "isochrone_potential_kms2",
    "isochrone_radial_period_gyr",
    "logarithmic_halo_v_circ_kms",
    "miyamoto_nagai_midplane_v_circ_kms",
    "miyamoto_nagai_potential_kms2",
    "miyamoto_nagai_vertical_accel_kms2_kpc",
]

#: Gravitational constant G in kpc (km/s)^2 Msun^-1 (IAU 2015 / CODATA),
#: matching ``cgs_client.cosmology_utils.G_KPC_KMS2_MSUN``.
G_KPC_KMS2_MSUN: float = 4.300_917_270_036_28e-6

#: Exact astronomical unit [km] (IAU 2012 Resolution B2).
_AU_KM: float = 149_597_870.7

#: Kiloparsec [km] defined as 10^3 * (648000 / pi) au (IAU 2015 Resolution B2).
_KPC_KM: float = 1.0e3 * (648_000.0 / math.pi) * _AU_KM

#: Exact gigayear [s] (10^9 Julian years of 365.25 * 86400 s, IAU).
_GYR_S: float = 3.155_76e16

#: Conversion factor from kpc / (km s^-1) to Gyr (~0.97779222168 Gyr).
KPC_PER_KMS_TO_GYR: float = _KPC_KM / _GYR_S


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


def _validate_negative(value: float, name: str) -> float:
    out = _require_finite_float(value, name)
    if out >= 0.0:
        raise ValueError(f"{name} must be strictly negative (bound orbit), got {value!r}")
    return out


def _validate_miyamoto_nagai_scales(a_kpc: float, b_kpc: float) -> tuple[float, float]:
    a = _validate_non_negative(a_kpc, "a_kpc")
    b = _validate_non_negative(b_kpc, "b_kpc")
    if a + b <= 0.0:
        raise ValueError("at least one of a_kpc or b_kpc must be strictly positive")
    return a, b


# ---------------------------------------------------------------------------
# Miyamoto-Nagai axisymmetric disk potential (Miyamoto & Nagai 1975)
# ---------------------------------------------------------------------------


def miyamoto_nagai_potential_kms2(
    r_cyl_kpc: float,
    z_kpc: float,
    m_disk_msun: float,
    a_kpc: float,
    b_kpc: float,
) -> float:
    """Miyamoto-Nagai gravitational potential :math:`\\Phi(R, z)` in :math:`(\\mathrm{km/s})^2`.

    Implements Miyamoto & Nagai (1975, PASJ, 27, 533) / Binney & Tremaine
    (2008, Eq. 2.69a):

    .. math::
        \\Phi(R, z) = -\\frac{G M}{\\sqrt{R^2 + \\left(a + \\sqrt{z^2 + b^2}\\right)^2}}

    Limiting cases:

    - :math:`a = 0, b > 0`: Plummer sphere with scale radius :math:`b`.
    - :math:`a > 0, b = 0`: Kuzmin razor-thin disk with scale length :math:`a`.

    Parameters
    ----------
    r_cyl_kpc:
        Cylindrical galactocentric radius :math:`R \\ge 0` [kpc].
    z_kpc:
        Height above the disk midplane :math:`z \\in \\mathbb{R}` [kpc].
    m_disk_msun:
        Total disk mass :math:`M > 0` [:math:`M_\\odot`].
    a_kpc:
        Radial scale length :math:`a \\ge 0` [kpc] (with :math:`a + b > 0`).
    b_kpc:
        Vertical scale height :math:`b \\ge 0` [kpc] (with :math:`a + b > 0`).

    Returns
    -------
    float
        Gravitational potential :math:`\\Phi(R, z) < 0` [:math:`(\\mathrm{km/s})^2`].
    """
    r_cyl = _validate_non_negative(r_cyl_kpc, "r_cyl_kpc")
    z = _require_finite_float(z_kpc, "z_kpc")
    m_disk = _validate_positive(m_disk_msun, "m_disk_msun")
    a, b = _validate_miyamoto_nagai_scales(a_kpc, b_kpc)

    zeta = math.hypot(z, b)
    denom = math.hypot(r_cyl, a + zeta)
    return -(G_KPC_KMS2_MSUN * m_disk) / denom


def miyamoto_nagai_midplane_v_circ_kms(
    r_cyl_kpc: float,
    m_disk_msun: float,
    a_kpc: float,
    b_kpc: float,
) -> float:
    """Exact midplane (:math:`z = 0`) circular velocity :math:`v_c(R)` in km s^-1.

    Derived from :math:`v_c^2(R) = R\\,\\partial\\Phi/\\partial R|_{z=0}` for the
    Miyamoto-Nagai potential:

    .. math::
        v_c(R) = R \\sqrt{\\frac{G M}{\\left[R^2 + (a + b)^2\\right]^{3/2}}}

    Parameters
    ----------
    r_cyl_kpc:
        Cylindrical galactocentric radius :math:`R \\ge 0` [kpc].
    m_disk_msun:
        Total disk mass :math:`M > 0` [:math:`M_\\odot`].
    a_kpc:
        Radial scale length :math:`a \\ge 0` [kpc] (with :math:`a + b > 0`).
    b_kpc:
        Vertical scale height :math:`b \\ge 0` [kpc] (with :math:`a + b > 0`).

    Returns
    -------
    float
        Midplane circular velocity :math:`v_c(R) \\ge 0` [km s^-1].
    """
    r_cyl = _validate_non_negative(r_cyl_kpc, "r_cyl_kpc")
    m_disk = _validate_positive(m_disk_msun, "m_disk_msun")
    a, b = _validate_miyamoto_nagai_scales(a_kpc, b_kpc)

    if r_cyl == 0.0:
        return 0.0

    scale = math.hypot(r_cyl, a + b)
    return (r_cyl / scale) * math.sqrt((G_KPC_KMS2_MSUN * m_disk) / scale)


def miyamoto_nagai_vertical_accel_kms2_kpc(
    r_cyl_kpc: float,
    z_kpc: float,
    m_disk_msun: float,
    a_kpc: float,
    b_kpc: float,
) -> float:
    """Exact vertical restoring acceleration :math:`a_z = -\\partial\\Phi/\\partial z`.

    Computes the vertical component of the gravitational acceleration in
    :math:`(\\mathrm{km/s})^2\\,\\mathrm{kpc}^{-1}`:

    .. math::
        a_z(R, z) = -\\frac{G M \\left(a + \\sqrt{z^2 + b^2}\\right) z}
        {\\left[R^2 + \\left(a + \\sqrt{z^2 + b^2}\\right)^2\\right]^{3/2}
        \\sqrt{z^2 + b^2}}

    The acceleration is strictly odd in :math:`z` (:math:`a_z(R, -z) = -a_z(R, z)`),
    directed back toward the midplane (:math:`a_z < 0` for :math:`z > 0`), and
    vanishes at :math:`z = 0`. In the Kuzmin razor-thin disk limit (:math:`b = 0`),
    :math:`a_z` has a jump discontinuity across :math:`z = 0` and evaluates to
    ``0.0`` at :math:`z = 0` by symmetry.

    Parameters
    ----------
    r_cyl_kpc:
        Cylindrical galactocentric radius :math:`R \\ge 0` [kpc].
    z_kpc:
        Height above the disk midplane :math:`z \\in \\mathbb{R}` [kpc].
    m_disk_msun:
        Total disk mass :math:`M > 0` [:math:`M_\\odot`].
    a_kpc:
        Radial scale length :math:`a \\ge 0` [kpc] (with :math:`a + b > 0`).
    b_kpc:
        Vertical scale height :math:`b \\ge 0` [kpc] (with :math:`a + b > 0`).

    Returns
    -------
    float
        Vertical acceleration :math:`a_z(R, z)` [:math:`(\\mathrm{km/s})^2\\,\\mathrm{kpc}^{-1}`].
    """
    r_cyl = _validate_non_negative(r_cyl_kpc, "r_cyl_kpc")
    z = _require_finite_float(z_kpc, "z_kpc")
    m_disk = _validate_positive(m_disk_msun, "m_disk_msun")
    a, b = _validate_miyamoto_nagai_scales(a_kpc, b_kpc)

    if z == 0.0:
        return 0.0

    zeta = math.hypot(z, b)
    a_plus_zeta = a + zeta
    denom = math.hypot(r_cyl, a_plus_zeta)
    return -(((G_KPC_KMS2_MSUN * m_disk) / denom) / denom) * (a_plus_zeta / denom) * (z / zeta)


# ---------------------------------------------------------------------------
# Cored logarithmic dark-matter halo (Binney & Tremaine 2008)
# ---------------------------------------------------------------------------


def logarithmic_halo_v_circ_kms(
    r_kpc: float,
    v_0_kms: float,
    r_core_kpc: float,
) -> float:
    """Circular velocity :math:`v_c(r)` of a spherical cored logarithmic halo.

    Implements Binney & Tremaine (2008, Section 2.3.2) for the potential
    :math:`\\Phi(r) = \\tfrac{1}{2} v_0^2 \\ln(r_c^2 + r^2)`:

    .. math::
        v_c(r) = v_0 \\frac{r}{\\sqrt{r^2 + r_c^2}}

    Asymptotically flat (:math:`v_c \\to v_0`) at :math:`r \\gg r_c` and linear
    solid-body (:math:`v_c \\approx v_0 r / r_c`) at :math:`r \\ll r_c`.

    Parameters
    ----------
    r_kpc:
        Galactocentric spherical radius :math:`r \\ge 0` [kpc].
    v_0_kms:
        Asymptotic circular velocity :math:`v_0 > 0` [km s^-1].
    r_core_kpc:
        Halo core radius :math:`r_c > 0` [kpc].

    Returns
    -------
    float
        Circular velocity :math:`v_c(r) \\ge 0` [km s^-1].
    """
    r = _validate_non_negative(r_kpc, "r_kpc")
    v_0 = _validate_positive(v_0_kms, "v_0_kms")
    r_core = _validate_positive(r_core_kpc, "r_core_kpc")

    if r == 0.0:
        return 0.0

    return v_0 * (r / math.hypot(r, r_core))


# ---------------------------------------------------------------------------
# Hénon isochrone potential & radial period (Hénon 1959; Binney & Tremaine 2008)
# ---------------------------------------------------------------------------


def isochrone_potential_kms2(
    r_kpc: float,
    m_total_msun: float,
    b_kpc: float,
) -> float:
    """Hénon (1959) spherical isochrone potential :math:`\\Phi(r)` in :math:`(\\mathrm{km/s})^2`.

    Implements Hénon (1959, Ann. d'Astrophys., 22, 126) / Binney & Tremaine
    (2008, Eq. 2.47):

    .. math::
        \\Phi(r) = -\\frac{G M}{b + \\sqrt{b^2 + r^2}}

    Approaches the Kepler point-mass potential :math:`-G M / r` in the limit
    :math:`b \\to 0` (or :math:`r \\gg b`), and has a finite central well depth
    :math:`\\Phi(0) = -G M / (2 b)`.

    Parameters
    ----------
    r_kpc:
        Galactocentric spherical radius :math:`r \\ge 0` [kpc].
    m_total_msun:
        Total system mass :math:`M > 0` [:math:`M_\\odot`].
    b_kpc:
        Isochrone scale radius :math:`b > 0` [kpc].

    Returns
    -------
    float
        Gravitational potential :math:`\\Phi(r) < 0` [:math:`(\\mathrm{km/s})^2`].
    """
    r = _validate_non_negative(r_kpc, "r_kpc")
    m_total = _validate_positive(m_total_msun, "m_total_msun")
    b = _validate_positive(b_kpc, "b_kpc")

    return -(G_KPC_KMS2_MSUN * m_total) / (b + math.hypot(b, r))


def isochrone_radial_period_gyr(
    energy_kms2: float,
    m_total_msun: float,
) -> float:
    """Exact radial oscillation period :math:`T_r` of a bound isochrone orbit in Gyr.

    Implements Hénon (1959) / Binney & Tremaine (2008, Eq. 3.226):

    .. math::
        T_r = \\frac{2\\pi G M}{(-2 E)^{3/2}}

    Remarkably, :math:`T_r` depends solely on specific orbital energy :math:`E < 0`
    and total mass :math:`M` — it is independent of orbital angular momentum
    :math:`L` and scale radius :math:`b` (provided :math:`E \\ge \\Phi(0) = -G M / (2 b)`).

    Parameters
    ----------
    energy_kms2:
        Specific orbital energy :math:`E < 0` [:math:`(\\mathrm{km/s})^2`].
    m_total_msun:
        Total system mass :math:`M > 0` [:math:`M_\\odot`].

    Returns
    -------
    float
        Radial oscillation period :math:`T_r > 0` [Gyr].
    """
    energy = _validate_negative(energy_kms2, "energy_kms2")
    m_total = _validate_positive(m_total_msun, "m_total_msun")

    neg_two_e = -2.0 * energy
    v_scale = math.sqrt(neg_two_e)
    t_kpc_per_kms = ((2.0 * math.pi * G_KPC_KMS2_MSUN * m_total) / neg_two_e) / v_scale
    return t_kpc_per_kms * KPC_PER_KMS_TO_GYR
