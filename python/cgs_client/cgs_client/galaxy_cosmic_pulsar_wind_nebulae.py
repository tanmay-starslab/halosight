"""Pure-Python Pulsar Wind Nebula (PWN) and pulsar spin-down evolution diagnostics.

Zero-dependency, offline utilities for evaluating rotation-powered pulsar
spin-down properties, time-evolving energy injection, free-expansion PWN
dynamics, wind termination shocks, supersonic bow-shock standoff scales,
Kennel & Coroniti (1984) relativistic MHD shock downstream magnetic fields,
and synchrotron cooling break frequencies without requiring ``astropy`` or
``scipy``.

All physical constants follow CODATA 2018 / SI 2019 exact CGS values and
IAU 2012/2015 astronomical definitions.

References
----------
- Goldreich, P., & Julian, W. H. (1969), ApJ, 157, 869 (pulsar electrodynamics,
  magnetic dipole spin-down luminosity, and surface dipole field scaling).
- Kennel, C. F., & Coroniti, F. V. (1984), ApJ, 283, 694 (confinement of the
  Crab pulsar's wind by its supernova remnant; relativistic MHD Rankine-Hugoniot
  jump conditions parameterized by wind magnetization :math:`\\sigma`).
- Chevalier, R. A. (2005), ApJ, 619, 839 (young core-collapse supernova
  remnants and their pulsar wind nebulae; free-expansion self-similar radius
  scaling :math:`R_{\\mathrm{pwn}} \\propto \\dot{E}_0^{1/5} E_{\\mathrm{sn}}^{3/10}
  M_{\\mathrm{ej}}^{-1/2} t^{6/5}`).
- Gaensler, B. M., & Slane, P. O. (2006), ARA&A, 44, 17 (the evolution and
  structure of pulsar wind nebulae: spin-down timescales, termination shock,
  bow-shock standoff radius, and synchrotron cooling break).
"""

from __future__ import annotations

import math
from dataclasses import dataclass

__all__ = [
    "AU_CM",
    "CHEVALIER_FREE_EXPANSION_COEFF",
    "C_CGS",
    "E_CHARGE_ESU",
    "JULIAN_YEAR_S",
    "KM_TO_CM",
    "M_E_G",
    "M_SUN_G",
    "NEUTRON_STAR_MOMENT_OF_INERTIA_CGS",
    "NEUTRON_STAR_RADIUS_CM",
    "PC_CM",
    "PROTON_MASS_G",
    "SIGMA_T_CM2",
    "PulsarWindNebulaParams",
    "PulsarWindNebulaSummary",
    "kc84_downstream_bfield_gauss",
    "pulsar_characteristic_age_yr",
    "pulsar_spindown_luminosity_erg_s",
    "pulsar_surface_bfield_gauss",
    "pulsar_wind_nebula_summary",
    "pwn_bowshock_standoff_pc",
    "pwn_free_expansion_radius_pc",
    "pwn_synchrotron_break_hz",
    "pwn_termination_shock_radius_pc",
    "spindown_luminosity_at_age_erg_s",
]

#: Exact speed of light in vacuum [cm s^-1] (SI 2019).
C_CGS: float = 2.997_924_58e10

#: Exact astronomical unit [cm] (IAU 2012 Resolution B2).
AU_CM: float = 1.495_978_707e13

#: Parsec [cm] defined as (648000 / pi) au (IAU 2015 Resolution B2).
PC_CM: float = (648_000.0 / math.pi) * AU_CM

#: Julian year [s] (exact 365.25 * 86400 s).
JULIAN_YEAR_S: float = 31_557_600.0

#: Kilometers to centimeters conversion factor [cm km^-1].
KM_TO_CM: float = 1.0e5

#: Nominal solar mass [g] (IAU 2015 Resolution B3 / CODATA 2018).
M_SUN_G: float = 1.988_41e33

#: Electron mass [g] (CODATA 2018).
M_E_G: float = 9.109_383_7015e-28

#: Proton mass [g] (CODATA 2018).
PROTON_MASS_G: float = 1.672_621_923_69e-24

#: Elementary charge in electrostatic units [statC = erg^(1/2) cm^(1/2)] (SI 2019).
E_CHARGE_ESU: float = 4.803_204_712_570_263e-10

#: Thomson scattering cross section [cm^2] (CODATA 2018).
SIGMA_T_CM2: float = 6.652_458_7321e-25

#: Canonical neutron star moment of inertia [g cm^2].
NEUTRON_STAR_MOMENT_OF_INERTIA_CGS: float = 1.0e45

#: Canonical neutron star radius [cm] (10 km).
NEUTRON_STAR_RADIUS_CM: float = 1.0e6

#: Chevalier (2005) / Gaensler & Slane (2006) free-expansion coefficient (n_ej = 9).
CHEVALIER_FREE_EXPANSION_COEFF: float = 1.5


def _require_positive_finite(name: str, value: float) -> float:
    """Validate that a scalar quantity is finite and strictly positive."""
    if not isinstance(value, (int, float)) or isinstance(value, bool):
        raise TypeError(f"{name} must be a real number, got {type(value).__name__}")
    val = float(value)
    if not math.isfinite(val) or val <= 0.0:
        raise ValueError(f"{name} must be finite and > 0, got {value!r}")
    return val


def _require_non_negative_finite(name: str, value: float) -> float:
    """Validate that a scalar quantity is finite and non-negative."""
    if not isinstance(value, (int, float)) or isinstance(value, bool):
        raise TypeError(f"{name} must be a real number, got {type(value).__name__}")
    val = float(value)
    if not math.isfinite(val) or val < 0.0:
        raise ValueError(f"{name} must be finite and >= 0, got {value!r}")
    return val


def _require_braking_index(braking_index: float) -> float:
    """Validate that the pulsar braking index is finite and strictly greater than 1."""
    if not isinstance(braking_index, (int, float)) or isinstance(braking_index, bool):
        raise TypeError(f"braking_index must be a real number, got {type(braking_index).__name__}")
    val = float(braking_index)
    if not math.isfinite(val) or val <= 1.0:
        raise ValueError(f"braking_index must be finite and > 1.0, got {braking_index!r}")
    return val


def _require_filling_factor(filling_factor: float) -> float:
    """Validate that the wind solid-angle filling factor lies in (0, 1]."""
    val = _require_positive_finite("filling_factor", filling_factor)
    if val > 1.0:
        raise ValueError(f"filling_factor must be in (0, 1], got {filling_factor!r}")
    return val


def pulsar_spindown_luminosity_erg_s(
    period_s: float,
    pdot: float,
    *,
    moment_of_inertia_cgs: float = NEUTRON_STAR_MOMENT_OF_INERTIA_CGS,
) -> float:
    """Compute pulsar rotational spin-down luminosity in erg s^-1.

    Evaluates the rotational kinetic energy loss rate:

    .. math::

        \\dot{E} = -I \\Omega \\dot{\\Omega} = 4 \\pi^2 I \\frac{\\dot{P}}{P^3}

    Parameters
    ----------
    period_s : float
        Pulsar spin period :math:`P` [s], must be > 0.
    pdot : float
        Spin period time derivative :math:`\\dot{P}` [s s^-1], must be > 0.
    moment_of_inertia_cgs : float, optional
        Neutron star moment of inertia :math:`I` [g cm^2], default ``1.0e45``.

    Returns
    -------
    float
        Spin-down luminosity :math:`\\dot{E}` [erg s^-1].
    """
    p = _require_positive_finite("period_s", period_s)
    pd = _require_positive_finite("pdot", pdot)
    inertia = _require_positive_finite("moment_of_inertia_cgs", moment_of_inertia_cgs)
    return (4.0 * math.pi * math.pi * inertia * pd) / (p * p * p)


def pulsar_characteristic_age_yr(
    period_s: float,
    pdot: float,
    *,
    braking_index: float = 3.0,
) -> float:
    """Compute pulsar characteristic age in Julian years.

    For power-law spin-down :math:`\\dot{\\Omega} \\propto -\\Omega^n` and
    negligible birth period (:math:`P_0 \\ll P`):

    .. math::

        \\tau_c = \\frac{P}{(n - 1)\\,\\dot{P}}

    Parameters
    ----------
    period_s : float
        Pulsar spin period :math:`P` [s], must be > 0.
    pdot : float
        Spin period time derivative :math:`\\dot{P}` [s s^-1], must be > 0.
    braking_index : float, optional
        Braking index :math:`n` (3.0 for pure vacuum magnetic dipole), must be > 1.

    Returns
    -------
    float
        Characteristic age :math:`\\tau_c` [yr].
    """
    p = _require_positive_finite("period_s", period_s)
    pd = _require_positive_finite("pdot", pdot)
    n = _require_braking_index(braking_index)
    tau_s = p / ((n - 1.0) * pd)
    return tau_s / JULIAN_YEAR_S


def pulsar_surface_bfield_gauss(
    period_s: float,
    pdot: float,
    *,
    moment_of_inertia_cgs: float = NEUTRON_STAR_MOMENT_OF_INERTIA_CGS,
    radius_cm: float = NEUTRON_STAR_RADIUS_CM,
) -> float:
    """Compute pulsar equatorial surface dipole magnetic field in Gauss.

    Uses the standard orthogonal vacuum magnetic dipole relation
    (Goldreich & Julian 1969; Gaensler & Slane 2006):

    .. math::

        B_s = \\left(\\frac{3 I c^3 P \\dot{P}}{8 \\pi^2 R_{\\mathrm{NS}}^6}\\right)^{1/2}

    For :math:`I = 10^{45}\\,\\mathrm{g\\,cm^2}` and
    :math:`R_{\\mathrm{NS}} = 10^6\\,\\mathrm{cm}`, this evaluates to
    :math:`B_s \\approx 3.20 \\times 10^{19} (P \\dot{P})^{1/2}\\,\\mathrm{G}`.

    Parameters
    ----------
    period_s : float
        Pulsar spin period :math:`P` [s], must be > 0.
    pdot : float
        Spin period time derivative :math:`\\dot{P}` [s s^-1], must be > 0.
    moment_of_inertia_cgs : float, optional
        Neutron star moment of inertia :math:`I` [g cm^2], default ``1.0e45``.
    radius_cm : float, optional
        Neutron star radius :math:`R_{\\mathrm{NS}}` [cm], default ``1.0e6``.

    Returns
    -------
    float
        Surface dipole magnetic field :math:`B_s` [G].
    """
    p = _require_positive_finite("period_s", period_s)
    pd = _require_positive_finite("pdot", pdot)
    inertia = _require_positive_finite("moment_of_inertia_cgs", moment_of_inertia_cgs)
    r_ns = _require_positive_finite("radius_cm", radius_cm)
    c3 = C_CGS * C_CGS * C_CGS
    r6 = math.pow(r_ns, 6.0)
    return math.sqrt((3.0 * inertia * c3 * p * pd) / (8.0 * math.pi * math.pi * r6))


def spindown_luminosity_at_age_erg_s(
    edot_0_erg_s: float,
    age_yr: float,
    tau_0_yr: float,
    *,
    braking_index: float = 3.0,
) -> float:
    """Compute time-evolving pulsar spin-down luminosity at age ``age_yr``.

    Evaluates the standard power-law braking evolution (Gaensler & Slane 2006):

    .. math::

        \\dot{E}(t) = \\dot{E}_0 \\left(1 + \\frac{t}{\\tau_0}\\right)^{-\\frac{n + 1}{n - 1}}

    Parameters
    ----------
    edot_0_erg_s : float
        Initial spin-down luminosity at birth :math:`\\dot{E}_0` [erg s^-1], must be > 0.
    age_yr : float
        Pulsar age :math:`t` [yr], must be >= 0.
    tau_0_yr : float
        Initial spin-down timescale :math:`\\tau_0` [yr], must be > 0.
    braking_index : float, optional
        Braking index :math:`n`, default ``3.0``, must be > 1.

    Returns
    -------
    float
        Spin-down luminosity :math:`\\dot{E}(t)` [erg s^-1].
    """
    edot_0 = _require_positive_finite("edot_0_erg_s", edot_0_erg_s)
    age = _require_non_negative_finite("age_yr", age_yr)
    tau_0 = _require_positive_finite("tau_0_yr", tau_0_yr)
    n = _require_braking_index(braking_index)
    exponent = -((n + 1.0) / (n - 1.0))
    return edot_0 * math.pow(1.0 + (age / tau_0), exponent)


def pwn_free_expansion_radius_pc(
    edot_0_erg_s: float,
    e_sn_erg: float,
    m_ej_msun: float,
    age_yr: float,
    *,
    chevalier_coeff: float = CHEVALIER_FREE_EXPANSION_COEFF,
) -> float:
    """Compute free-expansion PWN radius in parsecs (Chevalier 2005).

    For a young PWN expanding into freely expanding supernova ejecta prior to
    reverse-shock interaction (:math:`t \\ll \\tau_0`, constant :math:`\\dot{E}_0`):

    .. math::

        R_{\\mathrm{pwn}}(t) = C_{\\mathrm{Ch}}
        \\dot{E}_0^{1/5} E_{\\mathrm{sn}}^{3/10} M_{\\mathrm{ej}}^{-1/2} t^{6/5}

    where ``chevalier_coeff`` defaults to ``1.5`` (Chevalier 2005; Gaensler &
    Slane 2006, Eq. 5, for an outer ejecta density slope :math:`n_{\\mathrm{ej}} = 9`).

    Parameters
    ----------
    edot_0_erg_s : float
        Initial pulsar spin-down luminosity :math:`\\dot{E}_0` [erg s^-1], must be > 0.
    e_sn_erg : float
        Supernova explosion kinetic energy :math:`E_{\\mathrm{sn}}` [erg], must be > 0.
    m_ej_msun : float
        Supernova ejecta mass :math:`M_{\\mathrm{ej}}` [M_sun], must be > 0.
    age_yr : float
        Remnant age :math:`t` [yr], must be >= 0.
    chevalier_coeff : float, optional
        Dimensionless self-similar expansion coefficient, default ``1.5``.

    Returns
    -------
    float
        Free-expansion PWN radius :math:`R_{\\mathrm{pwn}}` [pc].
    """
    edot_0 = _require_positive_finite("edot_0_erg_s", edot_0_erg_s)
    e_sn = _require_positive_finite("e_sn_erg", e_sn_erg)
    m_ej_g = _require_positive_finite("m_ej_msun", m_ej_msun) * M_SUN_G
    age_s = _require_non_negative_finite("age_yr", age_yr) * JULIAN_YEAR_S
    coeff = _require_positive_finite("chevalier_coeff", chevalier_coeff)
    if age_s == 0.0:
        return 0.0
    r_cm = coeff * math.pow(edot_0, 0.2) * math.pow(e_sn, 0.3) * math.pow(m_ej_g, -0.5) * math.pow(age_s, 1.2)
    return r_cm / PC_CM


def pwn_termination_shock_radius_pc(
    edot_erg_s: float,
    p_neb_cgs: float,
    *,
    filling_factor: float = 1.0,
) -> float:
    """Compute pulsar wind termination shock radius in parsecs.

    Balances the relativistic pulsar wind ram pressure against the confining
    nebular pressure :math:`P_{\\mathrm{neb}}` (Kennel & Coroniti 1984;
    Gaensler & Slane 2006, Eq. 4):

    .. math::

        R_w = \\sqrt{\\frac{\\dot{E}}{4 \\pi \\omega c P_{\\mathrm{neb}}}}

    Parameters
    ----------
    edot_erg_s : float
        Current spin-down luminosity :math:`\\dot{E}` [erg s^-1], must be > 0.
    p_neb_cgs : float
        Confining nebular pressure :math:`P_{\\mathrm{neb}}` [dyn cm^-2], must be > 0.
    filling_factor : float, optional
        Fractional wind solid angle :math:`\\omega \\in (0, 1]`, default ``1.0``
        (isotropic wind).

    Returns
    -------
    float
        Wind termination shock radius :math:`R_w` [pc].
    """
    edot = _require_positive_finite("edot_erg_s", edot_erg_s)
    p_neb = _require_positive_finite("p_neb_cgs", p_neb_cgs)
    omega = _require_filling_factor(filling_factor)
    r_w_cm = math.sqrt(edot / (4.0 * math.pi * omega * C_CGS * p_neb))
    return r_w_cm / PC_CM


def pwn_bowshock_standoff_pc(
    edot_erg_s: float,
    rho_ism_cgs: float,
    v_psr_kms: float,
) -> float:
    """Compute bow-shock standoff radius for a supersonically moving pulsar in parsecs.

    Balances pulsar wind momentum flux against the ambient ISM ram pressure
    :math:`\\rho_{\\mathrm{ism}} v_{\\mathrm{psr}}^2` (Gaensler & Slane 2006, Eq. 9):

    .. math::

        R_0 = \\sqrt{\\frac{\\dot{E}}{4 \\pi c \\rho_{\\mathrm{ism}} v_{\\mathrm{psr}}^2}}

    Parameters
    ----------
    edot_erg_s : float
        Pulsar spin-down luminosity :math:`\\dot{E}` [erg s^-1], must be > 0.
    rho_ism_cgs : float
        Ambient ISM mass density :math:`\\rho_{\\mathrm{ism}}` [g cm^-3], must be > 0.
    v_psr_kms : float
        Pulsar space velocity :math:`v_{\\mathrm{psr}}` [km s^-1], must be > 0.

    Returns
    -------
    float
        Bow-shock standoff radius :math:`R_0` [pc].
    """
    edot = _require_positive_finite("edot_erg_s", edot_erg_s)
    rho = _require_positive_finite("rho_ism_cgs", rho_ism_cgs)
    v_cm_s = _require_positive_finite("v_psr_kms", v_psr_kms) * KM_TO_CM
    r_0_cm = math.sqrt(edot / (4.0 * math.pi * C_CGS * rho * v_cm_s * v_cm_s))
    return r_0_cm / PC_CM


def kc84_downstream_bfield_gauss(
    edot_erg_s: float,
    r_shock_cm: float,
    sigma: float,
) -> float:
    """Compute post-shock magnetic field in Gauss from Kennel & Coroniti (1984).

    Solves the exact perpendicular relativistic MHD Rankine-Hugoniot jump
    conditions (Kennel & Coroniti 1984, Eq. 4.10) for an ultrarelativistic
    upstream wind with magnetization parameter :math:`\\sigma`:

    .. math::

        B_1 = \\sqrt{\\frac{\\dot{E}}{c r_s^2} \\frac{\\sigma}{1 + \\sigma}},
        \\qquad B_2 = \\frac{B_1}{\\beta_2(\\sigma)}

    where :math:`\\beta_2 = u_2 / \\sqrt{1 + u_2^2}` and

    .. math::

        u_2^2 = \\frac{8\\sigma^2 + 10\\sigma + 1
        + \\sqrt{64\\sigma^2(\\sigma + 1)^2 + 20\\sigma(\\sigma + 1) + 1}}
        {16(\\sigma + 1)}.

    Recovers :math:`B_2 / B_1 \\to 3` in the weakly magnetized limit
    (:math:`\\sigma \\ll 1`) and :math:`B_2 \\to \\sqrt{\\dot{E} / (c r_s^2)}`
    in the magnetically dominated limit (:math:`\\sigma \\gg 1`).

    Parameters
    ----------
    edot_erg_s : float
        Pulsar spin-down luminosity :math:`\\dot{E}` [erg s^-1], must be > 0.
    r_shock_cm : float
        Termination shock radius :math:`r_s` [cm], must be > 0.
    sigma : float
        Upstream wind magnetization parameter :math:`\\sigma` (ratio of Poynting
        flux to particle kinetic energy flux), must be >= 0.

    Returns
    -------
    float
        Downstream post-shock magnetic field :math:`B_2` [G].
    """
    edot = _require_positive_finite("edot_erg_s", edot_erg_s)
    r_s = _require_positive_finite("r_shock_cm", r_shock_cm)
    sig = _require_non_negative_finite("sigma", sigma)
    if sig == 0.0:
        return 0.0

    # Upstream lab-frame magnetic field from Poynting flux fraction sigma / (1 + sigma).
    b1 = math.sqrt((edot / (C_CGS * r_s * r_s)) * (sig / (1.0 + sig)))

    # Exact KC84 Eq. (4.10) downstream 4-velocity squared u_2^2.
    sp1 = sig + 1.0
    disc = 64.0 * sig * sig * sp1 * sp1 + 20.0 * sig * sp1 + 1.0
    u2_sq = (8.0 * sig * sig + 10.0 * sig + 1.0 + math.sqrt(disc)) / (16.0 * sp1)

    # Downstream 3-velocity beta_2 = u_2 / sqrt(1 + u_2^2); compression B_2 / B_1 = 1 / beta_2.
    beta2 = math.sqrt(u2_sq / (1.0 + u2_sq))
    return b1 / beta2


def pwn_synchrotron_break_hz(
    b_gauss: float,
    age_yr: float,
) -> float:
    """Compute synchrotron cooling break frequency in Hz.

    Evaluates the critical synchrotron frequency :math:`\\nu_b` of electrons
    whose synchrotron radiative cooling time equals the nebula age :math:`t`
    (Gaensler & Slane 2006, Eq. 7):

    .. math::

        \\gamma_b = \\frac{6 \\pi m_e c}{\\sigma_T B^2 t},
        \\qquad
        \\nu_b = \\frac{3 e B \\gamma_b^2}{4 \\pi m_e c}
               = \\frac{27 \\pi e m_e c}{\\sigma_T^2 B^3 t^2}

    Parameters
    ----------
    b_gauss : float
        Nebular magnetic field strength :math:`B` [G], must be > 0.
    age_yr : float
        Nebula age :math:`t` [yr], must be > 0.

    Returns
    -------
    float
        Synchrotron cooling break frequency :math:`\\nu_b` [Hz].
    """
    b = _require_positive_finite("b_gauss", b_gauss)
    t_s = _require_positive_finite("age_yr", age_yr) * JULIAN_YEAR_S
    gamma_b = (6.0 * math.pi * M_E_G * C_CGS) / (SIGMA_T_CM2 * b * b * t_s)
    return (3.0 * E_CHARGE_ESU * b * gamma_b * gamma_b) / (4.0 * math.pi * M_E_G * C_CGS)


@dataclass(frozen=True)
class PulsarWindNebulaParams:
    """Input parameter bundle for a pulsar wind nebula diagnostic summary.

    Attributes
    ----------
    period_s : float
        Current pulsar spin period [s].
    pdot : float
        Current spin period derivative [s s^-1].
    age_yr : float
        True age of the pulsar and nebula [yr], must be > 0.
    tau_0_yr : float
        Initial spin-down timescale :math:`\\tau_0` [yr], must be > 0.
    e_sn_erg : float
        Supernova explosion kinetic energy [erg], default ``1.0e51``.
    m_ej_msun : float
        Supernova ejecta mass [M_sun], default ``10.0``.
    p_neb_cgs : float
        Confining nebular pressure [dyn cm^-2], default ``1.0e-9``.
    rho_ism_cgs : float
        Ambient ISM mass density [g cm^-3], default 1 proton cm^-3.
    v_psr_kms : float
        Pulsar space velocity [km s^-1], default ``400.0``.
    sigma : float
        Upstream wind magnetization parameter :math:`\\sigma`, default ``1.0e-3``.
    moment_of_inertia_cgs : float
        Neutron star moment of inertia [g cm^2], default ``1.0e45``.
    braking_index : float
        Pulsar braking index :math:`n`, default ``3.0``.
    filling_factor : float
        Wind solid-angle filling factor :math:`\\omega \\in (0, 1]`, default ``1.0``.
    """

    period_s: float
    pdot: float
    age_yr: float
    tau_0_yr: float
    e_sn_erg: float = 1.0e51
    m_ej_msun: float = 10.0
    p_neb_cgs: float = 1.0e-9
    rho_ism_cgs: float = PROTON_MASS_G
    v_psr_kms: float = 400.0
    sigma: float = 1.0e-3
    moment_of_inertia_cgs: float = NEUTRON_STAR_MOMENT_OF_INERTIA_CGS
    braking_index: float = 3.0
    filling_factor: float = 1.0

    def __post_init__(self) -> None:
        _require_positive_finite("period_s", self.period_s)
        _require_positive_finite("pdot", self.pdot)
        _require_positive_finite("age_yr", self.age_yr)
        _require_positive_finite("tau_0_yr", self.tau_0_yr)
        _require_positive_finite("e_sn_erg", self.e_sn_erg)
        _require_positive_finite("m_ej_msun", self.m_ej_msun)
        _require_positive_finite("p_neb_cgs", self.p_neb_cgs)
        _require_positive_finite("rho_ism_cgs", self.rho_ism_cgs)
        _require_positive_finite("v_psr_kms", self.v_psr_kms)
        _require_non_negative_finite("sigma", self.sigma)
        _require_positive_finite("moment_of_inertia_cgs", self.moment_of_inertia_cgs)
        _require_braking_index(self.braking_index)
        _require_filling_factor(self.filling_factor)


@dataclass(frozen=True)
class PulsarWindNebulaSummary:
    """Comprehensive diagnostic summary for a pulsar wind nebula system.

    Attributes
    ----------
    edot_erg_s : float
        Current pulsar spin-down luminosity :math:`\\dot{E}(t)` [erg s^-1].
    edot_0_erg_s : float
        Inferred initial spin-down luminosity :math:`\\dot{E}_0` [erg s^-1].
    characteristic_age_yr : float
        Characteristic age :math:`\\tau_c` [yr].
    surface_bfield_gauss : float
        Surface equatorial dipole magnetic field :math:`B_s` [G].
    free_expansion_radius_pc : float
        Chevalier (2005) free-expansion PWN radius :math:`R_{\\mathrm{pwn}}` [pc].
    termination_shock_radius_pc : float
        Wind termination shock radius :math:`R_w` [pc].
    bowshock_standoff_pc : float
        Supersonic bow-shock standoff radius :math:`R_0` [pc].
    downstream_bfield_gauss : float
        KC84 post-shock magnetic field :math:`B_2` at :math:`R_w` [G].
    synchrotron_break_hz : float
        Synchrotron cooling break frequency :math:`\\nu_b` [Hz] evaluated at
        :math:`B_2` and ``age_yr`` (``math.inf`` if :math:`\\sigma = 0`).
    """

    edot_erg_s: float
    edot_0_erg_s: float
    characteristic_age_yr: float
    surface_bfield_gauss: float
    free_expansion_radius_pc: float
    termination_shock_radius_pc: float
    bowshock_standoff_pc: float
    downstream_bfield_gauss: float
    synchrotron_break_hz: float


def pulsar_wind_nebula_summary(
    params: PulsarWindNebulaParams,
) -> PulsarWindNebulaSummary:
    """Compute a complete self-consistent PWN diagnostic summary.

    Combines spin-down energetics, initial luminosity reconstruction,
    Chevalier (2005) free-expansion radius, termination shock and bow-shock
    scales, Kennel & Coroniti (1984) downstream magnetic field at the
    termination shock, and synchrotron cooling break frequency.

    Parameters
    ----------
    params : PulsarWindNebulaParams
        Validated pulsar and ambient medium parameters.

    Returns
    -------
    PulsarWindNebulaSummary
        Frozen summary dataclass containing all derived PWN diagnostics.
    """
    if not isinstance(params, PulsarWindNebulaParams):
        raise TypeError(f"params must be a PulsarWindNebulaParams instance, got {type(params).__name__}")

    edot = pulsar_spindown_luminosity_erg_s(
        params.period_s,
        params.pdot,
        moment_of_inertia_cgs=params.moment_of_inertia_cgs,
    )
    tau_c = pulsar_characteristic_age_yr(
        params.period_s,
        params.pdot,
        braking_index=params.braking_index,
    )
    b_surf = pulsar_surface_bfield_gauss(
        params.period_s,
        params.pdot,
        moment_of_inertia_cgs=params.moment_of_inertia_cgs,
    )

    # Reconstruct initial spin-down luminosity E_dot_0 from current E_dot(t).
    decay_factor = spindown_luminosity_at_age_erg_s(
        1.0,
        params.age_yr,
        params.tau_0_yr,
        braking_index=params.braking_index,
    )
    edot_0 = edot / decay_factor

    r_pwn = pwn_free_expansion_radius_pc(
        edot_0,
        params.e_sn_erg,
        params.m_ej_msun,
        params.age_yr,
    )
    r_w = pwn_termination_shock_radius_pc(
        edot,
        params.p_neb_cgs,
        filling_factor=params.filling_factor,
    )
    r_bow = pwn_bowshock_standoff_pc(
        edot,
        params.rho_ism_cgs,
        params.v_psr_kms,
    )
    b_down = kc84_downstream_bfield_gauss(
        edot,
        r_w * PC_CM,
        params.sigma,
    )
    nu_break = pwn_synchrotron_break_hz(b_down, params.age_yr) if b_down > 0.0 else math.inf

    return PulsarWindNebulaSummary(
        edot_erg_s=edot,
        edot_0_erg_s=edot_0,
        characteristic_age_yr=tau_c,
        surface_bfield_gauss=b_surf,
        free_expansion_radius_pc=r_pwn,
        termination_shock_radius_pc=r_w,
        bowshock_standoff_pc=r_bow,
        downstream_bfield_gauss=b_down,
        synchrotron_break_hz=nu_break,
    )
