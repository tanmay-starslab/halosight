"""Pure-Python star cluster internal dynamics: relaxation, segregation, and King concentration.

Zero-dependency, offline utilities for collisional N-body star cluster internal
dynamics without requiring ``astropy`` or ``scipy``:

- Spitzer & Hart (1971) / Portegies Zwart, McMillan & Gieles (2010, Eq. 5)
  half-mass two-body relaxation timescale :math:`t_{\\mathrm{rh}}`.
- Multi-mass and single-component core-collapse timescale
  :math:`t_{\\mathrm{cc}}` (Spitzer 1987; Portegies Zwart & McMillan 2002).
- Spitzer (1969) dynamical mass-segregation timescale
  :math:`t_{\\mathrm{seg}}(m)` for massive tracer stars.
- King (1962) concentration parameter :math:`c = \\log_{10}(r_t / r_c)`.
- Characteristic cluster escape velocity :math:`v_{\\mathrm{esc}}` and 1D
  virial velocity dispersion :math:`\\sigma_{\\mathrm{1D}}` (Spitzer 1987;
  Binney & Tremaine 2008).
- Classical isolated cluster evaporation timescale
  :math:`t_{\\mathrm{evap}} \\approx 136\\,t_{\\mathrm{rh}}` (Ambartsumian
  1938; Spitzer 1987).

References
----------
- Ambartsumian, V. A. (1938), Ann. Leningrad State Univ., 22, 19 (classical
  evaporation rate of isolated star clusters).
- King, I. R. (1962), AJ, 67, 471 (empirical surface-density profiles and
  concentration parameter :math:`c = \\log_{10}(r_t / r_c)`).
- Spitzer, L. (1969), ApJL, 158, L139 (equipartition and dynamical mass
  segregation in star clusters).
- Spitzer, L., & Hart, M. H. (1971), ApJ, 164, 399 (half-mass two-body
  relaxation time :math:`t_{\\mathrm{rh}}`).
- Spitzer, L. (1987), *Dynamical Evolution of Globular Clusters* (Princeton
  Univ. Press) (virial scaling, core collapse, and evaporation).
- Portegies Zwart, S. F., & McMillan, S. L. W. (2002), ApJ, 576, 899
  (core-collapse timescale :math:`t_{\\mathrm{cc}} \\simeq 0.2\\,t_{\\mathrm{rh}}`
  for realistic multi-mass clusters).
- Binney, J., & Tremaine, S. (2008), *Galactic Dynamics* (2nd ed., Princeton
  Univ. Press) (relaxation, King models, and escape speeds).
- Portegies Zwart, S. F., McMillan, S. L. W., & Gieles, M. (2010), ARA&A, 48,
  431, Eqs. 5–6 (young massive star cluster internal dynamics).
"""

from __future__ import annotations

import math
from dataclasses import dataclass
from typing import Any

__all__ = [
    "DEFAULT_COULOMB_GAMMA",
    "DEFAULT_CORE_COLLAPSE_RATIO",
    "DEFAULT_EVAPORATION_FACTOR",
    "DEFAULT_MEAN_STAR_MASS_MSUN",
    "G_PC_MSUN_KMS2",
    "G_PC3_MSUN_MYR2",
    "PC_PER_KMS_TO_MYR",
    "SPITZER_RELAXATION_PREFACTOR",
    "VIRIAL_DISPERSION_ETA",
    "StarClusterDynamicsSummary",
    "ambartsumian_evaporation_time_myr",
    "cluster_escape_velocity_kms",
    "cluster_virial_dispersion_kms",
    "core_collapse_time_myr",
    "king_concentration_c",
    "mass_segregation_time_myr",
    "spitzer_half_mass_relaxation_time_myr",
    "summarize_star_cluster_dynamics",
]

#: Gravitational constant in pc M_sun^-1 (km s^-1)^2 (IAU 2015 nominal GM_sun).
G_PC_MSUN_KMS2: float = 4.300_917_270_036_28e-3

#: Conversion factor from pc / (km s^-1) to Myr (Julian year = 365.25 d).
PC_PER_KMS_TO_MYR: float = 0.977_792_221_680_789_1

#: Gravitational constant in pc^3 M_sun^-1 Myr^-2.
G_PC3_MSUN_MYR2: float = G_PC_MSUN_KMS2 / (PC_PER_KMS_TO_MYR * PC_PER_KMS_TO_MYR)

#: Spitzer & Hart (1971) half-mass relaxation numerical prefactor.
SPITZER_RELAXATION_PREFACTOR: float = 0.138

#: Default mean stellar mass <m> in M_sun for a standard Kroupa/Chabrier IMF.
DEFAULT_MEAN_STAR_MASS_MSUN: float = 0.5

#: Default Coulomb logarithm factor gamma in ln(gamma * N) (Giersz & Heggie 1994).
DEFAULT_COULOMB_GAMMA: float = 0.11

#: Default multi-mass core-collapse ratio t_cc / t_rh (Portegies Zwart & McMillan 2002).
DEFAULT_CORE_COLLAPSE_RATIO: float = 0.2

#: Default Ambartsumian (1938) / Spitzer (1987) evaporation ratio t_evap / t_rh.
DEFAULT_EVAPORATION_FACTOR: float = 136.0

#: Plummer/Spitzer 1D virial dispersion structure factor eta (sigma_1D^2 = G M / (eta r_h)).
VIRIAL_DISPERSION_ETA: float = 7.5


@dataclass(frozen=True)
class StarClusterDynamicsSummary:
    """Summary of derived star cluster internal dynamical properties.

    Attributes
    ----------
    m_cluster_msun : float
        Total cluster stellar mass :math:`M_{\\mathrm{cl}}` in :math:`M_\\odot`.
    r_half_pc : float
        Three-dimensional half-mass radius :math:`r_h` in :math:`\\mathrm{pc}`.
    mean_star_mass_msun : float
        Mean stellar mass :math:`\\langle m \\rangle` in :math:`M_\\odot`.
    n_stars : float
        Effective number of stars :math:`N = M_{\\mathrm{cl}} / \\langle m \\rangle`.
    t_rh_myr : float
        Spitzer & Hart (1971) half-mass two-body relaxation time
        :math:`t_{\\mathrm{rh}}` in :math:`\\mathrm{Myr}`.
    t_cc_myr : float
        Core-collapse timescale :math:`t_{\\mathrm{cc}}` in :math:`\\mathrm{Myr}`.
    t_evap_myr : float
        Classical isolated cluster evaporation timescale
        :math:`t_{\\mathrm{evap}}` in :math:`\\mathrm{Myr}`.
    v_esc_kms : float
        Characteristic escape velocity :math:`v_{\\mathrm{esc}}` at :math:`r_h`
        in :math:`\\mathrm{km\\,s^{-1}}`.
    sigma_1d_kms : float
        1D virial velocity dispersion :math:`\\sigma_{\\mathrm{1D}}` in
        :math:`\\mathrm{km\\,s^{-1}}`.
    t_seg_myr : float | None
        Mass-segregation timescale :math:`t_{\\mathrm{seg}}(m)` in
        :math:`\\mathrm{Myr}` for ``tracer_star_mass_msun``, or ``None`` if no
        tracer mass was supplied.
    king_concentration : float | None
        King (1962) concentration parameter :math:`c = \\log_{10}(r_t / r_c)`,
        or ``None`` if tidal and core radii were not supplied.
    """

    m_cluster_msun: float
    r_half_pc: float
    mean_star_mass_msun: float
    n_stars: float
    t_rh_myr: float
    t_cc_myr: float
    t_evap_myr: float
    v_esc_kms: float
    sigma_1d_kms: float
    t_seg_myr: float | None = None
    king_concentration: float | None = None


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


def _ensure_finite_positive_result(value: float, label: str) -> float:
    if not math.isfinite(value) or value <= 0.0:
        raise ValueError(f"Computed {label} overflowed or underflowed to {value!r}")
    return value


def spitzer_half_mass_relaxation_time_myr(
    m_cluster_msun: float,
    r_half_pc: float,
    *,
    mean_star_mass_msun: float = DEFAULT_MEAN_STAR_MASS_MSUN,
    coulomb_gamma: float = DEFAULT_COULOMB_GAMMA,
) -> float:
    """Compute the Spitzer & Hart (1971) half-mass two-body relaxation time.

    Implements Portegies Zwart, McMillan & Gieles (2010, ARA&A, 48, 431, Eq. 5)
    following Spitzer & Hart (1971, ApJ, 164, 399):

    .. math::

        t_{\\mathrm{rh}} = \\frac{0.138\\,N}{\\ln(\\gamma N)}
        \\sqrt{\\frac{r_h^3}{G M_{\\mathrm{cl}}}}

    where :math:`N = M_{\\mathrm{cl}} / \\langle m \\rangle` is the effective
    number of stars.

    Parameters
    ----------
    m_cluster_msun : float
        Total cluster mass :math:`M_{\\mathrm{cl}}` in :math:`M_\\odot` (strictly positive).
    r_half_pc : float
        Half-mass radius :math:`r_h` in :math:`\\mathrm{pc}` (strictly positive).
    mean_star_mass_msun : float, optional
        Mean stellar mass :math:`\\langle m \\rangle` in :math:`M_\\odot`
        (default ``0.5``).
    coulomb_gamma : float, optional
        Coulomb logarithm coefficient :math:`\\gamma` in :math:`\\ln(\\gamma N)`
        (default ``0.11``; Giersz & Heggie 1994).

    Returns
    -------
    float
        Half-mass two-body relaxation time :math:`t_{\\mathrm{rh}}` in
        :math:`\\mathrm{Myr}`.

    Raises
    ------
    ValueError
        If any input is non-finite, boolean, non-positive, or if
        :math:`\\gamma N \\le 1`.
    """
    m_cl = _validate_positive(m_cluster_msun, "m_cluster_msun")
    r_h = _validate_positive(r_half_pc, "r_half_pc")
    m_mean = _validate_positive(mean_star_mass_msun, "mean_star_mass_msun")
    gamma = _validate_positive(coulomb_gamma, "coulomb_gamma")

    n_stars = m_cl / m_mean
    gamma_n = gamma * n_stars
    if not math.isfinite(gamma_n) or gamma_n <= 1.0:
        raise ValueError(
            f"coulomb_gamma * (m_cluster_msun / mean_star_mass_msun) must exceed 1.0 "
            f"for a positive Coulomb logarithm, got {gamma_n!r}"
        )

    coulomb_ln = math.log(gamma_n)
    t_dyn_myr = r_h * math.sqrt(r_h / (G_PC3_MSUN_MYR2 * m_cl))
    t_rh_myr = (SPITZER_RELAXATION_PREFACTOR * n_stars / coulomb_ln) * t_dyn_myr
    return _ensure_finite_positive_result(t_rh_myr, "t_rh_myr")


def core_collapse_time_myr(
    t_rh_myr: float,
    *,
    ratio_cc: float = DEFAULT_CORE_COLLAPSE_RATIO,
) -> float:
    """Compute the cluster core-collapse timescale from :math:`t_{\\mathrm{rh}}`.

    For realistic multi-mass star clusters, gravothermal core collapse occurs
    on :math:`t_{\\mathrm{cc}} \\simeq 0.2\\,t_{\\mathrm{rh}}` (Portegies Zwart
    & McMillan 2002, ApJ, 576, 899), whereas an idealized single-mass
    equal-component Plummer sphere collapses at
    :math:`t_{\\mathrm{cc}} \\simeq 15\\,t_{\\mathrm{rh}}` (Spitzer 1987).

    Parameters
    ----------
    t_rh_myr : float
        Half-mass relaxation time :math:`t_{\\mathrm{rh}}` in :math:`\\mathrm{Myr}`
        (strictly positive).
    ratio_cc : float, optional
        Dimensionless ratio :math:`t_{\\mathrm{cc}} / t_{\\mathrm{rh}}`
        (default ``0.2`` for multi-mass clusters; use ``~15.0`` for
        single-component equal-mass models).

    Returns
    -------
    float
        Core-collapse timescale :math:`t_{\\mathrm{cc}}` in :math:`\\mathrm{Myr}`.

    Raises
    ------
    ValueError
        If any input is non-finite, boolean, or non-positive.
    """
    t_rh = _validate_positive(t_rh_myr, "t_rh_myr")
    ratio = _validate_positive(ratio_cc, "ratio_cc")
    return _ensure_finite_positive_result(ratio * t_rh, "t_cc_myr")


def mass_segregation_time_myr(
    t_rh_myr: float,
    star_mass_msun: float,
    *,
    mean_star_mass_msun: float = DEFAULT_MEAN_STAR_MASS_MSUN,
) -> float:
    """Compute the Spitzer (1969) dynamical mass-segregation timescale.

    Massive stars sink toward the cluster core via dynamical friction on a
    timescale inversely proportional to their mass (Spitzer 1969, ApJL, 158,
    L139; Portegies Zwart et al. 2010, ARA&A, 48, 431, Eq. 6):

    .. math::

        t_{\\mathrm{seg}}(m) = \\frac{\\langle m \\rangle}{m}\\,t_{\\mathrm{rh}}

    Parameters
    ----------
    t_rh_myr : float
        Half-mass relaxation time :math:`t_{\\mathrm{rh}}` in :math:`\\mathrm{Myr}`
        (strictly positive).
    star_mass_msun : float
        Mass :math:`m` of the tracer star in :math:`M_\\odot` (strictly positive).
    mean_star_mass_msun : float, optional
        Mean stellar mass :math:`\\langle m \\rangle` in :math:`M_\\odot`
        (default ``0.5``).

    Returns
    -------
    float
        Mass-segregation timescale :math:`t_{\\mathrm{seg}}(m)` in
        :math:`\\mathrm{Myr}`.

    Raises
    ------
    ValueError
        If any input is non-finite, boolean, or non-positive.
    """
    t_rh = _validate_positive(t_rh_myr, "t_rh_myr")
    m_star = _validate_positive(star_mass_msun, "star_mass_msun")
    m_mean = _validate_positive(mean_star_mass_msun, "mean_star_mass_msun")
    return _ensure_finite_positive_result((m_mean / m_star) * t_rh, "t_seg_myr")


def king_concentration_c(
    r_tidal_pc: float,
    r_core_pc: float,
) -> float:
    """Compute the King (1962) concentration parameter :math:`c = \\log_{10}(r_t / r_c)`.

    Typical Milky Way globular clusters span :math:`c \\approx 0.5\\text{--}2.5`,
    with core-collapsed clusters reaching :math:`c \\gtrsim 2.5` (King 1962, AJ,
    67, 471; Binney & Tremaine 2008).

    Parameters
    ----------
    r_tidal_pc : float
        Tidal (limiting) radius :math:`r_t` in :math:`\\mathrm{pc}` (strictly
        greater than ``r_core_pc``).
    r_core_pc : float
        Core radius :math:`r_c` in :math:`\\mathrm{pc}` (strictly positive).

    Returns
    -------
    float
        Dimensionless King concentration parameter :math:`c > 0`.

    Raises
    ------
    ValueError
        If either radius is non-finite, boolean, non-positive, or if
        ``r_tidal_pc <= r_core_pc``.
    """
    r_t = _validate_positive(r_tidal_pc, "r_tidal_pc")
    r_c = _validate_positive(r_core_pc, "r_core_pc")
    if r_t <= r_c:
        raise ValueError(
            f"r_tidal_pc must be strictly greater than r_core_pc, got r_tidal_pc={r_t!r}, r_core_pc={r_c!r}"
        )
    return _ensure_finite_positive_result(math.log10(r_t / r_c), "king_concentration_c")


def cluster_escape_velocity_kms(
    m_cluster_msun: float,
    r_half_pc: float,
) -> float:
    """Compute the characteristic cluster escape velocity at the half-mass radius.

    .. math::

        v_{\\mathrm{esc}} = \\sqrt{\\frac{2 G M_{\\mathrm{cl}}}{r_h}}

    (Spitzer 1987; Binney & Tremaine 2008).

    Parameters
    ----------
    m_cluster_msun : float
        Total cluster mass :math:`M_{\\mathrm{cl}}` in :math:`M_\\odot` (strictly positive).
    r_half_pc : float
        Half-mass radius :math:`r_h` in :math:`\\mathrm{pc}` (strictly positive).

    Returns
    -------
    float
        Characteristic escape velocity :math:`v_{\\mathrm{esc}}` in
        :math:`\\mathrm{km\\,s^{-1}}`.

    Raises
    ------
    ValueError
        If any input is non-finite, boolean, or non-positive.
    """
    m_cl = _validate_positive(m_cluster_msun, "m_cluster_msun")
    r_h = _validate_positive(r_half_pc, "r_half_pc")
    v_esc = math.sqrt((2.0 * G_PC_MSUN_KMS2 * m_cl) / r_h)
    return _ensure_finite_positive_result(v_esc, "v_esc_kms")


def cluster_virial_dispersion_kms(
    m_cluster_msun: float,
    r_half_pc: float,
) -> float:
    """Compute the 1D virial velocity dispersion of a Plummer/Spitzer cluster.

    Using the Spitzer (1987) virial relation for a cluster with
    :math:`r_h \\approx 0.77\\,r_{\\mathrm{vir}}` (structure factor
    :math:`\\eta = 7.5`):

    .. math::

        \\sigma_{\\mathrm{1D}} = \\sqrt{\\frac{G M_{\\mathrm{cl}}}{7.5\\,r_h}}

    which satisfies :math:`v_{\\mathrm{esc}} / \\sigma_{\\mathrm{1D}} = \\sqrt{15}
    \\approx 3.873`.

    Parameters
    ----------
    m_cluster_msun : float
        Total cluster mass :math:`M_{\\mathrm{cl}}` in :math:`M_\\odot` (strictly positive).
    r_half_pc : float
        Half-mass radius :math:`r_h` in :math:`\\mathrm{pc}` (strictly positive).

    Returns
    -------
    float
        1D virial velocity dispersion :math:`\\sigma_{\\mathrm{1D}}` in
        :math:`\\mathrm{km\\,s^{-1}}`.

    Raises
    ------
    ValueError
        If any input is non-finite, boolean, or non-positive.
    """
    m_cl = _validate_positive(m_cluster_msun, "m_cluster_msun")
    r_h = _validate_positive(r_half_pc, "r_half_pc")
    sigma_1d = math.sqrt((G_PC_MSUN_KMS2 * m_cl) / (VIRIAL_DISPERSION_ETA * r_h))
    return _ensure_finite_positive_result(sigma_1d, "sigma_1d_kms")


def ambartsumian_evaporation_time_myr(
    t_rh_myr: float,
    *,
    factor: float = DEFAULT_EVAPORATION_FACTOR,
) -> float:
    """Compute the classical isolated cluster evaporation timescale.

    In the Ambartsumian (1938) / Spitzer (1987) evaporation model, the fraction
    of stars in the Maxwellian tail above :math:`v_{\\mathrm{esc}}` escapes each
    relaxation time, yielding :math:`t_{\\mathrm{evap}} \\approx 136\\,t_{\\mathrm{rh}}`.

    Parameters
    ----------
    t_rh_myr : float
        Half-mass relaxation time :math:`t_{\\mathrm{rh}}` in :math:`\\mathrm{Myr}`
        (strictly positive).
    factor : float, optional
        Evaporation-to-relaxation time ratio (default ``136.0``).

    Returns
    -------
    float
        Isolated evaporation timescale :math:`t_{\\mathrm{evap}}` in
        :math:`\\mathrm{Myr}`.

    Raises
    ------
    ValueError
        If any input is non-finite, boolean, or non-positive.
    """
    t_rh = _validate_positive(t_rh_myr, "t_rh_myr")
    fac = _validate_positive(factor, "factor")
    return _ensure_finite_positive_result(fac * t_rh, "t_evap_myr")


def summarize_star_cluster_dynamics(
    m_cluster_msun: float,
    r_half_pc: float,
    *,
    mean_star_mass_msun: float = DEFAULT_MEAN_STAR_MASS_MSUN,
    coulomb_gamma: float = DEFAULT_COULOMB_GAMMA,
    ratio_cc: float = DEFAULT_CORE_COLLAPSE_RATIO,
    evaporation_factor: float = DEFAULT_EVAPORATION_FACTOR,
    tracer_star_mass_msun: float | None = None,
    r_tidal_pc: float | None = None,
    r_core_pc: float | None = None,
) -> StarClusterDynamicsSummary:
    """Compute a complete internal dynamical summary for a star cluster.

    Parameters
    ----------
    m_cluster_msun : float
        Total cluster mass :math:`M_{\\mathrm{cl}}` in :math:`M_\\odot`.
    r_half_pc : float
        Half-mass radius :math:`r_h` in :math:`\\mathrm{pc}`.
    mean_star_mass_msun : float, optional
        Mean stellar mass :math:`\\langle m \\rangle` in :math:`M_\\odot`
        (default ``0.5``).
    coulomb_gamma : float, optional
        Coulomb logarithm coefficient :math:`\\gamma` (default ``0.11``).
    ratio_cc : float, optional
        Core-collapse ratio :math:`t_{\\mathrm{cc}} / t_{\\mathrm{rh}}`
        (default ``0.2``).
    evaporation_factor : float, optional
        Evaporation ratio :math:`t_{\\mathrm{evap}} / t_{\\mathrm{rh}}`
        (default ``136.0``).
    tracer_star_mass_msun : float | None, optional
        Optional tracer star mass in :math:`M_\\odot` for computing
        :math:`t_{\\mathrm{seg}}`.
    r_tidal_pc : float | None, optional
        Optional tidal radius in :math:`\\mathrm{pc}` (must be paired with
        ``r_core_pc``).
    r_core_pc : float | None, optional
        Optional core radius in :math:`\\mathrm{pc}` (must be paired with
        ``r_tidal_pc``).

    Returns
    -------
    StarClusterDynamicsSummary
        Frozen dataclass containing all derived timescales, velocities, and
        optional segregation/concentration diagnostics.

    Raises
    ------
    ValueError
        If any input fails validation or if only one of ``r_tidal_pc`` /
        ``r_core_pc`` is provided.
    """
    m_cl = _validate_positive(m_cluster_msun, "m_cluster_msun")
    r_h = _validate_positive(r_half_pc, "r_half_pc")
    m_mean = _validate_positive(mean_star_mass_msun, "mean_star_mass_msun")

    if (r_tidal_pc is None) != (r_core_pc is None):
        raise ValueError("r_tidal_pc and r_core_pc must either both be provided or both be None")

    t_rh = spitzer_half_mass_relaxation_time_myr(
        m_cl,
        r_h,
        mean_star_mass_msun=m_mean,
        coulomb_gamma=coulomb_gamma,
    )
    t_cc = core_collapse_time_myr(t_rh, ratio_cc=ratio_cc)
    t_evap = ambartsumian_evaporation_time_myr(t_rh, factor=evaporation_factor)
    v_esc = cluster_escape_velocity_kms(m_cl, r_h)
    sigma_1d = cluster_virial_dispersion_kms(m_cl, r_h)

    t_seg: float | None = None
    if tracer_star_mass_msun is not None:
        t_seg = mass_segregation_time_myr(
            t_rh,
            tracer_star_mass_msun,
            mean_star_mass_msun=m_mean,
        )

    c_king: float | None = None
    if r_tidal_pc is not None and r_core_pc is not None:
        c_king = king_concentration_c(r_tidal_pc, r_core_pc)

    return StarClusterDynamicsSummary(
        m_cluster_msun=m_cl,
        r_half_pc=r_h,
        mean_star_mass_msun=m_mean,
        n_stars=m_cl / m_mean,
        t_rh_myr=t_rh,
        t_cc_myr=t_cc,
        t_evap_myr=t_evap,
        v_esc_kms=v_esc,
        sigma_1d_kms=sigma_1d,
        t_seg_myr=t_seg,
        king_concentration=c_king,
    )
