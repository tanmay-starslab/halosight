"""Pure-Python globular cluster systems as dark-matter halo-mass tracers.

Zero-dependency, offline utilities for globular cluster (GC) system scaling
relations, halo-mass estimation from total GC mass and GC counts, specific
frequency and specific mass metrics, Gaussian globular cluster luminosity
function (GCLF) completeness corrections, and GC system half-number radius
scalings without requiring ``astropy`` or ``scipy``.

References
----------
- Harris, W. E., & van den Bergh, S. (1981), AJ, 86, 1627 (globular cluster
  specific frequency :math:`S_N = N_{\\mathrm{GC}} \\, 10^{0.4(M_V + 15)}`).
- Peng, E. W., Jordán, A., Côté, P., et al. (2008), ApJ, 681, 197 (ACS Virgo
  Cluster Survey; globular cluster specific mass
  :math:`S_M = 100 \\, M_{\\mathrm{GC}} / M_\\star`).
- Spitler, L. R., & Forbes, D. A. (2009), MNRAS, 392, L1 (direct proportionality
  between total globular cluster system mass and dark-matter halo mass).
- Hudson, M. J., Harris, G. L., & Harris, W. E. (2014), ApJ, 787, L5 (linear
  globular cluster-to-halo mass ratio
  :math:`M_{\\mathrm{GC}} / M_{\\mathrm{halo}} \\simeq 3.9 \\times 10^{-5}`).
- Forbes, D. A. (2017), MNRAS, 472, L104 (globular cluster system half-number
  radius scaling with dark-matter halo virial radius).
- Harris, W. E., Blakeslee, J. P., & Harris, G. L. H. (2017), ApJ, 836, 67
  (globular cluster system mass and number counts as halo-mass estimators,
  :math:`M_{\\mathrm{halo}} \\approx 5 \\times 10^9 \\, M_\\odot \\cdot N_{\\mathrm{GC}}`).
- Hudson, M. J., & Robison, B. (2018), MNRAS, 477, 3869 (spatial extent of
  globular cluster systems relative to host dark-matter halo virial radius,
  :math:`R_{e,\\mathrm{GC}} \\approx 0.037 \\, R_{\\mathrm{vir}}`).
"""

from __future__ import annotations

import math
from dataclasses import dataclass
from typing import Any

__all__ = [
    "DEFAULT_GCLF_SIGMA_MAG",
    "DEFAULT_GCLF_TURNOVER_MV",
    "DEFAULT_GC_HALF_NUMBER_RADIUS_RATIO",
    "DEFAULT_MEAN_GC_MASS_MSUN",
    "GCLFParameters",
    "GlobularClusterHaloEstimate",
    "HARRIS17_MASS_PER_GC_MSUN",
    "HUDSON14_ETA_GC",
    "MAX_SN_EXPONENT",
    "SN_REFERENCE_MV",
    "gc_specific_frequency_sn",
    "gc_specific_mass_sm",
    "gc_system_half_number_radius_kpc",
    "gclf_completeness_fraction",
    "gclf_total_gc_number",
    "harris17_halo_mass_from_ngc_msun",
    "hudson14_gc_mass_from_halo_msun",
    "hudson14_halo_mass_from_gc_msun",
    "summarize_gc_system",
]

#: Linear GC-to-halo mass ratio M_GC / M_halo (Hudson, Harris & Harris 2014; Harris et al. 2017).
HUDSON14_ETA_GC: float = 3.9e-5

#: Mean dark-matter halo mass per globular cluster [Msun] (Harris, Blakeslee & Harris 2017).
HARRIS17_MASS_PER_GC_MSUN: float = 5.0e9

#: Canonical Gaussian GCLF turnover absolute V-band magnitude [mag].
DEFAULT_GCLF_TURNOVER_MV: float = -7.4

#: Canonical Gaussian GCLF dispersion sigma_V [mag].
DEFAULT_GCLF_SIGMA_MAG: float = 1.2

#: Ratio of GC system half-number radius to halo virial radius R_{e,GC} / R_vir
#: (Forbes 2017; Hudson & Robison 2018).
DEFAULT_GC_HALF_NUMBER_RADIUS_RATIO: float = 0.037

#: Canonical mean individual globular cluster stellar mass [Msun] (Harris et al. 2017).
DEFAULT_MEAN_GC_MASS_MSUN: float = 2.0e5

#: Reference absolute V-band magnitude M_V = -15.0 defining specific frequency S_N
#: (Harris & van den Bergh 1981).
SN_REFERENCE_MV: float = -15.0

#: Maximum allowed base-10 exponent 0.4 * (M_V + 15) in S_N to avoid floating-point overflow.
MAX_SN_EXPONENT: float = 300.0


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


def _ensure_finite_result(value: float, name: str) -> float:
    if not math.isfinite(value):
        raise ValueError(f"Computed {name} overflowed to a non-finite value ({value!r})")
    return value


@dataclass(frozen=True)
class GCLFParameters:
    """Parameters of a Gaussian globular cluster luminosity function (GCLF).

    Attributes
    ----------
    m_v_turnover : float
        GCLF turnover absolute V-band magnitude :math:`M_{V,\\mathrm{TO}}`
        in magnitudes (default ``-7.4``).
    sigma_gclf : float
        Gaussian GCLF dispersion :math:`\\sigma_{\\mathrm{GCLF}}` in magnitudes
        (:math:`> 0`, default ``1.2``).
    """

    m_v_turnover: float = DEFAULT_GCLF_TURNOVER_MV
    sigma_gclf: float = DEFAULT_GCLF_SIGMA_MAG

    def __post_init__(self) -> None:
        m_v_to = _require_finite_float(self.m_v_turnover, "m_v_turnover")
        sigma = _validate_positive(self.sigma_gclf, "sigma_gclf")
        object.__setattr__(self, "m_v_turnover", m_v_to)
        object.__setattr__(self, "sigma_gclf", sigma)


@dataclass(frozen=True)
class GlobularClusterHaloEstimate:
    """Summary of globular cluster system halo-mass and structural diagnostics.

    Attributes
    ----------
    n_gc_observed : float
        Observed number of globular clusters above the survey magnitude limit.
    gclf_completeness : float
        Fraction of the Gaussian GCLF brighter than the magnitude limit
        (``1.0`` when no magnitude limit is supplied).
    n_gc_total : float
        Completeness-corrected total number of globular clusters
        :math:`N_{\\mathrm{GC}}`.
    m_gc_msun : float
        Estimated total globular cluster system mass :math:`M_{\\mathrm{GC}}`
        in :math:`M_\\odot`.
    m_halo_from_mass_msun : float
        Dark-matter halo mass :math:`M_{\\mathrm{halo}}` in :math:`M_\\odot`
        inferred via Hudson, Harris & Harris (2014) from :math:`M_{\\mathrm{GC}}`.
    m_halo_from_ngc_msun : float
        Dark-matter halo mass :math:`M_{\\mathrm{halo}}` in :math:`M_\\odot`
        inferred via Harris, Blakeslee & Harris (2017) from :math:`N_{\\mathrm{GC}}`.
    specific_frequency_sn : float | None
        Harris & van den Bergh (1981) specific frequency :math:`S_N` when
        host galaxy :math:`M_V` is provided, else ``None``.
    specific_mass_sm : float | None
        Peng et al. (2008) specific mass :math:`S_M` (percent of stellar mass
        in GCs) when host stellar mass :math:`M_\\star` is provided, else ``None``.
    r_e_gc_kpc : float | None
        GC system half-number radius :math:`R_{e,\\mathrm{GC}}` in kpc when
        halo virial radius :math:`R_{\\mathrm{vir}}` is provided, else ``None``.
    """

    n_gc_observed: float
    gclf_completeness: float
    n_gc_total: float
    m_gc_msun: float
    m_halo_from_mass_msun: float
    m_halo_from_ngc_msun: float
    specific_frequency_sn: float | None = None
    specific_mass_sm: float | None = None
    r_e_gc_kpc: float | None = None


def hudson14_gc_mass_from_halo_msun(
    m_halo_msun: float,
    *,
    eta_gc: float = HUDSON14_ETA_GC,
) -> float:
    """Compute total globular cluster system mass from dark-matter halo mass.

    Evaluates the linear GC-to-halo mass relation of Hudson, Harris & Harris
    (2014, ApJ 787, L5) and Harris, Blakeslee & Harris (2017, ApJ 836, 67),
    building on Spitler & Forbes (2009):

    .. math::
        M_{\\mathrm{GC}} = \\eta_{\\mathrm{GC}} \\, M_{\\mathrm{halo}},
        \\qquad \\eta_{\\mathrm{GC}} = 3.9 \\times 10^{-5}.

    Parameters
    ----------
    m_halo_msun : float
        Host dark-matter halo mass :math:`M_{\\mathrm{halo}}` in
        :math:`M_\\odot` (:math:`> 0`).
    eta_gc : float, optional
        Dimensionless GC-to-halo mass ratio :math:`\\eta_{\\mathrm{GC}}`
        (:math:`> 0`, default ``3.9e-5``).

    Returns
    -------
    float
        Total globular cluster system mass :math:`M_{\\mathrm{GC}}` in
        :math:`M_\\odot`.
    """
    m_halo = _validate_positive(m_halo_msun, "m_halo_msun")
    eta = _validate_positive(eta_gc, "eta_gc")
    return _ensure_finite_result(eta * m_halo, "m_gc_msun")


def hudson14_halo_mass_from_gc_msun(
    m_gc_msun: float,
    *,
    eta_gc: float = HUDSON14_ETA_GC,
) -> float:
    """Infer dark-matter halo mass from total globular cluster system mass.

    Exact analytic inverse of :func:`hudson14_gc_mass_from_halo_msun`
    (Hudson, Harris & Harris 2014, ApJ 787, L5; Harris et al. 2017):

    .. math::
        M_{\\mathrm{halo}} = \\frac{M_{\\mathrm{GC}}}{\\eta_{\\mathrm{GC}}},
        \\qquad \\eta_{\\mathrm{GC}} = 3.9 \\times 10^{-5}.

    Parameters
    ----------
    m_gc_msun : float
        Total globular cluster system mass :math:`M_{\\mathrm{GC}}` in
        :math:`M_\\odot` (:math:`> 0`).
    eta_gc : float, optional
        Dimensionless GC-to-halo mass ratio :math:`\\eta_{\\mathrm{GC}}`
        (:math:`> 0`, default ``3.9e-5``).

    Returns
    -------
    float
        Dark-matter halo mass :math:`M_{\\mathrm{halo}}` in :math:`M_\\odot`.
    """
    m_gc = _validate_positive(m_gc_msun, "m_gc_msun")
    eta = _validate_positive(eta_gc, "eta_gc")
    return _ensure_finite_result(m_gc / eta, "m_halo_msun")


def harris17_halo_mass_from_ngc_msun(
    n_gc: float,
    *,
    mass_per_gc_msun: float = HARRIS17_MASS_PER_GC_MSUN,
) -> float:
    """Estimate dark-matter halo mass directly from total globular cluster count.

    Implements the simple halo-mass estimator of Harris, Blakeslee & Harris
    (2017, ApJ 836, 67):

    .. math::
        M_{\\mathrm{halo}} \\approx 5 \\times 10^9 \\, M_\\odot \\cdot N_{\\mathrm{GC}}.

    Parameters
    ----------
    n_gc : float
        Total number of globular clusters :math:`N_{\\mathrm{GC}}` (:math:`> 0`).
    mass_per_gc_msun : float, optional
        Mean halo mass per globular cluster in :math:`M_\\odot` (:math:`> 0`,
        default ``5.0e9``).

    Returns
    -------
    float
        Estimated dark-matter halo mass :math:`M_{\\mathrm{halo}}` in
        :math:`M_\\odot`.
    """
    count = _validate_positive(n_gc, "n_gc")
    mass_per_gc = _validate_positive(mass_per_gc_msun, "mass_per_gc_msun")
    return _ensure_finite_result(count * mass_per_gc, "m_halo_msun")


def gc_specific_frequency_sn(n_gc: float, m_v_abs: float) -> float:
    """Compute the Harris & van den Bergh (1981) GC specific frequency :math:`S_N`.

    Normalizes the globular cluster count :math:`N_{\\mathrm{GC}}` to a fiducial
    host galaxy luminosity of :math:`M_V = -15.0`:

    .. math::
        S_N = N_{\\mathrm{GC}} \\cdot 10^{0.4 (M_V + 15.0)}.

    Parameters
    ----------
    n_gc : float
        Total number of globular clusters :math:`N_{\\mathrm{GC}}`
        (:math:`\\ge 0`).
    m_v_abs : float
        Host galaxy absolute V-band magnitude :math:`M_V` in magnitudes.

    Returns
    -------
    float
        Dimensionless specific frequency :math:`S_N`. Equals ``float(n_gc)``
        exactly when ``m_v_abs == -15.0``.
    """
    count = _validate_non_negative(n_gc, "n_gc")
    m_v = _require_finite_float(m_v_abs, "m_v_abs")
    exponent = 0.4 * (m_v - SN_REFERENCE_MV)
    if exponent > MAX_SN_EXPONENT:
        raise ValueError(
            f"0.4 * (m_v_abs + 15.0) = {exponent!r} exceeds MAX_SN_EXPONENT ({MAX_SN_EXPONENT}) and would overflow"
        )
    if count == 0.0:
        return 0.0
    return _ensure_finite_result(count * (10.0**exponent), "specific_frequency_sn")


def gc_specific_mass_sm(m_gc_msun: float, m_star_msun: float) -> float:
    """Compute the Peng et al. (2008) GC specific mass :math:`S_M`.

    Expresses the total globular cluster system mass as a percentage of the
    host galaxy stellar mass:

    .. math::
        S_M = 100 \\, \\frac{M_{\\mathrm{GC}}}{M_\\star}.

    Parameters
    ----------
    m_gc_msun : float
        Total globular cluster system mass :math:`M_{\\mathrm{GC}}` in
        :math:`M_\\odot` (:math:`\\ge 0`).
    m_star_msun : float
        Host galaxy stellar mass :math:`M_\\star` in :math:`M_\\odot`
        (:math:`> 0`).

    Returns
    -------
    float
        Specific mass :math:`S_M` in percent (dimensionless).
    """
    m_gc = _validate_non_negative(m_gc_msun, "m_gc_msun")
    m_star = _validate_positive(m_star_msun, "m_star_msun")
    return _ensure_finite_result(100.0 * (m_gc / m_star), "specific_mass_sm")


def gclf_completeness_fraction(
    m_v_limit: float,
    *,
    m_v_turnover: float = DEFAULT_GCLF_TURNOVER_MV,
    sigma_gclf: float = DEFAULT_GCLF_SIGMA_MAG,
) -> float:
    """Compute fraction of a Gaussian GCLF brighter than magnitude limit :math:`M_{V,\\mathrm{lim}}`.

    For a Gaussian globular cluster luminosity function centered at turnover
    magnitude :math:`M_{V,\\mathrm{TO}}` with dispersion :math:`\\sigma`, the
    cumulative fraction of clusters brighter than :math:`M_{V,\\mathrm{lim}}`
    (i.e., :math:`M_V < M_{V,\\mathrm{lim}}`) is:

    .. math::
        f(< M_{V,\\mathrm{lim}}) = \\frac{1}{2} \\,
        \\mathrm{erfc}\\!\\left(\\frac{M_{V,\\mathrm{TO}} - M_{V,\\mathrm{lim}}}
        {\\sqrt{2} \\, \\sigma}\\right).

    Parameters
    ----------
    m_v_limit : float
        Survey absolute V-band magnitude limit :math:`M_{V,\\mathrm{lim}}`
        in magnitudes. Fainter (more positive) limits yield larger fractions.
    m_v_turnover : float, optional
        GCLF turnover absolute V-band magnitude :math:`M_{V,\\mathrm{TO}}`
        in magnitudes (default ``-7.4``).
    sigma_gclf : float, optional
        Gaussian GCLF dispersion :math:`\\sigma` in magnitudes (:math:`> 0`,
        default ``1.2``).

    Returns
    -------
    float
        Completeness fraction in ``[0.0, 1.0]``. Equals ``0.5`` exactly when
        ``m_v_limit == m_v_turnover``, approaches ``1.0`` for faint limits
        (:math:`M_{V,\\mathrm{lim}} \\gg M_{V,\\mathrm{TO}}`), and approaches
        ``0.0`` for bright limits (:math:`M_{V,\\mathrm{lim}} \\ll M_{V,\\mathrm{TO}}`).
    """
    m_lim = _require_finite_float(m_v_limit, "m_v_limit")
    m_to = _require_finite_float(m_v_turnover, "m_v_turnover")
    sigma = _validate_positive(sigma_gclf, "sigma_gclf")
    z = (m_to - m_lim) / (math.sqrt(2.0) * sigma)
    return 0.5 * math.erfc(z)


def gclf_total_gc_number(
    n_gc_observed: float,
    m_v_limit: float,
    *,
    m_v_turnover: float = DEFAULT_GCLF_TURNOVER_MV,
    sigma_gclf: float = DEFAULT_GCLF_SIGMA_MAG,
) -> float:
    """Correct an observed GC count for GCLF magnitude-limit incompleteness.

    Divides the observed cluster count :math:`N_{\\mathrm{GC,obs}}` detected
    brighter than :math:`M_{V,\\mathrm{lim}}` by the Gaussian GCLF completeness
    fraction :func:`gclf_completeness_fraction`:

    .. math::
        N_{\\mathrm{GC}} = \\frac{N_{\\mathrm{GC,obs}}}{f(< M_{V,\\mathrm{lim}})}.

    Parameters
    ----------
    n_gc_observed : float
        Observed number of globular clusters brighter than ``m_v_limit``
        (:math:`\\ge 0`).
    m_v_limit : float
        Survey absolute V-band magnitude limit :math:`M_{V,\\mathrm{lim}}`
        in magnitudes.
    m_v_turnover : float, optional
        GCLF turnover absolute V-band magnitude :math:`M_{V,\\mathrm{TO}}`
        in magnitudes (default ``-7.4``).
    sigma_gclf : float, optional
        Gaussian GCLF dispersion :math:`\\sigma` in magnitudes (:math:`> 0`,
        default ``1.2``).

    Returns
    -------
    float
        Completeness-corrected total globular cluster count
        :math:`N_{\\mathrm{GC}}`.
    """
    n_obs = _validate_non_negative(n_gc_observed, "n_gc_observed")
    completeness = gclf_completeness_fraction(
        m_v_limit,
        m_v_turnover=m_v_turnover,
        sigma_gclf=sigma_gclf,
    )
    if completeness <= 0.0:
        raise ValueError(
            "gclf_completeness_fraction underflowed to 0.0 for "
            f"m_v_limit={m_v_limit!r}, m_v_turnover={m_v_turnover!r}, "
            f"sigma_gclf={sigma_gclf!r}; cannot apply completeness correction"
        )
    return _ensure_finite_result(n_obs / completeness, "n_gc_total")


def gc_system_half_number_radius_kpc(
    r_vir_kpc: float,
    *,
    ratio: float = DEFAULT_GC_HALF_NUMBER_RADIUS_RATIO,
) -> float:
    """Compute the GC system half-number radius from dark-matter halo virial radius.

    Implements the linear scaling of Forbes (2017, MNRAS 472, L104) and
    Hudson & Robison (2018, MNRAS 477, 3869):

    .. math::
        R_{e,\\mathrm{GC}} \\approx 0.037 \\, R_{\\mathrm{vir}}.

    Parameters
    ----------
    r_vir_kpc : float
        Dark-matter halo virial radius :math:`R_{\\mathrm{vir}}` in kpc
        (:math:`> 0`).
    ratio : float, optional
        Dimensionless ratio :math:`R_{e,\\mathrm{GC}} / R_{\\mathrm{vir}}`
        (:math:`> 0`, default ``0.037``).

    Returns
    -------
    float
        Globular cluster system half-number radius :math:`R_{e,\\mathrm{GC}}`
        in kpc.
    """
    r_vir = _validate_positive(r_vir_kpc, "r_vir_kpc")
    scale = _validate_positive(ratio, "ratio")
    return _ensure_finite_result(scale * r_vir, "r_e_gc_kpc")


def summarize_gc_system(
    n_gc_observed: float,
    *,
    m_v_limit: float | None = None,
    gclf: GCLFParameters | None = None,
    mean_gc_mass_msun: float = DEFAULT_MEAN_GC_MASS_MSUN,
    eta_gc: float = HUDSON14_ETA_GC,
    mass_per_gc_msun: float = HARRIS17_MASS_PER_GC_MSUN,
    m_v_abs: float | None = None,
    m_star_msun: float | None = None,
    r_vir_kpc: float | None = None,
    half_number_radius_ratio: float = DEFAULT_GC_HALF_NUMBER_RADIUS_RATIO,
) -> GlobularClusterHaloEstimate:
    """Build a complete :class:`GlobularClusterHaloEstimate` from observed GC counts.

    Applies optional GCLF completeness correction, converts total GC counts to
    total GC mass using ``mean_gc_mass_msun``, estimates halo mass via both
    Hudson, Harris & Harris (2014) and Harris, Blakeslee & Harris (2017), and
    optionally evaluates :math:`S_N`, :math:`S_M`, and :math:`R_{e,\\mathrm{GC}}`.

    Parameters
    ----------
    n_gc_observed : float
        Observed number of globular clusters (:math:`> 0`).
    m_v_limit : float | None, optional
        Survey absolute V-band magnitude limit in magnitudes. When ``None``,
        the observed count is treated as complete (completeness ``1.0``).
    gclf : GCLFParameters | None, optional
        Gaussian GCLF parameters used when ``m_v_limit`` is supplied. Defaults
        to :class:`GCLFParameters` (``m_v_turnover=-7.4``, ``sigma_gclf=1.2``).
    mean_gc_mass_msun : float, optional
        Mean stellar mass per globular cluster in :math:`M_\\odot` (:math:`> 0`,
        default ``2.0e5``).
    eta_gc : float, optional
        Hudson et al. (2014) GC-to-halo mass ratio (:math:`> 0`, default ``3.9e-5``).
    mass_per_gc_msun : float, optional
        Harris et al. (2017) halo mass per GC in :math:`M_\\odot` (:math:`> 0`,
        default ``5.0e9``).
    m_v_abs : float | None, optional
        Host galaxy absolute V-band magnitude for computing :math:`S_N`.
    m_star_msun : float | None, optional
        Host galaxy stellar mass in :math:`M_\\odot` for computing :math:`S_M`.
    r_vir_kpc : float | None, optional
        Halo virial radius in kpc for computing :math:`R_{e,\\mathrm{GC}}`.
    half_number_radius_ratio : float, optional
        Ratio :math:`R_{e,\\mathrm{GC}} / R_{\\mathrm{vir}}` (:math:`> 0`,
        default ``0.037``).

    Returns
    -------
    GlobularClusterHaloEstimate
        Frozen summary dataclass containing all derived GC and halo quantities.
    """
    n_obs = _validate_positive(n_gc_observed, "n_gc_observed")
    mean_mass = _validate_positive(mean_gc_mass_msun, "mean_gc_mass_msun")
    if gclf is not None and not isinstance(gclf, GCLFParameters):
        raise ValueError(f"gclf must be a GCLFParameters instance, got {type(gclf).__name__}")

    if m_v_limit is None:
        completeness = 1.0
        n_total = n_obs
    else:
        params = gclf if gclf is not None else GCLFParameters()
        completeness = gclf_completeness_fraction(
            m_v_limit,
            m_v_turnover=params.m_v_turnover,
            sigma_gclf=params.sigma_gclf,
        )
        n_total = gclf_total_gc_number(
            n_obs,
            m_v_limit,
            m_v_turnover=params.m_v_turnover,
            sigma_gclf=params.sigma_gclf,
        )

    m_gc_msun = _ensure_finite_result(n_total * mean_mass, "m_gc_msun")
    m_halo_mass = hudson14_halo_mass_from_gc_msun(m_gc_msun, eta_gc=eta_gc)
    m_halo_ngc = harris17_halo_mass_from_ngc_msun(n_total, mass_per_gc_msun=mass_per_gc_msun)

    sn_val = gc_specific_frequency_sn(n_total, m_v_abs) if m_v_abs is not None else None
    sm_val = gc_specific_mass_sm(m_gc_msun, m_star_msun) if m_star_msun is not None else None
    r_e_val = (
        gc_system_half_number_radius_kpc(r_vir_kpc, ratio=half_number_radius_ratio) if r_vir_kpc is not None else None
    )

    return GlobularClusterHaloEstimate(
        n_gc_observed=n_obs,
        gclf_completeness=completeness,
        n_gc_total=n_total,
        m_gc_msun=m_gc_msun,
        m_halo_from_mass_msun=m_halo_mass,
        m_halo_from_ngc_msun=m_halo_ngc,
        specific_frequency_sn=sn_val,
        specific_mass_sm=sm_val,
        r_e_gc_kpc=r_e_val,
    )
