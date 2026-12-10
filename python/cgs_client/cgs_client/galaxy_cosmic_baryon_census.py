"""Pure-Python cosmic baryon census and halo baryon retention budget utilities.

Zero-dependency, offline utilities for cosmological baryon accounting and
galaxy-halo baryon retention budgets without requiring ``astropy`` or ``scipy``:

- Cosmic baryon fraction :math:`f_b = \\Omega_b / \\Omega_m` with Planck 2018
  defaults (Planck Collaboration 2020, Table 2).
- Present-day critical density
  :math:`\\rho_{\\mathrm{crit},0} = 3 H_0^2 / (8 \\pi G)` in
  :math:`M_\\odot\\,\\mathrm{Mpc}^{-3}` using IAU 2015 nominal solar mass
  parameter :math:`(GM)_\\odot`.
- Exact round-trip conversions between comoving mass density
  :math:`\\rho_i\\,[M_\\odot\\,\\mathrm{Mpc}^{-3}]` and dimensionless density
  parameter :math:`\\Omega_i = \\rho_i / \\rho_{\\mathrm{crit},0}`.
- Galaxy-halo baryon retention budget decomposing total expected cosmic baryons
  :math:`M_{b,\\mathrm{cos}} = f_b M_{\\mathrm{halo}}` into stars, ISM, cool
  CGM, hot CGM, total retained baryons, and missing/ejected baryons
  (Werk et al. 2014; Tumlinson, Peeples & Werk 2017).
- Canonical low-redshift cosmic baryon phase census from Shull, Smith &
  Danforth (2012, ApJ, 759, 23, Fig. 10; see also Fukugita & Peebles 2004;
  Bregman 2007).
- Gas depletion / ejected baryon fraction from halo baryon closure.

References
----------
- Fukugita, M., & Peebles, P. J. E. (2004), ApJ, 616, 643 (cosmic energy and
  baryon inventory at :math:`z = 0`).
- Bregman, J. N. (2007), ARA&A, 45, 221 (the search for the missing baryons at
  low redshift).
- Shull, J. M., Smith, B. D., & Danforth, C. W. (2012), ApJ, 759, 23, Fig. 10
  (baryon census in a multiphase intergalactic medium: 28% diffuse Ly-alpha
  forest, 25% WHIM [11% O VI + 14% BLA], 9% galaxies [7% stars + ~2% cold ISM
  gas], 4% ICM, 5% CGM, and 29% unaccounted/missing baryons).
- Werk, J. K., Prochaska, J. X., Tumlinson, J., Peeples, M. S., Tripp, T. M.,
  Fox, A. J., Lehner, N., Thom, C., O'Meara, J. M., Ford, A. B., Bordoloi, R.,
  Katz, N., Oppenheimer, B., & Weinberg, D. H. (2014), ApJ, 792, 8 (COS-Halos
  survey: cool CGM mass budget and halo baryon retention in :math:`L^*`
  galaxies).
- Tumlinson, J., Peeples, M. S., & Werk, J. K. (2017), ARA&A, 55, 389 (review
  of the circumgalactic medium and galaxy-halo baryon budgets).
- Planck Collaboration, Aghanim, N., Akrami, Y., et al. (2020), A&A, 641, A6,
  Table 2 (Planck 2018 TT,TE,EE+lowE+lensing+BAO cosmological parameters:
  :math:`\\Omega_b = 0.04897`, :math:`\\Omega_m = 0.3111`,
  :math:`H_0 = 67.66\\,\\mathrm{km\\,s^{-1}\\,Mpc^{-1}}`).
"""

from __future__ import annotations

import math
from dataclasses import dataclass
from typing import Any

__all__ = [
    "GM_SUN_M3_S2",
    "MPC_IN_M",
    "PLANCK18_COSMIC_FB",
    "PLANCK18_H0_KMS_MPC",
    "PLANCK18_OMEGA_B",
    "PLANCK18_OMEGA_M",
    "HaloBaryonBudget",
    "comoving_density_from_omega_msun_mpc3",
    "cosmic_baryon_fraction",
    "critical_density_z0_msun_mpc3",
    "gas_depletion_from_baryon_closure",
    "halo_baryon_budget",
    "omega_from_comoving_density",
    "shull12_baryon_census_summary",
]

#: IAU 2015 Resolution B3 nominal solar mass parameter (G M_sun) [m^3 s^-2].
GM_SUN_M3_S2: float = 1.327_124_4e20

#: One megaparsec in meters (IAU 2012 exact AU = 149,597,870,700 m; 1 pc = 648000/pi AU).
MPC_IN_M: float = 3.085_677_581_491_367_3e22

#: Planck 2018 baryon density parameter Omega_b (Planck Collaboration 2020, Table 2).
PLANCK18_OMEGA_B: float = 0.04897

#: Planck 2018 total matter density parameter Omega_m (Planck Collaboration 2020, Table 2).
PLANCK18_OMEGA_M: float = 0.3111

#: Planck 2018 Hubble constant H_0 [km s^-1 Mpc^-1] (Planck Collaboration 2020, Table 2).
PLANCK18_H0_KMS_MPC: float = 67.66

#: Canonical Planck 2018 cosmic baryon fraction f_b = Omega_b / Omega_m (~0.1574).
PLANCK18_COSMIC_FB: float = 0.1574

#: Canonical low-redshift cosmic baryon phase fractions (Shull, Smith & Danforth 2012,
#: ApJ, 759, 23, Fig. 10). ``galaxies_stars_ism`` combines 7% stellar mass and ~2%
#: (1.7%) cold ISM gas, matching the iconic 29% unaccounted/missing baryon fraction.
_SHULL12_CENSUS_FRACTIONS: dict[str, float] = {
    "diffuse_lya_forest": 0.28,
    "whim_ovi_bl_a": 0.25,
    "galaxies_stars_ism": 0.09,
    "icm_clusters": 0.04,
    "cgm_halos": 0.05,
    "unaccounted_missing": 0.29,
}


@dataclass(frozen=True)
class HaloBaryonBudget:
    """Galaxy-halo baryon retention and missing-baryon budget.

    Quantifies the partitioning of expected cosmic baryons
    :math:`M_{b,\\mathrm{cos}} = f_b M_{\\mathrm{halo}}` across stars, ISM,
    cool CGM, hot CGM, and unaccounted/ejected baryons (Werk et al. 2014;
    Tumlinson, Peeples & Werk 2017).

    Attributes
    ----------
    m_halo_msun : float
        Total dark-matter-dominated halo virial mass :math:`M_{\\mathrm{halo}}`
        in :math:`M_\\odot`.
    cosmic_fb : float
        Assumed universal cosmic baryon fraction :math:`f_b = \\Omega_b / \\Omega_m`.
    m_baryon_cosmic_msun : float
        Expected cosmic baryon mass inside the halo,
        :math:`M_{b,\\mathrm{cos}} = f_b M_{\\mathrm{halo}}`, in :math:`M_\\odot`.
    m_star_msun : float
        Stellar mass :math:`M_\\star` in :math:`M_\\odot`.
    m_ism_msun : float
        Interstellar medium (ISM) gas mass :math:`M_{\\mathrm{ISM}}` in
        :math:`M_\\odot`.
    m_cgm_cool_msun : float
        Cool circumgalactic medium (:math:`T \\sim 10^4\\,\\mathrm{K}`) gas mass
        :math:`M_{\\mathrm{CGM,cool}}` in :math:`M_\\odot`.
    m_cgm_hot_msun : float
        Warm-hot/hot circumgalactic medium (:math:`T \\gtrsim 10^5\\text{--}10^7\\,\\mathrm{K}`)
        gas mass :math:`M_{\\mathrm{CGM,hot}}` in :math:`M_\\odot`.
    m_baryon_observed_msun : float
        Total accounted baryon mass
        :math:`M_{b,\\mathrm{obs}} = M_\\star + M_{\\mathrm{ISM}} +
        M_{\\mathrm{CGM,cool}} + M_{\\mathrm{CGM,hot}}` in :math:`M_\\odot`.
    m_baryon_missing_msun : float
        Missing (ejected or undetected) baryon mass
        :math:`M_{b,\\mathrm{cos}} - M_{b,\\mathrm{obs}}` in :math:`M_\\odot`.
        Negative values indicate super-cosmic baryon retention or overestimated
        component masses.
    f_star : float
        Stellar fraction of cosmic baryon budget,
        :math:`M_\\star / M_{b,\\mathrm{cos}}`.
    f_ism : float
        ISM fraction of cosmic baryon budget,
        :math:`M_{\\mathrm{ISM}} / M_{b,\\mathrm{cos}}`.
    f_cgm_cool : float
        Cool CGM fraction of cosmic baryon budget,
        :math:`M_{\\mathrm{CGM,cool}} / M_{b,\\mathrm{cos}}`.
    f_cgm_hot : float
        Hot CGM fraction of cosmic baryon budget,
        :math:`M_{\\mathrm{CGM,hot}} / M_{b,\\mathrm{cos}}`.
    f_retained : float
        Total retained fraction of the cosmic baryon budget,
        :math:`f_\\star + f_{\\mathrm{ISM}} + f_{\\mathrm{CGM,cool}} + f_{\\mathrm{CGM,hot}}`.
    f_missing : float
        Missing/ejected fraction of the cosmic baryon budget,
        :math:`1 - f_{\\mathrm{retained}}`.
    f_b_halo : float
        Observed halo baryon mass fraction
        :math:`M_{b,\\mathrm{obs}} / M_{\\mathrm{halo}}`.
    """

    m_halo_msun: float
    cosmic_fb: float
    m_baryon_cosmic_msun: float
    m_star_msun: float
    m_ism_msun: float
    m_cgm_cool_msun: float
    m_cgm_hot_msun: float
    m_baryon_observed_msun: float
    m_baryon_missing_msun: float
    f_star: float
    f_ism: float
    f_cgm_cool: float
    f_cgm_hot: float
    f_retained: float
    f_missing: float
    f_b_halo: float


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


def _ensure_finite_positive_result(value: float, label: str) -> float:
    if not math.isfinite(value) or value <= 0.0:
        raise ValueError(f"Computed {label} overflowed or underflowed to {value!r}")
    return value


def _ensure_finite_result(value: float, label: str) -> float:
    if not math.isfinite(value):
        raise ValueError(f"Computed {label} overflowed to {value!r}")
    return value


def cosmic_baryon_fraction(
    *,
    omega_b: float = PLANCK18_OMEGA_B,
    omega_m: float = PLANCK18_OMEGA_M,
) -> float:
    """Compute the universal cosmic baryon fraction :math:`f_b = \\Omega_b / \\Omega_m`.

    Defaults to the Planck 2018 TT,TE,EE+lowE+lensing+BAO cosmology
    (:math:`\\Omega_b = 0.04897`, :math:`\\Omega_m = 0.3111`; Planck
    Collaboration 2020, A&A, 641, A6, Table 2), which yields
    :math:`f_b \\approx 0.1574`.

    Parameters
    ----------
    omega_b : float, optional
        Dimensionless cosmic baryon density parameter :math:`\\Omega_b`
        (:math:`0 < \\Omega_b \\le \\Omega_m`). Default is ``0.04897``.
    omega_m : float, optional
        Dimensionless total matter density parameter :math:`\\Omega_m`
        (:math:`> 0`). Default is ``0.3111``.

    Returns
    -------
    float
        Cosmic baryon fraction :math:`f_b = \\Omega_b / \\Omega_m` in ``(0, 1]``.

    Raises
    ------
    ValueError
        If ``omega_b`` or ``omega_m`` is not a finite positive real number, or
        if ``omega_b > omega_m``.
    """
    ob = _validate_positive(omega_b, "omega_b")
    om = _validate_positive(omega_m, "omega_m")
    if ob > om:
        raise ValueError(f"omega_b ({ob!r}) must not exceed omega_m ({om!r})")
    return _ensure_finite_positive_result(ob / om, "cosmic_baryon_fraction")


def critical_density_z0_msun_mpc3(*, h0_kms_mpc: float = PLANCK18_H0_KMS_MPC) -> float:
    """Compute present-day critical density :math:`\\rho_{\\mathrm{crit},0}` in solar masses/Mpc^3.

    Evaluates

    .. math::
        \\rho_{\\mathrm{crit},0} = \\frac{3 H_0^2}{8 \\pi G}
        = \\frac{3\\,(H_0 \\times 10^3\\,\\mathrm{m\\,s^{-1}\\,Mpc^{-1}})^2\\,
        \\mathrm{Mpc}}{8 \\pi\\,(GM)_\\odot}

    using the IAU 2015 nominal solar mass parameter
    :math:`(GM)_\\odot = 1.3271244 \\times 10^{20}\\,\\mathrm{m^3\\,s^{-2}}`,
    giving :math:`2.77536627 \\times 10^{11}\\,h^2\\,M_\\odot\\,\\mathrm{Mpc}^{-3}`
    (and :math:`\\approx 1.2705 \\times 10^{11}\\,M_\\odot\\,\\mathrm{Mpc}^{-3}`
    for Planck 2018 :math:`H_0 = 67.66\\,\\mathrm{km\\,s^{-1}\\,Mpc^{-1}}`).

    Parameters
    ----------
    h0_kms_mpc : float, optional
        Present-day Hubble constant :math:`H_0` in
        :math:`\\mathrm{km\\,s^{-1}\\,Mpc^{-1}}` (:math:`> 0`). Default is
        ``67.66`` (Planck Collaboration 2020, Table 2).

    Returns
    -------
    float
        Present-day critical density :math:`\\rho_{\\mathrm{crit},0}` in
        :math:`M_\\odot\\,\\mathrm{Mpc}^{-3}`.

    Raises
    ------
    ValueError
        If ``h0_kms_mpc`` is not a finite strictly positive real number or if
        the calculation overflows/underflows.
    """
    h0 = _validate_positive(h0_kms_mpc, "h0_kms_mpc")
    # Factor H0 out as (h0 / 100.0)^2 * rho_crit(H0=100) to avoid premature overflow
    # for large h0 while preserving exact IAU 2015 normalization.
    rho_crit_h100 = (3.0 * (1.0e5**2) * MPC_IN_M) / (8.0 * math.pi * GM_SUN_M3_S2)
    h_scaled = h0 / 100.0
    rho_crit = rho_crit_h100 * (h_scaled * h_scaled)
    return _ensure_finite_positive_result(rho_crit, "critical_density_z0_msun_mpc3")


def omega_from_comoving_density(
    rho_msun_mpc3: float,
    *,
    h0_kms_mpc: float = PLANCK18_H0_KMS_MPC,
) -> float:
    """Convert comoving mass density to dimensionless cosmological density parameter.

    Computes :math:`\\Omega_i = \\rho_i / \\rho_{\\mathrm{crit},0}`, the exact
    inverse of :func:`comoving_density_from_omega_msun_mpc3`.

    Parameters
    ----------
    rho_msun_mpc3 : float
        Comoving mass density :math:`\\rho_i` in
        :math:`M_\\odot\\,\\mathrm{Mpc}^{-3}` (:math:`\\ge 0`).
    h0_kms_mpc : float, optional
        Present-day Hubble constant :math:`H_0` in
        :math:`\\mathrm{km\\,s^{-1}\\,Mpc^{-1}}` (:math:`> 0`). Default is
        ``67.66``.

    Returns
    -------
    float
        Dimensionless density parameter :math:`\\Omega_i \\ge 0`.

    Raises
    ------
    ValueError
        If ``rho_msun_mpc3`` is negative or non-finite, or if ``h0_kms_mpc`` is
        not strictly positive and finite.
    """
    rho = _validate_non_negative(rho_msun_mpc3, "rho_msun_mpc3")
    rho_crit = critical_density_z0_msun_mpc3(h0_kms_mpc=h0_kms_mpc)
    return _ensure_finite_result(rho / rho_crit, "omega_from_comoving_density")


def comoving_density_from_omega_msun_mpc3(
    omega_component: float,
    *,
    h0_kms_mpc: float = PLANCK18_H0_KMS_MPC,
) -> float:
    """Convert dimensionless cosmological density parameter to comoving mass density.

    Computes :math:`\\rho_i = \\Omega_i\\,\\rho_{\\mathrm{crit},0}` in
    :math:`M_\\odot\\,\\mathrm{Mpc}^{-3}`, the exact inverse of
    :func:`omega_from_comoving_density`.

    Parameters
    ----------
    omega_component : float
        Dimensionless density parameter :math:`\\Omega_i` (:math:`\\ge 0`).
    h0_kms_mpc : float, optional
        Present-day Hubble constant :math:`H_0` in
        :math:`\\mathrm{km\\,s^{-1}\\,Mpc^{-1}}` (:math:`> 0`). Default is
        ``67.66``.

    Returns
    -------
    float
        Comoving mass density :math:`\\rho_i` in
        :math:`M_\\odot\\,\\mathrm{Mpc}^{-3}` (:math:`\\ge 0`).

    Raises
    ------
    ValueError
        If ``omega_component`` is negative or non-finite, or if ``h0_kms_mpc``
        is not strictly positive and finite.
    """
    omega = _validate_non_negative(omega_component, "omega_component")
    rho_crit = critical_density_z0_msun_mpc3(h0_kms_mpc=h0_kms_mpc)
    return _ensure_finite_result(omega * rho_crit, "comoving_density_from_omega_msun_mpc3")


def halo_baryon_budget(
    m_halo_msun: float,
    m_star_msun: float,
    m_ism_msun: float,
    m_cgm_cool_msun: float,
    m_cgm_hot_msun: float,
    *,
    cosmic_fb: float = PLANCK18_COSMIC_FB,
) -> HaloBaryonBudget:
    """Compute a galaxy-halo baryon retention and missing-baryon budget.

    Compares the observed baryonic inventory of a galaxy halo (stars, ISM,
    cool :math:`\\sim 10^4\\,\\mathrm{K}` CGM, and warm-hot/hot CGM) against
    the universal cosmic baryon expectation
    :math:`M_{b,\\mathrm{cos}} = f_b M_{\\mathrm{halo}}` (Werk et al. 2014,
    ApJ, 792, 8; Tumlinson, Peeples & Werk 2017, ARA&A, 55, 389).

    The component fractions satisfy the exact algebraic identities
    ``f_star + f_ism + f_cgm_cool + f_cgm_hot == f_retained`` and
    ``f_retained + f_missing == 1.0`` (within IEEE-754 precision for extreme
    super-cosmic ratios).

    Parameters
    ----------
    m_halo_msun : float
        Total halo mass :math:`M_{\\mathrm{halo}}` in :math:`M_\\odot` (:math:`> 0`).
    m_star_msun : float
        Stellar mass :math:`M_\\star` in :math:`M_\\odot` (:math:`\\ge 0`).
    m_ism_msun : float
        ISM gas mass :math:`M_{\\mathrm{ISM}}` in :math:`M_\\odot` (:math:`\\ge 0`).
    m_cgm_cool_msun : float
        Cool CGM gas mass :math:`M_{\\mathrm{CGM,cool}}` in :math:`M_\\odot`
        (:math:`\\ge 0`).
    m_cgm_hot_msun : float
        Warm-hot/hot CGM gas mass :math:`M_{\\mathrm{CGM,hot}}` in
        :math:`M_\\odot` (:math:`\\ge 0`).
    cosmic_fb : float, optional
        Universal cosmic baryon fraction :math:`f_b \\in (0, 1]`. Default is
        ``0.1574`` (Planck Collaboration 2020).

    Returns
    -------
    HaloBaryonBudget
        Frozen dataclass containing cosmic expectation, total observed and
        missing baryon masses, component fractions, total retained/missing
        fractions, and observed halo baryon fraction
        :math:`f_{b,\\mathrm{halo}} = M_{b,\\mathrm{obs}} / M_{\\mathrm{halo}}`.

    Raises
    ------
    ValueError
        If ``m_halo_msun`` is not strictly positive, if any component mass is
        negative, if ``cosmic_fb`` does not lie in ``(0, 1]``, if any input is
        non-finite or boolean, or if intermediate calculations overflow.
    """
    m_halo = _validate_positive(m_halo_msun, "m_halo_msun")
    m_star = _validate_non_negative(m_star_msun, "m_star_msun")
    m_ism = _validate_non_negative(m_ism_msun, "m_ism_msun")
    m_cgm_cool = _validate_non_negative(m_cgm_cool_msun, "m_cgm_cool_msun")
    m_cgm_hot = _validate_non_negative(m_cgm_hot_msun, "m_cgm_hot_msun")
    fb = _validate_positive(cosmic_fb, "cosmic_fb")
    if fb > 1.0:
        raise ValueError(f"cosmic_fb must lie in (0, 1], got {cosmic_fb!r}")

    m_baryon_cosmic = _ensure_finite_positive_result(m_halo * fb, "m_baryon_cosmic_msun")
    m_baryon_observed = _ensure_finite_result(
        m_star + m_ism + m_cgm_cool + m_cgm_hot,
        "m_baryon_observed_msun",
    )
    m_baryon_missing = _ensure_finite_result(
        m_baryon_cosmic - m_baryon_observed,
        "m_baryon_missing_msun",
    )

    f_star = _ensure_finite_result(m_star / m_baryon_cosmic, "f_star")
    f_ism = _ensure_finite_result(m_ism / m_baryon_cosmic, "f_ism")
    f_cgm_cool = _ensure_finite_result(m_cgm_cool / m_baryon_cosmic, "f_cgm_cool")
    f_cgm_hot = _ensure_finite_result(m_cgm_hot / m_baryon_cosmic, "f_cgm_hot")
    f_retained = _ensure_finite_result(
        f_star + f_ism + f_cgm_cool + f_cgm_hot,
        "f_retained",
    )
    f_missing = _ensure_finite_result(1.0 - f_retained, "f_missing")
    f_b_halo = _ensure_finite_result(m_baryon_observed / m_halo, "f_b_halo")

    return HaloBaryonBudget(
        m_halo_msun=m_halo,
        cosmic_fb=fb,
        m_baryon_cosmic_msun=m_baryon_cosmic,
        m_star_msun=m_star,
        m_ism_msun=m_ism,
        m_cgm_cool_msun=m_cgm_cool,
        m_cgm_hot_msun=m_cgm_hot,
        m_baryon_observed_msun=m_baryon_observed,
        m_baryon_missing_msun=m_baryon_missing,
        f_star=f_star,
        f_ism=f_ism,
        f_cgm_cool=f_cgm_cool,
        f_cgm_hot=f_cgm_hot,
        f_retained=f_retained,
        f_missing=f_missing,
        f_b_halo=f_b_halo,
    )


def shull12_baryon_census_summary() -> dict[str, float]:
    """Return the canonical low-redshift cosmic baryon phase census of Shull+12.

    Returns the fractional breakdown of cosmic baryons at :math:`z \\approx 0`
    from Shull, Smith & Danforth (2012, ApJ, 759, 23, Fig. 10; see also
    Fukugita & Peebles 2004; Bregman 2007):

    - ``diffuse_lya_forest``: ``0.28`` (photoionized diffuse IGM / Ly-alpha forest)
    - ``whim_ovi_bl_a``: ``0.25`` (warm-hot IGM: 11% O VI + 14% broad Ly-alpha)
    - ``galaxies_stars_ism``: ``0.09`` (7% stars + ~2% cold ISM gas)
    - ``icm_clusters``: ``0.04`` (hot X-ray intracluster medium)
    - ``cgm_halos``: ``0.05`` (circumgalactic medium around galaxy halos)
    - ``unaccounted_missing``: ``0.29`` (missing baryons; reported as
      :math:`29 \\pm 13\\%` in Shull+12)

    The six fractions sum to exactly ``1.0``. A fresh dictionary is returned on
    each call so caller mutations do not affect subsequent calls.

    Returns
    -------
    dict[str, float]
        Mapping from cosmic baryon phase name to fraction of :math:`\\Omega_b`.
    """
    return dict(_SHULL12_CENSUS_FRACTIONS)


def gas_depletion_from_baryon_closure(
    f_star: float,
    f_ism: float,
    f_cgm: float,
) -> float:
    """Compute the ejected/missing baryon fraction from halo baryon closure.

    Evaluates

    .. math::
        f_{\\mathrm{eject}} = 1 - (f_\\star + f_{\\mathrm{ISM}} + f_{\\mathrm{CGM}})

    where each fraction is normalized to the halo's cosmic baryon budget
    :math:`M_{b,\\mathrm{cos}} = f_b M_{\\mathrm{halo}}` (Tumlinson, Peeples &
    Werk 2017, ARA&A, 55, 389). A negative value indicates net baryon excess
    above the universal cosmic fraction (e.g., observational upper limits or
    over-concentrated halos).

    Parameters
    ----------
    f_star : float
        Stellar fraction :math:`f_\\star = M_\\star / M_{b,\\mathrm{cos}}`
        (:math:`\\ge 0`).
    f_ism : float
        ISM gas fraction :math:`f_{\\mathrm{ISM}} = M_{\\mathrm{ISM}} / M_{b,\\mathrm{cos}}`
        (:math:`\\ge 0`).
    f_cgm : float
        Total CGM gas fraction :math:`f_{\\mathrm{CGM}} = M_{\\mathrm{CGM}} / M_{b,\\mathrm{cos}}`
        (:math:`\\ge 0`).

    Returns
    -------
    float
        Ejected/missing baryon fraction :math:`f_{\\mathrm{eject}}`.

    Raises
    ------
    ValueError
        If any input is negative, non-finite, or boolean.
    """
    fs = _validate_non_negative(f_star, "f_star")
    fi = _validate_non_negative(f_ism, "f_ism")
    fc = _validate_non_negative(f_cgm, "f_cgm")
    total_retained = _ensure_finite_result(fs + fi + fc, "total_retained")
    return _ensure_finite_result(1.0 - total_retained, "gas_depletion_from_baryon_closure")
