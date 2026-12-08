"""Pure-Python stellar IMF, main-sequence lifetime, and stellar feedback budget utilities.

Zero-dependency, offline utilities for evaluating classic stellar initial mass
functions (Salpeter 1955; Kroupa 2001), main-sequence stellar lifetimes,
core-collapse supernova mechanical power, Lyman-continuum ionizing photon
production rates, galactic wind mass-loading factors, and outflow momentum
injection rates without requiring ``astropy`` or ``scipy``.

References
----------
- Salpeter, E. E. (1955), ApJ, 121, 161 (power-law IMF :math:`\\xi(m) \\propto m^{-2.35}`).
- Kroupa, P. (2001), MNRAS, 322, 231, Eq. 2 (broken power-law Galactic-field IMF).
- Kippenhahn, R., Weigert, A., & Weiss, A. (2012), *Stellar Structure and
  Evolution*, 2nd ed. (main-sequence lifetime scaling
  :math:`t_{\\mathrm{MS}} \\approx 10\\,\\mathrm{Gyr}\\,(M/M_\\odot)^{-2.5}`).
- Kennicutt, R. C. (1998), ARA&A, 36, 189; Madau, P., & Dickinson, M. (2014),
  ARA&A, 52, 415 (Lyman-continuum ionizing photon production per unit SFR for
  Salpeter and Chabrier IMFs).
- Murray, N., Quataert, E., & Thompson, T. A. (2005), ApJ, 618, 569;
  Heckman, T. M., & Thompson, T. A. (2017), *Handbook of Supernovae*
  (supernova energy and galactic wind momentum injection rates).
"""

from __future__ import annotations

import math
import numbers
from typing import Any

__all__ = [
    "DEFAULT_E_SN_ERG",
    "DEFAULT_SN_PER_MSUN",
    "IONIZING_PHOTON_RATE_CHABRIER",
    "IONIZING_PHOTON_RATE_SALPETER",
    "JULIAN_YEAR_S",
    "KM_CM",
    "KROUPA01_ALPHA0",
    "KROUPA01_ALPHA1",
    "KROUPA01_ALPHA2",
    "KROUPA01_BREAK1_MSUN",
    "KROUPA01_BREAK2_MSUN",
    "MSUN_G",
    "MS_LIFETIME_EXPONENT",
    "MS_LIFETIME_MAX_MASS_MSUN",
    "MS_LIFETIME_MIN_MASS_MSUN",
    "MS_LIFETIME_SOLAR_GYR",
    "SALPETER_ALPHA",
    "ionizing_photon_rate_s",
    "kroupa01_imf_unnormalized",
    "main_sequence_lifetime_gyr",
    "mass_loading_factor_eta",
    "salpeter_imf_unnormalized",
    "supernova_energy_rate_erg_s",
    "wind_momentum_rate_dyn",
]

#: Salpeter (1955) IMF power-law slope alpha in xi(m) ~ m^(-alpha).
SALPETER_ALPHA: float = 2.35

#: Kroupa (2001, Eq. 2) low-mass slope alpha_0 for m < 0.08 Msun.
KROUPA01_ALPHA0: float = 0.3

#: Kroupa (2001, Eq. 2) intermediate-mass slope alpha_1 for 0.08 <= m < 0.5 Msun.
KROUPA01_ALPHA1: float = 1.3

#: Kroupa (2001, Eq. 2) high-mass slope alpha_2 for m >= 0.5 Msun.
KROUPA01_ALPHA2: float = 2.3

#: Kroupa (2001, Eq. 2) first break mass [Msun].
KROUPA01_BREAK1_MSUN: float = 0.08

#: Kroupa (2001, Eq. 2) second break mass [Msun].
KROUPA01_BREAK2_MSUN: float = 0.5

#: Continuity normalization at m = 0.5 Msun with xi(1 Msun) = 1.0.
_KROUPA01_AT_BREAK2: float = math.pow(KROUPA01_BREAK2_MSUN, -KROUPA01_ALPHA2)

#: Continuity normalization at m = 0.08 Msun with xi(1 Msun) = 1.0.
_KROUPA01_AT_BREAK1: float = _KROUPA01_AT_BREAK2 * math.pow(
    KROUPA01_BREAK1_MSUN / KROUPA01_BREAK2_MSUN,
    -KROUPA01_ALPHA1,
)

#: Solar main-sequence lifetime normalization [Gyr].
MS_LIFETIME_SOLAR_GYR: float = 10.0

#: Main-sequence lifetime mass scaling exponent in t_MS = 10 Gyr * (M / Msun)^(-2.5).
MS_LIFETIME_EXPONENT: float = -2.5

#: Minimum valid stellar mass for main_sequence_lifetime_gyr [Msun].
MS_LIFETIME_MIN_MASS_MSUN: float = 0.5

#: Maximum valid stellar mass for main_sequence_lifetime_gyr [Msun].
MS_LIFETIME_MAX_MASS_MSUN: float = 50.0

#: Default core-collapse supernova yield per solar mass of stars formed [Msun^-1].
DEFAULT_SN_PER_MSUN: float = 0.01

#: Default canonical Type II supernova kinetic energy [erg].
DEFAULT_E_SN_ERG: float = 1.0e51

#: Lyman-continuum ionizing photon rate per (Msun yr^-1) for Chabrier (2003) IMF [s^-1 / (Msun yr^-1)].
IONIZING_PHOTON_RATE_CHABRIER: float = 1.35e53

#: Lyman-continuum ionizing photon rate per (Msun yr^-1) for Salpeter (1955) IMF [s^-1 / (Msun yr^-1)].
IONIZING_PHOTON_RATE_SALPETER: float = 9.2e52

#: Mapping of supported IMF names to Lyman-continuum Q(H^0) / SFR [s^-1 / (Msun yr^-1)].
_IONIZING_PHOTON_RATE_BY_IMF: dict[str, float] = {
    "chabrier": IONIZING_PHOTON_RATE_CHABRIER,
    "salpeter": IONIZING_PHOTON_RATE_SALPETER,
}

#: Exact Julian year [s] (365.25 * 86400 s, IAU).
JULIAN_YEAR_S: float = 31_557_600.0

#: Nominal solar mass [g] from (GM)_sun^N = 1.3271244e26 cm^3 s^-2 (IAU 2015 B3) / G (CODATA 2018).
MSUN_G: float = 1.327_124_4e26 / 6.674_30e-8

#: Exact kilometer [cm].
KM_CM: float = 1.0e5


def _is_bool_like(value: Any) -> bool:
    return isinstance(value, bool) or type(value).__name__ == "bool_"


def _require_finite_float(value: Any, name: str) -> float:
    if _is_bool_like(value) or not isinstance(value, numbers.Real):
        raise ValueError(f"{name} must be a finite real number, got {type(value).__name__}")
    out = float(value)
    if not math.isfinite(out):
        raise ValueError(f"{name} must be finite, got {value!r}")
    return out


def _validate_non_negative(value: float, name: str) -> float:
    out = _require_finite_float(value, name)
    if out < 0.0:
        raise ValueError(f"{name} must be non-negative, got {value!r}")
    return out


def _validate_positive(value: float, name: str) -> float:
    out = _require_finite_float(value, name)
    if out <= 0.0:
        raise ValueError(f"{name} must be strictly positive, got {value!r}")
    return out


def salpeter_imf_unnormalized(mass_msun: float) -> float:
    """Salpeter (1955) unnormalized stellar initial mass function.

    Evaluates the single power-law IMF :math:`\\xi(m) = m^{-2.35}` anchored to
    :math:`\\xi(1\\,M_\\odot) = 1.0` (Salpeter 1955, ApJ, 121, 161).

    Parameters
    ----------
    mass_msun : float
        Stellar mass :math:`m` in :math:`M_\\odot` (:math:`> 0`).

    Returns
    -------
    float
        Unnormalized number density per unit mass :math:`\\xi(m) = m^{-2.35}`.
    """
    m = _validate_positive(mass_msun, "mass_msun")
    return math.pow(m, -SALPETER_ALPHA)


def kroupa01_imf_unnormalized(mass_msun: float) -> float:
    """Kroupa (2001) continuous broken power-law stellar initial mass function.

    Evaluates the three-segment Galactic-field IMF (Kroupa 2001, MNRAS, 322,
    231, Eq. 2) normalized continuously across both break masses
    (:math:`0.08\\,M_\\odot` and :math:`0.5\\,M_\\odot`) and anchored to
    :math:`\\xi(1\\,M_\\odot) = 1.0`:

    .. math::
        \\xi(m) \\propto
        \\begin{cases}
            m^{-0.3}, & m < 0.08\\,M_\\odot, \\\\
            m^{-1.3}, & 0.08 \\le m < 0.5\\,M_\\odot, \\\\
            m^{-2.3}, & m \\ge 0.5\\,M_\\odot.
        \\end{cases}

    Parameters
    ----------
    mass_msun : float
        Stellar mass :math:`m` in :math:`M_\\odot` (:math:`> 0`).

    Returns
    -------
    float
        Unnormalized, continuous IMF value :math:`\\xi(m)`.
    """
    m = _validate_positive(mass_msun, "mass_msun")
    if m < KROUPA01_BREAK1_MSUN:
        return _KROUPA01_AT_BREAK1 * math.pow(m / KROUPA01_BREAK1_MSUN, -KROUPA01_ALPHA0)
    if m < KROUPA01_BREAK2_MSUN:
        return _KROUPA01_AT_BREAK2 * math.pow(m / KROUPA01_BREAK2_MSUN, -KROUPA01_ALPHA1)
    return math.pow(m, -KROUPA01_ALPHA2)


def main_sequence_lifetime_gyr(mass_msun: float) -> float:
    """Main-sequence stellar lifetime scaling relation in gigayears.

    Evaluates the standard mass-luminosity scaling

    .. math::
        t_{\\mathrm{MS}}(M) = 10\\,\\mathrm{Gyr} \\cdot
        \\left(\\frac{M}{M_\\odot}\\right)^{-2.5},
        \\quad 0.5 \\le M \\le 50\\,M_\\odot,

    giving :math:`10\\,\\mathrm{Gyr}` at :math:`1\\,M_\\odot` and
    :math:`\\approx 31.6\\,\\mathrm{Myr}` at :math:`10\\,M_\\odot`.

    Parameters
    ----------
    mass_msun : float
        Stellar mass :math:`M` in :math:`M_\\odot` within ``[0.5, 50.0]``.

    Returns
    -------
    float
        Main-sequence lifetime :math:`t_{\\mathrm{MS}}` in :math:`\\mathrm{Gyr}`.
    """
    m = _validate_positive(mass_msun, "mass_msun")
    if m < MS_LIFETIME_MIN_MASS_MSUN or m > MS_LIFETIME_MAX_MASS_MSUN:
        raise ValueError(
            f"mass_msun must be in [{MS_LIFETIME_MIN_MASS_MSUN}, {MS_LIFETIME_MAX_MASS_MSUN}] Msun, "
            f"got {mass_msun!r}"
        )
    return MS_LIFETIME_SOLAR_GYR * math.pow(m, MS_LIFETIME_EXPONENT)


def supernova_energy_rate_erg_s(
    sfr_msun_yr: float,
    *,
    sn_per_msun: float = DEFAULT_SN_PER_MSUN,
    e_sn_erg: float = DEFAULT_E_SN_ERG,
) -> float:
    """Core-collapse (Type II) supernova mechanical energy injection rate.

    Evaluates

    .. math::
        \\dot{E}_{\\mathrm{SN}} =
        \\frac{\\eta_{\\mathrm{SN}} \\, E_{\\mathrm{SN}} \\, \\mathrm{SFR}}
              {\\mathrm{yr}_{\\mathrm{s}}}
        \\quad [\\mathrm{erg\\,s^{-1}}],

    which yields :math:`\\approx 3.17 \\times 10^{41}\\,\\mathrm{erg\\,s^{-1}}`
    for :math:`\\mathrm{SFR} = 1\\,M_\\odot\\,\\mathrm{yr}^{-1}`,
    :math:`\\eta_{\\mathrm{SN}} = 0.01\\,M_\\odot^{-1}`, and
    :math:`E_{\\mathrm{SN}} = 10^{51}\\,\\mathrm{erg}`.

    Parameters
    ----------
    sfr_msun_yr : float
        Star-formation rate in :math:`M_\\odot\\,\\mathrm{yr}^{-1}` (:math:`\\ge 0`).
    sn_per_msun : float, optional
        Number of core-collapse supernovae per :math:`M_\\odot` of stars formed
        (:math:`> 0`, default ``0.01``).
    e_sn_erg : float, optional
        Mechanical energy per supernova in :math:`\\mathrm{erg}`
        (:math:`> 0`, default ``1.0e51``).

    Returns
    -------
    float
        Supernova mechanical power :math:`\\dot{E}_{\\mathrm{SN}}` in
        :math:`\\mathrm{erg\\,s^{-1}}`.
    """
    sfr = _validate_non_negative(sfr_msun_yr, "sfr_msun_yr")
    eta_sn = _validate_positive(sn_per_msun, "sn_per_msun")
    e_sn = _validate_positive(e_sn_erg, "e_sn_erg")
    return (sfr / JULIAN_YEAR_S) * eta_sn * e_sn


def ionizing_photon_rate_s(
    sfr_msun_yr: float,
    *,
    imf: str = "chabrier",
) -> float:
    """Lyman-continuum ionizing photon production rate :math:`Q(\\mathrm{H}^0)`.

    Uses the standard continuous-star-formation calibrations from Kennicutt
    (1998) and Madau & Dickinson (2014):

    - ``"chabrier"``: :math:`1.35 \\times 10^{53}\\,\\mathrm{s}^{-1}` per
      :math:`M_\\odot\\,\\mathrm{yr}^{-1}`.
    - ``"salpeter"``: :math:`9.2 \\times 10^{52}\\,\\mathrm{s}^{-1}` per
      :math:`M_\\odot\\,\\mathrm{yr}^{-1}`.

    Parameters
    ----------
    sfr_msun_yr : float
        Star-formation rate in :math:`M_\\odot\\,\\mathrm{yr}^{-1}` (:math:`\\ge 0`).
    imf : str, optional
        IMF choice: ``"chabrier"`` (default) or ``"salpeter"`` (case-insensitive).

    Returns
    -------
    float
        Hydrogen-ionizing photon production rate :math:`Q(\\mathrm{H}^0)` in
        :math:`\\mathrm{s}^{-1}`.
    """
    sfr = _validate_non_negative(sfr_msun_yr, "sfr_msun_yr")
    if not isinstance(imf, str):
        raise ValueError(f"imf must be a string ('chabrier' or 'salpeter'), got {type(imf).__name__}")
    key = imf.strip().lower()
    if key not in _IONIZING_PHOTON_RATE_BY_IMF:
        supported = ", ".join(sorted(_IONIZING_PHOTON_RATE_BY_IMF))
        raise ValueError(f"Unknown imf {imf!r}; expected one of: {supported}")
    return sfr * _IONIZING_PHOTON_RATE_BY_IMF[key]


def mass_loading_factor_eta(
    m_dot_out_msun_yr: float,
    sfr_msun_yr: float,
) -> float:
    """Dimensionless galactic wind mass-loading factor :math:`\\eta = \\dot{M}_{\\mathrm{out}} / \\mathrm{SFR}`.

    Parameters
    ----------
    m_dot_out_msun_yr : float
        Outflow mass-loss rate :math:`\\dot{M}_{\\mathrm{out}}` in
        :math:`M_\\odot\\,\\mathrm{yr}^{-1}` (:math:`\\ge 0`).
    sfr_msun_yr : float
        Star-formation rate in :math:`M_\\odot\\,\\mathrm{yr}^{-1}` (:math:`> 0`).

    Returns
    -------
    float
        Dimensionless mass-loading factor :math:`\\eta`.
    """
    m_dot_out = _validate_non_negative(m_dot_out_msun_yr, "m_dot_out_msun_yr")
    sfr = _validate_positive(sfr_msun_yr, "sfr_msun_yr")
    return m_dot_out / sfr


def wind_momentum_rate_dyn(
    m_dot_out_msun_yr: float,
    v_out_kms: float,
) -> float:
    """Galactic wind momentum injection rate :math:`\\dot{p} = \\dot{M}_{\\mathrm{out}} v_{\\mathrm{out}}` in dyne.

    Converts :math:`\\dot{M}_{\\mathrm{out}}` from :math:`M_\\odot\\,\\mathrm{yr}^{-1}`
    to :math:`\\mathrm{g\\,s}^{-1}` and :math:`v_{\\mathrm{out}}` from
    :math:`\\mathrm{km\\,s}^{-1}` to :math:`\\mathrm{cm\\,s}^{-1}` using exact
    IAU 2015 / CODATA 2018 CGS constants.

    Parameters
    ----------
    m_dot_out_msun_yr : float
        Outflow mass-loss rate :math:`\\dot{M}_{\\mathrm{out}}` in
        :math:`M_\\odot\\,\\mathrm{yr}^{-1}` (:math:`\\ge 0`).
    v_out_kms : float
        Outflow velocity :math:`v_{\\mathrm{out}}` in
        :math:`\\mathrm{km\\,s}^{-1}` (:math:`\\ge 0`).

    Returns
    -------
    float
        Wind momentum rate :math:`\\dot{p}` in dyne (:math:`\\mathrm{g\\,cm\\,s}^{-2}`).
    """
    m_dot_out = _validate_non_negative(m_dot_out_msun_yr, "m_dot_out_msun_yr")
    v_out = _validate_non_negative(v_out_kms, "v_out_kms")
    m_dot_g_s = m_dot_out * (MSUN_G / JULIAN_YEAR_S)
    v_out_cm_s = v_out * KM_CM
    return m_dot_g_s * v_out_cm_s
