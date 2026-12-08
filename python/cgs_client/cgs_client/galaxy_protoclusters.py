"""Pure-Python high-z galaxy protocluster and spherical top-hat collapse physics.

Zero-dependency, offline utilities for Einstein-de Sitter spherical top-hat
collapse invariants, Steidel et al. (1998) redshift-space protocluster matter
overdensity and peculiar-velocity compression factors, enclosed comoving
descendant mass, comoving Lagrangian radius, and Chiang, Overzier & Gebhardt
(2013) ``z = 0`` cluster descendant classification without requiring ``astropy``
or ``scipy``.

References
----------
- Peebles, P. J. E. (1980), *The Large-Scale Structure of the Universe*
  (Princeton University Press; spherical top-hat collapse invariants
  :math:`\\delta_{\\mathrm{lin,ta}}`, :math:`\\Delta_{\\mathrm{ta}}`,
  :math:`\\delta_c`, and :math:`\\Delta_{\\mathrm{vir}}`).
- Steidel, C. C., Adelberger, K. L., Dickinson, M., Giavalisco, M., Pettini,
  M., & Kellogg, M. (1998), ApJ, 492, 428 (Eqs. 3-5: redshift-space galaxy
  overdensity to matter overdensity conversion, peculiar-velocity volume
  compression factor :math:`C`, and enclosed protocluster mass).
- Chiang, Y.-K., Overzier, R., & Gebhardt, K. (2013), ApJ, 779, 127
  (protocluster evolutionary tracks, Lagrangian radii, and canonical ``z = 0``
  descendant mass classes: Fornax-like, Virgo-like, and Coma-like clusters).
- Muldrew, S. I., Hatch, N. A., & Cooke, E. A. (2015), MNRAS, 452, 2528
  (spatial extent and mass evolution of high-redshift galaxy protoclusters).
- Overzier, R. A. (2016), A&ARv, 24, 14 (comprehensive review of galaxy
  protoclusters and spherical collapse estimators).
"""

from __future__ import annotations

import math
from dataclasses import dataclass
from typing import Any

__all__ = [
    "COMA_MASS_THRESHOLD_MSUN",
    "DEFAULT_RHO_M0_MSUN_MPC3",
    "FORNAX_MASS_THRESHOLD_MSUN",
    "GROWTH_INDEX_GAMMA",
    "VIRGO_MASS_THRESHOLD_MSUN",
    "SphericalCollapseConstants",
    "classify_protocluster_descendant",
    "matter_overdensity_from_galaxy",
    "protocluster_enclosed_mass_msun",
    "protocluster_lagrangian_radius_cmpc",
    "spherical_collapse_constants",
    "steidel98_rsd_compression_c",
]

#: Default present-day mean comoving matter density :math:`\\bar{\\rho}_{m,0}`
#: in :math:`M_\\odot\\,\\mathrm{cMpc}^{-3}` (Planck-like cosmology:
#: :math:`\\Omega_{m,0} \\approx 0.31`, :math:`h \\approx 0.677`).
DEFAULT_RHO_M0_MSUN_MPC3: float = 3.95e10

#: Linear growth-rate index :math:`\\gamma` in
#: :math:`f(\\Omega_m) \\approx \\Omega_m^{\\gamma}` (Linder 2005).
GROWTH_INDEX_GAMMA: float = 0.55

#: Chiang et al. (2013) ``z = 0`` mass threshold for Coma-like clusters [:math:`M_\\odot`].
COMA_MASS_THRESHOLD_MSUN: float = 1.0e15

#: Chiang et al. (2013) ``z = 0`` mass threshold for Virgo-like clusters [:math:`M_\\odot`].
VIRGO_MASS_THRESHOLD_MSUN: float = 3.0e14

#: Chiang et al. (2013) ``z = 0`` mass threshold for Fornax-like clusters [:math:`M_\\odot`].
FORNAX_MASS_THRESHOLD_MSUN: float = 1.0e14


@dataclass(frozen=True)
class SphericalCollapseConstants:
    """Exact Einstein-de Sitter spherical top-hat collapse invariants.

    All four dimensionless thresholds follow analytically from the parametric
    cycloid solution of a spherical top-hat perturbation in an Einstein-de
    Sitter universe (Peebles 1980; Overzier 2016).

    Attributes
    ----------
    delta_lin_turnaround : float
        Linearly extrapolated overdensity at maximum expansion (turnaround),
        :math:`\\delta_{\\mathrm{lin,ta}} = \\frac{3}{5}\\left(\\frac{3\\pi}{4}\\right)^{2/3}
        \\approx 1.06241`.
    delta_nl_turnaround : float
        Nonlinear overdensity ratio :math:`\\rho_{\\mathrm{ta}} / \\bar{\\rho}` at
        turnaround, :math:`\\Delta_{\\mathrm{ta}} = \\frac{9\\pi^2}{16} \\approx 5.55165`.
    delta_c : float
        Linearly extrapolated collapse threshold,
        :math:`\\delta_c = \\frac{3}{5}\\left(\\frac{3\\pi}{2}\\right)^{2/3}
        = \\frac{3(12\\pi)^{2/3}}{20} \\approx 1.68647`.
    delta_vir : float
        Virialized overdensity ratio :math:`\\rho_{\\mathrm{vir}} / \\bar{\\rho}` at
        collapse, :math:`\\Delta_{\\mathrm{vir}} = 18\\pi^2 \\approx 177.653`.
    """

    delta_lin_turnaround: float
    delta_nl_turnaround: float
    delta_c: float
    delta_vir: float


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


def _validate_overdensity(value: float, name: str) -> float:
    out = _require_finite_float(value, name)
    if out <= -1.0:
        raise ValueError(f"{name} must be strictly greater than -1.0, got {value!r}")
    return out


def _validate_unit_interval_open_left(value: float, name: str) -> float:
    out = _require_finite_float(value, name)
    if out <= 0.0 or out > 1.0:
        raise ValueError(f"{name} must lie in (0, 1], got {value!r}")
    return out


def spherical_collapse_constants() -> SphericalCollapseConstants:
    """Return exact Einstein-de Sitter spherical top-hat collapse invariants.

    Computes the four canonical dimensionless thresholds from Peebles (1980)
    and Overzier (2016):

    .. math::
        \\delta_{\\mathrm{lin,ta}} = \\frac{3}{5}\\left(\\frac{3\\pi}{4}\\right)^{2/3},
        \\qquad
        \\Delta_{\\mathrm{ta}} = \\frac{9\\pi^2}{16},
        \\qquad
        \\delta_c = \\frac{3}{5}\\left(\\frac{3\\pi}{2}\\right)^{2/3},
        \\qquad
        \\Delta_{\\mathrm{vir}} = 18\\pi^2

    Returns
    -------
    SphericalCollapseConstants
        Frozen dataclass containing ``delta_lin_turnaround``,
        ``delta_nl_turnaround``, ``delta_c``, and ``delta_vir``.
    """
    delta_lin_ta = (3.0 / 5.0) * ((3.0 * math.pi / 4.0) ** (2.0 / 3.0))
    delta_nl_ta = (9.0 * (math.pi**2)) / 16.0
    delta_c = (3.0 / 5.0) * ((3.0 * math.pi / 2.0) ** (2.0 / 3.0))
    delta_vir = 18.0 * (math.pi**2)
    return SphericalCollapseConstants(
        delta_lin_turnaround=delta_lin_ta,
        delta_nl_turnaround=delta_nl_ta,
        delta_c=delta_c,
        delta_vir=delta_vir,
    )


def matter_overdensity_from_galaxy(
    delta_gal: float,
    linear_bias: float,
    *,
    rsd_compression_c: float = 1.0,
) -> float:
    """Convert observed galaxy overdensity to underlying matter overdensity.

    Uses the Steidel et al. (1998, ApJ 492, 428, Eq. 3) redshift-space relation
    accounting for linear galaxy bias :math:`b` and peculiar-velocity volume
    compression :math:`C = V_{\\mathrm{app}} / V_{\\mathrm{true}} \\in (0, 1]`:

    .. math::
        1 + b\\,\\delta_m = C\\,(1 + \\delta_{\\mathrm{gal}})
        \\quad\\Longrightarrow\\quad
        \\delta_m = \\frac{C\\,(1 + \\delta_{\\mathrm{gal}}) - 1}{b}

    When ``rsd_compression_c == 1.0`` (no redshift-space compression), this
    reduces identically to :math:`\\delta_m = \\delta_{\\mathrm{gal}} / b`.

    Parameters
    ----------
    delta_gal : float
        Observed galaxy number overdensity :math:`\\delta_{\\mathrm{gal}} > -1`.
    linear_bias : float
        Linear galaxy bias factor :math:`b > 0`.
    rsd_compression_c : float, optional
        Redshift-space volume compression factor :math:`C \\in (0, 1]`
        (default ``1.0``).

    Returns
    -------
    float
        Inferred matter overdensity :math:`\\delta_m`.
    """
    d_gal = _validate_overdensity(delta_gal, "delta_gal")
    bias = _validate_positive(linear_bias, "linear_bias")
    c_rsd = _validate_unit_interval_open_left(rsd_compression_c, "rsd_compression_c")
    return (c_rsd * d_gal + (c_rsd - 1.0)) / bias


def steidel98_rsd_compression_c(delta_m: float, omega_m_z: float) -> float:
    """Compute the Steidel et al. (1998) redshift-space volume compression factor.

    Evaluates Eq. 5 of Steidel et al. (1998, ApJ 492, 428) for a spherical
    overdensity :math:`\\delta_m` undergoing coherent gravitational infall at
    matter density parameter :math:`\\Omega_m(z)`:

    .. math::
        C = 1 + f(\\Omega_m(z)) \\left[1 - (1 + \\delta_m)^{1/3}\\right],
        \\qquad
        f(\\Omega_m(z)) \\approx \\Omega_m(z)^{0.55}

    For overdense regions (:math:`\\delta_m > 0`), peculiar infall compresses
    the apparent redshift-space volume (:math:`C < 1`); at mean density
    (:math:`\\delta_m = 0`), :math:`C = 1` identically.

    Parameters
    ----------
    delta_m : float
        Matter overdensity :math:`\\delta_m > -1`.
    omega_m_z : float
        Matter density parameter at redshift :math:`z`,
        :math:`\\Omega_m(z) \\in (0, 1]`.

    Returns
    -------
    float
        Redshift-space volume compression factor :math:`C = V_{\\mathrm{app}} / V_{\\mathrm{true}}`.

    Raises
    ------
    ValueError
        If inputs are out of bounds or if ``delta_m`` exceeds the pre-shell-crossing
        regime where the linear-infall approximation yields :math:`C \\le 0`.
    """
    d_m = _validate_overdensity(delta_m, "delta_m")
    om_z = _validate_unit_interval_open_left(omega_m_z, "omega_m_z")
    f_growth = math.pow(om_z, GROWTH_INDEX_GAMMA)
    compression = 1.0 + f_growth * (1.0 - math.pow(1.0 + d_m, 1.0 / 3.0))
    if compression <= 0.0:
        raise ValueError(
            "Steidel et al. (1998) Eq. 5 yields non-positive compression factor "
            f"C={compression!r} for delta_m={delta_m!r}, omega_m_z={omega_m_z!r} "
            "(beyond spherical infall validity)"
        )
    return compression


def protocluster_enclosed_mass_msun(
    comoving_volume_mpc3: float,
    delta_m: float,
    *,
    rho_m0_msun_mpc3: float = DEFAULT_RHO_M0_MSUN_MPC3,
) -> float:
    """Compute the total enclosed descendant mass of a protocluster.

    Evaluates Eq. 4 of Steidel et al. (1998, ApJ 492, 428; see also Chiang,
    Overzier & Gebhardt 2013 and Overzier 2016):

    .. math::
        M_{\\mathrm{tot}} = \\bar{\\rho}_{m,0}\\, V_{\\mathrm{comov}}\\, (1 + \\delta_m)

    Parameters
    ----------
    comoving_volume_mpc3 : float
        True (compression-corrected) comoving volume :math:`V_{\\mathrm{comov}}`
        in :math:`\\mathrm{cMpc}^3` (:math:`> 0`).
    delta_m : float
        Matter overdensity :math:`\\delta_m > -1` within ``comoving_volume_mpc3``.
    rho_m0_msun_mpc3 : float, optional
        Present-day mean comoving matter density :math:`\\bar{\\rho}_{m,0}` in
        :math:`M_\\odot\\,\\mathrm{cMpc}^{-3}` (default ``3.95e10``).

    Returns
    -------
    float
        Total enclosed mass :math:`M_{\\mathrm{tot}}` in :math:`M_\\odot`.
    """
    vol = _validate_positive(comoving_volume_mpc3, "comoving_volume_mpc3")
    d_m = _validate_overdensity(delta_m, "delta_m")
    rho_m0 = _validate_positive(rho_m0_msun_mpc3, "rho_m0_msun_mpc3")
    return rho_m0 * vol * (1.0 + d_m)


def protocluster_lagrangian_radius_cmpc(
    m_descendant_msun: float,
    *,
    rho_m0_msun_mpc3: float = DEFAULT_RHO_M0_MSUN_MPC3,
) -> float:
    """Compute the comoving Lagrangian radius of a cluster descendant mass.

    Evaluates the radius of a sphere enclosing mass :math:`M` at the mean
    comoving matter density :math:`\\bar{\\rho}_{m,0}` (Chiang, Overzier &
    Gebhardt 2013; Muldrew, Hatch & Cooke 2015; Overzier 2016):

    .. math::
        R_L = \\left(\\frac{3 M}{4\\pi \\bar{\\rho}_{m,0}}\\right)^{1/3}

    Typical ``z = 0`` cluster descendants (:math:`10^{14}`--:math:`10^{15}\\,M_\\odot`)
    have comoving Lagrangian radii of roughly :math:`8.5`--:math:`18.2\\,\\mathrm{cMpc}`.

    Parameters
    ----------
    m_descendant_msun : float
        Total ``z = 0`` cluster descendant mass :math:`M` in :math:`M_\\odot`
        (:math:`> 0`).
    rho_m0_msun_mpc3 : float, optional
        Present-day mean comoving matter density :math:`\\bar{\\rho}_{m,0}` in
        :math:`M_\\odot\\,\\mathrm{cMpc}^{-3}` (default ``3.95e10``).

    Returns
    -------
    float
        Comoving Lagrangian radius :math:`R_L` in :math:`\\mathrm{cMpc}`.
    """
    mass = _validate_positive(m_descendant_msun, "m_descendant_msun")
    rho_m0 = _validate_positive(rho_m0_msun_mpc3, "rho_m0_msun_mpc3")
    return math.pow((3.0 * mass) / (4.0 * math.pi * rho_m0), 1.0 / 3.0)


def classify_protocluster_descendant(m_z0_msun: float) -> str:
    """Classify a protocluster by its canonical ``z = 0`` descendant mass.

    Applies the Chiang, Overzier & Gebhardt (2013, ApJ 779, 127) mass-bin
    taxonomy for ``z = 0`` galaxy cluster descendants:

    - ``"coma_like"``: :math:`M_{z=0} \\ge 10^{15}\\,M_\\odot`
    - ``"virgo_like"``: :math:`3 \\times 10^{14} \\le M_{z=0} < 10^{15}\\,M_\\odot`
    - ``"fornax_like"``: :math:`10^{14} \\le M_{z=0} < 3 \\times 10^{14}\\,M_\\odot`
    - ``"group"``: :math:`M_{z=0} < 10^{14}\\,M_\\odot`

    Parameters
    ----------
    m_z0_msun : float
        Descendant halo mass at ``z = 0`` in :math:`M_\\odot` (:math:`> 0`).

    Returns
    -------
    str
        Descendant class label: one of ``"coma_like"``, ``"virgo_like"``,
        ``"fornax_like"``, or ``"group"``.
    """
    mass = _validate_positive(m_z0_msun, "m_z0_msun")
    if mass >= COMA_MASS_THRESHOLD_MSUN:
        return "coma_like"
    if mass >= VIRGO_MASS_THRESHOLD_MSUN:
        return "virgo_like"
    if mass >= FORNAX_MASS_THRESHOLD_MSUN:
        return "fornax_like"
    return "group"
