"""Pure-Python synchrotron and inverse-Compton (IC-CMB) radio-halo physics.

Zero-dependency, offline utilities for computing relativistic electron
synchrotron critical frequencies, cosmic microwave background (CMB) equivalent
magnetic field strengths, IC-CMB-to-synchrotron radiative loss ratios, combined
synchrotron + IC-CMB radiative cooling timescales, Thomson-regime
inverse-Compton scattered photon energies, and optically thin synchrotron
spectral indices without requiring ``astropy`` or ``scipy``.

All physical constants follow CODATA 2018 / SI 2019 exact Gaussian CGS values
and IAU Julian year definitions.

References
----------
- Rybicki, G. B., & Lightman, A. P. (1979), *Radiative Processes in
  Astrophysics*, Wiley (Ch. 6 synchrotron radiation, Ch. 7 Compton scattering).
- Brunetti, G., & Jones, T. W. (2014), IJMPD, 23, 1430007 (cosmic rays in
  galaxy clusters and non-thermal radio halos / IC-CMB cooling).
- Fixsen, D. J. (2009), ApJ, 707, 916 (CMB monopole temperature
  :math:`T_0 = 2.7255\\,\\mathrm{K}`).
"""

from __future__ import annotations

import math
import numbers
from typing import Any

__all__ = [
    "A_RAD_CGS",
    "C_CM_S",
    "E_CHARGE_ESU",
    "GHZ_HZ",
    "H_ERG_S",
    "JULIAN_YEAR_S",
    "K_B_ERG_K",
    "M_E_G",
    "MYR_S",
    "SIGMA_T_CM2",
    "T_CMB_0_K",
    "UG_TO_G",
    "cmb_equivalent_b_field_ug",
    "combined_radiative_cooling_myr",
    "ic_cmb_to_synchrotron_ratio",
    "synchrotron_critical_freq_ghz",
    "synchrotron_spectral_index_from_p",
    "thomson_ic_scattered_energy_ev",
]

#: Exact speed of light in vacuum [cm s^-1] (SI 2019 / CODATA 2018).
C_CM_S: float = 2.997_924_58e10

#: Exact Planck constant in CGS [erg s] (SI 2019 / CODATA 2018).
H_ERG_S: float = 6.626_070_15e-27

#: Exact Boltzmann constant in CGS [erg K^-1] (SI 2019 / CODATA 2018).
K_B_ERG_K: float = 1.380_649e-16

#: Elementary charge in Gaussian CGS electrostatic units [statC = esu] (SI 2019 / CODATA 2018).
E_CHARGE_ESU: float = 1.602_176_634e-19 * C_CM_S * 0.1

#: Electron rest mass [g] (CODATA 2018).
M_E_G: float = 9.109_383_7015e-28

#: Thomson scattering cross section [cm^2] (CODATA 2018).
SIGMA_T_CM2: float = 6.652_458_7321e-25

#: Radiation density constant a_rad = 8 pi^5 k_B^4 / (15 c^3 h^3) [erg cm^-3 K^-4].
A_RAD_CGS: float = (
    8.0 * math.pow(math.pi, 5) * math.pow(K_B_ERG_K, 4)
) / (15.0 * math.pow(C_CM_S, 3) * math.pow(H_ERG_S, 3))

#: Default present-day (z = 0) CMB monopole temperature [K] (Fixsen 2009).
T_CMB_0_K: float = 2.7255

#: Conversion factor from microgauss to gauss [G uG^-1].
UG_TO_G: float = 1.0e-6

#: Conversion factor from gigahertz to hertz [Hz GHz^-1].
GHZ_HZ: float = 1.0e9

#: Exact Julian year [s] (365.25 * 86400 s).
JULIAN_YEAR_S: float = 365.25 * 86_400.0

#: Megayear [s] (10^6 Julian years).
MYR_S: float = 1.0e6 * JULIAN_YEAR_S

#: Minimum electron power-law index for convergence of the optically thin
#: synchrotron emissivity integral (Rybicki & Lightman 1979, Eq. 6.36).
_MIN_ELECTRON_INDEX_P: float = 1.0 / 3.0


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


def _validate_lorentz_factor(value: float, name: str = "gamma_e") -> float:
    out = _require_finite_float(value, name)
    if out < 1.0:
        raise ValueError(f"{name} must be >= 1.0, got {value!r}")
    return out


def _require_finite_result(value: float, label: str) -> float:
    if not math.isfinite(value):
        raise ValueError(f"{label} overflowed to a non-finite float64 value")
    return value


def synchrotron_critical_freq_ghz(
    gamma_e: float,
    b_ug: float,
    *,
    pitch_angle_deg: float = 90.0,
) -> float:
    """Synchrotron critical frequency :math:`\\nu_c` in gigahertz (GHz).

    Computes (Rybicki & Lightman 1979, Eq. 6.17c):

    .. math::

        \\nu_c = \\frac{3 e B \\sin\\alpha}{4\\pi m_e c} \\gamma_e^2

    For :math:`\\gamma_e = 10^4`, :math:`B = 1\\,\\mu\\mathrm{G}`, and
    :math:`\\alpha = 90^\\circ`, :math:`\\nu_c \\approx 0.420\\,\\mathrm{GHz}`.

    Parameters
    ----------
    gamma_e : float
        Electron Lorentz factor (:math:`\\ge 1`).
    b_ug : float
        Magnetic field strength in microgauss (:math:`\\mu\\mathrm{G}`, :math:`\\ge 0`).
    pitch_angle_deg : float, optional
        Pitch angle :math:`\\alpha` between the electron velocity and magnetic
        field in degrees, in :math:`[0, 180]`. Defaults to ``90.0``.

    Returns
    -------
    float
        Synchrotron critical frequency in GHz.
    """
    gamma = _validate_lorentz_factor(gamma_e, "gamma_e")
    b_val = _validate_non_negative(b_ug, "b_ug")
    pitch = _require_finite_float(pitch_angle_deg, "pitch_angle_deg")
    if pitch < 0.0 or pitch > 180.0:
        raise ValueError(f"pitch_angle_deg must be in [0, 180], got {pitch_angle_deg!r}")

    if b_val == 0.0 or pitch == 0.0 or pitch == 180.0:
        return 0.0

    sin_alpha = math.sin(math.radians(pitch))
    b_g = b_val * UG_TO_G
    nu_ghz = (
        (3.0 * E_CHARGE_ESU * b_g * sin_alpha)
        / (4.0 * math.pi * M_E_G * C_CM_S * GHZ_HZ)
        * (gamma * gamma)
    )
    return _require_finite_result(nu_ghz, "synchrotron_critical_freq_ghz")


def cmb_equivalent_b_field_ug(
    redshift: float,
    *,
    t0_k: float = T_CMB_0_K,
) -> float:
    """CMB equivalent magnetic field :math:`B_{\\mathrm{CMB}}(z)` in :math:`\\mu\\mathrm{G}`.

    Defined such that :math:`B_{\\mathrm{CMB}}^2 / (8\\pi)` equals the CMB
    photon energy density :math:`u_{\\mathrm{CMB}}(z) = a_{\\mathrm{rad}} T_0^4 (1+z)^4`
    (Brunetti & Jones 2014):

    .. math::

        B_{\\mathrm{CMB}}(z) = \\sqrt{8\\pi a_{\\mathrm{rad}} T_0^4}\\,(1 + z)^2
        \\approx 3.24\\,\\mu\\mathrm{G}\\,(1 + z)^2

    Parameters
    ----------
    redshift : float
        Cosmological redshift :math:`z` (:math:`\\ge 0`).
    t0_k : float, optional
        Present-day CMB temperature :math:`T_0` in kelvin (:math:`> 0`).
        Defaults to ``2.7255`` K (Fixsen 2009).

    Returns
    -------
    float
        Equivalent magnetic field strength in microgauss (:math:`\\mu\\mathrm{G}`).
    """
    z = _validate_non_negative(redshift, "redshift")
    t0 = _validate_positive(t0_k, "t0_k")

    one_plus_z = 1.0 + z
    b_cmb_g = math.sqrt(8.0 * math.pi * A_RAD_CGS) * (t0 * t0) * (one_plus_z * one_plus_z)
    return _require_finite_result(b_cmb_g / UG_TO_G, "cmb_equivalent_b_field_ug")


def ic_cmb_to_synchrotron_ratio(
    b_ug: float,
    redshift: float,
    *,
    t0_k: float = T_CMB_0_K,
) -> float:
    """Ratio of IC-CMB to synchrotron radiative losses :math:`u_{\\mathrm{CMB}}(z) / u_B`.

    In the Thomson regime for an isotropic electron pitch-angle distribution:

    .. math::

        \\frac{P_{\\mathrm{IC,CMB}}}{P_{\\mathrm{sync}}}
        = \\frac{u_{\\mathrm{CMB}}(z)}{u_B}
        = \\left[\\frac{B_{\\mathrm{CMB}}(z)}{B}\\right]^2

    Parameters
    ----------
    b_ug : float
        Magnetic field strength in microgauss (:math:`\\mu\\mathrm{G}`, :math:`> 0`).
    redshift : float
        Cosmological redshift :math:`z` (:math:`\\ge 0`).
    t0_k : float, optional
        Present-day CMB temperature :math:`T_0` in kelvin (:math:`> 0`).
        Defaults to ``2.7255`` K.

    Returns
    -------
    float
        Dimensionless IC-CMB-to-synchrotron radiative loss ratio.
    """
    b_val = _validate_positive(b_ug, "b_ug")
    b_cmb_ug = cmb_equivalent_b_field_ug(redshift, t0_k=t0_k)
    ratio = b_cmb_ug / b_val
    return _require_finite_result(ratio * ratio, "ic_cmb_to_synchrotron_ratio")


def combined_radiative_cooling_myr(
    gamma_e: float,
    b_ug: float,
    redshift: float,
    *,
    t0_k: float = T_CMB_0_K,
) -> float:
    """Combined synchrotron + IC-CMB radiative cooling timescale in Myr.

    Computes the pitch-angle-averaged radiative cooling time
    :math:`t_{\\mathrm{rad}} = \\gamma_e / |\\dot{\\gamma}_e|`
    (Rybicki & Lightman 1979; Brunetti & Jones 2014):

    .. math::

        t_{\\mathrm{rad}} = \\frac{6\\pi m_e c}
        {\\sigma_T \\gamma_e \\left(B^2 + B_{\\mathrm{CMB}}(z)^2\\right)}

    Parameters
    ----------
    gamma_e : float
        Electron Lorentz factor (:math:`\\ge 1`).
    b_ug : float
        Magnetic field strength in microgauss (:math:`\\mu\\mathrm{G}`, :math:`\\ge 0`).
    redshift : float
        Cosmological redshift :math:`z` (:math:`\\ge 0`).
    t0_k : float, optional
        Present-day CMB temperature :math:`T_0` in kelvin (:math:`> 0`).
        Defaults to ``2.7255`` K.

    Returns
    -------
    float
        Combined radiative cooling timescale in Myr.
    """
    gamma = _validate_lorentz_factor(gamma_e, "gamma_e")
    b_val = _validate_non_negative(b_ug, "b_ug")
    b_cmb_ug = cmb_equivalent_b_field_ug(redshift, t0_k=t0_k)

    b_eff_ug = math.hypot(b_val, b_cmb_ug)
    b_eff_g = b_eff_ug * UG_TO_G
    b_eff_sq = b_eff_g * b_eff_g
    if b_eff_sq == 0.0 or not math.isfinite(b_eff_sq):
        raise ValueError("effective magnetic field squared underflowed or overflowed in float64")

    t_rad_s = (6.0 * math.pi * M_E_G * C_CM_S) / (SIGMA_T_CM2 * gamma * b_eff_sq)
    return _require_finite_result(t_rad_s / MYR_S, "combined_radiative_cooling_myr")


def thomson_ic_scattered_energy_ev(
    gamma_e: float,
    seed_photon_ev: float,
) -> float:
    """Mean Thomson-regime inverse-Compton scattered photon energy in eV.

    For isotropic ultrarelativistic electrons scattering an isotropic soft
    photon field in the Thomson limit (:math:`\\gamma_e \\epsilon_0 \\ll m_e c^2`;
    Rybicki & Lightman 1979, Eq. 7.16a):

    .. math::

        \\langle \\epsilon_1 \\rangle = \\frac{4}{3} \\gamma_e^2 \\epsilon_0

    For example, :math:`\\gamma_e = 10^3` electrons upscattering
    :math:`6.3 \\times 10^{-4}\\,\\mathrm{eV}` CMB photons produce
    :math:`\\sim 0.84\\,\\mathrm{keV}` soft X-rays.

    Parameters
    ----------
    gamma_e : float
        Electron Lorentz factor (:math:`\\ge 1`).
    seed_photon_ev : float
        Seed photon energy :math:`\\epsilon_0` in eV (:math:`> 0`).

    Returns
    -------
    float
        Mean scattered photon energy :math:`\\langle \\epsilon_1 \\rangle` in eV.
    """
    gamma = _validate_lorentz_factor(gamma_e, "gamma_e")
    eps_0 = _validate_positive(seed_photon_ev, "seed_photon_ev")
    result = (4.0 / 3.0) * (gamma * gamma) * eps_0
    return _require_finite_result(result, "thomson_ic_scattered_energy_ev")


def synchrotron_spectral_index_from_p(electron_index_p: float) -> float:
    """Optically thin synchrotron spectral index :math:`\\alpha = (p - 1) / 2`.

    Relates a power-law relativistic electron energy distribution
    :math:`N(\\gamma)\\,d\\gamma \\propto \\gamma^{-p}\\,d\\gamma` to the
    optically thin synchrotron flux-density spectrum
    :math:`S_\\nu \\propto \\nu^{-\\alpha}` (Rybicki & Lightman 1979, Eq. 6.22b).

    Parameters
    ----------
    electron_index_p : float
        Electron energy distribution power-law slope :math:`p` (:math:`> 1/3`,
        the convergence bound of the optically thin synchrotron integral).

    Returns
    -------
    float
        Synchrotron spectral index :math:`\\alpha`.
    """
    p = _require_finite_float(electron_index_p, "electron_index_p")
    if p <= _MIN_ELECTRON_INDEX_P:
        raise ValueError(
            "electron_index_p must be > 1/3 for synchrotron integral convergence, "
            f"got {electron_index_p!r}"
        )
    return 0.5 * (p - 1.0)
