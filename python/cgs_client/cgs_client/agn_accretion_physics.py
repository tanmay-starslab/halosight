"""Pure-Python Shakura-Sunyaev thin accretion disk & AGN accretion physics.

Zero-dependency, offline utilities for computing black-hole gravitational
radii, Eddington mass-accretion rates, Shakura-Sunyaev (1973) zero-torque
thin-disk effective temperature profiles and peak disk temperatures,
Keplerian orbital periods, and thin-disk thermal and viscous timescales
without requiring ``astropy`` or ``scipy``.

All physical constants follow CODATA 2018 / SI 2019 exact CGS values and
IAU 2012/2015 astronomical definitions, consistent with ``cgs_client.units``,
``cgs_client.agn_feedback``, and ``cgs_client.accretion_disks``.

References
----------
- Shakura, N. I., & Sunyaev, R. A. (1973), A&A, 24, 337 (black holes in
  binary systems: observational appearance of optically thick, geometrically
  thin :math:`\\alpha`-disks).
- Pringle, J. E. (1981), ARA&A, 19, 137 (accretion discs in astrophysics:
  dynamical, thermal, and viscous timescales and thin-disk structure).
- Frank, J., King, A., & Raine, D. (2002), *Accretion Power in Astrophysics*,
  3rd ed., Cambridge Univ. Press (Eq. 5.43 for the zero-torque thin-disk
  effective temperature profile :math:`T_{\\mathrm{eff}}(r)`, and Eq. 5.69
  for the viscous drift timescale :math:`t_{\\mathrm{visc}}`).
- Netzer, H. (2013), *The Physics and Evolution of Active Galactic Nuclei*,
  Cambridge Univ. Press (Eddington accretion rate, radiative efficiency, and
  supermassive black hole thin-disk scaling relations).
"""

from __future__ import annotations

from dataclasses import dataclass
import math
from typing import Any

__all__ = [
    "C_CM_S",
    "DEFAULT_ALPHA_VISC",
    "DEFAULT_ASPECT_H_OVER_R",
    "DEFAULT_DISK_R_IN_RG",
    "DEFAULT_EFFICIENCY_ETA",
    "DEFAULT_MU_E",
    "G_CGS",
    "GM_SUN_CGS",
    "H_PLANCK_ERG_S",
    "JULIAN_YEAR_S",
    "KB_ERG_K",
    "MP_G",
    "MSUN_G",
    "SHAKURA_SUNYAEV_PEAK_RADIUS_RATIO",
    "SIGMA_SB_CGS",
    "SIGMA_T_CM2",
    "ThinDiskAnnulusState",
    "ThinDiskParameters",
    "ThinDiskSummary",
    "eddington_accretion_rate_msun_yr",
    "gravitational_radius_cm",
    "keplerian_orbital_period_s",
    "shakura_sunyaev_peak_temp_k",
    "shakura_sunyaev_temp_k",
    "thermal_timescale_s",
    "thin_disk_annulus_state",
    "thin_disk_summary",
    "viscous_timescale_yr",
]

#: Exact speed of light in vacuum [cm s^-1] (SI 2019 / CODATA 2018).
C_CM_S: float = 2.997_924_58e10

#: Newtonian gravitational constant [cm^3 g^-1 s^-2] (CODATA 2018).
G_CGS: float = 6.674_30e-8

#: Nominal solar mass parameter (GM)_sun^N [cm^3 s^-2] (IAU 2015 Resolution B3).
GM_SUN_CGS: float = 1.327_124_4e26

#: Nominal solar mass [g] derived from (GM)_sun^N / G.
MSUN_G: float = GM_SUN_CGS / G_CGS

#: Proton mass [g] (CODATA 2018).
MP_G: float = 1.672_621_923_69e-24

#: Thomson scattering cross section [cm^2] (CODATA 2018).
SIGMA_T_CM2: float = 6.652_458_732_1e-25

#: Exact Planck constant [erg s] (SI 2019 / CODATA 2018).
H_PLANCK_ERG_S: float = 6.626_070_15e-27

#: Exact Boltzmann constant [erg K^-1] (SI 2019 / CODATA 2018).
KB_ERG_K: float = 1.380_649e-16

#: Stefan-Boltzmann constant [erg s^-1 cm^-2 K^-4] derived from exact SI 2019 constants.
SIGMA_SB_CGS: float = (
    2.0
    * math.pow(math.pi, 5.0)
    * math.pow(KB_ERG_K, 4.0)
    / (15.0 * math.pow(H_PLANCK_ERG_S, 3.0) * C_CM_S * C_CM_S)
)

#: Exact Julian year [s] (365.25 * 86400 s, IAU).
JULIAN_YEAR_S: float = 31_557_600.0

#: Default inner disk edge in gravitational radii (Schwarzschild ISCO = 6 r_g).
DEFAULT_DISK_R_IN_RG: float = 6.0

#: Canonical thin-disk radiative efficiency (Shakura & Sunyaev 1973; Netzer 2013).
DEFAULT_EFFICIENCY_ETA: float = 0.1

#: Mean molecular weight per free electron for fully ionized solar-metallicity gas.
DEFAULT_MU_E: float = 1.17

#: Canonical Shakura-Sunyaev dimensionless viscosity parameter alpha.
DEFAULT_ALPHA_VISC: float = 0.1

#: Canonical thin-disk aspect ratio H / R.
DEFAULT_ASPECT_H_OVER_R: float = 0.01

#: Exact ratio r_peak / r_in = 49 / 36 where T_eff(r) attains its global maximum.
SHAKURA_SUNYAEV_PEAK_RADIUS_RATIO: float = 49.0 / 36.0


def _is_bool_like(value: Any) -> bool:
    return isinstance(value, bool) or type(value).__name__ == "bool_"


def _require_finite_float(value: Any, name: str) -> float:
    if _is_bool_like(value) or not isinstance(value, (int, float)):
        raise ValueError(f"{name} must be a finite real number, got {type(value).__name__}")
    out = float(value)
    if not math.isfinite(out):
        raise ValueError(f"{name} must be finite, got {value!r}")
    return out


def _validate_positive(value: Any, name: str) -> float:
    out = _require_finite_float(value, name)
    if out <= 0.0:
        raise ValueError(f"{name} must be > 0, got {out!r}")
    return out


def _validate_open_unit(value: Any, name: str) -> float:
    out = _require_finite_float(value, name)
    if not (0.0 < out < 1.0):
        raise ValueError(f"{name} must satisfy 0 < {name} < 1, got {out!r}")
    return out


def _validate_half_open_unit(value: Any, name: str) -> float:
    out = _require_finite_float(value, name)
    if not (0.0 < out <= 1.0):
        raise ValueError(f"{name} must satisfy 0 < {name} <= 1, got {out!r}")
    return out


def _dynamical_timescale_s_validated(r_over_rg: float, m_bh_msun: float) -> float:
    """Compute Omega_K^-1 = (r / r_g)^(3/2) * (r_g / c) for validated inputs."""
    r_g_cm = (GM_SUN_CGS * m_bh_msun) / (C_CM_S * C_CM_S)
    return math.pow(r_over_rg, 1.5) * (r_g_cm / C_CM_S)


def gravitational_radius_cm(m_bh_msun: float) -> float:
    """Return the black-hole gravitational radius :math:`r_g = G M_{\\mathrm{BH}} / c^2` [cm].

    Uses the IAU 2015 nominal solar mass parameter :math:`(GM)_\\odot^N` so that
    :math:`r_g(1\\,M_\\odot) \\approx 1.476625 \\times 10^5\\,\\mathrm{cm}` (half of the
    Schwarzschild radius :math:`R_S = 2 r_g`).

    Parameters
    ----------
    m_bh_msun:
        Black-hole mass in solar masses (:math:`M_{\\mathrm{BH}} > 0`).

    Returns
    -------
    float
        Gravitational radius :math:`r_g` in centimeters.

    Raises
    ------
    ValueError
        If ``m_bh_msun`` is a boolean, non-numeric, non-finite, or ``<= 0``.
    """
    m_bh = _validate_positive(m_bh_msun, "m_bh_msun")
    return (GM_SUN_CGS * m_bh) / (C_CM_S * C_CM_S)


def eddington_accretion_rate_msun_yr(
    m_bh_msun: float,
    *,
    efficiency_eta: float = DEFAULT_EFFICIENCY_ETA,
    mu_e: float = DEFAULT_MU_E,
) -> float:
    """Return the Eddington mass-accretion rate :math:`\\dot{M}_{\\mathrm{Edd}}` [:math:`M_\\odot\\,\\mathrm{yr}^{-1}`].

    Defined from the electron-scattering Eddington luminosity
    :math:`L_{\\mathrm{Edd}} = 4\\pi G M_{\\mathrm{BH}} \\mu_e m_p c / \\sigma_T`
    and radiative efficiency :math:`\\eta` (Netzer 2013, Ch. 3; Frank, King &
    Raine 2002, Ch. 1):

    .. math::

        \\dot{M}_{\\mathrm{Edd}} = \\frac{L_{\\mathrm{Edd}}}{\\eta c^2}
        = \\frac{4\\pi G M_{\\mathrm{BH}} \\mu_e m_p}{\\eta c \\sigma_T}.

    For :math:`M_{\\mathrm{BH}} = 10^8\\,M_\\odot` and :math:`\\eta = 0.1`, this yields
    :math:`\\approx 2.22\\,M_\\odot\\,\\mathrm{yr}^{-1}` for pure hydrogen
    (:math:`\\mu_e = 1.0`) and :math:`\\approx 2.60\\,M_\\odot\\,\\mathrm{yr}^{-1}` for
    fully ionized solar-metallicity gas (:math:`\\mu_e = 1.17`).

    Parameters
    ----------
    m_bh_msun:
        Black-hole mass in solar masses (:math:`M_{\\mathrm{BH}} > 0`).
    efficiency_eta:
        Radiative conversion efficiency :math:`\\eta \\in (0, 1)` (default ``0.1``).
    mu_e:
        Mean molecular weight per free electron (:math:`\\mu_e > 0`, default ``1.17``).

    Returns
    -------
    float
        Eddington mass-accretion rate in solar masses per Julian year.

    Raises
    ------
    ValueError
        If any argument is a boolean, non-numeric, non-finite, or out of its
        physical domain.
    """
    m_bh = _validate_positive(m_bh_msun, "m_bh_msun")
    eta = _validate_open_unit(efficiency_eta, "efficiency_eta")
    mu_e_val = _validate_positive(mu_e, "mu_e")

    # (GM_sun * m_bh) / MSUN_G == G_CGS * m_bh identically, avoiding large intermediate factors.
    rate_per_msun = (
        4.0 * math.pi * G_CGS * mu_e_val * MP_G * JULIAN_YEAR_S
    ) / (eta * C_CM_S * SIGMA_T_CM2)
    return rate_per_msun * m_bh


def shakura_sunyaev_temp_k(
    r_over_rg: float,
    m_bh_msun: float,
    mdot_msun_yr: float,
    *,
    r_in_over_rg: float = DEFAULT_DISK_R_IN_RG,
) -> float:
    """Return the Shakura-Sunyaev thin-disk effective temperature :math:`T_{\\mathrm{eff}}(r)` [K].

    Implements the standard Newtonian zero-torque inner-boundary optically
    thick, geometrically thin disk profile (Shakura & Sunyaev 1973; Pringle
    1981; Frank, King & Raine 2002, Eq. 5.43):

    .. math::

        T_{\\mathrm{eff}}(r) = \\left[
            \\frac{3 G M_{\\mathrm{BH}} \\dot{M}}{8\\pi \\sigma_{\\mathrm{SB}} r^3}
            \\left(1 - \\sqrt{\\frac{r_{\\mathrm{in}}}{r}}\\right)
        \\right]^{1/4}.

    The profile vanishes identically at :math:`r = r_{\\mathrm{in}}`, reaches its
    global maximum at :math:`r_{\\mathrm{peak}} = (49/36)\\,r_{\\mathrm{in}}`, and
    approaches the :math:`r^{-3/4}` asymptotic scaling at :math:`r \\gg r_{\\mathrm{in}}`.

    Parameters
    ----------
    r_over_rg:
        Cylindrical disk radius in gravitational radii (:math:`r / r_g \\ge r_{\\mathrm{in}} / r_g`).
    m_bh_msun:
        Black-hole mass in solar masses (:math:`M_{\\mathrm{BH}} > 0`).
    mdot_msun_yr:
        Mass accretion rate in solar masses per Julian year (:math:`\\dot{M} > 0`).
    r_in_over_rg:
        Inner disk edge in gravitational radii (:math:`r_{\\mathrm{in}} / r_g > 0`,
        default ``6.0`` for a Schwarzschild ISCO).

    Returns
    -------
    float
        Effective temperature :math:`T_{\\mathrm{eff}}(r)` in Kelvin (exact ``0.0``
        at ``r_over_rg == r_in_over_rg``).

    Raises
    ------
    ValueError
        If any argument is a boolean, non-numeric, non-finite, non-positive,
        or if ``r_over_rg < r_in_over_rg``.
    """
    r_rg = _validate_positive(r_over_rg, "r_over_rg")
    m_bh = _validate_positive(m_bh_msun, "m_bh_msun")
    mdot = _validate_positive(mdot_msun_yr, "mdot_msun_yr")
    r_in_rg = _validate_positive(r_in_over_rg, "r_in_over_rg")

    if r_rg < r_in_rg:
        raise ValueError(
            f"r_over_rg ({r_rg!r}) must be >= r_in_over_rg ({r_in_rg!r})"
        )
    if r_rg == r_in_rg:
        return 0.0

    boundary_factor = 1.0 - math.sqrt(r_in_rg / r_rg)
    if boundary_factor <= 0.0:
        return 0.0

    r_g_cm = (GM_SUN_CGS * m_bh) / (C_CM_S * C_CM_S)
    r_cm = r_rg * r_g_cm
    gm_bh = GM_SUN_CGS * m_bh
    mdot_g_s = mdot * (MSUN_G / JULIAN_YEAR_S)

    t_eff_4 = (
        (3.0 / (8.0 * math.pi * SIGMA_SB_CGS))
        * (gm_bh / r_cm)
        * (mdot_g_s / (r_cm * r_cm))
        * boundary_factor
    )
    return math.pow(t_eff_4, 0.25)


def shakura_sunyaev_peak_temp_k(
    m_bh_msun: float,
    mdot_msun_yr: float,
    *,
    r_in_over_rg: float = DEFAULT_DISK_R_IN_RG,
) -> tuple[float, float]:
    """Return ``(r_peak_over_rg, t_peak_k)`` for a Shakura-Sunyaev thin disk.

    Differentiating :math:`r^{-3}(1 - \\sqrt{r_{\\mathrm{in}}/r})` with respect to
    :math:`r` gives the exact peak radius
    :math:`r_{\\mathrm{peak}} = (49/36)\\,r_{\\mathrm{in}}` (Frank, King & Raine
    2002, Sec. 5.5).

    Parameters
    ----------
    m_bh_msun:
        Black-hole mass in solar masses (:math:`M_{\\mathrm{BH}} > 0`).
    mdot_msun_yr:
        Mass accretion rate in solar masses per Julian year (:math:`\\dot{M} > 0`).
    r_in_over_rg:
        Inner disk edge in gravitational radii (:math:`r_{\\mathrm{in}} / r_g > 0`,
        default ``6.0``).

    Returns
    -------
    tuple[float, float]
        ``(r_peak_over_rg, t_peak_k)`` where ``r_peak_over_rg = (49 / 36) * r_in_over_rg``
        and ``t_peak_k`` is the peak effective temperature in Kelvin.

    Raises
    ------
    ValueError
        If any argument is a boolean, non-numeric, non-finite, or ``<= 0``.
    """
    m_bh = _validate_positive(m_bh_msun, "m_bh_msun")
    mdot = _validate_positive(mdot_msun_yr, "mdot_msun_yr")
    r_in_rg = _validate_positive(r_in_over_rg, "r_in_over_rg")

    r_peak_over_rg = SHAKURA_SUNYAEV_PEAK_RADIUS_RATIO * r_in_rg
    t_peak_k = shakura_sunyaev_temp_k(
        r_peak_over_rg,
        m_bh,
        mdot,
        r_in_over_rg=r_in_rg,
    )
    return (r_peak_over_rg, t_peak_k)


def keplerian_orbital_period_s(r_over_rg: float, m_bh_msun: float) -> float:
    """Return the Keplerian orbital period :math:`P_{\\mathrm{orb}}` [s].

    Computes the Newtonian Keplerian orbital period at radius :math:`r`:

    .. math::

        P_{\\mathrm{orb}} = 2\\pi \\sqrt{\\frac{r^3}{G M_{\\mathrm{BH}}}}
        = 2\\pi \\left(\\frac{r}{r_g}\\right)^{3/2} \\frac{r_g}{c}.

    Parameters
    ----------
    r_over_rg:
        Orbital radius in gravitational radii (:math:`r / r_g > 0`).
    m_bh_msun:
        Black-hole mass in solar masses (:math:`M_{\\mathrm{BH}} > 0`).

    Returns
    -------
    float
        Keplerian orbital period in seconds.

    Raises
    ------
    ValueError
        If either argument is a boolean, non-numeric, non-finite, or ``<= 0``.
    """
    r_rg = _validate_positive(r_over_rg, "r_over_rg")
    m_bh = _validate_positive(m_bh_msun, "m_bh_msun")
    return 2.0 * math.pi * _dynamical_timescale_s_validated(r_rg, m_bh)


def thermal_timescale_s(
    r_over_rg: float,
    m_bh_msun: float,
    *,
    alpha_visc: float = DEFAULT_ALPHA_VISC,
) -> float:
    """Return the thin-disk thermal timescale :math:`t_{\\mathrm{th}} = (\\alpha \\Omega_K)^{-1}` [s].

    The thermal (cooling/heating) timescale of a Shakura-Sunyaev :math:`\\alpha`-disk
    is longer than the dynamical timescale :math:`t_{\\mathrm{dyn}} = \\Omega_K^{-1}`
    by a factor :math:`\\alpha^{-1}` (Pringle 1981, Sec. 3.2; Frank, King & Raine
    2002, Eq. 5.68).

    Parameters
    ----------
    r_over_rg:
        Disk radius in gravitational radii (:math:`r / r_g > 0`).
    m_bh_msun:
        Black-hole mass in solar masses (:math:`M_{\\mathrm{BH}} > 0`).
    alpha_visc:
        Shakura-Sunyaev dimensionless viscosity parameter :math:`\\alpha \\in (0, 1]`
        (default ``0.1``).

    Returns
    -------
    float
        Disk thermal timescale in seconds.

    Raises
    ------
    ValueError
        If any argument is a boolean, non-numeric, non-finite, or out of its
        physical domain.
    """
    r_rg = _validate_positive(r_over_rg, "r_over_rg")
    m_bh = _validate_positive(m_bh_msun, "m_bh_msun")
    alpha = _validate_half_open_unit(alpha_visc, "alpha_visc")
    return _dynamical_timescale_s_validated(r_rg, m_bh) / alpha


def viscous_timescale_yr(
    r_over_rg: float,
    m_bh_msun: float,
    *,
    alpha_visc: float = DEFAULT_ALPHA_VISC,
    aspect_h_over_r: float = DEFAULT_ASPECT_H_OVER_R,
) -> float:
    """Return the thin-disk viscous drift timescale :math:`t_{\\mathrm{visc}}` [yr].

    Computes the radial angular-momentum transport (viscous) timescale for a
    geometrically thin :math:`\\alpha`-disk (Pringle 1981, Sec. 3.2; Frank, King &
    Raine 2002, Eq. 5.69):

    .. math::

        t_{\\mathrm{visc}} = \\frac{1}{\\alpha (H/R)^2 \\Omega_K},

    converted from seconds to Julian years. For :math:`\\alpha < 1` and
    :math:`H/R \\ll 1`, thin disks satisfy the canonical timescale hierarchy
    :math:`t_{\\mathrm{dyn}} < t_{\\mathrm{th}} \\ll t_{\\mathrm{visc}}`.

    Parameters
    ----------
    r_over_rg:
        Disk radius in gravitational radii (:math:`r / r_g > 0`).
    m_bh_msun:
        Black-hole mass in solar masses (:math:`M_{\\mathrm{BH}} > 0`).
    alpha_visc:
        Shakura-Sunyaev dimensionless viscosity parameter :math:`\\alpha \\in (0, 1]`
        (default ``0.1``).
    aspect_h_over_r:
        Disk scale-height aspect ratio :math:`H / R \\in (0, 1)` (default ``0.01``).

    Returns
    -------
    float
        Viscous drift timescale in Julian years.

    Raises
    ------
    ValueError
        If any argument is a boolean, non-numeric, non-finite, or out of its
        physical domain.
    """
    r_rg = _validate_positive(r_over_rg, "r_over_rg")
    m_bh = _validate_positive(m_bh_msun, "m_bh_msun")
    alpha = _validate_half_open_unit(alpha_visc, "alpha_visc")
    h_over_r = _validate_open_unit(aspect_h_over_r, "aspect_h_over_r")

    t_dyn_s = _dynamical_timescale_s_validated(r_rg, m_bh)
    return t_dyn_s / (alpha * h_over_r * h_over_r * JULIAN_YEAR_S)


@dataclass(frozen=True)
class ThinDiskParameters:
    """Validated physical parameters of a Shakura-Sunyaev thin accretion disk.

    Attributes
    ----------
    m_bh_msun:
        Black-hole mass in solar masses (:math:`M_{\\mathrm{BH}} > 0`).
    mdot_msun_yr:
        Mass accretion rate in solar masses per Julian year (:math:`\\dot{M} > 0`).
    r_in_over_rg:
        Inner disk edge in gravitational radii (:math:`r_{\\mathrm{in}} / r_g > 0`).
    efficiency_eta:
        Radiative conversion efficiency :math:`\\eta \\in (0, 1)`.
    mu_e:
        Mean molecular weight per free electron (:math:`\\mu_e > 0`).
    alpha_visc:
        Shakura-Sunyaev viscosity parameter :math:`\\alpha \\in (0, 1]`.
    aspect_h_over_r:
        Disk scale-height aspect ratio :math:`H / R \\in (0, 1)`.
    """

    m_bh_msun: float
    mdot_msun_yr: float
    r_in_over_rg: float = DEFAULT_DISK_R_IN_RG
    efficiency_eta: float = DEFAULT_EFFICIENCY_ETA
    mu_e: float = DEFAULT_MU_E
    alpha_visc: float = DEFAULT_ALPHA_VISC
    aspect_h_over_r: float = DEFAULT_ASPECT_H_OVER_R

    def __post_init__(self) -> None:
        object.__setattr__(
            self, "m_bh_msun", _validate_positive(self.m_bh_msun, "m_bh_msun")
        )
        object.__setattr__(
            self, "mdot_msun_yr", _validate_positive(self.mdot_msun_yr, "mdot_msun_yr")
        )
        object.__setattr__(
            self, "r_in_over_rg", _validate_positive(self.r_in_over_rg, "r_in_over_rg")
        )
        object.__setattr__(
            self,
            "efficiency_eta",
            _validate_open_unit(self.efficiency_eta, "efficiency_eta"),
        )
        object.__setattr__(self, "mu_e", _validate_positive(self.mu_e, "mu_e"))
        object.__setattr__(
            self,
            "alpha_visc",
            _validate_half_open_unit(self.alpha_visc, "alpha_visc"),
        )
        object.__setattr__(
            self,
            "aspect_h_over_r",
            _validate_open_unit(self.aspect_h_over_r, "aspect_h_over_r"),
        )


@dataclass(frozen=True)
class ThinDiskSummary:
    """Global physical scales of a Shakura-Sunyaev thin accretion disk.

    Attributes
    ----------
    r_g_cm:
        Black-hole gravitational radius :math:`r_g = G M_{\\mathrm{BH}} / c^2` [cm].
    mdot_edd_msun_yr:
        Eddington mass-accretion rate [:math:`M_\\odot\\,\\mathrm{yr}^{-1}`].
    eddington_ratio:
        Dimensionless Eddington accretion ratio :math:`\\dot{M} / \\dot{M}_{\\mathrm{Edd}}`.
    r_peak_over_rg:
        Radius of peak effective temperature :math:`(49/36)\\,r_{\\mathrm{in}} / r_g`.
    t_peak_k:
        Peak disk effective temperature [K].
    """

    r_g_cm: float
    mdot_edd_msun_yr: float
    eddington_ratio: float
    r_peak_over_rg: float
    t_peak_k: float


@dataclass(frozen=True)
class ThinDiskAnnulusState:
    """Local physical quantities at a single thin-disk annulus :math:`r / r_g`.

    Attributes
    ----------
    r_over_rg:
        Annulus radius in gravitational radii.
    r_cm:
        Physical annulus radius in centimeters.
    t_eff_k:
        Shakura-Sunyaev effective temperature [K].
    keplerian_period_s:
        Keplerian orbital period :math:`P_{\\mathrm{orb}}` [s].
    dynamical_timescale_s:
        Dynamical timescale :math:`t_{\\mathrm{dyn}} = \\Omega_K^{-1} = P_{\\mathrm{orb}} / (2\\pi)` [s].
    thermal_timescale_s:
        Thermal timescale :math:`t_{\\mathrm{th}} = (\\alpha \\Omega_K)^{-1}` [s].
    viscous_timescale_yr:
        Viscous drift timescale :math:`t_{\\mathrm{visc}}` [yr].
    """

    r_over_rg: float
    r_cm: float
    t_eff_k: float
    keplerian_period_s: float
    dynamical_timescale_s: float
    thermal_timescale_s: float
    viscous_timescale_yr: float


def thin_disk_summary(params: ThinDiskParameters) -> ThinDiskSummary:
    """Compute global accretion scales for a validated :class:`ThinDiskParameters`."""
    if not isinstance(params, ThinDiskParameters):
        raise ValueError(
            f"params must be a ThinDiskParameters instance, got {type(params).__name__}"
        )
    r_g_cm = gravitational_radius_cm(params.m_bh_msun)
    mdot_edd = eddington_accretion_rate_msun_yr(
        params.m_bh_msun,
        efficiency_eta=params.efficiency_eta,
        mu_e=params.mu_e,
    )
    r_peak_rg, t_peak_k = shakura_sunyaev_peak_temp_k(
        params.m_bh_msun,
        params.mdot_msun_yr,
        r_in_over_rg=params.r_in_over_rg,
    )
    return ThinDiskSummary(
        r_g_cm=r_g_cm,
        mdot_edd_msun_yr=mdot_edd,
        eddington_ratio=params.mdot_msun_yr / mdot_edd,
        r_peak_over_rg=r_peak_rg,
        t_peak_k=t_peak_k,
    )


def thin_disk_annulus_state(
    r_over_rg: float,
    params: ThinDiskParameters,
) -> ThinDiskAnnulusState:
    """Compute local thin-disk temperature and timescales at ``r_over_rg``."""
    if not isinstance(params, ThinDiskParameters):
        raise ValueError(
            f"params must be a ThinDiskParameters instance, got {type(params).__name__}"
        )
    r_rg = _validate_positive(r_over_rg, "r_over_rg")
    t_eff_k = shakura_sunyaev_temp_k(
        r_rg,
        params.m_bh_msun,
        params.mdot_msun_yr,
        r_in_over_rg=params.r_in_over_rg,
    )
    r_cm = r_rg * gravitational_radius_cm(params.m_bh_msun)
    p_orb_s = keplerian_orbital_period_s(r_rg, params.m_bh_msun)
    t_dyn_s = p_orb_s / (2.0 * math.pi)
    t_th_s = thermal_timescale_s(
        r_rg,
        params.m_bh_msun,
        alpha_visc=params.alpha_visc,
    )
    t_visc_yr = viscous_timescale_yr(
        r_rg,
        params.m_bh_msun,
        alpha_visc=params.alpha_visc,
        aspect_h_over_r=params.aspect_h_over_r,
    )
    return ThinDiskAnnulusState(
        r_over_rg=r_rg,
        r_cm=r_cm,
        t_eff_k=t_eff_k,
        keplerian_period_s=p_orb_s,
        dynamical_timescale_s=t_dyn_s,
        thermal_timescale_s=t_th_s,
        viscous_timescale_yr=t_visc_yr,
    )
