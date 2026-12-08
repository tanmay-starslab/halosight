"""Pure-Python X-ray cavity AGN feedback energetics for galaxy clusters and groups.

Zero-dependency, offline utilities for computing X-ray cavity volumes,
relativistic and thermal cavity enthalpies, buoyant rise and sound-crossing
timescales, mechanical jet powers, heating-to-cooling balance ratios, and the
Cavagnolo et al. (2010) empirical 1.4 GHz radio-to-mechanical power scaling
relation without requiring ``astropy`` or ``scipy``.

All physical constants follow CODATA 2018 / SI 2019 exact CGS values and
IAU 2012/2015 astronomical length definitions, consistent with
``cgs_client.units`` and ``cgs_client.agn_feedback``.

References
----------
- Churazov, E., Brüggen, M., Kaiser, C. R., Böhringer, H., & Forman, W.
  (2001), ApJ, 554, 261 (buoyant rise of AGN-inflated bubbles in cluster
  atmospheres, terminal velocity and drag coefficient :math:`C_D \\approx 0.75`).
- Bîrzan, L., Rafferty, D. A., McNamara, B. R., Wise, M. W., & Nulsen,
  P. E. J. (2004), ApJ, 607, 800 (systematic study of radio-induced X-ray
  cavities in clusters, groups, and galaxies; :math:`t_{\\mathrm{buoy}}`,
  :math:`t_{c_s}`, and cavity enthalpy).
- Rafferty, D. A., McNamara, B. R., Nulsen, P. E. J., & Wise, M. W. (2006),
  ApJ, 652, 216 (feedback-regulated growth of black holes in cooling-flow
  clusters; :math:`P_{\\mathrm{cav}} / L_{\\mathrm{cool}}` balance).
- McNamara, B. R., & Nulsen, P. E. J. (2007), ARA&A, 45, 117 (heating hot
  atmospheres with active galactic nuclei; :math:`E_{\\mathrm{cav}} =
  \\frac{\\gamma}{\\gamma - 1} P V`).
- Cavagnolo, K. W., McNamara, B. R., Nulsen, P. E. J., Carilli, C. L.,
  Jones, C., & Bîrzan, L. (2010), ApJ, 720, 1066 (relationship between AGN
  jet power and radio power, Eq. 1).
"""

from __future__ import annotations

from dataclasses import dataclass
import math
from typing import Any

__all__ = [
    "AU_CM",
    "CAVAGNOLO10_INTERCEPT",
    "CAVAGNOLO10_P_CAV_PIVOT_ERG_S",
    "CAVAGNOLO10_P_RADIO_PIVOT_ERG_S",
    "CAVAGNOLO10_SLOPE",
    "DEFAULT_CAVITY_GAMMA_AD",
    "DEFAULT_DRAG_CD",
    "DEFAULT_ICM_GAMMA_GAS",
    "DEFAULT_ICM_MU",
    "EV_ERG",
    "JULIAN_YEAR_S",
    "KEV_ERG",
    "KPC_CM",
    "MP_G",
    "MYR_S",
    "PC_CM",
    "THERMAL_GAS_GAMMA_AD",
    "CavityEnergeticsSummary",
    "CavityGeometry",
    "cavagnolo10_p_cav_from_radio_erg_s",
    "cavity_buoyancy_time_myr",
    "cavity_enthalpy_erg",
    "cavity_jet_power_erg_s",
    "cavity_sound_crossing_time_myr",
    "cooling_balance_ratio",
    "ellipsoid_cavity_volume_cm3",
    "summarize_cavity_energetics",
]

#: Exact astronomical unit [cm] (IAU 2012 Resolution B2).
AU_CM: float = 1.495_978_707e13

#: Parsec [cm] defined as (648000 / pi) au (IAU 2015 Resolution B2).
PC_CM: float = (648_000.0 / math.pi) * AU_CM

#: Kiloparsec [cm] (10^3 pc).
KPC_CM: float = 1.0e3 * PC_CM

#: Exact Julian year [s] (365.25 * 86400 s, IAU).
JULIAN_YEAR_S: float = 31_557_600.0

#: Exact megayear [s] (10^6 Julian years).
MYR_S: float = 1.0e6 * JULIAN_YEAR_S

#: Exact electron-volt [erg] (SI 2019 / CODATA 2018).
EV_ERG: float = 1.602_176_634e-12

#: Exact kiloelectron-volt [erg] (10^3 eV).
KEV_ERG: float = 1.0e3 * EV_ERG

#: Proton mass [g] (CODATA 2018).
MP_G: float = 1.672_621_923_69e-24

#: Canonical relativistic plasma adiabatic index (4/3), giving E_cav = 4 P V.
DEFAULT_CAVITY_GAMMA_AD: float = 4.0 / 3.0

#: Monatomic non-relativistic thermal gas adiabatic index (5/3), giving E_cav = 2.5 P V.
THERMAL_GAS_GAMMA_AD: float = 5.0 / 3.0

#: Fiducial bubble drag coefficient C_D (Churazov et al. 2001; Bîrzan et al. 2004).
DEFAULT_DRAG_CD: float = 0.75

#: Mean molecular weight for a fully ionized ICM (Bîrzan et al. 2004; Rafferty et al. 2006).
DEFAULT_ICM_MU: float = 0.59

#: Monatomic ICM adiabatic index gamma_gas = 5/3 for sound-speed calculations.
DEFAULT_ICM_GAMMA_GAS: float = 5.0 / 3.0

#: Cavagnolo et al. (2010, ApJ 720, 1066, Eq. 1) power-law slope.
CAVAGNOLO10_SLOPE: float = 0.75

#: Cavagnolo et al. (2010, ApJ 720, 1066, Eq. 1) logarithmic intercept.
CAVAGNOLO10_INTERCEPT: float = 1.91

#: Cavagnolo et al. (2010, Eq. 1) cavity power normalization pivot [erg s^-1].
CAVAGNOLO10_P_CAV_PIVOT_ERG_S: float = 1.0e42

#: Cavagnolo et al. (2010, Eq. 1) 1.4 GHz radio power normalization pivot [erg s^-1].
CAVAGNOLO10_P_RADIO_PIVOT_ERG_S: float = 1.0e40


@dataclass(frozen=True)
class CavityGeometry:
    """Ellipsoidal X-ray cavity geometry in kiloparsecs and CGS units.

    Attributes
    ----------
    semi_major_kpc : float
        Semi-major axis :math:`a` [kpc].
    semi_minor_kpc : float
        Semi-minor axis :math:`b` [kpc].
    semi_depth_kpc : float
        Line-of-sight semi-axis :math:`c` [kpc] (equals ``semi_minor_kpc``
        for a prolate spheroid).
    volume_kpc3 : float
        Ellipsoid volume :math:`V = \\frac{4}{3}\\pi a b c` [kpc^3].
    volume_cm3 : float
        Ellipsoid volume :math:`V` [cm^3].
    cross_section_kpc2 : float
        Cross-sectional area :math:`S` perpendicular to the buoyant rise
        direction [kpc^2].
    """

    semi_major_kpc: float
    semi_minor_kpc: float
    semi_depth_kpc: float
    volume_kpc3: float
    volume_cm3: float
    cross_section_kpc2: float


@dataclass(frozen=True)
class CavityEnergeticsSummary:
    """Complete X-ray cavity AGN feedback energetics bundle.

    Attributes
    ----------
    geometry : CavityGeometry
        Ellipsoidal cavity dimensions, volume, and buoyant cross-section.
    enthalpy_erg : float
        Total cavity enthalpy :math:`E_{\\mathrm{cav}} = \\frac{\\gamma}{\\gamma - 1} P V`
        [erg].
    buoyancy_time_myr : float
        Churazov et al. (2001) / Bîrzan et al. (2004) buoyant rise age
        :math:`t_{\\mathrm{buoy}}` [Myr].
    sound_crossing_time_myr : float
        Sound-crossing age :math:`t_{c_s} = R / c_s` [Myr].
    p_cav_buoy_erg_s : float
        Mechanical cavity jet power using the buoyancy age,
        :math:`E_{\\mathrm{cav}} / t_{\\mathrm{buoy}}` [erg s^-1].
    p_cav_sound_erg_s : float
        Mechanical cavity jet power using the sound-crossing age,
        :math:`E_{\\mathrm{cav}} / t_{c_s}` [erg s^-1].
    cooling_balance_buoy : float or None
        Ratio :math:`P_{\\mathrm{cav,buoy}} / L_{\\mathrm{cool}}` when
        ``l_cool_erg_s`` is provided, otherwise ``None``.
    cooling_balance_sound : float or None
        Ratio :math:`P_{\\mathrm{cav,sound}} / L_{\\mathrm{cool}}` when
        ``l_cool_erg_s`` is provided, otherwise ``None``.
    radio_inferred_p_cav_erg_s : float or None
        Cavagnolo et al. (2010) radio-inferred mechanical power [erg s^-1]
        when ``p_1p4ghz_erg_s`` is provided, otherwise ``None``.
    """

    geometry: CavityGeometry
    enthalpy_erg: float
    buoyancy_time_myr: float
    sound_crossing_time_myr: float
    p_cav_buoy_erg_s: float
    p_cav_sound_erg_s: float
    cooling_balance_buoy: float | None = None
    cooling_balance_sound: float | None = None
    radio_inferred_p_cav_erg_s: float | None = None


def _is_bool_like(value: Any) -> bool:
    return isinstance(value, bool) or type(value).__name__ == "bool_"


def _validate_positive(value: Any, name: str) -> float:
    if _is_bool_like(value) or not isinstance(value, (int, float)):
        raise ValueError(
            f"{name} must be a finite positive real number, got {type(value).__name__}"
        )
    out = float(value)
    if not math.isfinite(out) or out <= 0.0:
        raise ValueError(f"{name} must be finite and > 0, got {value!r}")
    return out


def _validate_gamma_gt_one(value: Any, name: str) -> float:
    if _is_bool_like(value) or not isinstance(value, (int, float)):
        raise ValueError(
            f"{name} must be a finite real number > 1, got {type(value).__name__}"
        )
    out = float(value)
    if not math.isfinite(out) or out <= 1.0:
        raise ValueError(f"{name} must be finite and > 1, got {value!r}")
    return out


def ellipsoid_cavity_volume_cm3(
    semi_major_kpc: float,
    semi_minor_kpc: float,
    *,
    semi_depth_kpc: float | None = None,
) -> float:
    """Compute the volume of an ellipsoidal X-ray cavity in cubic centimeters.

    Evaluates the triaxial ellipsoid volume

    .. math::

        V = \\frac{4}{3} \\pi a b c

    in :math:`\\mathrm{cm}^3`, following Bîrzan et al. (2004, ApJ 607, 800) and
    Rafferty et al. (2006, ApJ 652, 216). When ``semi_depth_kpc`` is omitted,
    the cavity is assumed to be a prolate spheroid with line-of-sight
    semi-axis :math:`c = b`. Passing ``semi_depth_kpc=semi_major_kpc`` yields
    an oblate spheroid (:math:`c = a`), and arbitrary positive ``semi_depth_kpc``
    yields a general triaxial ellipsoid.

    Parameters
    ----------
    semi_major_kpc : float
        Semi-major axis :math:`a` [kpc]. Must be finite and strictly positive.
    semi_minor_kpc : float
        Semi-minor axis :math:`b` [kpc]. Must be finite and strictly positive.
    semi_depth_kpc : float or None, optional
        Line-of-sight semi-axis :math:`c` [kpc]. If ``None`` (default),
        defaults to ``semi_minor_kpc`` (prolate spheroid).

    Returns
    -------
    float
        Cavity volume :math:`V` in :math:`\\mathrm{cm}^3`.

    Raises
    ------
    ValueError
        If any semi-axis is non-numeric, boolean, non-finite, or ``<= 0``.
    """
    a_kpc = _validate_positive(semi_major_kpc, "semi_major_kpc")
    b_kpc = _validate_positive(semi_minor_kpc, "semi_minor_kpc")
    c_kpc = (
        b_kpc
        if semi_depth_kpc is None
        else _validate_positive(semi_depth_kpc, "semi_depth_kpc")
    )
    volume_kpc3 = (4.0 / 3.0) * math.pi * a_kpc * b_kpc * c_kpc
    return volume_kpc3 * (KPC_CM**3)


def cavity_enthalpy_erg(
    pressure_cgs: float,
    volume_cm3: float,
    *,
    gamma_ad: float = DEFAULT_CAVITY_GAMMA_AD,
) -> float:
    """Compute X-ray cavity enthalpy :math:`E_{\\mathrm{cav}}` in erg.

    Evaluates the minimum work required to inflate a cavity of volume :math:`V`
    against ambient ICM thermal pressure :math:`P` plus its internal energy
    (McNamara & Nulsen 2007, ARA&A 45, 117; Bîrzan et al. 2004, ApJ 607, 800):

    .. math::

        E_{\\mathrm{cav}} = \\frac{\\gamma}{\\gamma - 1} P V

    For a relativistic plasma (:math:`\\gamma = 4/3`, default), the enthalpy
    prefactor is exactly :math:`4`, yielding :math:`E_{\\mathrm{cav}} = 4 P V`.
    For a non-relativistic monatomic thermal gas (:math:`\\gamma = 5/3`), the
    prefactor is exactly :math:`2.5`, yielding :math:`E_{\\mathrm{cav}} = 2.5 P V`.

    Parameters
    ----------
    pressure_cgs : float
        Ambient ICM thermal pressure :math:`P` [dyn cm^-2 = erg cm^-3].
        Must be finite and strictly positive.
    volume_cm3 : float
        Cavity volume :math:`V` [cm^3]. Must be finite and strictly positive.
    gamma_ad : float, optional
        Adiabatic index :math:`\\gamma` of the cavity-filling plasma
        (default ``4/3`` for relativistic plasma). Must be finite and ``> 1``.

    Returns
    -------
    float
        Cavity enthalpy :math:`E_{\\mathrm{cav}}` in erg.

    Raises
    ------
    ValueError
        If ``pressure_cgs <= 0``, ``volume_cm3 <= 0``, ``gamma_ad <= 1``,
        or any input is non-numeric, boolean, or non-finite.
    """
    p = _validate_positive(pressure_cgs, "pressure_cgs")
    v = _validate_positive(volume_cm3, "volume_cm3")
    gamma = _validate_gamma_gt_one(gamma_ad, "gamma_ad")

    if gamma == DEFAULT_CAVITY_GAMMA_AD:
        enthalpy_factor = 4.0
    elif gamma == THERMAL_GAS_GAMMA_AD:
        enthalpy_factor = 2.5
    else:
        enthalpy_factor = gamma / (gamma - 1.0)
    return enthalpy_factor * p * v


def cavity_buoyancy_time_myr(
    distance_kpc: float,
    cross_section_kpc2: float,
    volume_kpc3: float,
    g_accel_cm_s2: float,
    *,
    drag_cd: float = DEFAULT_DRAG_CD,
) -> float:
    """Compute the Churazov+01 / Bîrzan+04 buoyant rise time in Myr.

    Evaluates the buoyant terminal-velocity travel time for a cavity at
    projected distance :math:`R` from the cluster center (Churazov et al. 2001,
    ApJ 554, 261; Bîrzan et al. 2004, ApJ 607, 800, Eq. 2):

    .. math::

        t_{\\mathrm{buoy}} = R \\sqrt{\\frac{S C_D}{2 g V}}

    where :math:`v_t = \\sqrt{2 g V / (S C_D)}` is the terminal buoyant rise
    velocity, :math:`S` is the cavity cross-sectional area perpendicular to the
    rise direction, :math:`V` is the cavity volume, :math:`g` is the local
    gravitational acceleration, and :math:`C_D \\approx 0.75` is the drag
    coefficient.

    Parameters
    ----------
    distance_kpc : float
        Distance :math:`R` from the central AGN to the cavity center [kpc].
        Must be finite and strictly positive.
    cross_section_kpc2 : float
        Cavity cross-sectional area :math:`S` [kpc^2].
        Must be finite and strictly positive.
    volume_kpc3 : float
        Cavity volume :math:`V` [kpc^3]. Must be finite and strictly positive.
    g_accel_cm_s2 : float
        Local gravitational acceleration :math:`g` [cm s^-2].
        Must be finite and strictly positive.
    drag_cd : float, optional
        Dimensionless drag coefficient :math:`C_D` (default ``0.75``).
        Must be finite and strictly positive.

    Returns
    -------
    float
        Buoyant rise timescale :math:`t_{\\mathrm{buoy}}` in Myr.

    Raises
    ------
    ValueError
        If any input is non-numeric, boolean, non-finite, or ``<= 0``.
    """
    r_kpc = _validate_positive(distance_kpc, "distance_kpc")
    s_kpc2 = _validate_positive(cross_section_kpc2, "cross_section_kpc2")
    v_kpc3 = _validate_positive(volume_kpc3, "volume_kpc3")
    g_cgs = _validate_positive(g_accel_cm_s2, "g_accel_cm_s2")
    cd = _validate_positive(drag_cd, "drag_cd")

    # R_cm * sqrt((S_cm2 * C_D) / (2 * g * V_cm3))
    # = R_kpc * sqrt((S_kpc2 * C_D * KPC_CM) / (2 * g * V_kpc3))
    t_buoy_s = r_kpc * math.sqrt((s_kpc2 * cd * KPC_CM) / (2.0 * g_cgs * v_kpc3))
    return t_buoy_s / MYR_S


def cavity_sound_crossing_time_myr(
    distance_kpc: float,
    temp_kev: float,
    *,
    mu: float = DEFAULT_ICM_MU,
    gamma_gas: float = DEFAULT_ICM_GAMMA_GAS,
) -> float:
    """Compute the cavity sound-crossing age :math:`t_{c_s} = R / c_s` in Myr.

    Evaluates the time required for an acoustic wave in the ambient ICM at
    temperature :math:`k_B T` to traverse the distance :math:`R` from the AGN
    to the cavity center (Bîrzan et al. 2004, ApJ 607, 800; Rafferty et al.
    2006, ApJ 652, 216):

    .. math::

        c_s = \\sqrt{\\frac{\\gamma_{\\mathrm{gas}} k_B T}{\\mu m_p}},
        \\qquad
        t_{c_s} = \\frac{R}{c_s}

    Parameters
    ----------
    distance_kpc : float
        Distance :math:`R` from the central AGN to the cavity center [kpc].
        Must be finite and strictly positive.
    temp_kev : float
        Ambient ICM temperature :math:`k_B T` [keV].
        Must be finite and strictly positive.
    mu : float, optional
        Mean molecular weight of the ambient ICM (default ``0.59`` for fully
        ionized solar-abundance plasma). Must be finite and strictly positive.
    gamma_gas : float, optional
        Adiabatic index :math:`\\gamma_{\\mathrm{gas}}` of the ambient ICM
        (default ``5/3``). Must be finite and strictly positive.

    Returns
    -------
    float
        Sound-crossing age :math:`t_{c_s}` in Myr.

    Raises
    ------
    ValueError
        If any input is non-numeric, boolean, non-finite, or ``<= 0``.
    """
    r_kpc = _validate_positive(distance_kpc, "distance_kpc")
    kt_kev = _validate_positive(temp_kev, "temp_kev")
    mu_val = _validate_positive(mu, "mu")
    gamma_val = _validate_positive(gamma_gas, "gamma_gas")

    sound_speed_cm_s = math.sqrt((gamma_val * kt_kev * KEV_ERG) / (mu_val * MP_G))
    t_cs_s = (r_kpc * KPC_CM) / sound_speed_cm_s
    return t_cs_s / MYR_S


def cavity_jet_power_erg_s(enthalpy_erg: float, age_myr: float) -> float:
    """Compute time-averaged mechanical cavity jet power in :math:`\\mathrm{erg\\,s^{-1}}`.

    Evaluates :math:`P_{\\mathrm{cav}} = E_{\\mathrm{cav}} / t_{\\mathrm{age}}`
    (Bîrzan et al. 2004; Rafferty et al. 2006; McNamara & Nulsen 2007).

    Parameters
    ----------
    enthalpy_erg : float
        Cavity enthalpy :math:`E_{\\mathrm{cav}}` [erg].
        Must be finite and strictly positive.
    age_myr : float
        Cavity age :math:`t_{\\mathrm{age}}` [Myr] (e.g., buoyancy or
        sound-crossing timescale). Must be finite and strictly positive.

    Returns
    -------
    float
        Mechanical jet power :math:`P_{\\mathrm{cav}}` in :math:`\\mathrm{erg\\,s^{-1}}`.

    Raises
    ------
    ValueError
        If either input is non-numeric, boolean, non-finite, or ``<= 0``.
    """
    e_erg = _validate_positive(enthalpy_erg, "enthalpy_erg")
    t_myr = _validate_positive(age_myr, "age_myr")
    return e_erg / (t_myr * MYR_S)


def cooling_balance_ratio(p_cav_erg_s: float, l_cool_erg_s: float) -> float:
    """Compute the dimensionless AGN heating-to-cooling ratio :math:`P_{\\mathrm{cav}} / L_{\\mathrm{cool}}`.

    Values :math:`\\ge 1` indicate that the observed mechanical cavity power is
    sufficient to offset radiative cooling losses :math:`L_{\\mathrm{cool}}`
    within the cooling radius (Rafferty et al. 2006, ApJ 652, 216;
    McNamara & Nulsen 2007, ARA&A 45, 117).

    Parameters
    ----------
    p_cav_erg_s : float
        Mechanical cavity power :math:`P_{\\mathrm{cav}}` [erg s^-1].
        Must be finite and strictly positive.
    l_cool_erg_s : float
        Bolometric X-ray cooling luminosity :math:`L_{\\mathrm{cool}}` inside
        the cooling radius [erg s^-1]. Must be finite and strictly positive.

    Returns
    -------
    float
        Dimensionless ratio :math:`P_{\\mathrm{cav}} / L_{\\mathrm{cool}}`.

    Raises
    ------
    ValueError
        If either input is non-numeric, boolean, non-finite, or ``<= 0``.
    """
    p_cav = _validate_positive(p_cav_erg_s, "p_cav_erg_s")
    l_cool = _validate_positive(l_cool_erg_s, "l_cool_erg_s")
    return p_cav / l_cool


def cavagnolo10_p_cav_from_radio_erg_s(p_1p4ghz_erg_s: float) -> float:
    """Estimate mechanical cavity jet power from 1.4 GHz radio power (Cavagnolo+10).

    Evaluates Eq. (1) of Cavagnolo et al. (2010, ApJ 720, 1066):

    .. math::

        \\log_{10}\\!\\left(\\frac{P_{\\mathrm{cav}}}{10^{42}\\,\\mathrm{erg\\,s^{-1}}}\\right)
        = 0.75 \\log_{10}\\!\\left(\\frac{P_{1.4}}{10^{40}\\,\\mathrm{erg\\,s^{-1}}}\\right)
        + 1.91

    where :math:`P_{1.4} = \\nu L_\\nu(1.4\\,\\mathrm{GHz})` is the monochromatic
    1.4 GHz radio power in :math:`\\mathrm{erg\\,s^{-1}}`.

    Parameters
    ----------
    p_1p4ghz_erg_s : float
        1.4 GHz radio power :math:`P_{1.4} = \\nu L_\\nu(1.4\\,\\mathrm{GHz})`
        [erg s^-1]. Must be finite and strictly positive.

    Returns
    -------
    float
        Empirical mechanical cavity power :math:`P_{\\mathrm{cav}}` in
        :math:`\\mathrm{erg\\,s^{-1}}`.

    Raises
    ------
    ValueError
        If ``p_1p4ghz_erg_s`` is non-numeric, boolean, non-finite, or ``<= 0``.
    """
    p_radio = _validate_positive(p_1p4ghz_erg_s, "p_1p4ghz_erg_s")
    log10_ratio = (
        CAVAGNOLO10_SLOPE * math.log10(p_radio / CAVAGNOLO10_P_RADIO_PIVOT_ERG_S)
        + CAVAGNOLO10_INTERCEPT
    )
    return CAVAGNOLO10_P_CAV_PIVOT_ERG_S * math.pow(10.0, log10_ratio)


def summarize_cavity_energetics(
    semi_major_kpc: float,
    semi_minor_kpc: float,
    distance_kpc: float,
    pressure_cgs: float,
    temp_kev: float,
    g_accel_cm_s2: float,
    *,
    semi_depth_kpc: float | None = None,
    cross_section_kpc2: float | None = None,
    gamma_ad: float = DEFAULT_CAVITY_GAMMA_AD,
    drag_cd: float = DEFAULT_DRAG_CD,
    mu: float = DEFAULT_ICM_MU,
    gamma_gas: float = DEFAULT_ICM_GAMMA_GAS,
    l_cool_erg_s: float | None = None,
    p_1p4ghz_erg_s: float | None = None,
) -> CavityEnergeticsSummary:
    """Compute a complete, self-consistent X-ray cavity energetics summary.

    Combines ellipsoidal cavity geometry, enthalpy, buoyant rise and
    sound-crossing ages, corresponding mechanical jet powers, and optional
    heating-to-cooling balance and Cavagnolo et al. (2010) radio-inferred
    cavity power into a frozen :class:`CavityEnergeticsSummary`.

    Parameters
    ----------
    semi_major_kpc : float
        Semi-major axis :math:`a` [kpc].
    semi_minor_kpc : float
        Semi-minor axis :math:`b` [kpc].
    distance_kpc : float
        Projected distance :math:`R` from the central AGN [kpc].
    pressure_cgs : float
        Ambient ICM thermal pressure :math:`P` [dyn cm^-2].
    temp_kev : float
        Ambient ICM temperature :math:`k_B T` [keV].
    g_accel_cm_s2 : float
        Local gravitational acceleration :math:`g` [cm s^-2].
    semi_depth_kpc : float or None, optional
        Line-of-sight semi-axis :math:`c` [kpc]; defaults to ``semi_minor_kpc``
        (prolate spheroid).
    cross_section_kpc2 : float or None, optional
        Cross-sectional area :math:`S` perpendicular to the buoyant rise
        direction [kpc^2]. If ``None``, defaults to the elliptical cross-section
        perpendicular to the major axis, :math:`\\pi b c` (which reduces to
        :math:`\\pi b^2` for a prolate spheroid).
    gamma_ad : float, optional
        Adiabatic index of cavity-filling plasma (default ``4/3``).
    drag_cd : float, optional
        Buoyant drag coefficient :math:`C_D` (default ``0.75``).
    mu : float, optional
        Ambient ICM mean molecular weight (default ``0.59``).
    gamma_gas : float, optional
        Ambient ICM adiabatic index (default ``5/3``).
    l_cool_erg_s : float or None, optional
        Bolometric X-ray cooling luminosity [erg s^-1] for computing
        :math:`P_{\\mathrm{cav}} / L_{\\mathrm{cool}}`.
    p_1p4ghz_erg_s : float or None, optional
        1.4 GHz radio power :math:`\\nu L_\\nu(1.4\\,\\mathrm{GHz})` [erg s^-1]
        for computing the Cavagnolo et al. (2010) radio-inferred jet power.

    Returns
    -------
    CavityEnergeticsSummary
        Frozen summary dataclass containing all derived cavity diagnostics.
    """
    a_kpc = _validate_positive(semi_major_kpc, "semi_major_kpc")
    b_kpc = _validate_positive(semi_minor_kpc, "semi_minor_kpc")
    c_kpc = (
        b_kpc
        if semi_depth_kpc is None
        else _validate_positive(semi_depth_kpc, "semi_depth_kpc")
    )
    vol_cm3 = ellipsoid_cavity_volume_cm3(a_kpc, b_kpc, semi_depth_kpc=c_kpc)
    vol_kpc3 = (4.0 / 3.0) * math.pi * a_kpc * b_kpc * c_kpc
    s_kpc2 = (
        math.pi * b_kpc * c_kpc
        if cross_section_kpc2 is None
        else _validate_positive(cross_section_kpc2, "cross_section_kpc2")
    )

    geometry = CavityGeometry(
        semi_major_kpc=a_kpc,
        semi_minor_kpc=b_kpc,
        semi_depth_kpc=c_kpc,
        volume_kpc3=vol_kpc3,
        volume_cm3=vol_cm3,
        cross_section_kpc2=s_kpc2,
    )

    enthalpy = cavity_enthalpy_erg(pressure_cgs, vol_cm3, gamma_ad=gamma_ad)
    t_buoy = cavity_buoyancy_time_myr(
        distance_kpc, s_kpc2, vol_kpc3, g_accel_cm_s2, drag_cd=drag_cd
    )
    t_cs = cavity_sound_crossing_time_myr(
        distance_kpc, temp_kev, mu=mu, gamma_gas=gamma_gas
    )
    p_buoy = cavity_jet_power_erg_s(enthalpy, t_buoy)
    p_sound = cavity_jet_power_erg_s(enthalpy, t_cs)

    balance_buoy = (
        None if l_cool_erg_s is None else cooling_balance_ratio(p_buoy, l_cool_erg_s)
    )
    balance_sound = (
        None if l_cool_erg_s is None else cooling_balance_ratio(p_sound, l_cool_erg_s)
    )
    p_radio = (
        None
        if p_1p4ghz_erg_s is None
        else cavagnolo10_p_cav_from_radio_erg_s(p_1p4ghz_erg_s)
    )

    return CavityEnergeticsSummary(
        geometry=geometry,
        enthalpy_erg=enthalpy,
        buoyancy_time_myr=t_buoy,
        sound_crossing_time_myr=t_cs,
        p_cav_buoy_erg_s=p_buoy,
        p_cav_sound_erg_s=p_sound,
        cooling_balance_buoy=balance_buoy,
        cooling_balance_sound=balance_sound,
        radio_inferred_p_cav_erg_s=p_radio,
    )
