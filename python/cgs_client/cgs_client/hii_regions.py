"""Pure-Python H II region expansion, radiation pressure, and emission diagnostics.

Zero-dependency, offline utilities for modeling D-type ionization-front
expansion (Spitzer 1978; Hosokawa & Inutsuka 2006), radiation-pressure
characteristic radii (Krumholz & Matzner 2009), emission measures, Case B
H\\ :math:`\\alpha` recombination luminosities (Osterbrock & Ferland 2006),
and radio free-free optical depths (Mezger & Henderson 1967; Condon 1992;
Draine 2011) without requiring ``astropy`` or ``scipy``.

References
----------
- Spitzer, L., Jr. (1978), *Physical Processes in the Interstellar Medium*,
  Wiley-Interscience, Ch. 12 (D-type ionization-front expansion
  :math:`R_i(t) = R_S [1 + 7 c_i t / (4 R_S)]^{4/7}`).
- Hosokawa, T., & Inutsuka, S. (2006), ApJ, 646, 240, Eq. 38 (shell-inertia
  modification with factor :math:`\\sqrt{4/3}` in the expansion timescale).
- Krumholz, M. R., & Matzner, C. D. (2009), ApJ, 703, 1352, Eq. 4
  (radiation-pressure-to-gas-pressure equality characteristic radius
  :math:`r_{\\mathrm{ch}}`).
- Osterbrock, D. E., & Ferland, G. J. (2006), *Astrophysics of Gaseous Nebulae
  and Active Galactic Nuclei*, 2nd ed. (Case B recombination and H\\ :math:`\\alpha`
  luminosity conversion).
- Draine, B. T. (2011), *Physics of the Interstellar and Intergalactic Medium*,
  Princeton University Press (H II region ionization balance, emission measure,
  and free-free opacity).
- Mezger, P. G., & Henderson, A. P. (1967), ApJ, 147, 471; Condon, J. J.
  (1992), ARA&A, 30, 575, Eq. 1 (radio free-free optical depth
  :math:`\\tau_{\\mathrm{ff}}`).
"""

from __future__ import annotations

import math
from dataclasses import dataclass
from typing import Any

__all__ = [
    "AU_CM",
    "C_CM_S",
    "DEFAULT_ALPHA_B_CM3_S",
    "DEFAULT_C_HALPHA_ERG",
    "DEFAULT_C_IONIZED_KMS",
    "DEFAULT_F_TRAP",
    "DEFAULT_MEAN_PHOTON_EV",
    "DEFAULT_PHI_ION",
    "DEFAULT_TEMP_K",
    "EV_ERG",
    "FREE_FREE_TAU_COEFF",
    "HOSOKAWA_INUTSUKA06_FACTOR",
    "JULIAN_YEAR_S",
    "KM_CM",
    "MP_G",
    "MYR_S",
    "PC_CM",
    "HIIRegionExpansionState",
    "emission_measure_pc_cm6",
    "free_free_optical_depth",
    "halpha_luminosity_from_q0_erg_s",
    "hii_expansion_state",
    "hosokawa_inutsuka06_radius_pc",
    "krumholz_matzner09_rch_pc",
    "spitzer78_hii_radius_pc",
    "spitzer78_hii_velocity_kms",
]

#: Exact speed of light in vacuum [cm s^-1] (SI 2019 / CODATA 2018).
C_CM_S: float = 2.997_924_58e10

#: Exact electron-volt [erg] (SI 2019 / CODATA 2018).
EV_ERG: float = 1.602_176_634e-12

#: Proton mass [g] (CODATA 2018).
MP_G: float = 1.672_621_923_69e-24

#: Exact astronomical unit [cm] (IAU 2012 Resolution B2).
AU_CM: float = 1.495_978_707e13

#: Parsec [cm] defined as (648000 / pi) au (IAU 2015 Resolution B2).
PC_CM: float = (648_000.0 / math.pi) * AU_CM

#: Exact Julian year [s] (365.25 * 86400 s, IAU).
JULIAN_YEAR_S: float = 31_557_600.0

#: Exact megayear [s] (10^6 Julian years).
MYR_S: float = 1.0e6 * JULIAN_YEAR_S

#: Exact kilometer [cm].
KM_CM: float = 1.0e5

#: Default ionized gas isothermal sound speed [km s^-1] (T_i ~ 10^4 K).
DEFAULT_C_IONIZED_KMS: float = 11.4

#: Hosokawa & Inutsuka (2006, Eq. 38) shell-inertia dimensionless factor sqrt(4/3).
HOSOKAWA_INUTSUKA06_FACTOR: float = math.sqrt(4.0 / 3.0)

#: Default radiation-pressure trapping factor f_trap (Krumholz & Matzner 2009).
DEFAULT_F_TRAP: float = 2.0

#: Default fraction of ionizing photons absorbed by gas phi_ion (Krumholz & Matzner 2009).
DEFAULT_PHI_ION: float = 0.73

#: Default mean ionizing photon energy [eV].
DEFAULT_MEAN_PHOTON_EV: float = 18.0

#: Default Case B hydrogen recombination coefficient alpha_B at 10^4 K [cm^3 s^-1].
DEFAULT_ALPHA_B_CM3_S: float = 2.54e-13

#: Default Case B H-alpha energy yield per ionizing photon at 10^4 K [erg] (Osterbrock & Ferland 2006).
DEFAULT_C_HALPHA_ERG: float = 1.37e-12

#: Default electron temperature for H II region free-free opacity [K].
DEFAULT_TEMP_K: float = 1.0e4

#: Mezger & Henderson (1967) / Condon (1992, Eq. 1) free-free optical depth prefactor.
FREE_FREE_TAU_COEFF: float = 3.28e-7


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
        raise ValueError(f"{name} must be strictly positive, got {value!r}")
    return out


def _validate_non_negative(value: Any, name: str) -> float:
    out = _require_finite_float(value, name)
    if out < 0.0:
        raise ValueError(f"{name} must be non-negative, got {value!r}")
    return out


def _validate_unit_fraction(value: Any, name: str) -> float:
    out = _require_finite_float(value, name)
    if out < 0.0 or out > 1.0:
        raise ValueError(f"{name} must be in [0, 1], got {value!r}")
    return out


def _dimensionless_expansion_time(
    time_myr: float,
    r_stromgren_pc: float,
    c_ionized_kms: float,
) -> float:
    """Compute dimensionless sound-crossing time :math:`c_i t / R_S`."""
    c_i_cm_s = c_ionized_kms * KM_CM
    t_s = time_myr * MYR_S
    r_s_cm = r_stromgren_pc * PC_CM
    return (c_i_cm_s * t_s) / r_s_cm


@dataclass(frozen=True)
class HIIRegionExpansionState:
    """Immutable snapshot of a D-type expanding H II region at age ``time_myr``.

    Attributes
    ----------
    time_myr : float
        Elapsed expansion time :math:`t` [Myr] (:math:`\\ge 0`).
    r_stromgren_pc : float
        Initial Strömgren radius :math:`R_S` [pc] (:math:`> 0`).
    c_ionized_kms : float
        Isothermal sound speed of ionized gas :math:`c_i` [km s^-1] (:math:`> 0`).
    spitzer78_radius_pc : float
        Spitzer (1978) ionization-front radius :math:`R_i(t)` [pc].
    spitzer78_velocity_kms : float
        Spitzer (1978) ionization-front expansion speed :math:`v_i(t)` [km s^-1].
    hosokawa_inutsuka06_radius_pc : float
        Hosokawa & Inutsuka (2006) shell-inertia ionization-front radius [pc].
    """

    time_myr: float
    r_stromgren_pc: float
    c_ionized_kms: float
    spitzer78_radius_pc: float
    spitzer78_velocity_kms: float
    hosokawa_inutsuka06_radius_pc: float

    def __post_init__(self) -> None:
        _validate_non_negative(self.time_myr, "time_myr")
        _validate_positive(self.r_stromgren_pc, "r_stromgren_pc")
        _validate_positive(self.c_ionized_kms, "c_ionized_kms")
        _validate_positive(self.spitzer78_radius_pc, "spitzer78_radius_pc")
        _validate_positive(self.spitzer78_velocity_kms, "spitzer78_velocity_kms")
        _validate_positive(self.hosokawa_inutsuka06_radius_pc, "hosokawa_inutsuka06_radius_pc")


def spitzer78_hii_radius_pc(
    time_myr: float,
    r_stromgren_pc: float,
    *,
    c_ionized_kms: float = DEFAULT_C_IONIZED_KMS,
) -> float:
    """Spitzer (1978) D-type ionization-front expansion radius in parsecs.

    Evaluates the classic analytical solution for the pressure-driven
    expansion of a spherical H II region into a uniform medium
    (Spitzer 1978, Ch. 12; Draine 2011, Ch. 37):

    .. math::

        R_i(t) = R_S \\left(1 + \\frac{7 c_i t}{4 R_S}\\right)^{4/7}

    Parameters
    ----------
    time_myr : float
        Elapsed expansion time :math:`t` [Myr] (:math:`\\ge 0`).
    r_stromgren_pc : float
        Initial Strömgren radius :math:`R_S` [pc] (:math:`> 0`).
    c_ionized_kms : float, optional
        Isothermal sound speed of ionized gas :math:`c_i` [km s^-1]
        (:math:`> 0`, default ``11.4``).

    Returns
    -------
    float
        Ionization-front radius :math:`R_i(t)` [pc]. Returns ``r_stromgren_pc``
        exactly when ``time_myr == 0.0``.
    """
    t_myr = _validate_non_negative(time_myr, "time_myr")
    r_s = _validate_positive(r_stromgren_pc, "r_stromgren_pc")
    c_i = _validate_positive(c_ionized_kms, "c_ionized_kms")
    if t_myr == 0.0:
        return r_s
    tau = _dimensionless_expansion_time(t_myr, r_s, c_i)
    return r_s * math.pow(1.0 + (7.0 / 4.0) * tau, 4.0 / 7.0)


def spitzer78_hii_velocity_kms(
    time_myr: float,
    r_stromgren_pc: float,
    *,
    c_ionized_kms: float = DEFAULT_C_IONIZED_KMS,
) -> float:
    """Spitzer (1978) D-type ionization-front expansion velocity in km s^-1.

    Evaluates the exact time derivative :math:`v_i(t) = dR_i / dt` of the
    Spitzer (1978) expansion law:

    .. math::

        v_i(t) = c_i \\left(1 + \\frac{7 c_i t}{4 R_S}\\right)^{-3/7}

    Parameters
    ----------
    time_myr : float
        Elapsed expansion time :math:`t` [Myr] (:math:`\\ge 0`).
    r_stromgren_pc : float
        Initial Strömgren radius :math:`R_S` [pc] (:math:`> 0`).
    c_ionized_kms : float, optional
        Isothermal sound speed of ionized gas :math:`c_i` [km s^-1]
        (:math:`> 0`, default ``11.4``).

    Returns
    -------
    float
        Ionization-front expansion velocity :math:`v_i(t)` [km s^-1].
        Returns ``c_ionized_kms`` exactly when ``time_myr == 0.0``.
    """
    t_myr = _validate_non_negative(time_myr, "time_myr")
    r_s = _validate_positive(r_stromgren_pc, "r_stromgren_pc")
    c_i = _validate_positive(c_ionized_kms, "c_ionized_kms")
    if t_myr == 0.0:
        return c_i
    tau = _dimensionless_expansion_time(t_myr, r_s, c_i)
    return c_i * math.pow(1.0 + (7.0 / 4.0) * tau, -3.0 / 7.0)


def hosokawa_inutsuka06_radius_pc(
    time_myr: float,
    r_stromgren_pc: float,
    *,
    c_ionized_kms: float = DEFAULT_C_IONIZED_KMS,
) -> float:
    """Hosokawa & Inutsuka (2006) shell-inertia H II expansion radius in parsecs.

    Evaluates Eq. (38) of Hosokawa & Inutsuka (2006, ApJ, 646, 240), which
    retains the swept-up shell momentum equation and yields a slightly faster
    expansion than the Spitzer (1978) approximation:

    .. math::

        R_i(t) = R_S \\left(1 + \\frac{7}{4} \\sqrt{\\frac{4}{3}}
        \\frac{c_i t}{R_S}\\right)^{4/7}

    Parameters
    ----------
    time_myr : float
        Elapsed expansion time :math:`t` [Myr] (:math:`\\ge 0`).
    r_stromgren_pc : float
        Initial Strömgren radius :math:`R_S` [pc] (:math:`> 0`).
    c_ionized_kms : float, optional
        Isothermal sound speed of ionized gas :math:`c_i` [km s^-1]
        (:math:`> 0`, default ``11.4``).

    Returns
    -------
    float
        Ionization-front radius :math:`R_i(t)` [pc]. Returns ``r_stromgren_pc``
        exactly when ``time_myr == 0.0``, and is strictly greater than
        :func:`spitzer78_hii_radius_pc` for all ``time_myr > 0``.
    """
    t_myr = _validate_non_negative(time_myr, "time_myr")
    r_s = _validate_positive(r_stromgren_pc, "r_stromgren_pc")
    c_i = _validate_positive(c_ionized_kms, "c_ionized_kms")
    if t_myr == 0.0:
        return r_s
    tau = _dimensionless_expansion_time(t_myr, r_s, c_i)
    return r_s * math.pow(1.0 + (7.0 / 4.0) * HOSOKAWA_INUTSUKA06_FACTOR * tau, 4.0 / 7.0)


def hii_expansion_state(
    time_myr: float,
    r_stromgren_pc: float,
    *,
    c_ionized_kms: float = DEFAULT_C_IONIZED_KMS,
) -> HIIRegionExpansionState:
    """Evaluate Spitzer (1978) and Hosokawa & Inutsuka (2006) expansion state.

    Parameters
    ----------
    time_myr : float
        Elapsed expansion time :math:`t` [Myr] (:math:`\\ge 0`).
    r_stromgren_pc : float
        Initial Strömgren radius :math:`R_S` [pc] (:math:`> 0`).
    c_ionized_kms : float, optional
        Isothermal sound speed of ionized gas :math:`c_i` [km s^-1]
        (:math:`> 0`, default ``11.4``).

    Returns
    -------
    HIIRegionExpansionState
        Frozen snapshot containing the Spitzer (1978) radius and velocity
        together with the Hosokawa & Inutsuka (2006) radius.
    """
    t_myr = _validate_non_negative(time_myr, "time_myr")
    r_s = _validate_positive(r_stromgren_pc, "r_stromgren_pc")
    c_i = _validate_positive(c_ionized_kms, "c_ionized_kms")
    return HIIRegionExpansionState(
        time_myr=t_myr,
        r_stromgren_pc=r_s,
        c_ionized_kms=c_i,
        spitzer78_radius_pc=spitzer78_hii_radius_pc(t_myr, r_s, c_ionized_kms=c_i),
        spitzer78_velocity_kms=spitzer78_hii_velocity_kms(t_myr, r_s, c_ionized_kms=c_i),
        hosokawa_inutsuka06_radius_pc=hosokawa_inutsuka06_radius_pc(t_myr, r_s, c_ionized_kms=c_i),
    )


def krumholz_matzner09_rch_pc(
    q0_photons_s: float,
    *,
    f_trap: float = DEFAULT_F_TRAP,
    phi_ion: float = DEFAULT_PHI_ION,
    c_ionized_kms: float = DEFAULT_C_IONIZED_KMS,
    mean_photon_ev: float = DEFAULT_MEAN_PHOTON_EV,
    alpha_b_cm3_s: float = DEFAULT_ALPHA_B_CM3_S,
) -> float:
    """Krumholz & Matzner (2009) radiation-pressure characteristic radius in parsecs.

    Computes the characteristic radius :math:`r_{\\mathrm{ch}}` at which direct
    and trapped radiation pressure equals ionized thermal gas pressure
    (Krumholz & Matzner 2009, ApJ, 703, 1352, Eq. 4). Equating

    .. math::

        P_{\\mathrm{rad}}(r) = \\frac{f_{\\mathrm{trap}} Q_0 E_{\\mathrm{ph}}}{4\\pi r^2 c},
        \\qquad
        P_{\\mathrm{gas}}(r) = m_p n_{\\mathrm{H}}(r) c_i^2 = 2 n_{\\mathrm{H}}(r) k_B T_i

    with the ionization-equilibrium density
    :math:`n_{\\mathrm{H}}(r) = \\sqrt{3 \\phi_{\\mathrm{ion}} Q_0 / (4\\pi r^3 \\alpha_B)}`
    and :math:`m_p c_i^2 = 2 k_B T_i` yields the exact closed form

    .. math::

        r_{\\mathrm{ch}} =
        \\frac{\\alpha_B}{12\\pi \\phi_{\\mathrm{ion}}}
        \\left(\\frac{f_{\\mathrm{trap}} E_{\\mathrm{ph}}}{c \\, m_p c_i^2}\\right)^2 Q_0.

    For :math:`r < r_{\\mathrm{ch}}`, radiation pressure dominates over ionized
    gas pressure; for :math:`r > r_{\\mathrm{ch}}`, thermal gas pressure
    dominates.

    Parameters
    ----------
    q0_photons_s : float
        Lyman-continuum ionizing photon rate :math:`Q_0` [s^-1] (:math:`> 0`).
    f_trap : float, optional
        Radiation-pressure trapping enhancement factor :math:`f_{\\mathrm{trap}}`
        (:math:`> 0`, default ``2.0``).
    phi_ion : float, optional
        Fraction of ionizing photons absorbed by hydrogen rather than dust
        :math:`\\phi_{\\mathrm{ion}}` (:math:`> 0`, default ``0.73``).
    c_ionized_kms : float, optional
        Isothermal sound speed of ionized gas :math:`c_i` [km s^-1]
        (:math:`> 0`, default ``11.4``).
    mean_photon_ev : float, optional
        Mean energy per ionizing photon :math:`E_{\\mathrm{ph}}` [eV]
        (:math:`> 0`, default ``18.0``).
    alpha_b_cm3_s : float, optional
        Case B hydrogen recombination coefficient :math:`\\alpha_B` [cm^3 s^-1]
        (:math:`> 0`, default ``2.54e-13``).

    Returns
    -------
    float
        Characteristic radiation-pressure equality radius :math:`r_{\\mathrm{ch}}` [pc].
    """
    q0 = _validate_positive(q0_photons_s, "q0_photons_s")
    trap = _validate_positive(f_trap, "f_trap")
    phi = _validate_positive(phi_ion, "phi_ion")
    c_i_kms = _validate_positive(c_ionized_kms, "c_ionized_kms")
    e_ev = _validate_positive(mean_photon_ev, "mean_photon_ev")
    alpha_b = _validate_positive(alpha_b_cm3_s, "alpha_b_cm3_s")

    e_ph_erg = e_ev * EV_ERG
    c_i_cm_s = c_i_kms * KM_CM
    # P_rad(r) = P_gas(r) with P_gas = m_p * n_H * c_i^2 (= 2 * n_H * k_B * T_i)
    momentum_per_gas_energy = (trap * e_ph_erg) / (C_CM_S * MP_G * c_i_cm_s * c_i_cm_s)
    r_ch_cm = (alpha_b / (12.0 * math.pi * phi)) * (momentum_per_gas_energy * momentum_per_gas_energy) * q0
    return r_ch_cm / PC_CM


def emission_measure_pc_cm6(n_e_cm3: float, path_length_pc: float) -> float:
    """Emission measure :math:`\\mathrm{EM} = n_e^2 L` in :math:`\\mathrm{pc\\,cm^{-6}}`.

    Evaluates the uniform-density line-of-sight emission measure
    (Osterbrock & Ferland 2006; Draine 2011, Ch. 10):

    .. math::

        \\mathrm{EM} = n_e^2 \\, L

    Parameters
    ----------
    n_e_cm3 : float
        Electron number density :math:`n_e` [cm^-3] (:math:`> 0`).
    path_length_pc : float
        Ionized path length :math:`L` [pc] (:math:`> 0`).

    Returns
    -------
    float
        Emission measure :math:`\\mathrm{EM}` [pc cm^-6].
    """
    n_e = _validate_positive(n_e_cm3, "n_e_cm3")
    length_pc = _validate_positive(path_length_pc, "path_length_pc")
    return n_e * n_e * length_pc


def halpha_luminosity_from_q0_erg_s(
    q0_photons_s: float,
    *,
    f_esc: float = 0.0,
    f_dust: float = 0.0,
    c_halpha_erg: float = DEFAULT_C_HALPHA_ERG,
) -> float:
    """Case B H\\ :math:`\\alpha` recombination luminosity from ionizing photon rate.

    Evaluates the Case B recombination H\\ :math:`\\alpha` luminosity
    accounting for Lyman-continuum escape and internal dust absorption
    (Osterbrock & Ferland 2006; Kennicutt 1998; Draine 2011):

    .. math::

        L(\\mathrm{H}\\alpha) = (1 - f_{\\mathrm{esc}})(1 - f_{\\mathrm{dust}})
        \\, c_{\\mathrm{H}\\alpha} \\, Q_0

    where :math:`c_{\\mathrm{H}\\alpha} \\approx 1.37 \\times 10^{-12}\\,\\mathrm{erg}`
    per ionizing photon at :math:`T_e = 10^4\\,\\mathrm{K}`.

    Parameters
    ----------
    q0_photons_s : float
        Lyman-continuum ionizing photon rate :math:`Q_0` [s^-1] (:math:`> 0`).
    f_esc : float, optional
        Lyman-continuum escape fraction :math:`f_{\\mathrm{esc}} \\in [0, 1]`
        (default ``0.0``).
    f_dust : float, optional
        Fraction of non-escaping ionizing photons absorbed by dust
        :math:`f_{\\mathrm{dust}} \\in [0, 1]` (default ``0.0``).
    c_halpha_erg : float, optional
        Case B H\\ :math:`\\alpha` energy emitted per ionizing photon
        [erg] (:math:`> 0`, default ``1.37e-12``).

    Returns
    -------
    float
        H\\ :math:`\\alpha` recombination luminosity :math:`L(\\mathrm{H}\\alpha)`
        [erg s^-1].
    """
    q0 = _validate_positive(q0_photons_s, "q0_photons_s")
    esc = _validate_unit_fraction(f_esc, "f_esc")
    dust = _validate_unit_fraction(f_dust, "f_dust")
    c_ha = _validate_positive(c_halpha_erg, "c_halpha_erg")
    return (1.0 - esc) * (1.0 - dust) * c_ha * q0


def free_free_optical_depth(
    freq_ghz: float,
    emission_measure_pc_cm6: float,
    *,
    temp_k: float = DEFAULT_TEMP_K,
) -> float:
    """Radio free-free (thermal bremsstrahlung) optical depth :math:`\\tau_{\\mathrm{ff}}`.

    Evaluates the Mezger & Henderson (1967, ApJ, 147, 471) / Condon (1992,
    ARA&A, 30, 575, Eq. 1) approximation for thermal free-free absorption in
    an ionized hydrogen plasma:

    .. math::

        \\tau_{\\mathrm{ff}} = 3.28 \\times 10^{-7}
        \\left(\\frac{T}{10^4\\,\\mathrm{K}}\\right)^{-1.35}
        \\left(\\frac{\\nu}{\\mathrm{GHz}}\\right)^{-2.1}
        \\left(\\frac{\\mathrm{EM}}{\\mathrm{pc\\,cm^{-6}}}\\right)

    Parameters
    ----------
    freq_ghz : float
        Observing frequency :math:`\\nu` [GHz] (:math:`> 0`).
    emission_measure_pc_cm6 : float
        Line-of-sight emission measure :math:`\\mathrm{EM}` [pc cm^-6] (:math:`> 0`).
    temp_k : float, optional
        Electron temperature :math:`T` [K] (:math:`> 0`, default ``1.0e4``).

    Returns
    -------
    float
        Dimensionless free-free optical depth :math:`\\tau_{\\mathrm{ff}}`.
    """
    nu_ghz = _validate_positive(freq_ghz, "freq_ghz")
    em = _validate_positive(emission_measure_pc_cm6, "emission_measure_pc_cm6")
    t_k = _validate_positive(temp_k, "temp_k")
    return FREE_FREE_TAU_COEFF * math.pow(t_k / DEFAULT_TEMP_K, -1.35) * math.pow(nu_ghz, -2.1) * em
