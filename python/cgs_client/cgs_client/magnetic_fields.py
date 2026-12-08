"""Pure-Python astrophysical magnetic fields, MHD plasma diagnostics, and Zeeman physics.

Zero-dependency, offline utilities for computing magnetic pressure, Alfvén
speed, plasma beta, Nakano-Nakamura / Crutcher critical and normalized
mass-to-flux ratios, Zeeman frequency splitting, relativistic cyclotron
(gyro)frequencies, and ultra-relativistic Larmor gyroradii without requiring
``astropy`` or ``scipy``.

All physical constants follow CODATA 2018 / SI 2019 Gaussian CGS values and
IAU 2012/2015 astronomical length definitions.

References
----------
- Mouschovias, T. Ch., & Spitzer, L., Jr. (1976), ApJ, 210, 326
  (virial equilibrium and critical mass-to-flux ratio for magnetized clouds).
- Nakano, T., & Nakamura, T. (1978), PASJ, 30, 671
  (gravitational instability of magnetized gaseous disks;
  :math:`(M/\\Phi)_{\\mathrm{crit}} = (2\\pi\\sqrt{G})^{-1}`).
- Rybicki, G. B., & Lightman, A. P. (1979), *Radiative Processes in
  Astrophysics*, Wiley-Interscience, Ch. 6 (cyclotron / gyrofrequency and
  relativistic Larmor gyroradius).
- Draine, B. T. (2011), *Physics of the Interstellar and Intergalactic Medium*,
  Princeton University Press, Ch. 35 & Ch. 41 (MHD waves, plasma beta,
  Zeeman effect, and magnetic support of molecular clouds).
- Crutcher, R. M. (2012), ARA&A, 50, 29
  (magnetic fields in molecular clouds, H I 21-cm Zeeman splitting factor, and
  normalized mass-to-flux criticality :math:`\\lambda`).
"""

from __future__ import annotations

from dataclasses import dataclass
import math
from typing import Any, Literal

__all__ = [
    "AU_CM",
    "C_CM_S",
    "DEFAULT_MU_H",
    "E_CHARGE_ESU",
    "EV_ERG",
    "G_CGS",
    "GEV_ERG",
    "HI_21CM_ZEEMAN_FACTOR_HZ_PER_UG",
    "KB_ERG_K",
    "KM_TO_CM",
    "ME_G",
    "MP_G",
    "PC_CM",
    "UG_TO_G",
    "MagnetizedPlasmaState",
    "MassToFluxDiagnosis",
    "ParticleSpecies",
    "alfven_speed_kms",
    "assess_mass_to_flux",
    "critical_mass_to_flux_cgs",
    "gyrofrequency_hz",
    "larmor_radius_pc",
    "magnetic_pressure_cgs",
    "normalized_mass_to_flux_ratio",
    "plasma_beta",
    "summarize_magnetized_plasma",
    "zeeman_splitting_hz",
]

#: Supported particle species for cyclotron/gyrofrequency calculations.
ParticleSpecies = Literal["electron", "proton"]

#: Exact speed of light in vacuum [cm s^-1] (SI 2019 / CODATA 2018).
C_CM_S: float = 2.997_924_58e10

#: Newtonian gravitational constant [cm^3 g^-1 s^-2] (CODATA 2018).
G_CGS: float = 6.674_30e-8

#: Exact Boltzmann constant [erg K^-1] (SI 2019 / CODATA 2018).
KB_ERG_K: float = 1.380_649e-16

#: Proton mass [g] (CODATA 2018).
MP_G: float = 1.672_621_923_69e-24

#: Electron mass [g] (CODATA 2018).
ME_G: float = 9.109_383_701_5e-28

#: Exact electronvolt in CGS energy units [erg] (SI 2019 / CODATA 2018).
EV_ERG: float = 1.602_176_634e-12

#: Exact gigaelectronvolt in CGS energy units [erg] (10^9 eV).
GEV_ERG: float = 1.0e9 * EV_ERG

#: Elementary charge in Gaussian CGS electrostatic units [statC = esu]
#: (SI 2019 / CODATA 2018: e_SI * c / 10).
E_CHARGE_ESU: float = 1.602_176_634e-19 * C_CM_S * 0.1

#: Conversion factor from microgauss to gauss [G uG^-1].
UG_TO_G: float = 1.0e-6

#: Conversion factor from kilometers to centimeters [cm km^-1].
KM_TO_CM: float = 1.0e5

#: Exact astronomical unit [cm] (IAU 2012 Resolution B2).
AU_CM: float = 1.495_978_707e13

#: Parsec [cm] defined as (648000 / pi) au (IAU 2015 Resolution B2).
PC_CM: float = (648_000.0 / math.pi) * AU_CM

#: Default mean molecular weight per hydrogen nucleus (including He; Crutcher 2012).
DEFAULT_MU_H: float = 1.4

#: Default H I 21-cm Zeeman splitting factor Z [Hz uG^-1] (Crutcher 2012; Draine 2011).
HI_21CM_ZEEMAN_FACTOR_HZ_PER_UG: float = 2.8

_PARTICLE_MASSES_G: dict[str, float] = {
    "electron": ME_G,
    "proton": MP_G,
}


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


def _validate_lorentz_gamma(value: float) -> float:
    out = _require_finite_float(value, "lorentz_gamma")
    if out < 1.0:
        raise ValueError(f"lorentz_gamma must be >= 1.0, got {value!r}")
    return out


def _validate_particle(particle: str) -> float:
    if not isinstance(particle, str) or particle not in _PARTICLE_MASSES_G:
        valid = ", ".join(sorted(_PARTICLE_MASSES_G))
        raise ValueError(f"particle must be one of ({valid}), got {particle!r}")
    return _PARTICLE_MASSES_G[particle]


@dataclass(frozen=True)
class MagnetizedPlasmaState:
    """Frozen summary of local MHD plasma and cyclotron diagnostics.

    Attributes
    ----------
    b_ug:
        Magnetic field strength :math:`B` in microgauss (:math:`\\mu\\mathrm{G}`).
    magnetic_pressure_cgs:
        Magnetic pressure :math:`P_B = B^2 / (8\\pi)` in :math:`\\mathrm{dyn\\,cm^{-2}}`.
    thermal_pressure_cgs:
        Thermal gas pressure :math:`P_{\\mathrm{th}} = n_{\\mathrm{tot}} k_B T`
        in :math:`\\mathrm{dyn\\,cm^{-2}}`.
    plasma_beta:
        Dimensionless plasma beta :math:`\\beta = P_{\\mathrm{th}} / P_B`.
    alfven_speed_kms:
        Alfvén speed :math:`v_A = B / \\sqrt{4\\pi\\rho}` in :math:`\\mathrm{km\\,s^{-1}}`.
    electron_gyrofrequency_hz:
        Non-relativistic (:math:`\\gamma = 1`) electron gyrofrequency in Hz.
    proton_gyrofrequency_hz:
        Non-relativistic (:math:`\\gamma = 1`) proton gyrofrequency in Hz.
    """

    b_ug: float
    magnetic_pressure_cgs: float
    thermal_pressure_cgs: float
    plasma_beta: float
    alfven_speed_kms: float
    electron_gyrofrequency_hz: float
    proton_gyrofrequency_hz: float

    @property
    def is_magnetically_dominated(self) -> bool:
        """Return ``True`` when magnetic pressure exceeds thermal pressure (:math:`\\beta < 1`)."""
        return self.plasma_beta < 1.0


@dataclass(frozen=True)
class MassToFluxDiagnosis:
    """Frozen magnetic criticality diagnosis for a cloud or core.

    Follows Nakano & Nakamura (1978, PASJ, 30, 671) and Crutcher (2012,
    ARA&A, 50, 29).

    Attributes
    ----------
    n_h_cm2:
        Total hydrogen nucleon column density :math:`N_H` in :math:`\\mathrm{cm^{-2}}`.
    b_ug:
        Magnetic field strength :math:`B` in microgauss (:math:`\\mu\\mathrm{G}`).
    mu_h:
        Mean molecular weight per hydrogen nucleus (dimensionless).
    mass_to_flux_cgs:
        Cloud mass-to-magnetic-flux ratio :math:`M / \\Phi = \\mu_H m_p N_H / B`
        in :math:`\\mathrm{g\\,cm^{-2}\\,G^{-1}}`.
    critical_mass_to_flux_cgs:
        Nakano-Nakamura critical value :math:`(M/\\Phi)_{\\mathrm{crit}} = (2\\pi\\sqrt{G})^{-1}`
        in :math:`\\mathrm{g\\,cm^{-2}\\,G^{-1}}`.
    normalized_ratio:
        Dimensionless criticality parameter :math:`\\lambda = (M/\\Phi) / (M/\\Phi)_{\\mathrm{crit}}`.
    is_supercritical:
        ``True`` if :math:`\\lambda > 1` (gravity overcomes magnetic support);
        ``False`` if :math:`\\lambda \\le 1` (magnetically subcritical or critical).
    """

    n_h_cm2: float
    b_ug: float
    mu_h: float
    mass_to_flux_cgs: float
    critical_mass_to_flux_cgs: float
    normalized_ratio: float
    is_supercritical: bool


def magnetic_pressure_cgs(b_ug: float) -> float:
    """Compute magnetic pressure :math:`P_B` in CGS (:math:`\\mathrm{dyn\\,cm^{-2}}`).

    Evaluates the isotropic magnetic energy density / pressure in Gaussian CGS
    units (Draine 2011, Ch. 35; Rybicki & Lightman 1979):

    .. math::

        P_B = \\frac{B^2}{8\\pi}, \\qquad B = b_{\\mu\\mathrm{G}} \\times 10^{-6}\\,\\mathrm{G}.

    Parameters
    ----------
    b_ug:
        Magnetic field strength in microgauss (:math:`\\mu\\mathrm{G}`), strictly positive.

    Returns
    -------
    float
        Magnetic pressure :math:`P_B` in :math:`\\mathrm{dyn\\,cm^{-2}}`
        (equivalent to :math:`\\mathrm{erg\\,cm^{-3}}`).

    Raises
    ------
    ValueError
        If ``b_ug`` is not a finite strictly positive real number, or if
        :math:`B^2` overflows or underflows to zero in IEEE-754 float64.
    """
    b_val = _validate_positive(b_ug, "b_ug")
    b_g = b_val * UG_TO_G
    p_b = (b_g * b_g) / (8.0 * math.pi)
    if p_b == 0.0 or not math.isfinite(p_b):
        raise ValueError(f"b_ug={b_ug!r} produced a non-representable magnetic pressure")
    return p_b


def alfven_speed_kms(b_ug: float, rho_g_cm3: float) -> float:
    """Compute the MHD Alfvén speed :math:`v_A` in :math:`\\mathrm{km\\,s^{-1}}`.

    Evaluates (Draine 2011, Ch. 35):

    .. math::

        v_A = \\frac{B}{\\sqrt{4\\pi\\rho}},

    where :math:`B = b_{\\mu\\mathrm{G}} \\times 10^{-6}\\,\\mathrm{G}` and
    :math:`\\rho` is the mass density in :math:`\\mathrm{g\\,cm^{-3}}`. For
    :math:`B = 1\\,\\mu\\mathrm{G}` and pure hydrogen at
    :math:`n_H = 1\\,\\mathrm{cm^{-3}}` (:math:`\\rho = m_p`),
    :math:`v_A \\approx 2.18\\,\\mathrm{km\\,s^{-1}}`.

    Parameters
    ----------
    b_ug:
        Magnetic field strength in microgauss (:math:`\\mu\\mathrm{G}`), strictly positive.
    rho_g_cm3:
        Gas mass density :math:`\\rho` in :math:`\\mathrm{g\\,cm^{-3}}`, strictly positive.

    Returns
    -------
    float
        Alfvén speed :math:`v_A` in :math:`\\mathrm{km\\,s^{-1}}`.

    Raises
    ------
    ValueError
        If ``b_ug`` or ``rho_g_cm3`` is not a finite strictly positive real number,
        or if the resulting speed is not finite.
    """
    b_val = _validate_positive(b_ug, "b_ug")
    rho_val = _validate_positive(rho_g_cm3, "rho_g_cm3")
    b_g = b_val * UG_TO_G
    denom = math.sqrt(4.0 * math.pi * rho_val)
    if denom == 0.0 or not math.isfinite(denom):
        raise ValueError(f"rho_g_cm3={rho_g_cm3!r} produced a non-representable denominator")
    v_a_kms = (b_g / denom) / KM_TO_CM
    if not math.isfinite(v_a_kms):
        raise ValueError("Alfvén speed overflowed float64 range")
    return v_a_kms


def plasma_beta(n_total_cm3: float, temp_k: float, b_ug: float) -> float:
    """Compute the dimensionless plasma beta :math:`\\beta = P_{\\mathrm{th}} / P_B`.

    Evaluates the ratio of ideal-gas thermal pressure to magnetic pressure
    (Draine 2011, Ch. 35):

    .. math::

        \\beta = \\frac{P_{\\mathrm{th}}}{P_B} = \\frac{n_{\\mathrm{tot}} k_B T}{B^2 / (8\\pi)}.

    :math:`\\beta > 1` indicates thermally dominated gas; :math:`\\beta < 1`
    indicates magnetically dominated gas; :math:`\\beta = 1` is thermal-magnetic
    equipartition.

    Parameters
    ----------
    n_total_cm3:
        Total particle number density :math:`n_{\\mathrm{tot}}` in :math:`\\mathrm{cm^{-3}}`,
        strictly positive.
    temp_k:
        Kinetic gas temperature :math:`T` in Kelvin, strictly positive.
    b_ug:
        Magnetic field strength in microgauss (:math:`\\mu\\mathrm{G}`), strictly positive.

    Returns
    -------
    float
        Dimensionless plasma beta :math:`\\beta`.

    Raises
    ------
    ValueError
        If any input is not a finite strictly positive real number, or if
        floating-point underflow/overflow prevents a finite ratio.
    """
    n_val = _validate_positive(n_total_cm3, "n_total_cm3")
    t_val = _validate_positive(temp_k, "temp_k")
    p_b = magnetic_pressure_cgs(b_ug)
    p_th = n_val * KB_ERG_K * t_val
    beta = p_th / p_b
    if not math.isfinite(beta):
        raise ValueError("plasma_beta overflowed float64 range")
    return beta


def critical_mass_to_flux_cgs() -> float:
    """Return the Nakano & Nakamura (1978) critical mass-to-flux ratio in CGS.

    Evaluates the critical mass-to-magnetic-flux ratio for a thin magnetized
    sheet (Nakano & Nakamura 1978, PASJ, 30, 671; Crutcher 2012, ARA&A, 50, 29;
    cf. Mouschovias & Spitzer 1976, ApJ, 210, 326 for a magnetized sphere):

    .. math::

        \\left(\\frac{M}{\\Phi}\\right)_{\\mathrm{crit}} = \\frac{1}{2\\pi\\sqrt{G}}
        \\approx 616.05\\,\\mathrm{g\\,cm^{-2}\\,G^{-1}}.

    Returns
    -------
    float
        Critical mass-to-flux ratio in :math:`\\mathrm{g\\,cm^{-2}\\,G^{-1}}`
        (equivalently :math:`\\mathrm{g\\,Mx^{-1}}`).
    """
    return 1.0 / (2.0 * math.pi * math.sqrt(G_CGS))


def normalized_mass_to_flux_ratio(
    n_h_cm2: float,
    b_ug: float,
    *,
    mu_h: float = DEFAULT_MU_H,
) -> float:
    """Compute the dimensionless normalized mass-to-flux ratio :math:`\\lambda`.

    Evaluates the ratio of a cloud's mass-to-magnetic-flux ratio to the
    Nakano & Nakamura (1978) critical value, following Crutcher (2012, ARA&A,
    50, 29) and Mouschovias & Spitzer (1976, ApJ, 210, 326):

    .. math::

        \\lambda = \\frac{(M/\\Phi)}{(M/\\Phi)_{\\mathrm{crit}}}
                 = 2\\pi\\sqrt{G}\\,\\frac{\\mu_H m_p N_H}{B},

    where :math:`B = b_{\\mu\\mathrm{G}} \\times 10^{-6}\\,\\mathrm{G}` and
    :math:`\\Sigma = \\mu_H m_p N_H` is the gas mass surface density.

    - :math:`\\lambda > 1`: magnetically supercritical (unstable to gravitational collapse).
    - :math:`\\lambda < 1`: magnetically subcritical (supported by magnetic fields).

    Parameters
    ----------
    n_h_cm2:
        Total hydrogen nucleon column density :math:`N_H` in :math:`\\mathrm{cm^{-2}}`,
        strictly positive.
    b_ug:
        Magnetic field strength in microgauss (:math:`\\mu\\mathrm{G}`), strictly positive.
    mu_h:
        Mean molecular weight per hydrogen nucleus (default ``1.4`` for solar-metallicity
        ISM including helium; Crutcher 2012). Must be strictly positive.

    Returns
    -------
    float
        Dimensionless normalized mass-to-flux ratio :math:`\\lambda`.

    Raises
    ------
    ValueError
        If any input is not a finite strictly positive real number, or if the
        ratio overflows float64.
    """
    n_h_val = _validate_positive(n_h_cm2, "n_h_cm2")
    b_val = _validate_positive(b_ug, "b_ug")
    mu_val = _validate_positive(mu_h, "mu_h")
    b_g = b_val * UG_TO_G
    sigma_cgs = mu_val * MP_G * n_h_val
    lam = (sigma_cgs / b_g) / critical_mass_to_flux_cgs()
    if not math.isfinite(lam):
        raise ValueError("normalized_mass_to_flux_ratio overflowed float64 range")
    return lam


def zeeman_splitting_hz(
    b_parallel_ug: float,
    *,
    z_factor_hz_per_ug: float = HI_21CM_ZEEMAN_FACTOR_HZ_PER_UG,
) -> float:
    """Compute the line-of-sight Zeeman frequency splitting :math:`\\Delta\\nu_Z` in Hz.

    Evaluates the frequency separation between the two circularly polarized
    (:math:`\\sigma^{\\pm}`) Zeeman components (Draine 2011, Ch. 41; Crutcher
    2012, ARA&A, 50, 29):

    .. math::

        \\Delta\\nu_Z = Z \\cdot B_{\\parallel},

    where :math:`B_{\\parallel}` is the signed line-of-sight magnetic field
    component in :math:`\\mu\\mathrm{G}` (positive pointing away from the
    observer by standard radio-astronomy convention; negative pointing toward
    the observer) and :math:`Z` is the species-dependent Zeeman splitting factor
    (default ``2.8`` Hz/uG for the H I 21-cm hyperfine transition).

    Parameters
    ----------
    b_parallel_ug:
        Signed line-of-sight magnetic field strength :math:`B_{\\parallel}` in
        microgauss (:math:`\\mu\\mathrm{G}`). May be positive, zero, or negative.
    z_factor_hz_per_ug:
        Zeeman splitting coefficient :math:`Z` in :math:`\\mathrm{Hz\\,\\mu G^{-1}}`,
        strictly positive (default ``2.8`` for H I 21-cm; e.g., ``3.27`` for OH
        1665 MHz, ``1.96`` for OH 1667 MHz, ``2.18`` for CN 113 GHz).

    Returns
    -------
    float
        Signed Zeeman frequency splitting :math:`\\Delta\\nu_Z` in Hz.

    Raises
    ------
    ValueError
        If ``b_parallel_ug`` is not a finite real number or ``z_factor_hz_per_ug``
        is not a finite strictly positive real number.
    """
    b_par = _require_finite_float(b_parallel_ug, "b_parallel_ug")
    z_val = _validate_positive(z_factor_hz_per_ug, "z_factor_hz_per_ug")
    delta_nu = z_val * b_par
    if not math.isfinite(delta_nu):
        raise ValueError("zeeman_splitting_hz overflowed float64 range")
    return delta_nu


def gyrofrequency_hz(
    b_ug: float,
    *,
    particle: ParticleSpecies = "electron",
    lorentz_gamma: float = 1.0,
) -> float:
    """Compute the relativistic cyclotron / gyrofrequency :math:`\\nu_g` in Hz.

    Evaluates (Rybicki & Lightman 1979, Eq. 6.2; Draine 2011):

    .. math::

        \\nu_g = \\frac{e B}{2\\pi \\gamma m c},

    where :math:`B = b_{\\mu\\mathrm{G}} \\times 10^{-6}\\,\\mathrm{G}`,
    :math:`\\gamma \\ge 1` is the particle Lorentz factor, and :math:`m` is the
    electron or proton rest mass. For an electron with :math:`\\gamma = 1` in
    :math:`B = 1\\,\\mu\\mathrm{G}`, :math:`\\nu_{g,e} \\approx 2.799\\,\\mathrm{Hz}`.

    Parameters
    ----------
    b_ug:
        Magnetic field strength in microgauss (:math:`\\mu\\mathrm{G}`), strictly positive.
    particle:
        Particle species: ``"electron"`` (default) or ``"proton"``.
    lorentz_gamma:
        Relativistic Lorentz factor :math:`\\gamma \\ge 1.0` (default ``1.0``).

    Returns
    -------
    float
        Cyclotron / gyrofrequency :math:`\\nu_g` in Hz.

    Raises
    ------
    ValueError
        If ``b_ug`` is not finite and strictly positive, ``lorentz_gamma < 1.0``
        or non-finite, or ``particle`` is not ``"electron"`` or ``"proton"``.
    """
    b_val = _validate_positive(b_ug, "b_ug")
    mass_g = _validate_particle(particle)
    gamma_val = _validate_lorentz_gamma(lorentz_gamma)
    b_g = b_val * UG_TO_G
    nu_g = (E_CHARGE_ESU * b_g) / (2.0 * math.pi * gamma_val * mass_g * C_CM_S)
    if not math.isfinite(nu_g):
        raise ValueError("gyrofrequency_hz overflowed float64 range")
    return nu_g


def larmor_radius_pc(
    energy_gev: float,
    b_ug: float,
    *,
    charge_z: float = 1.0,
) -> float:
    """Compute the ultra-relativistic Larmor gyroradius :math:`r_L` in parsecs.

    Evaluates the gyroradius of an ultra-relativistic charged particle
    (:math:`p \\approx E/c`) moving perpendicular to a magnetic field
    (Rybicki & Lightman 1979, Ch. 6; Draine 2011):

    .. math::

        r_L = \\frac{E}{Z e B},

    converted from cm to pc via the IAU 2015 parsec definition. For a
    :math:`1\\,\\mathrm{GeV}` proton (:math:`Z = 1`) in
    :math:`B = 1\\,\\mu\\mathrm{G}`, :math:`r_L \\approx 1.08 \\times 10^{-6}\\,\\mathrm{pc}`.

    Parameters
    ----------
    energy_gev:
        Particle kinetic/total energy :math:`E` in GeV, strictly positive.
    b_ug:
        Magnetic field strength in microgauss (:math:`\\mu\\mathrm{G}`), strictly positive.
    charge_z:
        Particle charge number :math:`Z` in units of elementary charge :math:`e`
        (default ``1.0`` for protons/electrons; e.g., ``26.0`` for Fe nuclei).
        Must be strictly positive.

    Returns
    -------
    float
        Ultra-relativistic Larmor gyroradius :math:`r_L` in parsecs (pc).

    Raises
    ------
    ValueError
        If any input is not a finite strictly positive real number, or if the
        resulting gyroradius overflows float64.
    """
    e_val = _validate_positive(energy_gev, "energy_gev")
    b_val = _validate_positive(b_ug, "b_ug")
    z_val = _validate_positive(charge_z, "charge_z")
    energy_erg = e_val * GEV_ERG
    b_g = b_val * UG_TO_G
    r_l_cm = energy_erg / (z_val * E_CHARGE_ESU * b_g)
    r_l_pc = r_l_cm / PC_CM
    if not math.isfinite(r_l_pc):
        raise ValueError("larmor_radius_pc overflowed float64 range")
    return r_l_pc


def summarize_magnetized_plasma(
    n_total_cm3: float,
    temp_k: float,
    rho_g_cm3: float,
    b_ug: float,
) -> MagnetizedPlasmaState:
    """Build a :class:`MagnetizedPlasmaState` summary for a magnetized plasma parcel.

    Parameters
    ----------
    n_total_cm3:
        Total particle number density :math:`n_{\\mathrm{tot}}` in :math:`\\mathrm{cm^{-3}}`,
        strictly positive.
    temp_k:
        Gas temperature :math:`T` in Kelvin, strictly positive.
    rho_g_cm3:
        Gas mass density :math:`\\rho` in :math:`\\mathrm{g\\,cm^{-3}}`, strictly positive.
    b_ug:
        Magnetic field strength in microgauss (:math:`\\mu\\mathrm{G}`), strictly positive.

    Returns
    -------
    MagnetizedPlasmaState
        Frozen diagnostic dataclass containing pressures, plasma beta, Alfvén
        speed, and non-relativistic electron/proton gyrofrequencies.
    """
    n_val = _validate_positive(n_total_cm3, "n_total_cm3")
    t_val = _validate_positive(temp_k, "temp_k")
    p_b = magnetic_pressure_cgs(b_ug)
    p_th = n_val * KB_ERG_K * t_val
    beta = plasma_beta(n_val, t_val, b_ug)
    v_a = alfven_speed_kms(b_ug, rho_g_cm3)
    nu_ge = gyrofrequency_hz(b_ug, particle="electron", lorentz_gamma=1.0)
    nu_gp = gyrofrequency_hz(b_ug, particle="proton", lorentz_gamma=1.0)
    return MagnetizedPlasmaState(
        b_ug=float(b_ug),
        magnetic_pressure_cgs=p_b,
        thermal_pressure_cgs=p_th,
        plasma_beta=beta,
        alfven_speed_kms=v_a,
        electron_gyrofrequency_hz=nu_ge,
        proton_gyrofrequency_hz=nu_gp,
    )


def assess_mass_to_flux(
    n_h_cm2: float,
    b_ug: float,
    *,
    mu_h: float = DEFAULT_MU_H,
) -> MassToFluxDiagnosis:
    """Assess magnetic criticality of a cloud and return a :class:`MassToFluxDiagnosis`.

    Parameters
    ----------
    n_h_cm2:
        Total hydrogen nucleon column density :math:`N_H` in :math:`\\mathrm{cm^{-2}}`,
        strictly positive.
    b_ug:
        Magnetic field strength in microgauss (:math:`\\mu\\mathrm{G}`), strictly positive.
    mu_h:
        Mean molecular weight per hydrogen nucleus (default ``1.4``).

    Returns
    -------
    MassToFluxDiagnosis
        Frozen criticality assessment with raw and normalized mass-to-flux ratios.
    """
    n_h_val = _validate_positive(n_h_cm2, "n_h_cm2")
    b_val = _validate_positive(b_ug, "b_ug")
    mu_val = _validate_positive(mu_h, "mu_h")
    m_to_phi_crit = critical_mass_to_flux_cgs()
    m_to_phi = (mu_val * MP_G * n_h_val) / (b_val * UG_TO_G)
    lam = normalized_mass_to_flux_ratio(n_h_val, b_val, mu_h=mu_val)
    return MassToFluxDiagnosis(
        n_h_cm2=n_h_val,
        b_ug=b_val,
        mu_h=mu_val,
        mass_to_flux_cgs=m_to_phi,
        critical_mass_to_flux_cgs=m_to_phi_crit,
        normalized_ratio=lam,
        is_supercritical=lam > 1.0,
    )
