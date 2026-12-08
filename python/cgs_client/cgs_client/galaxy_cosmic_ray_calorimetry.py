"""Pure-Python starburst cosmic-ray electron calorimetry and cooling competition physics.

Zero-dependency, offline utilities for modeling relativistic cosmic-ray (CR)
electron cooling timescales and calorimetric energy budgets in star-forming
galaxies and dense starbursts without requiring ``astropy`` or ``scipy``:

- Relativistic bremsstrahlung cooling timescale
  (:math:`t_{\\mathrm{brem}} \\approx 39.6\\,\\mathrm{Myr}\\,n_{\\mathrm{H}}^{-1}`),
  energy-independent in the ultra-relativistic regime
  (Lacki, Thompson & Quataert 2010, Eq. 5).
- Relativistic ionization / Coulomb cooling timescale
  (:math:`t_{\\mathrm{ion}} \\approx 120\\,\\mathrm{Myr}\\,(E / 1\\,\\mathrm{GeV})\\,n_{\\mathrm{H}}^{-1}`),
  scaling linearly with electron energy and inversely with gas density.
- Exact synchrotron cooling timescale
  (:math:`t_{\\mathrm{syn}} = 3 m_e c / (4 \\sigma_T \\gamma u_B)`),
  scaling as :math:`E^{-1} B^{-2}`.
- Exact Thomson-regime inverse-Compton (IC) cooling timescale
  (:math:`t_{\\mathrm{IC}} = 3 m_e c / (4 \\sigma_T \\gamma u_{\\mathrm{rad}})`),
  satisfying the exact ratio :math:`t_{\\mathrm{IC}} / t_{\\mathrm{syn}} = u_B / u_{\\mathrm{rad}}`.
- Combined five-channel cooling and escape budget (synchrotron, IC,
  bremsstrahlung, ionization, and escape) yielding total electron lifetime,
  per-channel energy loss fractions, calorimetric fraction
  (:math:`f_{\\mathrm{cal}} = 1 - f_{\\mathrm{esc}}`), and dominant channel.
- Critical magnetic field strength
  (:math:`B_{\\mathrm{crit}} = \\sqrt{8\\pi u_{\\mathrm{rad}}}`) above which
  synchrotron cooling dominates over inverse-Compton cooling.

All physical constants follow CODATA 2018 / SI 2019 exact Gaussian CGS values
and IAU Julian year definitions.

References
----------
- Völk, H. J. (1989), A&A, 218, 67 (calorimeter model of the far-infrared–radio
  correlation in star-forming galaxies).
- Condon, J. J. (1992), ARA&A, 30, 575 (radio emission from normal galaxies,
  relativistic electron cooling, and the FIR–radio correlation).
- Thompson, T. A., Quataert, E., Waxman, E., Murray, N., & Martin, C. L.
  (2006), ApJ, 645, 186 (magnetic fields in starburst galaxies and the origin
  of the FIR–radio correlation).
- Murphy, E. J. (2009), ApJ, 706, 482 (far-infrared–radio correlation at high
  redshift and cosmic-ray electron cooling timescales).
- Lacki, B. C., Thompson, T. A., & Quataert, E. (2010), ApJ, 717, 1 (Eq. 5 and
  Section 2: physics of the FIR–radio correlation, bremsstrahlung, ionization,
  synchrotron, and IC cooling competition in starburst calorimeters).
"""

from __future__ import annotations

import math
from dataclasses import dataclass
from typing import Any

__all__ = [
    "C_CM_S",
    "DEFAULT_T_BREM_1CM3_MYR",
    "DEFAULT_T_ION_1GEV_1CM3_MYR",
    "EV_ERG",
    "ElectronCoolingBudget",
    "GEV_ERG",
    "JULIAN_YEAR_S",
    "M_E_C2_ERG",
    "M_E_G",
    "MYR_S",
    "SIGMA_T_CM2",
    "UG_TO_G",
    "cr_electron_bremsstrahlung_time_myr",
    "cr_electron_ic_time_myr",
    "cr_electron_ionization_time_myr",
    "cr_electron_synchrotron_time_myr",
    "critical_bfield_for_synchrotron_dominance_ug",
    "electron_cooling_channel_fractions",
    "evaluate_cr_electron_calorimetry",
    "magnetic_energy_density_erg_cm3",
]

#: Exact speed of light in vacuum [cm s^-1] (SI 2019 / CODATA 2018).
C_CM_S: float = 2.997_924_58e10

#: Electron rest mass [g] (CODATA 2018).
M_E_G: float = 9.109_383_7015e-28

#: Electron rest-mass energy m_e c^2 [erg] (CODATA 2018).
M_E_C2_ERG: float = M_E_G * C_CM_S * C_CM_S

#: Thomson scattering cross section [cm^2] (CODATA 2018).
SIGMA_T_CM2: float = 6.652_458_7321e-25

#: Exact electronvolt in CGS [erg eV^-1] (SI 2019 / CODATA 2018).
EV_ERG: float = 1.602_176_634e-12

#: Exact gigaelectronvolt in CGS [erg GeV^-1].
GEV_ERG: float = 1.0e9 * EV_ERG

#: Conversion factor from microgauss to gauss [G uG^-1].
UG_TO_G: float = 1.0e-6

#: Exact Julian year [s] (365.25 * 86400 s).
JULIAN_YEAR_S: float = 365.25 * 86_400.0

#: Megayear [s] (10^6 Julian years).
MYR_S: float = 1.0e6 * JULIAN_YEAR_S

#: Canonical relativistic CR electron bremsstrahlung cooling time at n_H = 1 cm^-3
#: [Myr] (Lacki, Thompson & Quataert 2010, Eq. 5).
DEFAULT_T_BREM_1CM3_MYR: float = 39.6

#: Canonical relativistic CR electron ionization/Coulomb cooling time at E = 1 GeV
#: and n_H = 1 cm^-3 [Myr] (Lacki, Thompson & Quataert 2010; Thompson et al. 2006).
DEFAULT_T_ION_1GEV_1CM3_MYR: float = 120.0

#: Radiative cooling prefactor 3 m_e c / (4 sigma_T) [erg cm^-3 s].
_RADIATIVE_PREFACTOR_CGS: float = (3.0 * M_E_G * C_CM_S) / (4.0 * SIGMA_T_CM2)

#: Canonical channel names in deterministic tie-breaking order.
_CHANNEL_NAMES: tuple[str, str, str, str, str] = (
    "synchrotron",
    "ic",
    "bremsstrahlung",
    "ionization",
    "escape",
)


@dataclass(frozen=True)
class ElectronCoolingBudget:
    """Five-channel cosmic-ray electron cooling and calorimetry budget.

    Attributes
    ----------
    t_syn_myr : float
        Synchrotron cooling timescale [Myr].
    t_ic_myr : float
        Inverse-Compton cooling timescale [Myr].
    t_brem_myr : float
        Relativistic bremsstrahlung cooling timescale [Myr].
    t_ion_myr : float
        Ionization / Coulomb cooling timescale [Myr].
    t_esc_myr : float
        Escape (diffusive + advective) timescale [Myr].
    t_tot_myr : float
        Combined effective electron lifetime [Myr],
        :math:`t_{\\mathrm{tot}} = (t_{\\mathrm{syn}}^{-1} + t_{\\mathrm{IC}}^{-1}
        + t_{\\mathrm{brem}}^{-1} + t_{\\mathrm{ion}}^{-1} + t_{\\mathrm{esc}}^{-1})^{-1}`.
    f_syn : float
        Fraction of electron energy lost via synchrotron radiation.
    f_ic : float
        Fraction of electron energy lost via inverse-Compton scattering.
    f_brem : float
        Fraction of electron energy lost via relativistic bremsstrahlung.
    f_ion : float
        Fraction of electron energy lost via ionization / Coulomb losses.
    f_esc : float
        Fraction of electron energy lost via escape from the galaxy.
    calorimetric_fraction : float
        Fraction of electron energy radiated/dissipated in situ before escape,
        :math:`f_{\\mathrm{cal}} = 1 - f_{\\mathrm{esc}}
        = f_{\\mathrm{syn}} + f_{\\mathrm{IC}} + f_{\\mathrm{brem}} + f_{\\mathrm{ion}}`.
    dominant_channel : str
        Name of the channel with the highest loss rate (shortest timescale):
        one of ``"synchrotron"``, ``"ic"``, ``"bremsstrahlung"``,
        ``"ionization"``, or ``"escape"``.
    """

    t_syn_myr: float
    t_ic_myr: float
    t_brem_myr: float
    t_ion_myr: float
    t_esc_myr: float
    t_tot_myr: float
    f_syn: float
    f_ic: float
    f_brem: float
    f_ion: float
    f_esc: float
    calorimetric_fraction: float
    dominant_channel: str


def _validate_positive(value: Any, name: str) -> float:
    """Validate that ``value`` is a finite, strictly positive real number.

    Booleans (including NumPy ``bool_``) are explicitly rejected.
    """
    if isinstance(value, bool) or type(value).__name__ == "bool_":
        raise ValueError(f"{name} must be a finite positive real number, got {type(value).__name__}")
    if not isinstance(value, (int, float)):
        raise ValueError(f"{name} must be a finite positive real number, got {type(value).__name__}")
    out = float(value)
    if not math.isfinite(out):
        raise ValueError(f"{name} must be finite, got {value!r}")
    if out <= 0.0:
        raise ValueError(f"{name} must be strictly positive, got {value!r}")
    return out


def _lorentz_factor_from_gev(energy_gev: float) -> float:
    """Convert relativistic electron energy [GeV] to Lorentz factor ``gamma = E / (m_e c^2)``."""
    return (energy_gev * GEV_ERG) / M_E_C2_ERG


def magnetic_energy_density_erg_cm3(b_ug: float) -> float:
    """Compute magnetic field energy density :math:`u_B = B^2 / (8\\pi)`.

    Parameters
    ----------
    b_ug : float
        Magnetic field strength in microgauss (:math:`\\mu\\mathrm{G}`).
        Must be finite and strictly positive.

    Returns
    -------
    float
        Magnetic energy density :math:`u_B` in :math:`\\mathrm{erg}\\,\\mathrm{cm}^{-3}`.

    Raises
    ------
    ValueError
        If ``b_ug`` is non-positive, non-finite, or a boolean.
    """
    b_val = _validate_positive(b_ug, "b_ug")
    b_gauss = b_val * UG_TO_G
    return (b_gauss * b_gauss) / (8.0 * math.pi)


def cr_electron_bremsstrahlung_time_myr(
    n_h_cm3: float,
    *,
    t_brem_1cm3_myr: float = DEFAULT_T_BREM_1CM3_MYR,
) -> float:
    """Compute relativistic CR electron bremsstrahlung cooling timescale [Myr].

    In the ultra-relativistic regime, bremsstrahlung energy losses scale
    linearly with electron energy (:math:`-dE/dt \\propto n_{\\mathrm{H}} E`),
    making the cooling timescale :math:`t_{\\mathrm{brem}} = E / |dE/dt|`
    independent of energy and inversely proportional to gas number density:

    .. math::

        t_{\\mathrm{brem}} = \\frac{t_{\\mathrm{brem},1}}{n_{\\mathrm{H}}}
        \\approx \\frac{39.6\\,\\mathrm{Myr}}{n_{\\mathrm{H}} / 1\\,\\mathrm{cm}^{-3}}

    Parameters
    ----------
    n_h_cm3 : float
        ISM hydrogen number density :math:`n_{\\mathrm{H}}` in
        :math:`\\mathrm{cm}^{-3}`. Must be finite and strictly positive.
    t_brem_1cm3_myr : float, optional
        Reference bremsstrahlung cooling timescale at
        :math:`n_{\\mathrm{H}} = 1\\,\\mathrm{cm}^{-3}` in Myr. Defaults to
        ``39.6`` Myr (Lacki, Thompson & Quataert 2010, Eq. 5).

    Returns
    -------
    float
        Relativistic bremsstrahlung cooling timescale :math:`t_{\\mathrm{brem}}`
        in Myr.

    Raises
    ------
    ValueError
        If ``n_h_cm3`` or ``t_brem_1cm3_myr`` is non-positive, non-finite, or
        a boolean.

    References
    ----------
    - Lacki, B. C., Thompson, T. A., & Quataert, E. (2010), ApJ, 717, 1, Eq. 5.
    - Murphy, E. J. (2009), ApJ, 706, 482.
    - Thompson, T. A., et al. (2006), ApJ, 645, 186.
    """
    n_h = _validate_positive(n_h_cm3, "n_h_cm3")
    t_ref = _validate_positive(t_brem_1cm3_myr, "t_brem_1cm3_myr")
    return t_ref / n_h


def cr_electron_ionization_time_myr(
    energy_gev: float,
    n_h_cm3: float,
    *,
    t_ion_1gev_1cm3_myr: float = DEFAULT_T_ION_1GEV_1CM3_MYR,
) -> float:
    """Compute relativistic CR electron ionization/Coulomb cooling timescale [Myr].

    In the relativistic regime, ionization and Coulomb energy losses have a
    nearly energy-independent loss rate :math:`-dE/dt \\propto n_{\\mathrm{H}}`,
    so the cooling timescale :math:`t_{\\mathrm{ion}} = E / |dE/dt|` scales
    linearly with electron energy and inversely with gas number density:

    .. math::

        t_{\\mathrm{ion}} = t_{\\mathrm{ion},1}\\,
        \\left(\\frac{E}{1\\,\\mathrm{GeV}}\\right)
        \\left(\\frac{n_{\\mathrm{H}}}{1\\,\\mathrm{cm}^{-3}}\\right)^{-1}
        \\approx 120\\,\\mathrm{Myr}\\,
        \\left(\\frac{E}{1\\,\\mathrm{GeV}}\\right)
        \\left(\\frac{n_{\\mathrm{H}}}{1\\,\\mathrm{cm}^{-3}}\\right)^{-1}

    Parameters
    ----------
    energy_gev : float
        Relativistic cosmic-ray electron energy :math:`E` in GeV. Must be
        finite and strictly positive.
    n_h_cm3 : float
        ISM hydrogen number density :math:`n_{\\mathrm{H}}` in
        :math:`\\mathrm{cm}^{-3}`. Must be finite and strictly positive.
    t_ion_1gev_1cm3_myr : float, optional
        Reference ionization cooling timescale at :math:`E = 1\\,\\mathrm{GeV}`
        and :math:`n_{\\mathrm{H}} = 1\\,\\mathrm{cm}^{-3}` in Myr. Defaults to
        ``120.0`` Myr (Lacki, Thompson & Quataert 2010; Thompson et al. 2006).

    Returns
    -------
    float
        Ionization / Coulomb cooling timescale :math:`t_{\\mathrm{ion}}` in Myr.

    Raises
    ------
    ValueError
        If ``energy_gev``, ``n_h_cm3``, or ``t_ion_1gev_1cm3_myr`` is
        non-positive, non-finite, or a boolean.

    References
    ----------
    - Lacki, B. C., Thompson, T. A., & Quataert, E. (2010), ApJ, 717, 1.
    - Thompson, T. A., et al. (2006), ApJ, 645, 186.
    - Murphy, E. J. (2009), ApJ, 706, 482.
    """
    e_gev = _validate_positive(energy_gev, "energy_gev")
    n_h = _validate_positive(n_h_cm3, "n_h_cm3")
    t_ref = _validate_positive(t_ion_1gev_1cm3_myr, "t_ion_1gev_1cm3_myr")
    return t_ref * e_gev / n_h


def cr_electron_synchrotron_time_myr(energy_gev: float, b_ug: float) -> float:
    """Compute exact relativistic CR electron synchrotron cooling timescale [Myr].

    Evaluates the pitch-angle-averaged relativistic synchrotron cooling time
    assuming :math:`\\gamma = E / (m_e c^2) \\gg 1`:

    .. math::

        t_{\\mathrm{syn}} = \\frac{3 m_e c}{4 \\sigma_T \\gamma u_B},
        \\qquad u_B = \\frac{B^2}{8\\pi}

    converted from seconds to Myr using the IAU Julian year
    (:math:`1\\,\\mathrm{Myr} = 3.15576 \\times 10^{13}\\,\\mathrm{s}`).
    At :math:`E = 1\\,\\mathrm{GeV}` and :math:`B = 1\\,\\mu\\mathrm{G}`,
    :math:`t_{\\mathrm{syn}} \\approx 1.253 \\times 10^{4}\\,\\mathrm{Myr}`,
    scaling strictly as :math:`E^{-1} B^{-2}`.

    Parameters
    ----------
    energy_gev : float
        Relativistic cosmic-ray electron energy :math:`E` in GeV. Must be
        finite and strictly positive.
    b_ug : float
        Magnetic field strength :math:`B` in microgauss (:math:`\\mu\\mathrm{G}`).
        Must be finite and strictly positive.

    Returns
    -------
    float
        Synchrotron cooling timescale :math:`t_{\\mathrm{syn}}` in Myr.

    Raises
    ------
    ValueError
        If ``energy_gev`` or ``b_ug`` is non-positive, non-finite, or a boolean.

    References
    ----------
    - Condon, J. J. (1992), ARA&A, 30, 575.
    - Murphy, E. J. (2009), ApJ, 706, 482.
    - Lacki, B. C., Thompson, T. A., & Quataert, E. (2010), ApJ, 717, 1.
    """
    e_gev = _validate_positive(energy_gev, "energy_gev")
    u_b = magnetic_energy_density_erg_cm3(b_ug)
    gamma = _lorentz_factor_from_gev(e_gev)
    t_syn_s = _RADIATIVE_PREFACTOR_CGS / (gamma * u_b)
    return t_syn_s / MYR_S


def cr_electron_ic_time_myr(energy_gev: float, u_rad_erg_cm3: float) -> float:
    """Compute exact Thomson-regime inverse-Compton cooling timescale [Myr].

    Evaluates the isotropic relativistic inverse-Compton cooling time in the
    Thomson limit (:math:`\\gamma h \\nu \\ll m_e c^2`) with
    :math:`\\gamma = E / (m_e c^2)`:

    .. math::

        t_{\\mathrm{IC}} = \\frac{3 m_e c}{4 \\sigma_T \\gamma u_{\\mathrm{rad}}}

    converted from seconds to Myr. Because synchrotron and Thomson-regime IC
    share the identical radiative prefactor, the exact ratio satisfies
    :math:`t_{\\mathrm{IC}} / t_{\\mathrm{syn}} = u_B / u_{\\mathrm{rad}}`.

    Parameters
    ----------
    energy_gev : float
        Relativistic cosmic-ray electron energy :math:`E` in GeV. Must be
        finite and strictly positive.
    u_rad_erg_cm3 : float
        Ambient radiation field energy density :math:`u_{\\mathrm{rad}}`
        (CMB + starlight + dust IR) in :math:`\\mathrm{erg}\\,\\mathrm{cm}^{-3}`.
        Must be finite and strictly positive.

    Returns
    -------
    float
        Inverse-Compton cooling timescale :math:`t_{\\mathrm{IC}}` in Myr.

    Raises
    ------
    ValueError
        If ``energy_gev`` or ``u_rad_erg_cm3`` is non-positive, non-finite, or
        a boolean.

    References
    ----------
    - Völk, H. J. (1989), A&A, 218, 67.
    - Condon, J. J. (1992), ARA&A, 30, 575.
    - Murphy, E. J. (2009), ApJ, 706, 482.
    - Lacki, B. C., Thompson, T. A., & Quataert, E. (2010), ApJ, 717, 1.
    """
    e_gev = _validate_positive(energy_gev, "energy_gev")
    u_rad = _validate_positive(u_rad_erg_cm3, "u_rad_erg_cm3")
    gamma = _lorentz_factor_from_gev(e_gev)
    t_ic_s = _RADIATIVE_PREFACTOR_CGS / (gamma * u_rad)
    return t_ic_s / MYR_S


def critical_bfield_for_synchrotron_dominance_ug(u_rad_erg_cm3: float) -> float:
    """Compute critical magnetic field :math:`B_{\\mathrm{crit}}` [uG] where :math:`u_B = u_{\\mathrm{rad}}`.

    Above :math:`B_{\\mathrm{crit}}`, synchrotron radiative losses exceed
    Thomson-regime inverse-Compton losses (:math:`t_{\\mathrm{syn}} < t_{\\mathrm{IC}}`):

    .. math::

        B_{\\mathrm{crit}} = \\sqrt{8\\pi u_{\\mathrm{rad}}}

    returned in microgauss (:math:`\\mu\\mathrm{G}`). For the present-day CMB
    (:math:`u_{\\mathrm{CMB}} \\approx 4.17 \\times 10^{-13}\\,\\mathrm{erg}\\,\\mathrm{cm}^{-3}`),
    :math:`B_{\\mathrm{crit}} \\approx 3.24\\,\\mu\\mathrm{G}`.

    Parameters
    ----------
    u_rad_erg_cm3 : float
        Ambient radiation field energy density :math:`u_{\\mathrm{rad}}` in
        :math:`\\mathrm{erg}\\,\\mathrm{cm}^{-3}`. Must be finite and strictly
        positive.

    Returns
    -------
    float
        Critical magnetic field strength :math:`B_{\\mathrm{crit}}` in
        :math:`\\mu\\mathrm{G}`.

    Raises
    ------
    ValueError
        If ``u_rad_erg_cm3`` is non-positive, non-finite, or a boolean.

    References
    ----------
    - Condon, J. J. (1992), ARA&A, 30, 575.
    - Thompson, T. A., et al. (2006), ApJ, 645, 186.
    - Murphy, E. J. (2009), ApJ, 706, 482.
    """
    u_rad = _validate_positive(u_rad_erg_cm3, "u_rad_erg_cm3")
    b_gauss = math.sqrt(8.0 * math.pi * u_rad)
    return b_gauss / UG_TO_G


def electron_cooling_channel_fractions(
    t_syn_myr: float,
    t_ic_myr: float,
    t_brem_myr: float,
    t_ion_myr: float,
    t_esc_myr: float,
) -> ElectronCoolingBudget:
    """Compute combined CR electron lifetime and fractional cooling/escape budget.

    Given positive cooling timescales for synchrotron, inverse-Compton,
    bremsstrahlung, ionization, and escape, computes the combined lifetime

    .. math::

        t_{\\mathrm{tot}} = \\left(
            t_{\\mathrm{syn}}^{-1}
            + t_{\\mathrm{IC}}^{-1}
            + t_{\\mathrm{brem}}^{-1}
            + t_{\\mathrm{ion}}^{-1}
            + t_{\\mathrm{esc}}^{-1}
        \\right)^{-1}

    and the fractional energy loss into each channel
    :math:`f_k = t_{\\mathrm{tot}} / t_k`, which sum to unity. The
    calorimetric fraction :math:`f_{\\mathrm{cal}} = 1 - f_{\\mathrm{esc}}`
    measures the fraction of injected CR electron energy dissipated inside the
    galaxy before escape (Völk 1989; Lacki, Thompson & Quataert 2010).

    To avoid floating-point overflow or underflow across extreme timescale
    ratios, all rates are normalized by the shortest channel timescale
    :math:`t_{\\min}`.

    Parameters
    ----------
    t_syn_myr : float
        Synchrotron cooling timescale [Myr]. Must be finite and strictly positive.
    t_ic_myr : float
        Inverse-Compton cooling timescale [Myr]. Must be finite and strictly positive.
    t_brem_myr : float
        Bremsstrahlung cooling timescale [Myr]. Must be finite and strictly positive.
    t_ion_myr : float
        Ionization / Coulomb cooling timescale [Myr]. Must be finite and strictly positive.
    t_esc_myr : float
        Escape timescale [Myr]. Must be finite and strictly positive.

    Returns
    -------
    ElectronCoolingBudget
        Frozen dataclass containing all input timescales, total lifetime,
        normalized channel fractions, calorimetric fraction, and dominant
        channel name.

    Raises
    ------
    ValueError
        If any timescale is non-positive, non-finite, or a boolean.

    References
    ----------
    - Völk, H. J. (1989), A&A, 218, 67.
    - Lacki, B. C., Thompson, T. A., & Quataert, E. (2010), ApJ, 717, 1.
    """
    t_syn = _validate_positive(t_syn_myr, "t_syn_myr")
    t_ic = _validate_positive(t_ic_myr, "t_ic_myr")
    t_brem = _validate_positive(t_brem_myr, "t_brem_myr")
    t_ion = _validate_positive(t_ion_myr, "t_ion_myr")
    t_esc = _validate_positive(t_esc_myr, "t_esc_myr")

    times = (t_syn, t_ic, t_brem, t_ion, t_esc)
    t_min = min(times)

    # Dimensionless scaled rates w_k = t_min / t_k in (0, 1] prevent overflow/underflow.
    w_syn = t_min / t_syn
    w_ic = t_min / t_ic
    w_brem = t_min / t_brem
    w_ion = t_min / t_ion
    w_esc = t_min / t_esc

    w_cal = w_syn + w_ic + w_brem + w_ion
    w_tot = w_cal + w_esc

    t_tot = t_min / w_tot
    f_syn = w_syn / w_tot
    f_ic = w_ic / w_tot
    f_brem = w_brem / w_tot
    f_ion = w_ion / w_tot
    f_esc = w_esc / w_tot
    calorimetric_fraction = w_cal / w_tot

    weights = (w_syn, w_ic, w_brem, w_ion, w_esc)
    dominant_idx = 0
    best_weight = weights[0]
    for idx in range(1, len(weights)):
        if weights[idx] > best_weight:
            best_weight = weights[idx]
            dominant_idx = idx
    dominant_channel = _CHANNEL_NAMES[dominant_idx]

    return ElectronCoolingBudget(
        t_syn_myr=t_syn,
        t_ic_myr=t_ic,
        t_brem_myr=t_brem,
        t_ion_myr=t_ion,
        t_esc_myr=t_esc,
        t_tot_myr=t_tot,
        f_syn=f_syn,
        f_ic=f_ic,
        f_brem=f_brem,
        f_ion=f_ion,
        f_esc=f_esc,
        calorimetric_fraction=calorimetric_fraction,
        dominant_channel=dominant_channel,
    )


def evaluate_cr_electron_calorimetry(
    energy_gev: float,
    b_ug: float,
    u_rad_erg_cm3: float,
    n_h_cm3: float,
    t_esc_myr: float,
    *,
    t_brem_1cm3_myr: float = DEFAULT_T_BREM_1CM3_MYR,
    t_ion_1gev_1cm3_myr: float = DEFAULT_T_ION_1GEV_1CM3_MYR,
) -> ElectronCoolingBudget:
    """Evaluate full CR electron cooling timescales and calorimetric budget.

    Convenience wrapper that computes :math:`t_{\\mathrm{syn}}`,
    :math:`t_{\\mathrm{IC}}`, :math:`t_{\\mathrm{brem}}`, and
    :math:`t_{\\mathrm{ion}}` from physical ISM conditions and combines them
    with the escape timescale ``t_esc_myr``.

    Parameters
    ----------
    energy_gev : float
        Relativistic cosmic-ray electron energy :math:`E` in GeV.
    b_ug : float
        Magnetic field strength :math:`B` in microgauss (:math:`\\mu\\mathrm{G}`).
    u_rad_erg_cm3 : float
        Ambient radiation energy density :math:`u_{\\mathrm{rad}}` in
        :math:`\\mathrm{erg}\\,\\mathrm{cm}^{-3}`.
    n_h_cm3 : float
        ISM hydrogen number density :math:`n_{\\mathrm{H}}` in
        :math:`\\mathrm{cm}^{-3}`.
    t_esc_myr : float
        Cosmic-ray electron escape timescale [Myr].
    t_brem_1cm3_myr : float, optional
        Reference bremsstrahlung cooling time at :math:`n_{\\mathrm{H}} = 1\\,\\mathrm{cm}^{-3}`
        [Myr]. Defaults to ``39.6`` Myr.
    t_ion_1gev_1cm3_myr : float, optional
        Reference ionization cooling time at :math:`E = 1\\,\\mathrm{GeV}`,
        :math:`n_{\\mathrm{H}} = 1\\,\\mathrm{cm}^{-3}` [Myr]. Defaults to ``120.0`` Myr.

    Returns
    -------
    ElectronCoolingBudget
        Complete five-channel electron cooling and calorimetry budget.

    Raises
    ------
    ValueError
        If any input parameter is non-positive, non-finite, or a boolean.
    """
    t_syn = cr_electron_synchrotron_time_myr(energy_gev, b_ug)
    t_ic = cr_electron_ic_time_myr(energy_gev, u_rad_erg_cm3)
    t_brem = cr_electron_bremsstrahlung_time_myr(
        n_h_cm3, t_brem_1cm3_myr=t_brem_1cm3_myr
    )
    t_ion = cr_electron_ionization_time_myr(
        energy_gev, n_h_cm3, t_ion_1gev_1cm3_myr=t_ion_1gev_1cm3_myr
    )
    return electron_cooling_channel_fractions(t_syn, t_ic, t_brem, t_ion, t_esc_myr)
