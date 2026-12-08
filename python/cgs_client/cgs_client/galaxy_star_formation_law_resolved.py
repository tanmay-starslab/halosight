"""Pure-Python spatially resolved galaxy star-formation laws.

Zero-dependency, offline utilities implementing the three canonical spatially
resolved (sub-kpc to kpc-scale) empirical star-formation scaling relations used
in extragalactic radio/millimeter, IFU, and hydrodynamical galaxy-evolution
studies:

1. **Bigiel et al. (2008) / Leroy et al. (2008) linear molecular
   Kennicutt-Schmidt law**:

   .. math::
       \\Sigma_{\\mathrm{SFR}} = \\frac{\\Sigma_{\\mathrm{H_2}}}{t_{\\mathrm{dep,H_2}}}
       \\times 10^{-3}\\,M_\\odot\\,\\mathrm{yr}^{-1}\\,\\mathrm{kpc}^{-2}

   with canonical molecular gas depletion time
   :math:`t_{\\mathrm{dep,H_2}} \\approx 2.0\\,\\mathrm{Gyr}` across nearby
   star-forming disk galaxies (also confirmed on kpc scales by PHANGS-ALMA,
   Sun et al. 2023).

2. **Silk (1997) / Elmegreen (1997) / Kennicutt (1998) dynamical-time
   star-formation law**:

   .. math::
       \\Sigma_{\\mathrm{SFR}} = \\epsilon_{\\mathrm{orb}}
       \\frac{\\Sigma_{\\mathrm{gas}}}{t_{\\mathrm{orb}}}
       \\times 10^{-3}\\,M_\\odot\\,\\mathrm{yr}^{-1}\\,\\mathrm{kpc}^{-2}

   where :math:`t_{\\mathrm{orb}} = 2\\pi R / v_c` is the local circular
   orbital period in Gyr and :math:`\\epsilon_{\\mathrm{orb}} \\approx 0.10`
   is the canonical fraction (:math:`\\approx 10\\%`) of gas converted into
   stars per orbital period.

3. **Shi et al. (2011) extended Kennicutt-Schmidt (eKS) law**:

   .. math::
       \\Sigma_{\\mathrm{SFR}} = 10^{-4.76}\\,\\Sigma_\\star^{0.48}\\,
       \\Sigma_{\\mathrm{gas}}^{1.0}\\,
       M_\\odot\\,\\mathrm{yr}^{-1}\\,\\mathrm{kpc}^{-2}

   capturing the role of the stellar gravitational potential in regulating
   midplane hydrostatic pressure and star formation efficiency in outer disks,
   low-surface-brightness galaxies, and dwarf irregulars.

All surface densities follow standard extragalactic conventions:
:math:`\\Sigma_{\\mathrm{gas}},\\,\\Sigma_{\\mathrm{H_2}},\\,\\Sigma_\\star`
in :math:`M_\\odot\\,\\mathrm{pc}^{-2}` and :math:`\\Sigma_{\\mathrm{SFR}}` in
:math:`M_\\odot\\,\\mathrm{yr}^{-1}\\,\\mathrm{kpc}^{-2}`. Since
:math:`1\\,M_\\odot\\,\\mathrm{pc}^{-2} = 10^6\\,M_\\odot\\,\\mathrm{kpc}^{-2}`
and :math:`1\\,\\mathrm{Gyr} = 10^9\\,\\mathrm{yr}`, the unit conversion factor
between :math:`M_\\odot\\,\\mathrm{pc}^{-2}\\,\\mathrm{Gyr}^{-1}` and
:math:`M_\\odot\\,\\mathrm{yr}^{-1}\\,\\mathrm{kpc}^{-2}` is exact
:math:`10^{-3}`.

References
----------
- Silk, J. (1997), ApJ, 481, 703 (feedback-regulated star formation scaling
  with local galactic dynamical / orbital time).
- Elmegreen, B. G. (1997), RevMexAA (Serie de Conferencias), 6, 165
  (gravitational instability and orbital-timescale star formation law).
- Kennicutt, R. C. (1998), ApJ, 498, 541 (Eq. 7: dynamical-time star formation
  law :math:`\\Sigma_{\\mathrm{SFR}} \\propto \\Sigma_{\\mathrm{gas}} / t_{\\mathrm{orb}}`,
  ~10% gas conversion per orbit).
- Bigiel, F., Leroy, A., Walter, F., Brinks, E., de Blok, W. J. G.,
  Madore, B., & Thornley, M. D. (2008), AJ, 136, 2846 (THINGS + HERACLES
  sub-kpc linear molecular star-formation law,
  :math:`t_{\\mathrm{dep,H_2}} \\approx 2.0\\,\\mathrm{Gyr}`).
- Leroy, A. K., Walter, F., Brinks, E., Bigiel, F., de Blok, W. J. G.,
  Madore, B., & Thornley, M. D. (2008), AJ, 136, 2782 (resolved star formation
  efficiency in nearby galaxies; constant :math:`\\mathrm{SFE}(\\mathrm{H_2})`).
- Shi, Y., Helou, G., Yan, L., Armus, L., Wu, Y., Papovich, C., & Stierwalt, S.
  (2011), ApJ, 733, 87 (Eq. 5: extended Kennicutt-Schmidt law incorporating
  stellar surface density :math:`\\Sigma_\\star^{0.48}`).
- Sun, J., Leroy, A. K., Ostriker, E. C., et al. (2023), ApJ, 945, L19
  (PHANGS-ALMA kpc-scale resolved star-formation scaling relations and
  molecular depletion times).
"""

from __future__ import annotations

import math
from dataclasses import dataclass
from typing import Any

__all__ = [
    "BIGIEL08_DEFAULT_T_DEP_H2_GYR",
    "KPC_PER_KMS_IN_GYR",
    "SHI11_DEFAULT_ALPHA_GAS",
    "SHI11_DEFAULT_ALPHA_STAR",
    "SHI11_DEFAULT_LOG10_NORM",
    "SIGMA_TO_SFR_FACTOR",
    "SILK_ELMEGREEN_DEFAULT_EPS_ORB",
    "Bigiel08MolecularLaw",
    "ResolvedStarFormationSummary",
    "Shi11ExtendedKSLaw",
    "SilkElmegreenLaw",
    "bigiel08_molecular_sigma_sfr",
    "molecular_star_formation_efficiency_per_orbit",
    "orbital_period_gyr",
    "resolved_gas_depletion_time_gyr",
    "shi11_extended_ks_sigma_sfr",
    "silk_elmegreen_sigma_sfr",
]

#: Exact factor converting ``M_sun pc^-2 Gyr^-1`` to ``M_sun yr^-1 kpc^-2``.
#: Equals ``10^6 (pc^2 / kpc^2) / 10^9 (yr / Gyr) = 1e-3``.
SIGMA_TO_SFR_FACTOR: float = 1.0e-3

#: Exact IAU 2012 astronomical unit in meters [m].
_AU_M: float = 149_597_870_700.0

#: Exact IAU 2012 parsec in kilometers: ``(648_000 / pi) * au / 1000`` [km].
_PC_KM: float = (648_000.0 / math.pi) * (_AU_M * 1.0e-3)

#: Exact Julian gigayear in seconds: ``365.25 * 86400 * 1e9`` [s].
_GYR_S: float = 365.25 * 86_400.0 * 1.0e9

#: Exact conversion factor ``(1 kpc) / (1 km s^-1)`` in Gyr (~0.97779222 Gyr).
KPC_PER_KMS_IN_GYR: float = (1.0e3 * _PC_KM) / _GYR_S

#: Canonical Bigiel et al. (2008) / Leroy et al. (2008) molecular depletion time [Gyr].
BIGIEL08_DEFAULT_T_DEP_H2_GYR: float = 2.0

#: Canonical Silk (1997) / Elmegreen (1997) / Kennicutt (1998) efficiency per orbit.
SILK_ELMEGREEN_DEFAULT_EPS_ORB: float = 0.10

#: Canonical Shi et al. (2011, Eq. 5) extended KS log10 normalization.
SHI11_DEFAULT_LOG10_NORM: float = -4.76

#: Canonical Shi et al. (2011, Eq. 5) stellar surface density exponent.
SHI11_DEFAULT_ALPHA_STAR: float = 0.48

#: Canonical Shi et al. (2011, Eq. 5) gas surface density exponent.
SHI11_DEFAULT_ALPHA_GAS: float = 1.0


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


def _validate_nonnegative(value: float, name: str) -> float:
    out = _require_finite_float(value, name)
    if out < 0.0:
        raise ValueError(f"{name} must be non-negative, got {value!r}")
    return out


def _validate_unit_interval_open_left(value: float, name: str) -> float:
    out = _require_finite_float(value, name)
    if out <= 0.0 or out > 1.0:
        raise ValueError(f"{name} must be in (0, 1], got {value!r}")
    return out


def bigiel08_molecular_sigma_sfr(
    sigma_h2_msun_pc2: float,
    *,
    t_dep_h2_gyr: float = BIGIEL08_DEFAULT_T_DEP_H2_GYR,
) -> float:
    """Compute star formation rate surface density from the Bigiel+08 molecular law.

    Evaluates the Bigiel et al. (2008, AJ 136, 2846) and Leroy et al. (2008,
    AJ 136, 2782) linear molecular star-formation relation:

    .. math::
        \\Sigma_{\\mathrm{SFR}} = \\frac{\\Sigma_{\\mathrm{H_2}}}{t_{\\mathrm{dep,H_2}}}
        \\times 10^{-3}\\,M_\\odot\\,\\mathrm{yr}^{-1}\\,\\mathrm{kpc}^{-2}

    Parameters
    ----------
    sigma_h2_msun_pc2 : float
        Molecular gas surface density :math:`\\Sigma_{\\mathrm{H_2}}` in
        :math:`M_\\odot\\,\\mathrm{pc}^{-2}` (:math:`> 0`).
    t_dep_h2_gyr : float, optional
        Molecular gas depletion time :math:`t_{\\mathrm{dep,H_2}}` in Gyr
        (:math:`> 0`). Default is ``2.0`` Gyr (Bigiel et al. 2008; Leroy et al.
        2008; consistent with Sun et al. 2023 PHANGS-ALMA kpc-scale median).

    Returns
    -------
    float
        Star formation rate surface density :math:`\\Sigma_{\\mathrm{SFR}}` in
        :math:`M_\\odot\\,\\mathrm{yr}^{-1}\\,\\mathrm{kpc}^{-2}`.

    Raises
    ------
    ValueError
        If ``sigma_h2_msun_pc2`` or ``t_dep_h2_gyr`` is non-positive,
        non-finite, boolean, or non-numeric.
    """
    sigma_h2 = _validate_positive(sigma_h2_msun_pc2, "sigma_h2_msun_pc2")
    t_dep = _validate_positive(t_dep_h2_gyr, "t_dep_h2_gyr")
    return (sigma_h2 / t_dep) * SIGMA_TO_SFR_FACTOR


def silk_elmegreen_sigma_sfr(
    sigma_gas_msun_pc2: float,
    t_orb_gyr: float,
    *,
    eps_orb: float = SILK_ELMEGREEN_DEFAULT_EPS_ORB,
) -> float:
    """Compute SFR surface density from the Silk-Elmegreen dynamical-time law.

    Evaluates the Silk (1997) / Elmegreen (1997) / Kennicutt (1998, Eq. 7)
    dynamical star-formation relation, in which a fixed fraction
    :math:`\\epsilon_{\\mathrm{orb}}` of the local gas reservoir is converted
    into stars per galactic orbital period:

    .. math::
        \\Sigma_{\\mathrm{SFR}} = \\epsilon_{\\mathrm{orb}}
        \\frac{\\Sigma_{\\mathrm{gas}}}{t_{\\mathrm{orb}}}
        \\times 10^{-3}\\,M_\\odot\\,\\mathrm{yr}^{-1}\\,\\mathrm{kpc}^{-2}

    Parameters
    ----------
    sigma_gas_msun_pc2 : float
        Total (or molecular) gas surface density :math:`\\Sigma_{\\mathrm{gas}}`
        in :math:`M_\\odot\\,\\mathrm{pc}^{-2}` (:math:`> 0`).
    t_orb_gyr : float
        Local circular galactic orbital period :math:`t_{\\mathrm{orb}}` in Gyr
        (:math:`> 0`).
    eps_orb : float, optional
        Dimensionless star formation efficiency per orbital period
        :math:`\\epsilon_{\\mathrm{orb}} \\in (0, 1]`. Default is ``0.10``
        (canonical 10% gas conversion per orbit; Kennicutt 1998).

    Returns
    -------
    float
        Star formation rate surface density :math:`\\Sigma_{\\mathrm{SFR}}` in
        :math:`M_\\odot\\,\\mathrm{yr}^{-1}\\,\\mathrm{kpc}^{-2}`.

    Raises
    ------
    ValueError
        If ``sigma_gas_msun_pc2`` or ``t_orb_gyr`` is non-positive, or if
        ``eps_orb`` is outside ``(0, 1]``, non-finite, boolean, or non-numeric.
    """
    sigma_gas = _validate_positive(sigma_gas_msun_pc2, "sigma_gas_msun_pc2")
    t_orb = _validate_positive(t_orb_gyr, "t_orb_gyr")
    eps = _validate_unit_interval_open_left(eps_orb, "eps_orb")
    return eps * (sigma_gas / t_orb) * SIGMA_TO_SFR_FACTOR


def shi11_extended_ks_sigma_sfr(
    sigma_gas_msun_pc2: float,
    sigma_star_msun_pc2: float,
    *,
    log10_norm: float = SHI11_DEFAULT_LOG10_NORM,
    alpha_star: float = SHI11_DEFAULT_ALPHA_STAR,
    alpha_gas: float = SHI11_DEFAULT_ALPHA_GAS,
) -> float:
    """Compute SFR surface density from the Shi et al. (2011) extended KS law.

    Evaluates the Shi et al. (2011, ApJ 733, 87, Eq. 5) extended
    Kennicutt-Schmidt relation incorporating stellar-gravity regulation of the
    gas disk:

    .. math::
        \\Sigma_{\\mathrm{SFR}} = 10^{\\log_{10} A}\\,
        \\Sigma_\\star^{\\alpha_\\star}\\,
        \\Sigma_{\\mathrm{gas}}^{\\alpha_{\\mathrm{gas}}}\\,
        M_\\odot\\,\\mathrm{yr}^{-1}\\,\\mathrm{kpc}^{-2}

    With the fiducial Shi et al. (2011) parameters
    (:math:`\\log_{10} A = -4.76`, :math:`\\alpha_\\star = 0.48`,
    :math:`\\alpha_{\\mathrm{gas}} = 1.0`), the relation captures both
    inner-disk molecular star formation and outer-disk / dwarf-galaxy regimes
    where stellar gravity sets midplane hydrostatic pressure.

    Parameters
    ----------
    sigma_gas_msun_pc2 : float
        Total gas surface density :math:`\\Sigma_{\\mathrm{gas}}` in
        :math:`M_\\odot\\,\\mathrm{pc}^{-2}` (:math:`> 0`).
    sigma_star_msun_pc2 : float
        Stellar mass surface density :math:`\\Sigma_\\star` in
        :math:`M_\\odot\\,\\mathrm{pc}^{-2}` (:math:`> 0`).
    log10_norm : float, optional
        Base-10 logarithm of the normalization constant :math:`A`. Default is
        ``-4.76`` (Shi et al. 2011, Eq. 5).
    alpha_star : float, optional
        Power-law exponent :math:`\\alpha_\\star` on :math:`\\Sigma_\\star`
        (:math:`\\ge 0`). Default is ``0.48``.
    alpha_gas : float, optional
        Power-law exponent :math:`\\alpha_{\\mathrm{gas}}` on
        :math:`\\Sigma_{\\mathrm{gas}}` (:math:`> 0`). Default is ``1.0``.

    Returns
    -------
    float
        Star formation rate surface density :math:`\\Sigma_{\\mathrm{SFR}}` in
        :math:`M_\\odot\\,\\mathrm{yr}^{-1}\\,\\mathrm{kpc}^{-2}`.

    Raises
    ------
    ValueError
        If surface densities or ``alpha_gas`` are non-positive, ``alpha_star``
        is negative, or any argument is non-finite, boolean, or non-numeric.
    """
    sigma_gas = _validate_positive(sigma_gas_msun_pc2, "sigma_gas_msun_pc2")
    sigma_star = _validate_positive(sigma_star_msun_pc2, "sigma_star_msun_pc2")
    log10_a = _require_finite_float(log10_norm, "log10_norm")
    a_star = _validate_nonnegative(alpha_star, "alpha_star")
    a_gas = _validate_positive(alpha_gas, "alpha_gas")

    log10_sfr = log10_a + a_star * math.log10(sigma_star) + a_gas * math.log10(sigma_gas)
    return math.pow(10.0, log10_sfr)


def orbital_period_gyr(radius_kpc: float, v_circ_kms: float) -> float:
    """Compute circular galactic orbital period in Gyr.

    Evaluates

    .. math::
        t_{\\mathrm{orb}} = \\frac{2\\pi R}{v_c}

    using exact IAU 2012 parsec and Julian gigayear definitions
    (:data:`KPC_PER_KMS_IN_GYR`). For the Milky Way solar circle
    (:math:`R = 8.2\\,\\mathrm{kpc}`, :math:`v_c = 220\\,\\mathrm{km\\,s^{-1}}`),
    this gives :math:`t_{\\mathrm{orb}} \\approx 0.229\\,\\mathrm{Gyr}`.

    Parameters
    ----------
    radius_kpc : float
        Galactocentric radius :math:`R` in kpc (:math:`> 0`).
    v_circ_kms : float
        Circular orbital velocity :math:`v_c` in :math:`\\mathrm{km\\,s^{-1}}`
        (:math:`> 0`).

    Returns
    -------
    float
        Circular orbital period :math:`t_{\\mathrm{orb}}` in Gyr.

    Raises
    ------
    ValueError
        If ``radius_kpc`` or ``v_circ_kms`` is non-positive, non-finite,
        boolean, or non-numeric.
    """
    radius = _validate_positive(radius_kpc, "radius_kpc")
    v_circ = _validate_positive(v_circ_kms, "v_circ_kms")
    return (2.0 * math.pi * radius / v_circ) * KPC_PER_KMS_IN_GYR


def resolved_gas_depletion_time_gyr(
    sigma_gas_msun_pc2: float,
    sigma_sfr_msun_yr_kpc2: float,
) -> float:
    """Compute local gas depletion time in Gyr.

    Evaluates

    .. math::
        t_{\\mathrm{dep}} = \\frac{\\Sigma_{\\mathrm{gas}} \\times 10^{-3}}
        {\\Sigma_{\\mathrm{SFR}}}\\,\\mathrm{Gyr}

    which is the exact analytical inverse of :func:`bigiel08_molecular_sigma_sfr`.

    Parameters
    ----------
    sigma_gas_msun_pc2 : float
        Gas surface density :math:`\\Sigma_{\\mathrm{gas}}` (total or
        molecular) in :math:`M_\\odot\\,\\mathrm{pc}^{-2}` (:math:`> 0`).
    sigma_sfr_msun_yr_kpc2 : float
        Star formation rate surface density :math:`\\Sigma_{\\mathrm{SFR}}` in
        :math:`M_\\odot\\,\\mathrm{yr}^{-1}\\,\\mathrm{kpc}^{-2}` (:math:`> 0`).

    Returns
    -------
    float
        Local gas depletion time :math:`t_{\\mathrm{dep}}` in Gyr.

    Raises
    ------
    ValueError
        If ``sigma_gas_msun_pc2`` or ``sigma_sfr_msun_yr_kpc2`` is
        non-positive, non-finite, boolean, or non-numeric.
    """
    sigma_gas = _validate_positive(sigma_gas_msun_pc2, "sigma_gas_msun_pc2")
    sigma_sfr = _validate_positive(sigma_sfr_msun_yr_kpc2, "sigma_sfr_msun_yr_kpc2")
    return (sigma_gas * SIGMA_TO_SFR_FACTOR) / sigma_sfr


def molecular_star_formation_efficiency_per_orbit(
    t_orb_gyr: float,
    t_dep_gyr: float,
) -> float:
    """Compute dimensionless star formation efficiency per orbital period.

    Evaluates the fraction of the local gas reservoir converted into stars in
    one circular orbital period:

    .. math::
        \\epsilon_{\\mathrm{orb}} = \\frac{t_{\\mathrm{orb}}}{t_{\\mathrm{dep}}}

    Parameters
    ----------
    t_orb_gyr : float
        Local circular orbital period :math:`t_{\\mathrm{orb}}` in Gyr
        (:math:`> 0`).
    t_dep_gyr : float
        Local gas depletion time :math:`t_{\\mathrm{dep}}` in Gyr (:math:`> 0`).

    Returns
    -------
    float
        Dimensionless star formation efficiency per orbital period
        :math:`\\epsilon_{\\mathrm{orb}}`.

    Raises
    ------
    ValueError
        If ``t_orb_gyr`` or ``t_dep_gyr`` is non-positive, non-finite, boolean,
        or non-numeric.
    """
    t_orb = _validate_positive(t_orb_gyr, "t_orb_gyr")
    t_dep = _validate_positive(t_dep_gyr, "t_dep_gyr")
    return t_orb / t_dep


@dataclass(frozen=True)
class ResolvedStarFormationSummary:
    """Frozen summary of a resolved star-formation law evaluation on a disk patch.

    Attributes
    ----------
    model : str
        Identifier of the scaling law (``"bigiel08_molecular"``,
        ``"silk_elmegreen"``, or ``"shi11_extended_ks"``).
    sigma_gas_msun_pc2 : float
        Input gas (or molecular gas) surface density in
        :math:`M_\\odot\\,\\mathrm{pc}^{-2}`.
    sigma_sfr_msun_yr_kpc2 : float
        Predicted star formation rate surface density in
        :math:`M_\\odot\\,\\mathrm{yr}^{-1}\\,\\mathrm{kpc}^{-2}`.
    t_dep_gyr : float
        Implied local gas depletion time :math:`t_{\\mathrm{dep}}` in Gyr.
    sfe_per_gyr : float
        Implied star formation efficiency per Gyr,
        :math:`\\mathrm{SFE} = 1 / t_{\\mathrm{dep}}` in :math:`\\mathrm{Gyr}^{-1}`.
    t_orb_gyr : float | None
        Local orbital period in Gyr if supplied, otherwise ``None``.
    eps_orb : float | None
        Star formation efficiency per orbital period :math:`t_{\\mathrm{orb}} / t_{\\mathrm{dep}}`
        if ``t_orb_gyr`` is supplied, otherwise ``None``.
    sigma_star_msun_pc2 : float | None
        Stellar surface density in :math:`M_\\odot\\,\\mathrm{pc}^{-2}` if
        applicable (e.g., Shi+11 extended KS), otherwise ``None``.
    """

    model: str
    sigma_gas_msun_pc2: float
    sigma_sfr_msun_yr_kpc2: float
    t_dep_gyr: float
    sfe_per_gyr: float
    t_orb_gyr: float | None = None
    eps_orb: float | None = None
    sigma_star_msun_pc2: float | None = None

    def __post_init__(self) -> None:
        if not isinstance(self.model, str) or not self.model.strip():
            raise ValueError("model must be a non-empty string")
        sigma_gas = _validate_positive(self.sigma_gas_msun_pc2, "sigma_gas_msun_pc2")
        sigma_sfr = _validate_positive(self.sigma_sfr_msun_yr_kpc2, "sigma_sfr_msun_yr_kpc2")
        t_dep = _validate_positive(self.t_dep_gyr, "t_dep_gyr")
        sfe = _validate_positive(self.sfe_per_gyr, "sfe_per_gyr")
        object.__setattr__(self, "sigma_gas_msun_pc2", sigma_gas)
        object.__setattr__(self, "sigma_sfr_msun_yr_kpc2", sigma_sfr)
        object.__setattr__(self, "t_dep_gyr", t_dep)
        object.__setattr__(self, "sfe_per_gyr", sfe)

        if self.t_orb_gyr is not None:
            t_orb = _validate_positive(self.t_orb_gyr, "t_orb_gyr")
            object.__setattr__(self, "t_orb_gyr", t_orb)
        if self.eps_orb is not None:
            eps = _validate_positive(self.eps_orb, "eps_orb")
            object.__setattr__(self, "eps_orb", eps)
        if self.sigma_star_msun_pc2 is not None:
            sigma_star = _validate_positive(self.sigma_star_msun_pc2, "sigma_star_msun_pc2")
            object.__setattr__(self, "sigma_star_msun_pc2", sigma_star)


@dataclass(frozen=True)
class Bigiel08MolecularLaw:
    """Frozen parameter container for the Bigiel+08 / Leroy+08 molecular law.

    Attributes
    ----------
    t_dep_h2_gyr : float
        Constant molecular gas depletion time :math:`t_{\\mathrm{dep,H_2}}` in
        Gyr (:math:`> 0`). Default is ``2.0`` Gyr.
    """

    t_dep_h2_gyr: float = BIGIEL08_DEFAULT_T_DEP_H2_GYR

    def __post_init__(self) -> None:
        t_dep = _validate_positive(self.t_dep_h2_gyr, "t_dep_h2_gyr")
        object.__setattr__(self, "t_dep_h2_gyr", t_dep)

    @property
    def sfe_h2_per_gyr(self) -> float:
        """Molecular star formation efficiency :math:`1 / t_{\\mathrm{dep,H_2}}` in :math:`\\mathrm{Gyr}^{-1}`."""
        return 1.0 / self.t_dep_h2_gyr

    def sigma_sfr(self, sigma_h2_msun_pc2: float) -> float:
        """Evaluate :math:`\\Sigma_{\\mathrm{SFR}}` in :math:`M_\\odot\\,\\mathrm{yr}^{-1}\\,\\mathrm{kpc}^{-2}`."""
        return bigiel08_molecular_sigma_sfr(
            sigma_h2_msun_pc2,
            t_dep_h2_gyr=self.t_dep_h2_gyr,
        )

    def evaluate(
        self,
        sigma_h2_msun_pc2: float,
        *,
        t_orb_gyr: float | None = None,
    ) -> ResolvedStarFormationSummary:
        """Evaluate the molecular law and return a :class:`ResolvedStarFormationSummary`."""
        sigma_h2 = _validate_positive(sigma_h2_msun_pc2, "sigma_h2_msun_pc2")
        sfr = self.sigma_sfr(sigma_h2)
        t_dep = resolved_gas_depletion_time_gyr(sigma_h2, sfr)
        t_orb: float | None = None
        eps_orb: float | None = None
        if t_orb_gyr is not None:
            t_orb = _validate_positive(t_orb_gyr, "t_orb_gyr")
            eps_orb = molecular_star_formation_efficiency_per_orbit(t_orb, t_dep)
        return ResolvedStarFormationSummary(
            model="bigiel08_molecular",
            sigma_gas_msun_pc2=sigma_h2,
            sigma_sfr_msun_yr_kpc2=sfr,
            t_dep_gyr=t_dep,
            sfe_per_gyr=1.0 / t_dep,
            t_orb_gyr=t_orb,
            eps_orb=eps_orb,
        )


@dataclass(frozen=True)
class SilkElmegreenLaw:
    """Frozen parameter container for the Silk-Elmegreen dynamical-time law.

    Attributes
    ----------
    eps_orb : float
        Dimensionless star formation efficiency per orbital period
        :math:`\\epsilon_{\\mathrm{orb}} \\in (0, 1]`. Default is ``0.10``.
    """

    eps_orb: float = SILK_ELMEGREEN_DEFAULT_EPS_ORB

    def __post_init__(self) -> None:
        eps = _validate_unit_interval_open_left(self.eps_orb, "eps_orb")
        object.__setattr__(self, "eps_orb", eps)

    def sigma_sfr(self, sigma_gas_msun_pc2: float, t_orb_gyr: float) -> float:
        """Evaluate :math:`\\Sigma_{\\mathrm{SFR}}` given gas surface density and orbital period."""
        return silk_elmegreen_sigma_sfr(
            sigma_gas_msun_pc2,
            t_orb_gyr,
            eps_orb=self.eps_orb,
        )

    def sigma_sfr_at_radius(
        self,
        sigma_gas_msun_pc2: float,
        radius_kpc: float,
        v_circ_kms: float,
    ) -> float:
        """Evaluate :math:`\\Sigma_{\\mathrm{SFR}}` from galactocentric radius and circular velocity."""
        t_orb = orbital_period_gyr(radius_kpc, v_circ_kms)
        return self.sigma_sfr(sigma_gas_msun_pc2, t_orb)

    def evaluate(
        self,
        sigma_gas_msun_pc2: float,
        t_orb_gyr: float,
    ) -> ResolvedStarFormationSummary:
        """Evaluate the dynamical law and return a :class:`ResolvedStarFormationSummary`."""
        sigma_gas = _validate_positive(sigma_gas_msun_pc2, "sigma_gas_msun_pc2")
        t_orb = _validate_positive(t_orb_gyr, "t_orb_gyr")
        sfr = self.sigma_sfr(sigma_gas, t_orb)
        t_dep = resolved_gas_depletion_time_gyr(sigma_gas, sfr)
        eps_orb = molecular_star_formation_efficiency_per_orbit(t_orb, t_dep)
        return ResolvedStarFormationSummary(
            model="silk_elmegreen",
            sigma_gas_msun_pc2=sigma_gas,
            sigma_sfr_msun_yr_kpc2=sfr,
            t_dep_gyr=t_dep,
            sfe_per_gyr=1.0 / t_dep,
            t_orb_gyr=t_orb,
            eps_orb=eps_orb,
        )


@dataclass(frozen=True)
class Shi11ExtendedKSLaw:
    """Frozen parameter container for the Shi et al. (2011) extended KS law.

    Attributes
    ----------
    log10_norm : float
        Base-10 logarithm of the normalization constant. Default is ``-4.76``.
    alpha_star : float
        Exponent on stellar surface density :math:`\\Sigma_\\star`
        (:math:`\\ge 0`). Default is ``0.48``.
    alpha_gas : float
        Exponent on gas surface density :math:`\\Sigma_{\\mathrm{gas}}`
        (:math:`> 0`). Default is ``1.0``.
    """

    log10_norm: float = SHI11_DEFAULT_LOG10_NORM
    alpha_star: float = SHI11_DEFAULT_ALPHA_STAR
    alpha_gas: float = SHI11_DEFAULT_ALPHA_GAS

    def __post_init__(self) -> None:
        log10_a = _require_finite_float(self.log10_norm, "log10_norm")
        a_star = _validate_nonnegative(self.alpha_star, "alpha_star")
        a_gas = _validate_positive(self.alpha_gas, "alpha_gas")
        object.__setattr__(self, "log10_norm", log10_a)
        object.__setattr__(self, "alpha_star", a_star)
        object.__setattr__(self, "alpha_gas", a_gas)

    def sigma_sfr(
        self,
        sigma_gas_msun_pc2: float,
        sigma_star_msun_pc2: float,
    ) -> float:
        """Evaluate :math:`\\Sigma_{\\mathrm{SFR}}` in :math:`M_\\odot\\,\\mathrm{yr}^{-1}\\,\\mathrm{kpc}^{-2}`."""
        return shi11_extended_ks_sigma_sfr(
            sigma_gas_msun_pc2,
            sigma_star_msun_pc2,
            log10_norm=self.log10_norm,
            alpha_star=self.alpha_star,
            alpha_gas=self.alpha_gas,
        )

    def depletion_time_gyr(
        self,
        sigma_gas_msun_pc2: float,
        sigma_star_msun_pc2: float,
    ) -> float:
        """Evaluate local gas depletion time :math:`t_{\\mathrm{dep}}` in Gyr."""
        sfr = self.sigma_sfr(sigma_gas_msun_pc2, sigma_star_msun_pc2)
        return resolved_gas_depletion_time_gyr(sigma_gas_msun_pc2, sfr)

    def evaluate(
        self,
        sigma_gas_msun_pc2: float,
        sigma_star_msun_pc2: float,
        *,
        t_orb_gyr: float | None = None,
    ) -> ResolvedStarFormationSummary:
        """Evaluate the extended KS law and return a :class:`ResolvedStarFormationSummary`."""
        sigma_gas = _validate_positive(sigma_gas_msun_pc2, "sigma_gas_msun_pc2")
        sigma_star = _validate_positive(sigma_star_msun_pc2, "sigma_star_msun_pc2")
        sfr = self.sigma_sfr(sigma_gas, sigma_star)
        t_dep = resolved_gas_depletion_time_gyr(sigma_gas, sfr)
        t_orb: float | None = None
        eps_orb: float | None = None
        if t_orb_gyr is not None:
            t_orb = _validate_positive(t_orb_gyr, "t_orb_gyr")
            eps_orb = molecular_star_formation_efficiency_per_orbit(t_orb, t_dep)
        return ResolvedStarFormationSummary(
            model="shi11_extended_ks",
            sigma_gas_msun_pc2=sigma_gas,
            sigma_sfr_msun_yr_kpc2=sfr,
            t_dep_gyr=t_dep,
            sfe_per_gyr=1.0 / t_dep,
            t_orb_gyr=t_orb,
            eps_orb=eps_orb,
            sigma_star_msun_pc2=sigma_star,
        )
