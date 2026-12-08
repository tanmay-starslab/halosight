"""Pure-Python second-order Fermi turbulent re-acceleration in galaxy clusters.

Zero-dependency, offline utilities for modeling stochastic second-order Fermi
(Fermi-II) and transit-time-damping (TTD) turbulent re-acceleration of
relativistic cosmic-ray electrons in the intracluster medium (ICM) and the
resulting radio-halo synchrotron steepening/cutoff frequencies without
requiring ``astropy`` or ``scipy``:

- Classic second-order Fermi / TTD stochastic re-acceleration timescale
  (:math:`\\tau_{\\mathrm{acc}} = 3 c \\ell_{\\mathrm{mfp}} / (4 \\eta v_{\\mathrm{turb}}^2)`),
  yielding :math:`\\mathcal{O}(100)\\,\\mathrm{Myr}` for typical merging-cluster
  ICM turbulence (:math:`v_{\\mathrm{turb}} \\sim 300\\,\\mathrm{km\\,s}^{-1}`,
  :math:`\\ell_{\\mathrm{mfp}} \\sim 0.1\\,\\mathrm{kpc}`).
- Combined synchrotron + inverse-Compton (CMB) radiative cooling timescale
  (:math:`t_{\\mathrm{cool}}(\\gamma) = 3 m_e c / [4 \\sigma_T \\gamma (u_B + u_{\\mathrm{CMB}}(z))]`).
- Equilibrium electron Lorentz factor :math:`\\gamma_{\\mathrm{eq}}` where
  radiative losses balance stochastic re-acceleration
  (:math:`t_{\\mathrm{cool}}(\\gamma_{\\mathrm{eq}}) = \\tau_{\\mathrm{acc}}`),
  scaling as :math:`(1 + z)^{-4}` in the high-redshift CMB-dominated regime.
- Observed radio-halo synchrotron steepening/cutoff frequency
  (:math:`\\nu_s = \\xi \\nu_c(\\gamma_{\\mathrm{eq}}, B) / (1 + z)`), following
  Cassano et al. (2010).
- Exact analytical optimal magnetic field strength
  (:math:`B_{\\mathrm{opt}}(z) = B_{\\mathrm{CMB}}(z) / \\sqrt{3}`) that maximizes
  :math:`\\nu_s(B) \\propto B / (B^2 + B_{\\mathrm{CMB}}(z)^2)^2`.
- ICM turbulent eddy turnover timescale (:math:`t_{\\mathrm{eddy}} = L / v_{\\mathrm{turb}}`),
  adiabatic sound speed :math:`c_s`, and turbulent sonic Mach number
  :math:`\\mathcal{M}_t = v_{\\mathrm{turb}} / c_s`.
- Frozen summary dataclass :class:`Fermi2ReaccelerationState` and one-shot
  evaluator :func:`evaluate_fermi2_reacceleration`.

All physical constants follow CODATA 2018 / SI 2019 exact Gaussian CGS values
and IAU Julian year / parsec definitions.

References
----------
- Fermi, E. (1949), Phys. Rev., 75, 1169 (on the origin of the cosmic radiation;
  original second-order stochastic acceleration mechanism).
- Petrosian, V. (2001), ApJ, 557, 560 (nonthermal emissions from clusters of
  galaxies and stochastic particle acceleration).
- Brunetti, G., & Lazarian, A. (2007), MNRAS, 378, 245 (compressible turbulence
  in galaxy clusters: transit-time-damping re-acceleration of relativistic
  electrons and giant radio halos).
- Cassano, R., Brunetti, G., Röttgering, H. J. A., & Brüggen, M. (2010), A&A,
  509, A68 (steepening/cutoff frequency :math:`\\nu_s` of giant radio halos and
  its dependence on magnetic field and redshift).
- Brunetti, G., & Lazarian, A. (2011), MNRAS, 410, 127 (acceleration of
  relativistic electrons by compressible turbulence in galaxy clusters:
  damping and efficiency).
- Brunetti, G., & Jones, T. W. (2014), IJMPD, 23, 1430007 (cosmic rays in
  galaxy clusters and their non-thermal emission).
"""

from __future__ import annotations

import math
from dataclasses import dataclass
from typing import Any

__all__ = [
    "A_RAD_CGS",
    "C_CM_S",
    "DEFAULT_GAMMA_AD",
    "DEFAULT_MU",
    "DEFAULT_T_CMB0_K",
    "DEFAULT_XI_FACTOR",
    "EV_ERG",
    "E_CHARGE_ESU",
    "Fermi2ReaccelerationState",
    "GHZ_HZ",
    "H_ERG_S",
    "JULIAN_YEAR_S",
    "KEV_ERG",
    "KM_S_TO_CM_S",
    "KPC_CM",
    "K_B_ERG_K",
    "M_E_G",
    "M_P_G",
    "MYR_S",
    "PC_CM",
    "SIGMA_T_CM2",
    "UG_TO_G",
    "cmb_equivalent_b_field_ug",
    "evaluate_fermi2_reacceleration",
    "fermi2_reacceleration_time_myr",
    "icm_sound_speed_kms",
    "optimal_bfield_for_max_cutoff_ug",
    "radiative_cooling_time_myr",
    "radio_halo_steepening_freq_ghz",
    "reacceleration_equilibrium_gamma",
    "turbulent_eddy_turnover_time_myr",
    "turbulent_mach_number",
]

#: Exact speed of light in vacuum [cm s^-1] (SI 2019 / CODATA 2018).
C_CM_S: float = 2.997_924_58e10

#: Exact Planck constant in CGS [erg s] (SI 2019 / CODATA 2018).
H_ERG_S: float = 6.626_070_15e-27

#: Exact Boltzmann constant in CGS [erg K^-1] (SI 2019 / CODATA 2018).
K_B_ERG_K: float = 1.380_649e-16

#: Exact electronvolt in CGS [erg eV^-1] (SI 2019 / CODATA 2018).
EV_ERG: float = 1.602_176_634e-12

#: Exact kiloelectronvolt in CGS [erg keV^-1].
KEV_ERG: float = 1.0e3 * EV_ERG

#: Elementary charge in Gaussian CGS electrostatic units [statC = esu] (SI 2019).
E_CHARGE_ESU: float = 1.602_176_634e-19 * C_CM_S * 0.1

#: Electron rest mass [g] (CODATA 2018).
M_E_G: float = 9.109_383_7015e-28

#: Proton rest mass [g] (CODATA 2018).
M_P_G: float = 1.672_621_92369e-24

#: Thomson scattering cross section [cm^2] (CODATA 2018).
SIGMA_T_CM2: float = 6.652_458_7321e-25

#: Radiation density constant a_rad = 8 pi^5 k_B^4 / (15 c^3 h^3) [erg cm^-3 K^-4].
A_RAD_CGS: float = (
    8.0 * math.pow(math.pi, 5) * math.pow(K_B_ERG_K, 4)
) / (15.0 * math.pow(C_CM_S, 3) * math.pow(H_ERG_S, 3))

#: Parsec in centimeters [cm pc^-1] (IAU 2012 exact AU definition).
PC_CM: float = 3.085_677_581_491_367_3e18

#: Kiloparsec in centimeters [cm kpc^-1].
KPC_CM: float = 1.0e3 * PC_CM

#: Velocity conversion from km s^-1 to cm s^-1.
KM_S_TO_CM_S: float = 1.0e5

#: Conversion factor from microgauss to gauss [G uG^-1].
UG_TO_G: float = 1.0e-6

#: Conversion factor from gigahertz to hertz [Hz GHz^-1].
GHZ_HZ: float = 1.0e9

#: Exact Julian year [s] (365.25 * 86400 s).
JULIAN_YEAR_S: float = 365.25 * 86_400.0

#: Megayear [s] (10^6 Julian years).
MYR_S: float = 1.0e6 * JULIAN_YEAR_S

#: Default present-day (z = 0) CMB monopole temperature [K] (Fixsen 2009).
DEFAULT_T_CMB0_K: float = 2.72548

#: Default synchrotron steepening frequency factor xi (Cassano et al. 2010).
DEFAULT_XI_FACTOR: float = 7.0

#: Default ICM mean molecular weight for fully ionized gas.
DEFAULT_MU: float = 0.59

#: Default adiabatic index for a monatomic ideal plasma.
DEFAULT_GAMMA_AD: float = 5.0 / 3.0

#: Radiative cooling prefactor 3 m_e c / (4 sigma_T) [erg cm^-3 s].
_RADIATIVE_PREFACTOR_CGS: float = (3.0 * M_E_G * C_CM_S) / (4.0 * SIGMA_T_CM2)

#: Synchrotron critical frequency prefactor 3 e / (4 pi m_e c) [Hz G^-1].
_SYNCHROTRON_PREFACTOR_HZ_PER_G: float = (3.0 * E_CHARGE_ESU) / (4.0 * math.pi * M_E_G * C_CM_S)


@dataclass(frozen=True)
class Fermi2ReaccelerationState:
    """Frozen summary of second-order Fermi turbulent re-acceleration in an ICM.

    Attributes
    ----------
    tau_acc_myr : float
        Stochastic second-order Fermi re-acceleration timescale [Myr].
    t_eddy_myr : float
        Turbulent eddy turnover timescale at the injection scale [Myr].
    sound_speed_kms : float
        ICM adiabatic sound speed [km s^-1].
    mach_number : float
        ICM turbulent sonic Mach number :math:`\\mathcal{M}_t = v_{\\mathrm{turb}} / c_s`.
    gamma_eq : float
        Equilibrium electron Lorentz factor where
        :math:`t_{\\mathrm{cool}}(\\gamma_{\\mathrm{eq}}) = \\tau_{\\mathrm{acc}}`.
    steepening_freq_ghz : float
        Observed radio-halo synchrotron steepening/cutoff frequency [GHz].
    b_cmb_ug : float
        CMB equivalent magnetic field strength at redshift ``z`` [uG].
    b_opt_ug : float
        Optimal magnetic field strength maximizing the steepening frequency
        at redshift ``z`` [uG], :math:`B_{\\mathrm{opt}} = B_{\\mathrm{CMB}}(z) / \\sqrt{3}`.
    is_subsonic : bool
        ``True`` when :math:`\\mathcal{M}_t < 1` (subsonic ICM turbulence).
    is_ic_dominated : bool
        ``True`` when :math:`B < B_{\\mathrm{CMB}}(z)` (CMB inverse-Compton
        cooling dominates over synchrotron cooling).
    """

    tau_acc_myr: float
    t_eddy_myr: float
    sound_speed_kms: float
    mach_number: float
    gamma_eq: float
    steepening_freq_ghz: float
    b_cmb_ug: float
    b_opt_ug: float
    is_subsonic: bool
    is_ic_dominated: bool


def _is_bool_like(value: Any) -> bool:
    """Return ``True`` for Python ``bool`` and NumPy ``bool_`` scalars."""
    return isinstance(value, bool) or type(value).__name__ == "bool_"


def _validate_real(value: Any, name: str) -> float:
    """Validate that ``value`` is a finite real ``int`` or ``float`` (not bool)."""
    if _is_bool_like(value) or not isinstance(value, (int, float)):
        raise ValueError(f"{name} must be a finite real number, got {type(value).__name__}")
    out = float(value)
    if not math.isfinite(out):
        raise ValueError(f"{name} must be finite, got {value!r}")
    return out


def _validate_positive(value: Any, name: str) -> float:
    """Validate that ``value`` is a finite, strictly positive real number."""
    out = _validate_real(value, name)
    if out <= 0.0:
        raise ValueError(f"{name} must be strictly positive, got {value!r}")
    return out


def _validate_non_negative(value: Any, name: str) -> float:
    """Validate that ``value`` is a finite, non-negative real number."""
    out = _validate_real(value, name)
    if out < 0.0:
        raise ValueError(f"{name} must be non-negative, got {value!r}")
    return out


def _require_finite_result(value: float, label: str) -> float:
    """Ensure a computed floating-point result did not overflow to inf/nan."""
    if not math.isfinite(value):
        raise ValueError(f"{label} overflowed to a non-finite float64 value")
    return value


def _cmb_energy_density_erg_cm3(redshift: float, t_cmb0_k: float) -> float:
    """Compute CMB radiation energy density :math:`u_{\\mathrm{CMB}}(z)` [erg cm^-3]."""
    try:
        t_z = t_cmb0_k * (1.0 + redshift)
        u_cmb = A_RAD_CGS * math.pow(t_z, 4)
    except OverflowError as exc:
        raise ValueError("CMB energy density overflowed float64") from exc
    return _require_finite_result(u_cmb, "u_cmb")


def _magnetic_energy_density_erg_cm3(b_ug: float) -> float:
    """Compute magnetic field energy density :math:`u_B = B^2 / (8\\pi)` [erg cm^-3]."""
    b_gauss = b_ug * UG_TO_G
    u_b = (b_gauss * b_gauss) / (8.0 * math.pi)
    return _require_finite_result(u_b, "u_b")


def cmb_equivalent_b_field_ug(
    redshift: float = 0.0,
    *,
    t_cmb0_k: float = DEFAULT_T_CMB0_K,
) -> float:
    """Compute the CMB equivalent magnetic field :math:`B_{\\mathrm{CMB}}(z)` in :math:`\\mu\\mathrm{G}`.

    Defined such that :math:`B_{\\mathrm{CMB}}(z)^2 / (8\\pi) = u_{\\mathrm{CMB}}(z)
    = a_{\\mathrm{rad}} T_{\\mathrm{CMB},0}^4 (1 + z)^4` (Brunetti & Jones 2014):

    .. math::

        B_{\\mathrm{CMB}}(z) = \\sqrt{8\\pi a_{\\mathrm{rad}}}\\,T_{\\mathrm{CMB},0}^2 (1 + z)^2
        \\approx 3.24\\,\\mu\\mathrm{G}\\,(1 + z)^2

    Parameters
    ----------
    redshift : float, optional
        Cosmological redshift :math:`z \\ge 0`. Defaults to ``0.0``.
    t_cmb0_k : float, optional
        Present-day CMB monopole temperature :math:`T_{\\mathrm{CMB},0}` in K.
        Defaults to ``2.72548`` K (Fixsen 2009).

    Returns
    -------
    float
        CMB equivalent magnetic field strength in :math:`\\mu\\mathrm{G}`.
    """
    z = _validate_non_negative(redshift, "redshift")
    t0 = _validate_positive(t_cmb0_k, "t_cmb0_k")
    try:
        one_plus_z = 1.0 + z
        b_cmb_g = math.sqrt(8.0 * math.pi * A_RAD_CGS) * (t0 * t0) * (one_plus_z * one_plus_z)
        b_cmb_ug = b_cmb_g / UG_TO_G
    except OverflowError as exc:
        raise ValueError("cmb_equivalent_b_field_ug overflowed float64") from exc
    return _require_finite_result(b_cmb_ug, "cmb_equivalent_b_field_ug")


def fermi2_reacceleration_time_myr(
    v_turb_kms: float,
    mfp_kpc: float,
    *,
    efficiency_eta: float = 1.0,
) -> float:
    """Compute second-order Fermi / TTD stochastic re-acceleration timescale [Myr].

    In stochastic second-order Fermi acceleration (Fermi 1949; Petrosian 2001)
    and compressible transit-time-damping (TTD) re-acceleration in galaxy
    clusters (Brunetti & Lazarian 2007, 2011; Brunetti & Jones 2014), the
    momentum-space diffusion timescale scales inversely with the square of the
    turbulent velocity and linearly with the effective particle mean free path:

    .. math::

        \\tau_{\\mathrm{acc}} = \\frac{3\\,c\\,\\ell_{\\mathrm{mfp}}}{4\\,\\eta\\,v_{\\mathrm{turb}}^2}

    For canonical merging-cluster ICM parameters
    (:math:`v_{\\mathrm{turb}} = 300\\,\\mathrm{km\\,s}^{-1}`,
    :math:`\\ell_{\\mathrm{mfp}} = 0.1\\,\\mathrm{kpc}`, :math:`\\eta = 1`),
    :math:`\\tau_{\\mathrm{acc}} \\approx 244\\,\\mathrm{Myr}`.

    Parameters
    ----------
    v_turb_kms : float
        Turbulent velocity :math:`v_{\\mathrm{turb}}` in :math:`\\mathrm{km\\,s}^{-1}`.
        Must be finite and strictly positive.
    mfp_kpc : float
        Effective particle scattering mean free path :math:`\\ell_{\\mathrm{mfp}}`
        in kpc. Must be finite and strictly positive.
    efficiency_eta : float, optional
        Dimensionless re-acceleration efficiency factor :math:`\\eta > 0`
        (encoding wave-particle coupling / TTD damping efficiency).
        Defaults to ``1.0``.

    Returns
    -------
    float
        Second-order Fermi re-acceleration timescale :math:`\\tau_{\\mathrm{acc}}`
        in Myr.
    """
    v_kms = _validate_positive(v_turb_kms, "v_turb_kms")
    ell_kpc = _validate_positive(mfp_kpc, "mfp_kpc")
    eta = _validate_positive(efficiency_eta, "efficiency_eta")

    v_cm_s = v_kms * KM_S_TO_CM_S
    ell_cm = ell_kpc * KPC_CM
    denom = 4.0 * eta * v_cm_s * v_cm_s
    if denom == 0.0 or not math.isfinite(denom):
        raise ValueError("fermi2_reacceleration_time_myr denominator underflowed or overflowed")
    tau_s = (3.0 * C_CM_S * ell_cm) / denom
    tau_myr = tau_s / MYR_S
    return _require_finite_result(tau_myr, "fermi2_reacceleration_time_myr")


def radiative_cooling_time_myr(
    gamma_e: float,
    b_ug: float,
    *,
    redshift: float = 0.0,
    t_cmb0_k: float = DEFAULT_T_CMB0_K,
) -> float:
    """Compute combined synchrotron + CMB inverse-Compton cooling timescale [Myr].

    Evaluates the exact Thomson-regime radiative energy-loss timescale for an
    ultra-relativistic electron with Lorentz factor :math:`\\gamma_e` in a
    magnetic field :math:`B` and CMB radiation field at redshift :math:`z`
    (Brunetti & Jones 2014):

    .. math::

        t_{\\mathrm{cool}}(\\gamma_e) =
        \\frac{3 m_e c}{4 \\sigma_T \\gamma_e \\left(u_B + u_{\\mathrm{CMB}}(z)\\right)}

    Parameters
    ----------
    gamma_e : float
        Electron Lorentz factor :math:`\\gamma_e > 0`.
    b_ug : float
        Magnetic field strength :math:`B` in :math:`\\mu\\mathrm{G}` (strictly positive).
    redshift : float, optional
        Cosmological redshift :math:`z \\ge 0`. Defaults to ``0.0``.
    t_cmb0_k : float, optional
        Present-day CMB monopole temperature [K]. Defaults to ``2.72548`` K.

    Returns
    -------
    float
        Combined radiative cooling timescale :math:`t_{\\mathrm{cool}}` in Myr.
    """
    gamma = _validate_positive(gamma_e, "gamma_e")
    b_val = _validate_positive(b_ug, "b_ug")
    z = _validate_non_negative(redshift, "redshift")
    t0 = _validate_positive(t_cmb0_k, "t_cmb0_k")

    u_tot = _magnetic_energy_density_erg_cm3(b_val) + _cmb_energy_density_erg_cm3(z, t0)
    denom = gamma * u_tot * MYR_S
    if denom == 0.0 or not math.isfinite(denom):
        raise ValueError("radiative_cooling_time_myr denominator underflowed or overflowed")
    t_cool_myr = _RADIATIVE_PREFACTOR_CGS / denom
    return _require_finite_result(t_cool_myr, "radiative_cooling_time_myr")


def reacceleration_equilibrium_gamma(
    tau_acc_myr: float,
    b_ug: float,
    *,
    redshift: float = 0.0,
    t_cmb0_k: float = DEFAULT_T_CMB0_K,
) -> float:
    """Compute equilibrium electron Lorentz factor :math:`\\gamma_{\\mathrm{eq}}`.

    Determines the maximum/equilibrium Lorentz factor where combined synchrotron
    and CMB inverse-Compton radiative cooling balances stochastic
    re-acceleration (:math:`t_{\\mathrm{cool}}(\\gamma_{\\mathrm{eq}}) = \\tau_{\\mathrm{acc}}`,
    Brunetti & Lazarian 2007; Cassano et al. 2010; Brunetti & Jones 2014):

    .. math::

        \\gamma_{\\mathrm{eq}} =
        \\frac{3 m_e c}{4 \\sigma_T \\left(u_B + u_{\\mathrm{CMB}}(z)\\right) \\tau_{\\mathrm{acc}}}

    At high redshift where :math:`u_{\\mathrm{CMB}}(z) \\gg u_B`,
    :math:`\\gamma_{\\mathrm{eq}} \\propto (1 + z)^{-4}`.

    Parameters
    ----------
    tau_acc_myr : float
        Stochastic re-acceleration timescale :math:`\\tau_{\\mathrm{acc}}` in Myr
        (strictly positive).
    b_ug : float
        Magnetic field strength :math:`B` in :math:`\\mu\\mathrm{G}` (strictly positive).
    redshift : float, optional
        Cosmological redshift :math:`z \\ge 0`. Defaults to ``0.0``.
    t_cmb0_k : float, optional
        Present-day CMB monopole temperature [K]. Defaults to ``2.72548`` K.

    Returns
    -------
    float
        Equilibrium electron Lorentz factor :math:`\\gamma_{\\mathrm{eq}}`.
    """
    tau_myr = _validate_positive(tau_acc_myr, "tau_acc_myr")
    b_val = _validate_positive(b_ug, "b_ug")
    z = _validate_non_negative(redshift, "redshift")
    t0 = _validate_positive(t_cmb0_k, "t_cmb0_k")

    u_tot = _magnetic_energy_density_erg_cm3(b_val) + _cmb_energy_density_erg_cm3(z, t0)
    tau_s = tau_myr * MYR_S
    denom = u_tot * tau_s
    if denom == 0.0 or not math.isfinite(denom):
        raise ValueError("reacceleration_equilibrium_gamma denominator underflowed or overflowed")
    gamma_eq = _RADIATIVE_PREFACTOR_CGS / denom
    return _require_finite_result(gamma_eq, "reacceleration_equilibrium_gamma")


def radio_halo_steepening_freq_ghz(
    gamma_eq: float,
    b_ug: float,
    *,
    redshift: float = 0.0,
    xi_factor: float = DEFAULT_XI_FACTOR,
) -> float:
    """Compute observed radio-halo synchrotron steepening/cutoff frequency [GHz].

    Following Cassano et al. (2010) and Brunetti & Jones (2014), the observed
    synchrotron steepening frequency produced by a turbulent re-acceleration
    electron population with equilibrium Lorentz factor :math:`\\gamma_{\\mathrm{eq}}`
    is:

    .. math::

        \\nu_s = \\frac{\\xi\\,\\nu_c(\\gamma_{\\mathrm{eq}}, B)}{1 + z},
        \\qquad
        \\nu_c(\\gamma_{\\mathrm{eq}}, B) = \\frac{3 e B}{4\\pi m_e c}\\,\\gamma_{\\mathrm{eq}}^2

    so that :math:`\\nu_s \\propto B \\gamma_{\\mathrm{eq}}^2 / (1 + z)`.

    Parameters
    ----------
    gamma_eq : float
        Equilibrium electron Lorentz factor :math:`\\gamma_{\\mathrm{eq}} > 0`.
    b_ug : float
        Magnetic field strength :math:`B` in :math:`\\mu\\mathrm{G}` (strictly positive).
    redshift : float, optional
        Cosmological redshift :math:`z \\ge 0`. Defaults to ``0.0``.
    xi_factor : float, optional
        Dimensionless spectral-shape factor :math:`\\xi > 0` relating the
        observed steepening frequency to the critical frequency at
        :math:`\\gamma_{\\mathrm{eq}}`. Defaults to ``7.0`` (Cassano et al. 2010).

    Returns
    -------
    float
        Observed synchrotron steepening/cutoff frequency :math:`\\nu_s` in GHz.
    """
    gamma = _validate_positive(gamma_eq, "gamma_eq")
    b_val = _validate_positive(b_ug, "b_ug")
    z = _validate_non_negative(redshift, "redshift")
    xi = _validate_positive(xi_factor, "xi_factor")

    b_gauss = b_val * UG_TO_G
    nu_c_ghz = (_SYNCHROTRON_PREFACTOR_HZ_PER_G * b_gauss / GHZ_HZ) * (gamma * gamma)
    nu_s_ghz = (xi * nu_c_ghz) / (1.0 + z)
    return _require_finite_result(nu_s_ghz, "radio_halo_steepening_freq_ghz")


def optimal_bfield_for_max_cutoff_ug(
    redshift: float = 0.0,
    *,
    t_cmb0_k: float = DEFAULT_T_CMB0_K,
) -> float:
    """Compute magnetic field :math:`B_{\\mathrm{opt}}(z)` maximizing :math:`\\nu_s` [:math:`\\mu\\mathrm{G}`].

    For fixed re-acceleration timescale :math:`\\tau_{\\mathrm{acc}}` and redshift
    :math:`z`, :math:`\\gamma_{\\mathrm{eq}} \\propto (B^2 + B_{\\mathrm{CMB}}(z)^2)^{-1}`,
    so the synchrotron steepening frequency scales as:

    .. math::

        \\nu_s(B) \\propto \\frac{B}{\\left(B^2 + B_{\\mathrm{CMB}}(z)^2\\right)^2}

    Setting :math:`d\\nu_s / dB = 0` yields the unique global maximum
    (Cassano et al. 2010; Brunetti & Jones 2014):

    .. math::

        B_{\\mathrm{opt}}(z) = \\frac{B_{\\mathrm{CMB}}(z)}{\\sqrt{3}}
        \\approx 1.87\\,\\mu\\mathrm{G}\\,(1 + z)^2

    Parameters
    ----------
    redshift : float, optional
        Cosmological redshift :math:`z \\ge 0`. Defaults to ``0.0``.
    t_cmb0_k : float, optional
        Present-day CMB monopole temperature [K]. Defaults to ``2.72548`` K.

    Returns
    -------
    float
        Optimal magnetic field strength :math:`B_{\\mathrm{opt}}(z)` in
        :math:`\\mu\\mathrm{G}`.
    """
    b_cmb = cmb_equivalent_b_field_ug(redshift, t_cmb0_k=t_cmb0_k)
    return b_cmb / math.sqrt(3.0)


def turbulent_eddy_turnover_time_myr(scale_kpc: float, v_turb_kms: float) -> float:
    """Compute turbulent eddy turnover timescale :math:`t_{\\mathrm{eddy}} = L / v_{\\mathrm{turb}}` [Myr].

    Parameters
    ----------
    scale_kpc : float
        Turbulent eddy / injection length scale :math:`L` in kpc (strictly positive).
    v_turb_kms : float
        Turbulent velocity :math:`v_{\\mathrm{turb}}` in :math:`\\mathrm{km\\,s}^{-1}`
        (strictly positive).

    Returns
    -------
    float
        Eddy turnover timescale :math:`t_{\\mathrm{eddy}}` in Myr.
    """
    length_kpc = _validate_positive(scale_kpc, "scale_kpc")
    v_kms = _validate_positive(v_turb_kms, "v_turb_kms")

    length_cm = length_kpc * KPC_CM
    v_cm_s = v_kms * KM_S_TO_CM_S
    t_eddy_myr = (length_cm / v_cm_s) / MYR_S
    return _require_finite_result(t_eddy_myr, "turbulent_eddy_turnover_time_myr")


def icm_sound_speed_kms(
    temp_kev: float,
    *,
    mu: float = DEFAULT_MU,
    gamma_ad: float = DEFAULT_GAMMA_AD,
) -> float:
    """Compute the ICM adiabatic sound speed :math:`c_s` in :math:`\\mathrm{km\\,s}^{-1}`.

    .. math::

        c_s = \\sqrt{\\frac{\\gamma_{\\mathrm{ad}}\\,k_B T}{\\mu\\,m_p}}

    Parameters
    ----------
    temp_kev : float
        ICM thermal temperature :math:`k_B T` in keV (strictly positive).
    mu : float, optional
        Mean molecular weight per particle. Defaults to ``0.59``.
    gamma_ad : float, optional
        Adiabatic index :math:`\\gamma_{\\mathrm{ad}}`. Defaults to ``5/3``.

    Returns
    -------
    float
        Adiabatic sound speed :math:`c_s` in :math:`\\mathrm{km\\,s}^{-1}`.
    """
    t_kev = _validate_positive(temp_kev, "temp_kev")
    mu_val = _validate_positive(mu, "mu")
    g_ad = _validate_positive(gamma_ad, "gamma_ad")

    kt_erg = t_kev * KEV_ERG
    cs_cm_s = math.sqrt((g_ad * kt_erg) / (mu_val * M_P_G))
    cs_kms = cs_cm_s / KM_S_TO_CM_S
    return _require_finite_result(cs_kms, "icm_sound_speed_kms")


def turbulent_mach_number(
    v_turb_kms: float,
    temp_kev: float,
    *,
    mu: float = DEFAULT_MU,
    gamma_ad: float = DEFAULT_GAMMA_AD,
) -> float:
    """Compute the ICM turbulent sonic Mach number :math:`\\mathcal{M}_t = v_{\\mathrm{turb}} / c_s`.

    Parameters
    ----------
    v_turb_kms : float
        Turbulent velocity :math:`v_{\\mathrm{turb}}` in :math:`\\mathrm{km\\,s}^{-1}`
        (strictly positive).
    temp_kev : float
        ICM thermal temperature :math:`k_B T` in keV (strictly positive).
    mu : float, optional
        Mean molecular weight per particle. Defaults to ``0.59``.
    gamma_ad : float, optional
        Adiabatic index :math:`\\gamma_{\\mathrm{ad}}`. Defaults to ``5/3``.

    Returns
    -------
    float
        Dimensionless turbulent sonic Mach number :math:`\\mathcal{M}_t`.
    """
    v_kms = _validate_positive(v_turb_kms, "v_turb_kms")
    cs_kms = icm_sound_speed_kms(temp_kev, mu=mu, gamma_ad=gamma_ad)
    mach = v_kms / cs_kms
    return _require_finite_result(mach, "turbulent_mach_number")


def evaluate_fermi2_reacceleration(
    v_turb_kms: float,
    mfp_kpc: float,
    b_ug: float,
    *,
    scale_kpc: float = 300.0,
    temp_kev: float = 8.0,
    redshift: float = 0.0,
    efficiency_eta: float = 1.0,
    xi_factor: float = DEFAULT_XI_FACTOR,
    t_cmb0_k: float = DEFAULT_T_CMB0_K,
    mu: float = DEFAULT_MU,
    gamma_ad: float = DEFAULT_GAMMA_AD,
) -> Fermi2ReaccelerationState:
    """Evaluate the complete second-order Fermi turbulent re-acceleration state.

    Combines stochastic re-acceleration timescale, eddy turnover timescale,
    turbulent Mach number, radiative equilibrium Lorentz factor, observed
    radio-halo steepening frequency, and optimal magnetic field into a frozen
    :class:`Fermi2ReaccelerationState`.

    Parameters
    ----------
    v_turb_kms : float
        Turbulent velocity in :math:`\\mathrm{km\\,s}^{-1}`.
    mfp_kpc : float
        Effective particle scattering mean free path in kpc.
    b_ug : float
        ICM magnetic field strength in :math:`\\mu\\mathrm{G}`.
    scale_kpc : float, optional
        Turbulent injection scale in kpc. Defaults to ``300.0``.
    temp_kev : float, optional
        ICM temperature in keV. Defaults to ``8.0``.
    redshift : float, optional
        Cosmological redshift :math:`z \\ge 0`. Defaults to ``0.0``.
    efficiency_eta : float, optional
        Re-acceleration efficiency factor. Defaults to ``1.0``.
    xi_factor : float, optional
        Steepening frequency factor :math:`\\xi`. Defaults to ``7.0``.
    t_cmb0_k : float, optional
        Present-day CMB temperature [K]. Defaults to ``2.72548``.
    mu : float, optional
        ICM mean molecular weight. Defaults to ``0.59``.
    gamma_ad : float, optional
        ICM adiabatic index. Defaults to ``5/3``.

    Returns
    -------
    Fermi2ReaccelerationState
        Frozen dataclass summarizing the turbulent re-acceleration model.
    """
    b_val = _validate_positive(b_ug, "b_ug")
    tau_acc = fermi2_reacceleration_time_myr(
        v_turb_kms,
        mfp_kpc,
        efficiency_eta=efficiency_eta,
    )
    t_eddy = turbulent_eddy_turnover_time_myr(scale_kpc, v_turb_kms)
    cs_kms = icm_sound_speed_kms(temp_kev, mu=mu, gamma_ad=gamma_ad)
    mach = turbulent_mach_number(v_turb_kms, temp_kev, mu=mu, gamma_ad=gamma_ad)
    gamma_eq = reacceleration_equilibrium_gamma(
        tau_acc,
        b_val,
        redshift=redshift,
        t_cmb0_k=t_cmb0_k,
    )
    nu_s = radio_halo_steepening_freq_ghz(
        gamma_eq,
        b_val,
        redshift=redshift,
        xi_factor=xi_factor,
    )
    b_cmb = cmb_equivalent_b_field_ug(redshift, t_cmb0_k=t_cmb0_k)
    b_opt = optimal_bfield_for_max_cutoff_ug(redshift, t_cmb0_k=t_cmb0_k)

    return Fermi2ReaccelerationState(
        tau_acc_myr=tau_acc,
        t_eddy_myr=t_eddy,
        sound_speed_kms=cs_kms,
        mach_number=mach,
        gamma_eq=gamma_eq,
        steepening_freq_ghz=nu_s,
        b_cmb_ug=b_cmb,
        b_opt_ug=b_opt,
        is_subsonic=mach < 1.0,
        is_ic_dominated=b_val < b_cmb,
    )
