"""Pure-Python relativistic cosmic-ray electron synchrotron & inverse-Compton cooling physics.

Zero-dependency, offline utilities for computing relativistic cosmic-ray (CR)
electron synchrotron critical frequencies and their exact Lorentz-factor
inverses, isotropically averaged single-electron synchrotron and Thomson-regime
inverse-Compton (IC) radiative power, combined synchrotron + IC radiative
cooling timescales, magnetic-to-radiation energy-density ratios, spectral
aging break frequencies, and optically-thin synchrotron radio spectral indices
without requiring ``astropy`` or ``scipy``.

All physical constants follow CODATA 2018 / SI 2019 CGS values and IAU
astronomical time definitions.

References
----------
- Rybicki, G. B., & Lightman, A. P. (1979), *Radiative Processes in
  Astrophysics*, Wiley-Interscience (Ch. 6 synchrotron radiation, Eq. 6.7b
  isotropically averaged power and Eq. 6.17c critical frequency
  :math:`\\nu_c = \\frac{3 e B \\sin\\alpha}{4\\pi m_e c}\\gamma^2`; Ch. 7
  Compton scattering, Eq. 7.16a Thomson-regime inverse-Compton power).
- Condon, J. J. (1992), ARA&A, 30, 575 (radio emission from normal galaxies,
  non-thermal synchrotron spectral index :math:`\\alpha \\approx -0.8`,
  equivalent CMB magnetic field :math:`B_{\\rm CMB} \\approx 3.24\\,(1+z)^2\\,\\mu\\mathrm{G}`,
  and relativistic electron radiative lifetimes).
- Lacki, B. C., & Thompson, T. A. (2010), ApJ, 717, 196 (the FIR--radio
  correlation at high redshift, synchrotron vs. inverse-Compton cooling
  competition :math:`u_B / u_{\\rm rad}`, and CR electron calorimetry).
- Longair, M. S. (2011), *High Energy Astrophysics*, 3rd ed., Cambridge
  University Press (Ch. 8 synchrotron radiation and Ch. 9 inverse-Compton
  scattering and electron energy-loss timescales).
- Klein, U., Lisenfeld, U., & Verley, S. (2018), A&A, 611, A55 (radio
  synchrotron spectra of star-forming galaxies, injection vs. radiative
  cooling spectral steepening :math:`\\Delta\\alpha = -0.5`).
"""

from __future__ import annotations

import math
from dataclasses import dataclass
from typing import Any

__all__ = [
    "C_LIGHT_CM_S",
    "CMB_ENERGY_DENSITY_Z0_ERG_CM3",
    "DEFAULT_B_UG",
    "DEFAULT_ELECTRON_INDEX_P",
    "DEFAULT_PITCH_ANGLE_DEG",
    "ELECTRON_CHARGE_ESU",
    "ELECTRON_MASS_G",
    "ELECTRON_REST_ENERGY_ERG",
    "EV_ERG",
    "GEV_ERG",
    "HZ_PER_GHZ",
    "JULIAN_YEAR_S",
    "MYR_S",
    "RADIATION_CONSTANT_A_ERG_CM3_K4",
    "T_CMB_Z0_K",
    "THOMSON_CROSS_SECTION_CM2",
    "UG_TO_GAUSS",
    "CRElectronCoolingParams",
    "CRElectronCoolingSummary",
    "cmb_energy_density_erg_cm3",
    "cr_electron_cooling_summary",
    "electron_gamma_from_synchrotron_freq",
    "equivalent_cmb_bfield_ug",
    "inverse_compton_power_erg_s",
    "magnetic_energy_density_erg_cm3",
    "radiative_cooling_time_myr",
    "synchrotron_cooling_break_freq_ghz",
    "synchrotron_critical_freq_ghz",
    "synchrotron_ic_ratio",
    "synchrotron_power_erg_s",
    "synchrotron_spectral_index_from_p",
]

#: Speed of light in vacuum [cm s^-1] (exact, SI 2019).
C_LIGHT_CM_S: float = 2.997_924_58e10

#: Electron rest mass [g] (CODATA 2018).
ELECTRON_MASS_G: float = 9.109_383_7015e-28

#: Elementary charge in Gaussian CGS [esu = statC = g^(1/2) cm^(3/2) s^-1]
#: (exact from e_SI * c_cm_s / 10, SI 2019).
ELECTRON_CHARGE_ESU: float = 4.803_204_712_570_263e-10

#: Thomson scattering cross-section [cm^2] (CODATA 2018).
THOMSON_CROSS_SECTION_CM2: float = 6.652_458_7321e-25

#: Exact electronvolt in CGS [erg] (SI 2019).
EV_ERG: float = 1.602_176_634e-12

#: Exact gigaelectronvolt in CGS [erg] (10^9 eV).
GEV_ERG: float = 1.0e9 * EV_ERG

#: Electron rest-mass energy m_e c^2 [erg].
ELECTRON_REST_ENERGY_ERG: float = ELECTRON_MASS_G * C_LIGHT_CM_S * C_LIGHT_CM_S

#: Exact Julian year [s] (365.25 * 86400 s, IAU).
JULIAN_YEAR_S: float = 31_557_600.0

#: Megayear [s] (10^6 Julian years).
MYR_S: float = 1.0e6 * JULIAN_YEAR_S

#: Radiation density constant a = 4 sigma_SB / c [erg cm^-3 K^-4] (CODATA 2018).
RADIATION_CONSTANT_A_ERG_CM3_K4: float = 7.565_733_250_033_928e-15

#: Present-day CMB temperature T_CMB(z=0) [K] (Fixsen 2009, ApJ 707, 916).
T_CMB_Z0_K: float = 2.7255

#: Present-day CMB radiation energy density u_CMB(z=0) = a T_CMB^4 [erg cm^-3].
CMB_ENERGY_DENSITY_Z0_ERG_CM3: float = RADIATION_CONSTANT_A_ERG_CM3_K4 * (T_CMB_Z0_K**4)

#: Microgauss to Gauss conversion factor [G uG^-1].
UG_TO_GAUSS: float = 1.0e-6

#: Hertz per gigahertz [Hz GHz^-1].
HZ_PER_GHZ: float = 1.0e9

#: Canonical ISM magnetic field strength for star-forming galaxies [uG].
DEFAULT_B_UG: float = 10.0

#: Canonical injected CR electron power-law index p (dN/dE ~ E^-p), yielding
#: optically-thin synchrotron spectral index alpha = -(p - 1)/2 = -0.8
#: (Condon 1992; Klein, Lisenfeld & Verley 2018).
DEFAULT_ELECTRON_INDEX_P: float = 2.6

#: Default electron pitch angle [deg] (perpendicular to magnetic field).
DEFAULT_PITCH_ANGLE_DEG: float = 90.0

#: Synchrotron critical-frequency prefactor 3 e / (4 pi m_e c) [Hz G^-1].
_SYNCHROTRON_NU_C_PREFACTOR_HZ_PER_G: float = (3.0 * ELECTRON_CHARGE_ESU) / (
    4.0 * math.pi * ELECTRON_MASS_G * C_LIGHT_CM_S
)

#: Radiative power prefactor (4/3) sigma_T c [cm^3 s^-1].
_RADIATIVE_POWER_PREFACTOR_CM3_S: float = (4.0 / 3.0) * THOMSON_CROSS_SECTION_CM2 * C_LIGHT_CM_S

#: Relativistic cooling-time prefactor 3 m_e c / (4 sigma_T) [erg cm^-3 s].
_COOLING_TIME_PREFACTOR_ERG_CM3_S: float = (3.0 * ELECTRON_MASS_G * C_LIGHT_CM_S) / (4.0 * THOMSON_CROSS_SECTION_CM2)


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


def _validate_lorentz_gamma(value: float, *, strict_gt_one: bool = False) -> float:
    out = _require_finite_float(value, "lorentz_gamma")
    if strict_gt_one:
        if out <= 1.0:
            raise ValueError(f"lorentz_gamma must be strictly greater than 1.0, got {value!r}")
    else:
        if out < 1.0:
            raise ValueError(f"lorentz_gamma must be >= 1.0, got {value!r}")
    return out


def _validate_pitch_angle_deg(value: float) -> float:
    out = _require_finite_float(value, "pitch_angle_deg")
    if not (0.0 < out <= 90.0):
        raise ValueError(f"pitch_angle_deg must be in (0, 90], got {value!r}")
    return out


@dataclass(frozen=True)
class CRElectronCoolingParams:
    """Environment and population parameters for CR electron radiative cooling.

    Attributes
    ----------
    b_ug : float
        Magnetic field strength :math:`B` [:math:`\\mu\\mathrm{G}`], strictly
        positive (default ``10.0``).
    u_rad_erg_cm3 : float
        Total ambient radiation energy density :math:`u_{\\mathrm{rad}}`
        [:math:`\\mathrm{erg\\,cm^{-3}}`], non-negative (default
        :math:`u_{\\mathrm{CMB}}(z=0) \\approx 4.175 \\times 10^{-13}`).
    electron_index_p : float
        Injected power-law CR electron energy spectral index :math:`p`
        (:math:`dN/dE \\propto E^{-p}`), strictly positive (default ``2.6``).
    pitch_angle_deg : float
        Pitch angle :math:`\\alpha` between the electron velocity and the
        magnetic field [deg], in ``(0, 90]`` (default ``90.0``).
    """

    b_ug: float = DEFAULT_B_UG
    u_rad_erg_cm3: float = CMB_ENERGY_DENSITY_Z0_ERG_CM3
    electron_index_p: float = DEFAULT_ELECTRON_INDEX_P
    pitch_angle_deg: float = DEFAULT_PITCH_ANGLE_DEG

    def __post_init__(self) -> None:
        object.__setattr__(self, "b_ug", _validate_positive(self.b_ug, "b_ug"))
        object.__setattr__(
            self,
            "u_rad_erg_cm3",
            _validate_non_negative(self.u_rad_erg_cm3, "u_rad_erg_cm3"),
        )
        object.__setattr__(
            self,
            "electron_index_p",
            _validate_positive(self.electron_index_p, "electron_index_p"),
        )
        object.__setattr__(
            self,
            "pitch_angle_deg",
            _validate_pitch_angle_deg(self.pitch_angle_deg),
        )


@dataclass(frozen=True)
class CRElectronCoolingSummary:
    """Summary of synchrotron and inverse-Compton cooling for a CR electron.

    Attributes
    ----------
    lorentz_gamma : float
        Electron Lorentz factor :math:`\\gamma > 1`.
    electron_energy_gev : float
        Total relativistic electron energy :math:`\\gamma m_e c^2` [GeV].
    b_ug : float
        Magnetic field strength [:math:`\\mu\\mathrm{G}`].
    u_b_erg_cm3 : float
        Magnetic field energy density :math:`u_B = B^2 / (8\\pi)`
        [:math:`\\mathrm{erg\\,cm^{-3}}`].
    u_rad_erg_cm3 : float
        Ambient radiation energy density :math:`u_{\\mathrm{rad}}`
        [:math:`\\mathrm{erg\\,cm^{-3}}`].
    critical_freq_ghz : float
        Synchrotron critical frequency :math:`\\nu_c` [GHz].
    synchrotron_power_erg_s : float
        Isotropically averaged single-electron synchrotron power
        :math:`P_{\\mathrm{syn}}` [:math:`\\mathrm{erg\\,s^{-1}}`].
    inverse_compton_power_erg_s : float
        Thomson-regime isotropically averaged inverse-Compton power
        :math:`P_{\\mathrm{IC}}` [:math:`\\mathrm{erg\\,s^{-1}}`].
    total_radiative_power_erg_s : float
        Combined synchrotron + inverse-Compton power
        :math:`P_{\\mathrm{syn}} + P_{\\mathrm{IC}}`
        [:math:`\\mathrm{erg\\,s^{-1}}`].
    radiative_cooling_time_myr : float
        Combined synchrotron + inverse-Compton radiative cooling timescale
        :math:`t_{\\mathrm{cool}}` [Myr].
    synchrotron_ic_ratio : float
        Ratio :math:`u_B / u_{\\mathrm{rad}}` (``math.inf`` when
        ``u_rad_erg_cm3 == 0.0``).
    synchrotron_fraction : float
        Fraction of radiative power emitted via synchrotron,
        :math:`u_B / (u_B + u_{\\mathrm{rad}})`.
    spectral_index_uncooled : float
        Optically-thin synchrotron spectral index :math:`\\alpha = -(p - 1) / 2`
        for the injected electron spectrum (:math:`S_\\nu \\propto \\nu^\\alpha`).
    spectral_index_cooled : float
        Radiatively cooled steady-state synchrotron spectral index
        :math:`\\alpha_{\\mathrm{cooled}} = -p / 2 = \\alpha - 0.5`.
    """

    lorentz_gamma: float
    electron_energy_gev: float
    b_ug: float
    u_b_erg_cm3: float
    u_rad_erg_cm3: float
    critical_freq_ghz: float
    synchrotron_power_erg_s: float
    inverse_compton_power_erg_s: float
    total_radiative_power_erg_s: float
    radiative_cooling_time_myr: float
    synchrotron_ic_ratio: float
    synchrotron_fraction: float
    spectral_index_uncooled: float
    spectral_index_cooled: float


def magnetic_energy_density_erg_cm3(b_ug: float) -> float:
    """Compute magnetic field energy density :math:`u_B = B^2 / (8\\pi)`.

    Parameters
    ----------
    b_ug : float
        Magnetic field strength :math:`B` [:math:`\\mu\\mathrm{G}`], must be
        non-negative.

    Returns
    -------
    float
        Magnetic field energy density :math:`u_B`
        [:math:`\\mathrm{erg\\,cm^{-3}}`].
    """
    b = _validate_non_negative(b_ug, "b_ug") * UG_TO_GAUSS
    return (b * b) / (8.0 * math.pi)


def cmb_energy_density_erg_cm3(redshift: float = 0.0) -> float:
    """Compute CMB radiation energy density :math:`u_{\\mathrm{CMB}}(z)`.

    .. math::

        u_{\\mathrm{CMB}}(z) = a T_{\\mathrm{CMB},0}^4 (1 + z)^4

    Parameters
    ----------
    redshift : float, optional
        Cosmological redshift :math:`z \\ge 0` (default ``0.0``).

    Returns
    -------
    float
        CMB energy density [:math:`\\mathrm{erg\\,cm^{-3}}`].
    """
    z = _validate_non_negative(redshift, "redshift")
    one_plus_z = 1.0 + z
    return CMB_ENERGY_DENSITY_Z0_ERG_CM3 * (one_plus_z**4)


def equivalent_cmb_bfield_ug(redshift: float = 0.0) -> float:
    """Compute the equivalent CMB magnetic field strength :math:`B_{\\mathrm{CMB}}(z)`.

    Defined by :math:`B_{\\mathrm{CMB}}^2 / (8\\pi) = u_{\\mathrm{CMB}}(z)`
    (Condon 1992; Lacki & Thompson 2010), yielding
    :math:`B_{\\mathrm{CMB}}(z) \\approx 3.24\\,(1 + z)^2\\,\\mu\\mathrm{G}`.

    Parameters
    ----------
    redshift : float, optional
        Cosmological redshift :math:`z \\ge 0` (default ``0.0``).

    Returns
    -------
    float
        Equivalent CMB magnetic field strength [:math:`\\mu\\mathrm{G}`].
    """
    u_cmb = cmb_energy_density_erg_cm3(redshift)
    return math.sqrt(8.0 * math.pi * u_cmb) / UG_TO_GAUSS


def synchrotron_critical_freq_ghz(
    lorentz_gamma: float,
    b_ug: float,
    *,
    pitch_angle_deg: float = DEFAULT_PITCH_ANGLE_DEG,
) -> float:
    """Compute the synchrotron critical frequency :math:`\\nu_c` in GHz.

    Implements Rybicki & Lightman (1979, Eq. 6.17c):

    .. math::

        \\nu_c = \\frac{3 e B \\sin\\alpha}{4\\pi m_e c} \\gamma^2

    For :math:`\\gamma = 10^4`, :math:`B = 10\\,\\mu\\mathrm{G}`, and
    :math:`\\alpha = 90^\\circ`, :math:`\\nu_c \\approx 4.20\\,\\mathrm{GHz}`.

    Parameters
    ----------
    lorentz_gamma : float
        Electron Lorentz factor :math:`\\gamma \\ge 1`.
    b_ug : float
        Magnetic field strength :math:`B` [:math:`\\mu\\mathrm{G}`], strictly
        positive.
    pitch_angle_deg : float, optional
        Pitch angle :math:`\\alpha` [deg] in ``(0, 90]`` (default ``90.0``).

    Returns
    -------
    float
        Synchrotron critical frequency :math:`\\nu_c` [GHz].
    """
    gamma = _validate_lorentz_gamma(lorentz_gamma, strict_gt_one=False)
    b_g = _validate_positive(b_ug, "b_ug") * UG_TO_GAUSS
    sin_alpha = math.sin(math.radians(_validate_pitch_angle_deg(pitch_angle_deg)))
    nu_c_hz = _SYNCHROTRON_NU_C_PREFACTOR_HZ_PER_G * b_g * sin_alpha * (gamma * gamma)
    return nu_c_hz / HZ_PER_GHZ


def electron_gamma_from_synchrotron_freq(
    freq_ghz: float,
    b_ug: float,
    *,
    pitch_angle_deg: float = DEFAULT_PITCH_ANGLE_DEG,
) -> float:
    """Invert the synchrotron critical frequency to obtain electron :math:`\\gamma`.

    Exact analytic inverse of :func:`synchrotron_critical_freq_ghz`:

    .. math::

        \\gamma = \\sqrt{\\frac{4\\pi m_e c \\nu_c}{3 e B \\sin\\alpha}}

    Parameters
    ----------
    freq_ghz : float
        Synchrotron critical frequency :math:`\\nu_c` [GHz], strictly positive
        and at least the minimum critical frequency at :math:`\\gamma = 1`.
    b_ug : float
        Magnetic field strength :math:`B` [:math:`\\mu\\mathrm{G}`], strictly
        positive.
    pitch_angle_deg : float, optional
        Pitch angle :math:`\\alpha` [deg] in ``(0, 90]`` (default ``90.0``).

    Returns
    -------
    float
        Electron Lorentz factor :math:`\\gamma \\ge 1`.

    Raises
    ------
    ValueError
        If inputs are invalid or if ``freq_ghz`` is below the physical
        :math:`\\gamma = 1` critical frequency for the given field and pitch angle.
    """
    nu_c_hz = _validate_positive(freq_ghz, "freq_ghz") * HZ_PER_GHZ
    b_g = _validate_positive(b_ug, "b_ug") * UG_TO_GAUSS
    sin_alpha = math.sin(math.radians(_validate_pitch_angle_deg(pitch_angle_deg)))
    gamma_sq = nu_c_hz / (_SYNCHROTRON_NU_C_PREFACTOR_HZ_PER_G * b_g * sin_alpha)
    if gamma_sq < 1.0 - 1.0e-12:
        min_freq_ghz = (_SYNCHROTRON_NU_C_PREFACTOR_HZ_PER_G * b_g * sin_alpha) / HZ_PER_GHZ
        raise ValueError(
            f"freq_ghz={freq_ghz!r} is below the gamma=1 critical frequency "
            f"{min_freq_ghz:.6e} GHz for b_ug={b_ug!r}, pitch_angle_deg={pitch_angle_deg!r}"
        )
    return 1.0 if gamma_sq <= 1.0 else math.sqrt(gamma_sq)


def synchrotron_power_erg_s(lorentz_gamma: float, b_ug: float) -> float:
    """Compute isotropically averaged single-electron synchrotron power.

    Implements Rybicki & Lightman (1979, Eq. 6.7b) and Longair (2011, Eq. 8.8):

    .. math::

        P_{\\mathrm{syn}} = \\frac{4}{3} \\sigma_T c \\beta^2 \\gamma^2 u_B,
        \\qquad u_B = \\frac{B^2}{8\\pi}, \\qquad \\beta^2 = 1 - \\gamma^{-2}

    Evaluated via :math:`\\beta^2 \\gamma^2 = (\\gamma - 1)(\\gamma + 1)` to
    avoid catastrophic cancellation near :math:`\\gamma = 1` and return exact
    ``0.0`` at :math:`\\gamma = 1.0`.

    Parameters
    ----------
    lorentz_gamma : float
        Electron Lorentz factor :math:`\\gamma \\ge 1`.
    b_ug : float
        Magnetic field strength :math:`B` [:math:`\\mu\\mathrm{G}`],
        non-negative.

    Returns
    -------
    float
        Isotropically averaged synchrotron power [:math:`\\mathrm{erg\\,s^{-1}}`].
    """
    gamma = _validate_lorentz_gamma(lorentz_gamma, strict_gt_one=False)
    u_b = magnetic_energy_density_erg_cm3(b_ug)
    beta2_gamma2 = (gamma - 1.0) * (gamma + 1.0)
    return _RADIATIVE_POWER_PREFACTOR_CM3_S * beta2_gamma2 * u_b


def inverse_compton_power_erg_s(lorentz_gamma: float, u_rad_erg_cm3: float) -> float:
    """Compute Thomson-regime isotropically averaged inverse-Compton power.

    Implements Rybicki & Lightman (1979, Eq. 7.16a) and Longair (2011):

    .. math::

        P_{\\mathrm{IC}} = \\frac{4}{3} \\sigma_T c \\beta^2 \\gamma^2 u_{\\mathrm{rad}},
        \\qquad \\beta^2 = 1 - \\gamma^{-2}

    Valid in the Thomson scattering regime (:math:`\\gamma h\\nu \\ll m_e c^2`).
    Returns exact ``0.0`` at :math:`\\gamma = 1.0` or :math:`u_{\\mathrm{rad}} = 0.0`.

    Parameters
    ----------
    lorentz_gamma : float
        Electron Lorentz factor :math:`\\gamma \\ge 1`.
    u_rad_erg_cm3 : float
        Ambient isotropic radiation energy density :math:`u_{\\mathrm{rad}}`
        [:math:`\\mathrm{erg\\,cm^{-3}}`], non-negative.

    Returns
    -------
    float
        Thomson-regime inverse-Compton power [:math:`\\mathrm{erg\\,s^{-1}}`].
    """
    gamma = _validate_lorentz_gamma(lorentz_gamma, strict_gt_one=False)
    u_rad = _validate_non_negative(u_rad_erg_cm3, "u_rad_erg_cm3")
    beta2_gamma2 = (gamma - 1.0) * (gamma + 1.0)
    return _RADIATIVE_POWER_PREFACTOR_CM3_S * beta2_gamma2 * u_rad


def radiative_cooling_time_myr(
    lorentz_gamma: float,
    b_ug: float,
    u_rad_erg_cm3: float,
) -> float:
    """Compute combined synchrotron + inverse-Compton radiative cooling timescale.

    Uses the standard relativistic (:math:`\\gamma \\gg 1`) radiative cooling
    timescale (Rybicki & Lightman 1979; Condon 1992; Lacki & Thompson 2010;
    Longair 2011):

    .. math::

        t_{\\mathrm{cool}}
        = \\frac{\\gamma m_e c^2}{\\frac{4}{3} \\sigma_T c \\gamma^2 (u_B + u_{\\mathrm{rad}})}
        = \\frac{3 m_e c}{4 \\sigma_T \\gamma (u_B + u_{\\mathrm{rad}})}

    converted from seconds to megayears (:math:`1\\,\\mathrm{Myr} = 10^6` Julian
    years).

    Parameters
    ----------
    lorentz_gamma : float
        Electron Lorentz factor :math:`\\gamma > 1`.
    b_ug : float
        Magnetic field strength :math:`B` [:math:`\\mu\\mathrm{G}`],
        non-negative.
    u_rad_erg_cm3 : float
        Ambient radiation energy density :math:`u_{\\mathrm{rad}}`
        [:math:`\\mathrm{erg\\,cm^{-3}}`], non-negative. At least one of
        ``b_ug`` or ``u_rad_erg_cm3`` must be strictly positive.

    Returns
    -------
    float
        Combined radiative cooling timescale :math:`t_{\\mathrm{cool}}` [Myr].

    Raises
    ------
    ValueError
        If ``lorentz_gamma <= 1.0``, either field/radiation input is negative or
        non-finite, or both ``b_ug`` and ``u_rad_erg_cm3`` are zero.
    """
    gamma = _validate_lorentz_gamma(lorentz_gamma, strict_gt_one=True)
    u_b = magnetic_energy_density_erg_cm3(b_ug)
    u_rad = _validate_non_negative(u_rad_erg_cm3, "u_rad_erg_cm3")
    u_tot = u_b + u_rad
    if u_tot <= 0.0:
        raise ValueError("u_B + u_rad_erg_cm3 must be strictly positive (both b_ug and u_rad are 0)")
    t_cool_s = _COOLING_TIME_PREFACTOR_ERG_CM3_S / (gamma * u_tot)
    return t_cool_s / MYR_S


def synchrotron_ic_ratio(b_ug: float, u_rad_erg_cm3: float) -> float:
    """Compute dimensionless synchrotron-to-IC energy-density ratio :math:`u_B / u_{\\mathrm{rad}}`.

    In the Thomson regime, the ratio of isotropically averaged synchrotron to
    inverse-Compton radiative power equals the ratio of magnetic to radiation
    energy densities (Rybicki & Lightman 1979; Lacki & Thompson 2010):

    .. math::

        \\frac{P_{\\mathrm{syn}}}{P_{\\mathrm{IC}}} = \\frac{u_B}{u_{\\mathrm{rad}}}
        = \\frac{B^2 / (8\\pi)}{u_{\\mathrm{rad}}}

    Parameters
    ----------
    b_ug : float
        Magnetic field strength :math:`B` [:math:`\\mu\\mathrm{G}`],
        non-negative.
    u_rad_erg_cm3 : float
        Ambient radiation energy density :math:`u_{\\mathrm{rad}}`
        [:math:`\\mathrm{erg\\,cm^{-3}}`], strictly positive.

    Returns
    -------
    float
        Dimensionless ratio :math:`u_B / u_{\\mathrm{rad}}`.
    """
    u_b = magnetic_energy_density_erg_cm3(b_ug)
    u_rad = _validate_positive(u_rad_erg_cm3, "u_rad_erg_cm3")
    return u_b / u_rad


def synchrotron_spectral_index_from_p(electron_index_p: float) -> float:
    """Compute optically-thin synchrotron spectral index :math:`\\alpha` from :math:`p`.

    For a power-law relativistic electron energy distribution
    :math:`N(\\gamma) \\propto \\gamma^{-p}`, optically-thin synchrotron
    emission has flux density :math:`S_\\nu \\propto \\nu^\\alpha` with
    (Rybicki & Lightman 1979, Eq. 6.36; Condon 1992; Klein, Lisenfeld & Verley
    2018):

    .. math::

        \\alpha = -\\frac{p - 1}{2}

    For canonical :math:`p = 2.6`, :math:`\\alpha = -0.8`; radiative cooling
    steepens the steady-state electron distribution to :math:`p + 1`, producing
    :math:`\\Delta\\alpha = -0.5`.

    Parameters
    ----------
    electron_index_p : float
        Power-law electron energy index :math:`p > 0`.

    Returns
    -------
    float
        Synchrotron radio spectral index :math:`\\alpha` (under the convention
        :math:`S_\\nu \\propto \\nu^\\alpha`).
    """
    p = _validate_positive(electron_index_p, "electron_index_p")
    return -0.5 * (p - 1.0)


def synchrotron_cooling_break_freq_ghz(
    age_myr: float,
    b_ug: float,
    u_rad_erg_cm3: float,
    *,
    pitch_angle_deg: float = DEFAULT_PITCH_ANGLE_DEG,
) -> float:
    """Compute the radiative cooling break frequency :math:`\\nu_{\\mathrm{break}}` [GHz].

    Evaluates the synchrotron critical frequency of electrons whose radiative
    cooling timescale equals ``age_myr`` (Condon 1992; Longair 2011; Klein,
    Lisenfeld & Verley 2018):

    .. math::

        \\gamma_{\\mathrm{break}} = \\frac{3 m_e c}{4 \\sigma_T (u_B + u_{\\mathrm{rad}}) t_{\\mathrm{age}}},
        \\qquad
        \\nu_{\\mathrm{break}} = \\nu_c(\\gamma_{\\mathrm{break}}, B, \\alpha)

    Parameters
    ----------
    age_myr : float
        Radiative age or escape timescale :math:`t_{\\mathrm{age}}` [Myr],
        strictly positive.
    b_ug : float
        Magnetic field strength :math:`B` [:math:`\\mu\\mathrm{G}`], strictly
        positive.
    u_rad_erg_cm3 : float
        Ambient radiation energy density :math:`u_{\\mathrm{rad}}`
        [:math:`\\mathrm{erg\\,cm^{-3}}`], non-negative.
    pitch_angle_deg : float, optional
        Pitch angle :math:`\\alpha` [deg] in ``(0, 90]`` (default ``90.0``).

    Returns
    -------
    float
        Synchrotron cooling break frequency :math:`\\nu_{\\mathrm{break}}` [GHz].

    Raises
    ------
    ValueError
        If inputs are invalid or if the implied :math:`\\gamma_{\\mathrm{break}} < 1`.
    """
    t_age_s = _validate_positive(age_myr, "age_myr") * MYR_S
    b_pos = _validate_positive(b_ug, "b_ug")
    u_b = magnetic_energy_density_erg_cm3(b_pos)
    u_rad = _validate_non_negative(u_rad_erg_cm3, "u_rad_erg_cm3")
    gamma_break = _COOLING_TIME_PREFACTOR_ERG_CM3_S / ((u_b + u_rad) * t_age_s)
    if gamma_break < 1.0:
        raise ValueError(
            f"Implied cooling-break Lorentz factor gamma_break={gamma_break:.6e} < 1.0 "
            f"for age_myr={age_myr!r}, b_ug={b_ug!r}, u_rad_erg_cm3={u_rad_erg_cm3!r}"
        )
    return synchrotron_critical_freq_ghz(
        gamma_break,
        b_pos,
        pitch_angle_deg=pitch_angle_deg,
    )


def cr_electron_cooling_summary(
    lorentz_gamma: float,
    params: CRElectronCoolingParams | None = None,
) -> CRElectronCoolingSummary:
    """Compute a complete synchrotron + IC cooling summary for a CR electron.

    Parameters
    ----------
    lorentz_gamma : float
        Electron Lorentz factor :math:`\\gamma > 1`.
    params : CRElectronCoolingParams or None, optional
        Environment and spectral parameters. Uses default
        :class:`CRElectronCoolingParams` when ``None``.

    Returns
    -------
    CRElectronCoolingSummary
        Frozen dataclass containing frequencies, powers, cooling timescale,
        energy-density ratios, and uncooled/cooled spectral indices.
    """
    gamma = _validate_lorentz_gamma(lorentz_gamma, strict_gt_one=True)
    cfg = CRElectronCoolingParams() if params is None else params
    if not isinstance(cfg, CRElectronCoolingParams):
        raise ValueError(f"params must be a CRElectronCoolingParams instance or None, got {type(cfg).__name__}")

    u_b = magnetic_energy_density_erg_cm3(cfg.b_ug)
    u_rad = cfg.u_rad_erg_cm3
    nu_c = synchrotron_critical_freq_ghz(
        gamma,
        cfg.b_ug,
        pitch_angle_deg=cfg.pitch_angle_deg,
    )
    p_syn = synchrotron_power_erg_s(gamma, cfg.b_ug)
    p_ic = inverse_compton_power_erg_s(gamma, u_rad)
    t_cool = radiative_cooling_time_myr(gamma, cfg.b_ug, u_rad)
    ratio = math.inf if u_rad == 0.0 else synchrotron_ic_ratio(cfg.b_ug, u_rad)
    syn_frac = u_b / (u_b + u_rad)
    alpha_uncooled = synchrotron_spectral_index_from_p(cfg.electron_index_p)
    alpha_cooled = synchrotron_spectral_index_from_p(cfg.electron_index_p + 1.0)
    energy_gev = (gamma * ELECTRON_REST_ENERGY_ERG) / GEV_ERG

    return CRElectronCoolingSummary(
        lorentz_gamma=gamma,
        electron_energy_gev=energy_gev,
        b_ug=cfg.b_ug,
        u_b_erg_cm3=u_b,
        u_rad_erg_cm3=u_rad,
        critical_freq_ghz=nu_c,
        synchrotron_power_erg_s=p_syn,
        inverse_compton_power_erg_s=p_ic,
        total_radiative_power_erg_s=p_syn + p_ic,
        radiative_cooling_time_myr=t_cool,
        synchrotron_ic_ratio=ratio,
        synchrotron_fraction=syn_frac,
        spectral_index_uncooled=alpha_uncooled,
        spectral_index_cooled=alpha_cooled,
    )
