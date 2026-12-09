"""Pure-Python dark-matter halo mass accretion history (MAH), accretion rate (MAR), and formation redshift utilities.

Zero-dependency, offline utilities for modeling dark-matter halo mass assembly
histories, formation redshifts, Millennium-calibrated dark-matter accretion
rates, specific accretion rates, doubling timescales, and smooth baryonic
inflow rates without requiring ``astropy`` or ``scipy``:

- Wechsler et al. (2002) one-parameter exponential halo mass assembly history
  :math:`M(z) = M_0 \\exp(-\\alpha z)` and exact formation redshift
  :math:`z_f = -\\ln(f) / \\alpha` (including half-mass formation redshift
  :math:`z_{50} = \\ln(2) / \\alpha`, collapse scale factor :math:`a_c = \\alpha / 2`,
  and inverse :math:`\\alpha(z_f)`).
- McBride, Fakhouri & Ma (2009) / Correa et al. (2015) two-parameter
  generalized halo mass assembly history
  :math:`M(z) = M_0 (1 + z)^\\beta \\exp(-\\gamma z)`.
- Fakhouri, Ma & Boylan-Kolchin (2010) Millennium + Millennium-II mean and
  median dark-matter halo mass accretion rates :math:`\\dot{M}(M_h, z)` in
  :math:`M_\\odot\\,\\mathrm{yr}^{-1}`.
- Dekel et al. (2013) high-redshift analytic specific halo mass accretion rate
  :math:`\\mathrm{sMAR}(M_h, z) \\propto (M_h / 10^{12} M_\\odot)^{0.14} (1 + z)^{5/2}`.
- Specific halo accretion rate :math:`\\mathrm{sMAR} = (\\dot{M} / M_h) \\times 10^9`
  in :math:`\\mathrm{Gyr}^{-1}`, halo mass-doubling timescale
  :math:`t_{\\rm double} = 1 / \\mathrm{sMAR}` in :math:`\\mathrm{Gyr}`, and smooth
  baryonic inflow rate :math:`\\dot{M}_{\\rm bar} = \\epsilon_{\\rm in} f_b \\dot{M}_{\\rm DM}`.

References
----------
- Wechsler, R. H., Bullock, J. S., Primack, J. R., Kravtsov, A. V., & Dekel, A.
  (2002), ApJ, 568, 52 (exponential halo mass assembly history, collapse scale
  factor :math:`a_c`, and concentration-formation-time correlation).
- McBride, J., Fakhouri, O., & Ma, C.-P. (2009), MNRAS, 398, 1858
  (two-parameter mass accretion history :math:`M(z) = M_0 (1+z)^\\beta e^{-\\gamma z}`
  from the Millennium Simulation).
- Fakhouri, O., Ma, C.-P., & Boylan-Kolchin, M. (2010), MNRAS, 406, 2267
  (Millennium + Millennium-II mean and median dark-matter halo accretion rates,
  Eq. 2).
- Dekel, A., Zolotov, A., Tweed, D., Cacciato, M., Ceverino, D., & Primack,
  J. R. (2013), MNRAS, 435, 999 (analytic specific halo accretion rate and
  bathtub galaxy growth model).
- Correa, C. A., Wyithe, J. S. B., Schaye, J., & Duffy, A. R. (2015), MNRAS,
  450, 1514 & 1521 (extended Press-Schechter derivation of the exponential +
  power-law halo mass accretion history).
"""

from __future__ import annotations

from dataclasses import dataclass
import math

__all__ = [
    "DEFAULT_ALPHA_MAH",
    "DEFAULT_COSMIC_FB",
    "DEFAULT_FORMATION_MASS_FRACTION",
    "DEFAULT_OMEGA_LAMBDA",
    "DEFAULT_OMEGA_M",
    "FAKHOURI10_MASS_EXPONENT",
    "FAKHOURI10_MEAN_PREFACTOR_MSUN_YR",
    "FAKHOURI10_MEAN_Z_SLOPE",
    "FAKHOURI10_MEDIAN_PREFACTOR_MSUN_YR",
    "FAKHOURI10_MEDIAN_Z_SLOPE",
    "FAKHOURI10_PIVOT_MASS_MSUN",
    "WECHSLER02_CONCENTRATION_C1",
    "YR_PER_GYR",
    "HaloAccretionSnapshot",
    "HaloAssemblyParams",
    "HaloAssemblySummary",
    "baryonic_inflow_rate_msun_yr",
    "dekel13_specific_mar_gyr_inv",
    "evaluate_halo_accretion_snapshot",
    "fakhouri10_mean_halo_mar_msun_yr",
    "fakhouri10_median_halo_mar_msun_yr",
    "halo_mass_doubling_time_gyr",
    "mcbride09_mah_msun",
    "specific_halo_accretion_rate_gyr_inv",
    "summarize_halo_assembly",
    "wechsler02_alpha_from_formation_redshift",
    "wechsler02_collapse_scale_factor",
    "wechsler02_formation_redshift",
    "wechsler02_halo_mass_history_msun",
]

# Fiducial halo assembly & cosmological defaults.
DEFAULT_ALPHA_MAH: float = 0.6
DEFAULT_FORMATION_MASS_FRACTION: float = 0.5
DEFAULT_OMEGA_M: float = 0.30
DEFAULT_OMEGA_LAMBDA: float = 0.70
DEFAULT_COSMIC_FB: float = 0.1574  # Planck 2018 Omega_b / Omega_m

# Fakhouri, Ma & Boylan-Kolchin (2010, MNRAS 406, 2267, Eq. 2) fit constants.
FAKHOURI10_MEAN_PREFACTOR_MSUN_YR: float = 46.1
FAKHOURI10_MEAN_Z_SLOPE: float = 1.11
FAKHOURI10_MEDIAN_PREFACTOR_MSUN_YR: float = 25.3
FAKHOURI10_MEDIAN_Z_SLOPE: float = 1.65
FAKHOURI10_MASS_EXPONENT: float = 1.1
FAKHOURI10_PIVOT_MASS_MSUN: float = 1.0e12

# Wechsler et al. (2002, ApJ 568, 52, Eq. 8) concentration normalization c1 = 4.1.
WECHSLER02_CONCENTRATION_C1: float = 4.1

# Unit conversion: years per gigayear.
YR_PER_GYR: float = 1.0e9


def _is_bool_like(value: object) -> bool:
    return isinstance(value, bool) or type(value).__name__ == "bool_"


def _require_finite_float(value: object, name: str) -> float:
    if _is_bool_like(value) or not isinstance(value, (int, float)):
        raise ValueError(f"{name} must be a finite real number, got {type(value).__name__}")
    out = float(value)
    if not math.isfinite(out):
        raise ValueError(f"{name} must be finite, got {value!r}")
    return out


def _require_positive_float(value: object, name: str) -> float:
    out = _require_finite_float(value, name)
    if out <= 0.0:
        raise ValueError(f"{name} must be > 0, got {value!r}")
    return out


def _require_non_negative_float(value: object, name: str) -> float:
    out = _require_finite_float(value, name)
    if out < 0.0:
        raise ValueError(f"{name} must be >= 0, got {value!r}")
    return out


def _require_open_unit_interval(value: object, name: str) -> float:
    out = _require_finite_float(value, name)
    if not (0.0 < out < 1.0):
        raise ValueError(f"{name} must satisfy 0 < {name} < 1, got {value!r}")
    return out


def _require_half_open_unit_interval(value: object, name: str) -> float:
    out = _require_finite_float(value, name)
    if not (0.0 < out <= 1.0):
        raise ValueError(f"{name} must satisfy 0 < {name} <= 1, got {value!r}")
    return out


def _hubble_e_factor(redshift: float, omega_m: float, omega_lambda: float) -> float:
    """Dimensionless Hubble expansion factor :math:`E(z) = \\sqrt{\\Omega_m (1+z)^3 + \\Omega_\\Lambda}`."""
    z = _require_non_negative_float(redshift, "redshift")
    om = _require_positive_float(omega_m, "omega_m")
    ol = _require_non_negative_float(omega_lambda, "omega_lambda")
    one_plus_z = 1.0 + z
    return math.sqrt(om * (one_plus_z * one_plus_z * one_plus_z) + ol)


@dataclass(frozen=True)
class HaloAssemblyParams:
    """Parameters defining a halo's mass assembly history and accretion environment.

    Attributes
    ----------
    m0_msun : float
        Present-day (:math:`z = 0`) dark-matter halo mass :math:`M_0` in
        :math:`M_\\odot`.
    alpha_mah : float
        Wechsler et al. (2002) exponential assembly parameter :math:`\\alpha > 0`
        (larger :math:`\\alpha` corresponds to later formation).
    omega_m : float
        Present-day cosmic matter density parameter :math:`\\Omega_m > 0`.
    omega_lambda : float
        Present-day dark-energy density parameter :math:`\\Omega_\\Lambda \\ge 0`.
    cosmic_fb : float
        Cosmic baryon fraction :math:`f_b = \\Omega_b / \\Omega_m \\in (0, 1]`.
    inflow_efficiency : float
        Baryonic accretion efficiency :math:`\\epsilon_{\\rm in} \\in (0, 1]`.
    """

    m0_msun: float
    alpha_mah: float = DEFAULT_ALPHA_MAH
    omega_m: float = DEFAULT_OMEGA_M
    omega_lambda: float = DEFAULT_OMEGA_LAMBDA
    cosmic_fb: float = DEFAULT_COSMIC_FB
    inflow_efficiency: float = 1.0

    def __post_init__(self) -> None:
        object.__setattr__(self, "m0_msun", _require_positive_float(self.m0_msun, "m0_msun"))
        object.__setattr__(self, "alpha_mah", _require_positive_float(self.alpha_mah, "alpha_mah"))
        object.__setattr__(self, "omega_m", _require_positive_float(self.omega_m, "omega_m"))
        object.__setattr__(
            self, "omega_lambda", _require_non_negative_float(self.omega_lambda, "omega_lambda")
        )
        object.__setattr__(
            self, "cosmic_fb", _require_half_open_unit_interval(self.cosmic_fb, "cosmic_fb")
        )
        object.__setattr__(
            self,
            "inflow_efficiency",
            _require_half_open_unit_interval(self.inflow_efficiency, "inflow_efficiency"),
        )


@dataclass(frozen=True)
class HaloAccretionSnapshot:
    """Dark-matter and baryonic accretion state of a halo at a given redshift.

    Attributes
    ----------
    redshift : float
        Cosmological redshift :math:`z \\ge 0`.
    m_halo_msun : float
        Halo mass :math:`M(z)` along the Wechsler+02 trajectory in :math:`M_\\odot`.
    mass_fraction_of_m0 : float
        Assembled mass fraction :math:`M(z) / M_0 \\in (0, 1]`.
    mean_dm_mar_msun_yr : float
        Fakhouri+10 mean dark-matter accretion rate in :math:`M_\\odot\\,\\mathrm{yr}^{-1}`.
    median_dm_mar_msun_yr : float
        Fakhouri+10 median dark-matter accretion rate in :math:`M_\\odot\\,\\mathrm{yr}^{-1}`.
    specific_mar_gyr_inv : float
        Mean specific halo accretion rate :math:`\\mathrm{sMAR}` in :math:`\\mathrm{Gyr}^{-1}`.
    mass_doubling_time_gyr : float
        Mean halo mass-doubling timescale :math:`t_{\\rm double} = 1 / \\mathrm{sMAR}` in :math:`\\mathrm{Gyr}`.
    mean_baryonic_inflow_msun_yr : float
        Smooth baryonic inflow rate corresponding to the mean DM MAR in :math:`M_\\odot\\,\\mathrm{yr}^{-1}`.
    median_baryonic_inflow_msun_yr : float
        Smooth baryonic inflow rate corresponding to the median DM MAR in :math:`M_\\odot\\,\\mathrm{yr}^{-1}`.
    """

    redshift: float
    m_halo_msun: float
    mass_fraction_of_m0: float
    mean_dm_mar_msun_yr: float
    median_dm_mar_msun_yr: float
    specific_mar_gyr_inv: float
    mass_doubling_time_gyr: float
    mean_baryonic_inflow_msun_yr: float
    median_baryonic_inflow_msun_yr: float


@dataclass(frozen=True)
class HaloAssemblySummary:
    """Summary of a dark-matter halo's assembly history and :math:`z = 0` accretion state.

    Attributes
    ----------
    m0_msun : float
        Present-day halo mass :math:`M_0` in :math:`M_\\odot`.
    alpha_mah : float
        Wechsler+02 exponential assembly parameter :math:`\\alpha`.
    collapse_scale_factor : float
        Wechsler+02 collapse scale factor :math:`a_c = \\alpha / 2`.
    z_form_50 : float
        Half-mass formation redshift :math:`z_{50} = \\ln(2) / \\alpha`.
    z_form_10 : float
        10%-mass formation redshift :math:`z_{10} = \\ln(10) / \\alpha`.
    wechsler_concentration_z0 : float
        Wechsler+02 (Eq. 8) concentration proxy :math:`c_{\\rm vir}(z=0) = 4.1 / a_c`.
    z0_snapshot : HaloAccretionSnapshot
        Accretion snapshot evaluated at :math:`z = 0`.
    """

    m0_msun: float
    alpha_mah: float
    collapse_scale_factor: float
    z_form_50: float
    z_form_10: float
    wechsler_concentration_z0: float
    z0_snapshot: HaloAccretionSnapshot


def wechsler02_halo_mass_history_msun(
    m0_msun: float,
    redshift: float,
    *,
    alpha_mah: float = DEFAULT_ALPHA_MAH,
) -> float:
    """Compute the Wechsler et al. (2002) exponential halo mass assembly history.

    Evaluates Eq. (3) of Wechsler et al. (2002, ApJ 568, 52):

    .. math::
        M(z) = M_0 \\exp(-\\alpha z)

    where :math:`\\alpha = 2 a_c` parameterizes the halo's formation epoch
    (smaller :math:`\\alpha` implies earlier assembly).

    Parameters
    ----------
    m0_msun : float
        Present-day (:math:`z = 0`) dark-matter halo mass :math:`M_0` in
        :math:`M_\\odot` (must be finite and ``> 0``).
    redshift : float
        Cosmological redshift :math:`z` (must be finite and ``>= 0``).
    alpha_mah : float, optional
        Exponential assembly parameter :math:`\\alpha` (must be finite and
        ``> 0``; default ``0.6``).

    Returns
    -------
    float
        Halo mass :math:`M(z)` in :math:`M_\\odot`. Returns ``float(m0_msun)``
        exactly at ``redshift == 0``.
    """
    m0 = _require_positive_float(m0_msun, "m0_msun")
    z = _require_non_negative_float(redshift, "redshift")
    alpha = _require_positive_float(alpha_mah, "alpha_mah")
    if z == 0.0:
        return m0
    return m0 * math.exp(-alpha * z)


def wechsler02_formation_redshift(
    alpha_mah: float,
    *,
    mass_fraction: float = DEFAULT_FORMATION_MASS_FRACTION,
) -> float:
    """Compute the exact formation redshift :math:`z_f` for a Wechsler et al. (2002) halo.

    Inverts :math:`M(z_f) / M_0 = \\exp(-\\alpha z_f) = f` to obtain:

    .. math::
        z_f = -\\frac{\\ln f}{\\alpha}

    For the default ``mass_fraction=0.5``, this yields the half-mass formation
    redshift :math:`z_{50} = \\ln(2) / \\alpha`.

    Parameters
    ----------
    alpha_mah : float
        Wechsler+02 exponential assembly parameter :math:`\\alpha` (must be
        finite and ``> 0``).
    mass_fraction : float, optional
        Target assembled mass fraction :math:`f = M(z_f) / M_0` satisfying
        ``0 < mass_fraction < 1`` (default ``0.5``).

    Returns
    -------
    float
        Formation redshift :math:`z_f > 0`.
    """
    alpha = _require_positive_float(alpha_mah, "alpha_mah")
    frac = _require_open_unit_interval(mass_fraction, "mass_fraction")
    return -math.log(frac) / alpha


def wechsler02_alpha_from_formation_redshift(
    z_form: float,
    *,
    mass_fraction: float = DEFAULT_FORMATION_MASS_FRACTION,
) -> float:
    """Invert a formation redshift :math:`z_f` to the Wechsler et al. (2002) parameter :math:`\\alpha`.

    Evaluates :math:`\\alpha = -\\ln(f) / z_f`, the exact inverse of
    :func:`wechsler02_formation_redshift`.

    Parameters
    ----------
    z_form : float
        Formation redshift :math:`z_f` (must be finite and ``> 0``).
    mass_fraction : float, optional
        Assembled mass fraction :math:`f = M(z_f) / M_0` satisfying
        ``0 < mass_fraction < 1`` (default ``0.5``).

    Returns
    -------
    float
        Wechsler+02 exponential assembly parameter :math:`\\alpha > 0`.
    """
    zf = _require_positive_float(z_form, "z_form")
    frac = _require_open_unit_interval(mass_fraction, "mass_fraction")
    return -math.log(frac) / zf


def wechsler02_collapse_scale_factor(alpha_mah: float) -> float:
    """Return the Wechsler et al. (2002) collapse scale factor :math:`a_c = \\alpha / 2`.

    In Wechsler et al. (2002, ApJ 568, 52, Eq. 3 & Section 3.1), the collapse
    epoch :math:`a_c` is defined where :math:`d\\ln M / d\\ln a = S = 2`, giving
    :math:`M(z) = M_0 \\exp(-2 a_c z)` and therefore :math:`a_c = \\alpha / 2`.

    Parameters
    ----------
    alpha_mah : float
        Wechsler+02 exponential assembly parameter :math:`\\alpha > 0`.

    Returns
    -------
    float
        Collapse scale factor :math:`a_c > 0`.
    """
    alpha = _require_positive_float(alpha_mah, "alpha_mah")
    return 0.5 * alpha


def mcbride09_mah_msun(
    m0_msun: float,
    redshift: float,
    *,
    beta: float = 0.1,
    gamma: float = 0.7,
) -> float:
    """Compute the McBride, Fakhouri & Ma (2009) / Correa et al. (2015) two-parameter MAH.

    Evaluates Eq. (1) of McBride, Fakhouri & Ma (2009, MNRAS 398, 1858) and
    Eq. (9) of Correa et al. (2015, MNRAS 450, 1514):

    .. math::
        M(z) = M_0 (1 + z)^\\beta \\exp(-\\gamma z)

    Reduces identically to :func:`wechsler02_halo_mass_history_msun` when
    :math:`\\beta = 0` and :math:`\\gamma = \\alpha`.

    Parameters
    ----------
    m0_msun : float
        Present-day (:math:`z = 0`) dark-matter halo mass :math:`M_0` in
        :math:`M_\\odot` (must be finite and ``> 0``).
    redshift : float
        Cosmological redshift :math:`z` (must be finite and ``>= 0``).
    beta : float, optional
        Power-law exponent :math:`\\beta` (finite real number; default ``0.1``).
    gamma : float, optional
        Exponential decay parameter :math:`\\gamma` (must be finite and ``> 0``;
        default ``0.7``).

    Returns
    -------
    float
        Halo mass :math:`M(z)` in :math:`M_\\odot`. Returns ``float(m0_msun)``
        exactly at ``redshift == 0``.
    """
    m0 = _require_positive_float(m0_msun, "m0_msun")
    z = _require_non_negative_float(redshift, "redshift")
    beta_val = _require_finite_float(beta, "beta")
    gamma_val = _require_positive_float(gamma, "gamma")
    if z == 0.0:
        return m0
    log_factor = beta_val * math.log1p(z) - gamma_val * z
    return m0 * math.exp(log_factor)


def fakhouri10_mean_halo_mar_msun_yr(
    m_halo_msun: float,
    redshift: float = 0.0,
    *,
    omega_m: float = DEFAULT_OMEGA_M,
    omega_lambda: float = DEFAULT_OMEGA_LAMBDA,
) -> float:
    """Compute the Fakhouri, Ma & Boylan-Kolchin (2010) mean dark-matter halo accretion rate.

    Evaluates Eq. (2) of Fakhouri, Ma & Boylan-Kolchin (2010, MNRAS 406, 2267),
    calibrated to the Millennium and Millennium-II simulations:

    .. math::
        \\langle \\dot{M} \\rangle = 46.1\\,M_\\odot\\,\\mathrm{yr}^{-1}
        \\left(\\frac{M_h}{10^{12}\\,M_\\odot}\\right)^{1.1}
        (1 + 1.11 z) \\sqrt{\\Omega_m (1 + z)^3 + \\Omega_\\Lambda}

    Parameters
    ----------
    m_halo_msun : float
        Dark-matter halo mass :math:`M_h` in :math:`M_\\odot` (finite, ``> 0``).
    redshift : float, optional
        Cosmological redshift :math:`z` (finite, ``>= 0``; default ``0.0``).
    omega_m : float, optional
        Cosmic matter density parameter :math:`\\Omega_m` (finite, ``> 0``;
        default ``0.30``).
    omega_lambda : float, optional
        Dark-energy density parameter :math:`\\Omega_\\Lambda` (finite,
        ``>= 0``; default ``0.70``).

    Returns
    -------
    float
        Mean dark-matter halo accretion rate :math:`\\langle \\dot{M} \\rangle`
        in :math:`M_\\odot\\,\\mathrm{yr}^{-1}`.
    """
    m_h = _require_positive_float(m_halo_msun, "m_halo_msun")
    z = _require_non_negative_float(redshift, "redshift")
    e_z = _hubble_e_factor(z, omega_m, omega_lambda)
    mass_term = math.pow(m_h / FAKHOURI10_PIVOT_MASS_MSUN, FAKHOURI10_MASS_EXPONENT)
    z_term = 1.0 + FAKHOURI10_MEAN_Z_SLOPE * z
    return FAKHOURI10_MEAN_PREFACTOR_MSUN_YR * mass_term * z_term * e_z


def fakhouri10_median_halo_mar_msun_yr(
    m_halo_msun: float,
    redshift: float = 0.0,
    *,
    omega_m: float = DEFAULT_OMEGA_M,
    omega_lambda: float = DEFAULT_OMEGA_LAMBDA,
) -> float:
    """Compute the Fakhouri, Ma & Boylan-Kolchin (2010) median dark-matter halo accretion rate.

    Evaluates Eq. (2) of Fakhouri, Ma & Boylan-Kolchin (2010, MNRAS 406, 2267)
    for the median dark-matter halo growth rate:

    .. math::
        \\dot{M}_{\\rm med} = 25.3\\,M_\\odot\\,\\mathrm{yr}^{-1}
        \\left(\\frac{M_h}{10^{12}\\,M_\\odot}\\right)^{1.1}
        (1 + 1.65 z) \\sqrt{\\Omega_m (1 + z)^3 + \\Omega_\\Lambda}

    Parameters
    ----------
    m_halo_msun : float
        Dark-matter halo mass :math:`M_h` in :math:`M_\\odot` (finite, ``> 0``).
    redshift : float, optional
        Cosmological redshift :math:`z` (finite, ``>= 0``; default ``0.0``).
    omega_m : float, optional
        Cosmic matter density parameter :math:`\\Omega_m` (finite, ``> 0``;
        default ``0.30``).
    omega_lambda : float, optional
        Dark-energy density parameter :math:`\\Omega_\\Lambda` (finite,
        ``>= 0``; default ``0.70``).

    Returns
    -------
    float
        Median dark-matter halo accretion rate :math:`\\dot{M}_{\\rm med}` in
        :math:`M_\\odot\\,\\mathrm{yr}^{-1}`.
    """
    m_h = _require_positive_float(m_halo_msun, "m_halo_msun")
    z = _require_non_negative_float(redshift, "redshift")
    e_z = _hubble_e_factor(z, omega_m, omega_lambda)
    mass_term = math.pow(m_h / FAKHOURI10_PIVOT_MASS_MSUN, FAKHOURI10_MASS_EXPONENT)
    z_term = 1.0 + FAKHOURI10_MEDIAN_Z_SLOPE * z
    return FAKHOURI10_MEDIAN_PREFACTOR_MSUN_YR * mass_term * z_term * e_z


def specific_halo_accretion_rate_gyr_inv(
    mar_msun_yr: float,
    m_halo_msun: float,
) -> float:
    """Compute the specific halo mass accretion rate :math:`\\mathrm{sMAR}` in :math:`\\mathrm{Gyr}^{-1}`.

    Evaluates:

    .. math::
        \\mathrm{sMAR} = \\frac{\\dot{M}}{M_h} \\times 10^9\\;\\mathrm{Gyr}^{-1}

    Parameters
    ----------
    mar_msun_yr : float
        Halo mass accretion rate :math:`\\dot{M}` in :math:`M_\\odot\\,\\mathrm{yr}^{-1}`
        (finite, ``> 0``).
    m_halo_msun : float
        Dark-matter halo mass :math:`M_h` in :math:`M_\\odot` (finite, ``> 0``).

    Returns
    -------
    float
        Specific halo accretion rate :math:`\\mathrm{sMAR}` in :math:`\\mathrm{Gyr}^{-1}`.
    """
    mar = _require_positive_float(mar_msun_yr, "mar_msun_yr")
    m_h = _require_positive_float(m_halo_msun, "m_halo_msun")
    return (mar / m_h) * YR_PER_GYR


def halo_mass_doubling_time_gyr(
    mar_msun_yr: float,
    m_halo_msun: float,
) -> float:
    """Compute the halo mass-doubling (e-folding growth) timescale in :math:`\\mathrm{Gyr}`.

    Evaluates :math:`t_{\\rm double} = 1 / \\mathrm{sMAR} = M_h / (\\dot{M} \\times 10^9)`.

    Parameters
    ----------
    mar_msun_yr : float
        Halo mass accretion rate :math:`\\dot{M}` in :math:`M_\\odot\\,\\mathrm{yr}^{-1}`
        (finite, ``> 0``).
    m_halo_msun : float
        Dark-matter halo mass :math:`M_h` in :math:`M_\\odot` (finite, ``> 0``).

    Returns
    -------
    float
        Halo mass-doubling timescale :math:`t_{\\rm double}` in :math:`\\mathrm{Gyr}`.
    """
    mar = _require_positive_float(mar_msun_yr, "mar_msun_yr")
    m_h = _require_positive_float(m_halo_msun, "m_halo_msun")
    return (m_h / mar) / YR_PER_GYR


def dekel13_specific_mar_gyr_inv(
    m_halo_msun: float,
    redshift: float = 0.0,
    *,
    s0_gyr_inv: float = 0.030,
    mass_slope: float = 0.14,
    redshift_power: float = 2.5,
) -> float:
    """Compute the Dekel et al. (2013) analytic specific halo accretion rate in :math:`\\mathrm{Gyr}^{-1}`.

    Evaluates Eq. (9) of Dekel et al. (2013, MNRAS 435, 999):

    .. math::
        \\mathrm{sMAR}(M_h, z) = s_0
        \\left(\\frac{M_h}{10^{12}\\,M_\\odot}\\right)^{0.14} (1 + z)^{5/2}

    which is accurate in the matter-dominated Einstein-de Sitter regime
    (:math:`z \\gtrsim 1`).

    Parameters
    ----------
    m_halo_msun : float
        Dark-matter halo mass :math:`M_h` in :math:`M_\\odot` (finite, ``> 0``).
    redshift : float, optional
        Cosmological redshift :math:`z` (finite, ``>= 0``; default ``0.0``).
    s0_gyr_inv : float, optional
        Normalization :math:`s_0` at :math:`M_h = 10^{12}\\,M_\\odot, z = 0` in
        :math:`\\mathrm{Gyr}^{-1}` (finite, ``> 0``; default ``0.030``).
    mass_slope : float, optional
        Mass power-law slope (finite real number; default ``0.14``).
    redshift_power : float, optional
        Exponent of :math:`(1 + z)` (finite, ``> 0``; default ``2.5``).

    Returns
    -------
    float
        Specific halo accretion rate :math:`\\mathrm{sMAR}` in :math:`\\mathrm{Gyr}^{-1}`.
    """
    m_h = _require_positive_float(m_halo_msun, "m_halo_msun")
    z = _require_non_negative_float(redshift, "redshift")
    s0 = _require_positive_float(s0_gyr_inv, "s0_gyr_inv")
    slope = _require_finite_float(mass_slope, "mass_slope")
    z_pow = _require_positive_float(redshift_power, "redshift_power")
    return s0 * math.pow(m_h / FAKHOURI10_PIVOT_MASS_MSUN, slope) * math.pow(1.0 + z, z_pow)


def baryonic_inflow_rate_msun_yr(
    dm_mar_msun_yr: float,
    *,
    cosmic_fb: float = DEFAULT_COSMIC_FB,
    inflow_efficiency: float = 1.0,
) -> float:
    """Compute the smooth baryonic accretion rate onto a dark-matter halo.

    Evaluates:

    .. math::
        \\dot{M}_{\\rm bar} = \\epsilon_{\\rm in} f_b \\dot{M}_{\\rm DM}

    Parameters
    ----------
    dm_mar_msun_yr : float
        Dark-matter halo accretion rate :math:`\\dot{M}_{\\rm DM}` in
        :math:`M_\\odot\\,\\mathrm{yr}^{-1}` (finite, ``> 0``).
    cosmic_fb : float, optional
        Cosmic baryon fraction :math:`f_b = \\Omega_b / \\Omega_m` satisfying
        ``0 < cosmic_fb <= 1`` (default ``0.1574``).
    inflow_efficiency : float, optional
        Penetration / inflow efficiency :math:`\\epsilon_{\\rm in}` satisfying
        ``0 < inflow_efficiency <= 1`` (default ``1.0``).

    Returns
    -------
    float
        Smooth baryonic inflow rate :math:`\\dot{M}_{\\rm bar}` in
        :math:`M_\\odot\\,\\mathrm{yr}^{-1}`.
    """
    dm_mar = _require_positive_float(dm_mar_msun_yr, "dm_mar_msun_yr")
    fb = _require_half_open_unit_interval(cosmic_fb, "cosmic_fb")
    eff = _require_half_open_unit_interval(inflow_efficiency, "inflow_efficiency")
    return eff * fb * dm_mar


def evaluate_halo_accretion_snapshot(
    params: HaloAssemblyParams,
    redshift: float,
) -> HaloAccretionSnapshot:
    """Evaluate a halo's mass and accretion state at ``redshift`` along its Wechsler+02 MAH.

    Parameters
    ----------
    params : HaloAssemblyParams
        Validated halo assembly and cosmological parameters.
    redshift : float
        Cosmological redshift :math:`z` (finite, ``>= 0``).

    Returns
    -------
    HaloAccretionSnapshot
        Frozen snapshot of halo mass, DM MAR (mean & median), sMAR, doubling
        timescale, and smooth baryonic inflow rates at ``redshift``.
    """
    if not isinstance(params, HaloAssemblyParams):
        raise ValueError(f"params must be a HaloAssemblyParams instance, got {type(params).__name__}")
    z = _require_non_negative_float(redshift, "redshift")
    m_z = wechsler02_halo_mass_history_msun(params.m0_msun, z, alpha_mah=params.alpha_mah)
    if m_z <= 0.0:
        raise ValueError(
            f"Wechsler+02 halo mass underflowed to 0 at redshift={z!r} with alpha_mah={params.alpha_mah!r}"
        )
    mean_mar = fakhouri10_mean_halo_mar_msun_yr(
        m_z, z, omega_m=params.omega_m, omega_lambda=params.omega_lambda
    )
    median_mar = fakhouri10_median_halo_mar_msun_yr(
        m_z, z, omega_m=params.omega_m, omega_lambda=params.omega_lambda
    )
    smar = specific_halo_accretion_rate_gyr_inv(mean_mar, m_z)
    t_double = halo_mass_doubling_time_gyr(mean_mar, m_z)
    mean_bar = baryonic_inflow_rate_msun_yr(
        mean_mar, cosmic_fb=params.cosmic_fb, inflow_efficiency=params.inflow_efficiency
    )
    median_bar = baryonic_inflow_rate_msun_yr(
        median_mar, cosmic_fb=params.cosmic_fb, inflow_efficiency=params.inflow_efficiency
    )
    return HaloAccretionSnapshot(
        redshift=z,
        m_halo_msun=m_z,
        mass_fraction_of_m0=m_z / params.m0_msun,
        mean_dm_mar_msun_yr=mean_mar,
        median_dm_mar_msun_yr=median_mar,
        specific_mar_gyr_inv=smar,
        mass_doubling_time_gyr=t_double,
        mean_baryonic_inflow_msun_yr=mean_bar,
        median_baryonic_inflow_msun_yr=median_bar,
    )


def summarize_halo_assembly(params: HaloAssemblyParams) -> HaloAssemblySummary:
    """Summarize a dark-matter halo's Wechsler+02 formation epochs and :math:`z = 0` accretion state.

    Parameters
    ----------
    params : HaloAssemblyParams
        Validated halo assembly and cosmological parameters.

    Returns
    -------
    HaloAssemblySummary
        Frozen summary containing :math:`a_c`, :math:`z_{50}`, :math:`z_{10}`,
        the Wechsler+02 concentration proxy, and the :math:`z = 0` accretion
        snapshot.
    """
    if not isinstance(params, HaloAssemblyParams):
        raise ValueError(f"params must be a HaloAssemblyParams instance, got {type(params).__name__}")
    a_c = wechsler02_collapse_scale_factor(params.alpha_mah)
    z50 = wechsler02_formation_redshift(params.alpha_mah, mass_fraction=0.5)
    z10 = wechsler02_formation_redshift(params.alpha_mah, mass_fraction=0.1)
    c_vir = WECHSLER02_CONCENTRATION_C1 / a_c
    z0_snap = evaluate_halo_accretion_snapshot(params, 0.0)
    return HaloAssemblySummary(
        m0_msun=params.m0_msun,
        alpha_mah=params.alpha_mah,
        collapse_scale_factor=a_c,
        z_form_50=z50,
        z_form_10=z10,
        wechsler_concentration_z0=c_vir,
        z0_snapshot=z0_snap,
    )
