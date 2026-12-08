"""Pure-Python White Dwarf Structure & Cooling Physics diagnostics.

Zero-dependency, offline utilities implementing canonical peer-reviewed
analytical relations for degenerate white dwarf structure, radiative-envelope
cooling, Coulomb plasma crystallization, and Debye crystal thermodynamics:

- **Chandrasekhar limiting mass** (Chandrasekhar 1931):
  :math:`M_{\\rm Ch} = 1.44 (2 / \\mu_e)^2\\,M_\\odot`.
- **Relativistic degenerate mass-radius relation** (Nauenberg 1972):
  :math:`R = R_0 (2 / \\mu_e)\\,[ (M / M_{\\rm Ch})^{-2/3} - (M / M_{\\rm Ch})^{2/3} ]^{1/2}`,
  together with surface gravity :math:`\\log_{10} g` and weak-field
  gravitational redshift :math:`v_{\\rm grav} = G M / (R c)`.
- **Mestel radiative-envelope cooling theory** (Mestel 1952; Shapiro &
  Teukolsky 1983): Kramers-opacity core-temperature--luminosity scaling
  :math:`L \\propto M T_{\\rm core}^{7/2} Z^{-1}` and cooling age
  :math:`t_{\\rm cool} \\propto (M / L)^{5/7} A^{-1}`.
- **Coulomb coupling, crystallization & Debye cooling** (Van Horn 1968;
  Fontaine, Brassard & Bergeron 2001; Tremblay et al. 2019): one-component
  plasma coupling parameter :math:`\\Gamma = (Z e)^2 / (a_i k_B T_{\\rm core})`,
  crystallization temperature :math:`T_{\\rm cryst}` at
  :math:`\\Gamma_{\\rm cryst} = 175`, bcc ion-plasma Debye temperature
  :math:`\\Theta_D = \\hbar \\Omega_p / k_B`, and total crystallization latent
  heat :math:`E_{\\rm lat} = q_{\\rm lat} N_{\\rm ion} k_B T_{\\rm cryst}`.

References
----------
- Chandrasekhar, S. (1931), ApJ, 74, 81 (maximum mass of ideal white dwarfs).
- Mestel, L. (1952), MNRAS, 112, 583 (theory of white dwarf cooling).
- Van Horn, H. M. (1968), ApJ, 151, 227 (crystallization of white dwarfs).
- Nauenberg, M. (1972), ApJ, 175, 417 (analytic approximations to the
  mass-radius relation and energy of zero-temperature stars).
- Shapiro, S. L., & Teukolsky, S. A. (1983), *Black Holes, White Dwarfs, and
  Neutron Stars*, Wiley-Interscience, Ch. 3--4.
- Fontaine, G., Brassard, P., & Bergeron, P. (2001), PASP, 113, 409 (potential
  of white dwarf cosmochronology).
- Tremblay, P.-E., Fontaine, G., Fusillo, N. P. G., et al. (2019), Nature,
  565, 202 (core crystallization and pile-up in the cooling sequence of
  evolving white dwarfs).
"""

from __future__ import annotations

from dataclasses import dataclass
import math
from typing import Dict, Optional, Union

__all__ = [
    "C_CM_S",
    "CHANDRASEKHAR_MASS_MU2_MSUN",
    "DEFAULT_GAMMA_CRYST",
    "DEFAULT_LATENT_HEAT_KB_PER_ION",
    "DEFAULT_MEAN_ION_MASS_A",
    "DEFAULT_MU_E",
    "DEFAULT_OPACITY_Z",
    "DEFAULT_Z_ION",
    "E_ESU",
    "G_CGS",
    "GM_SUN_CGS",
    "GYR_S",
    "HBAR_CGS",
    "K_B_CGS",
    "KM_CM",
    "LSUN_ERG_S",
    "M_U_G",
    "MESTEL_LUMINOSITY_COEFF_LSUN",
    "MSUN_G",
    "NAUENBERG_R0_MU2_RSUN",
    "RSUN_CM",
    "WhiteDwarfState",
    "chandrasekhar_mass_msun",
    "coulomb_coupling_gamma",
    "crystallization_latent_heat_erg",
    "crystallization_temp_k",
    "debye_temp_k",
    "evaluate_white_dwarf",
    "mestel_cooling_age_gyr",
    "mestel_luminosity_lsun",
    "white_dwarf_gravitational_redshift_kms",
    "white_dwarf_logg_cgs",
    "white_dwarf_radius_rsun",
]

#: Exact speed of light in vacuum [cm s^-1] (SI 2019 / CODATA 2018).
C_CM_S: float = 2.997_924_58e10

#: Newtonian gravitational constant [cm^3 g^-1 s^-2] (CODATA 2018).
G_CGS: float = 6.674_30e-8

#: Reduced Planck constant [erg s] (SI 2019 / CODATA 2018).
HBAR_CGS: float = 1.054_571_817e-27

#: Boltzmann constant [erg K^-1] (SI 2019 / CODATA 2018).
K_B_CGS: float = 1.380_649e-16

#: Elementary charge in Gaussian CGS [statC / esu] (CODATA 2018).
E_ESU: float = 4.803_204_712_570_263e-10

#: Unified atomic mass unit [g] (CODATA 2018).
M_U_G: float = 1.660_539_066_60e-24

#: Nominal solar mass parameter G * M_sun [cm^3 s^-2] (IAU 2015 Resolution B3).
GM_SUN_CGS: float = 1.327_124_4e26

#: Solar mass [g] consistent with GM_SUN_CGS / G_CGS (IAU 2015 / CODATA 2018).
MSUN_G: float = GM_SUN_CGS / G_CGS

#: Nominal solar radius [cm] (IAU 2015 Resolution B3).
RSUN_CM: float = 6.957e10

#: Nominal solar luminosity [erg s^-1] (IAU 2015 Resolution B3).
LSUN_ERG_S: float = 3.828e33

#: One gigayear in seconds (10^9 Julian years of 365.25 days).
GYR_S: float = 3.155_76e16

#: Centimeters per kilometer [cm km^-1].
KM_CM: float = 1.0e5

#: Canonical Chandrasekhar limiting mass for mu_e = 2.0 [M_sun] (Chandrasekhar 1931).
CHANDRASEKHAR_MASS_MU2_MSUN: float = 1.44

#: Nauenberg (1972) characteristic scale radius for mu_e = 2.0 [R_sun]
#: (7.795e8 cm / 6.957e10 cm = 0.0112045... R_sun).
NAUENBERG_R0_MU2_RSUN: float = 7.795e8 / RSUN_CM

#: Mestel (1952) / Shapiro & Teukolsky (1983) Eq. (4.2.9) luminosity coefficient
#: L / L_sun per M_sun at T_core = 10^7 K and envelope metallicity Z = 0.001.
MESTEL_LUMINOSITY_COEFF_LSUN: float = 1.7e-3

#: Reference Mestel core temperature [K].
_MESTEL_T_REF_K: float = 1.0e7

#: Reference Mestel envelope metallicity Z.
_MESTEL_Z_REF: float = 0.001

#: Default mean molecular weight per free electron (carbon-oxygen core).
DEFAULT_MU_E: float = 2.0

#: Default mean nuclear charge Z for a 50/50 C/O white dwarf core.
DEFAULT_Z_ION: float = 7.0

#: Default mean ion mass number A for a 50/50 C/O white dwarf core.
DEFAULT_MEAN_ION_MASS_A: float = 14.0

#: Default Kramers envelope heavy-element mass fraction Z.
DEFAULT_OPACITY_Z: float = 0.001

#: Canonical one-component plasma crystallization coupling threshold
#: (Fontaine, Brassard & Bergeron 2001; Tremblay et al. 2019).
DEFAULT_GAMMA_CRYST: float = 175.0

#: Canonical OCP crystallization latent heat per ion in units of k_B T_cryst
#: (Van Horn 1968; Fontaine, Brassard & Bergeron 2001; Tremblay et al. 2019).
DEFAULT_LATENT_HEAT_KB_PER_ION: float = 0.77


def _validate_positive_finite(value: float, name: str) -> float:
    """Validate that ``value`` is a finite strictly positive float."""
    if isinstance(value, bool):
        raise ValueError(f"{name} must be a finite positive number, got bool {value!r}")
    v = float(value)
    if not math.isfinite(v) or v <= 0.0:
        raise ValueError(f"{name} must be finite and > 0, got {value!r}")
    return v


def _ion_sphere_radius_cm(rho_cgs: float, mean_ion_mass_a: float) -> float:
    """Return the Wigner-Seitz ion-sphere radius a_i [cm]."""
    n_i = rho_cgs / (mean_ion_mass_a * M_U_G)
    return math.pow(3.0 / (4.0 * math.pi * n_i), 1.0 / 3.0)


def chandrasekhar_mass_msun(mu_e: float = DEFAULT_MU_E) -> float:
    """Compute the Chandrasekhar limiting mass for electron-degenerate matter.

    Uses the canonical relativistic degenerate limit (Chandrasekhar 1931):

    .. math::
        M_{\\rm Ch} = 1.44 \\left(\\frac{2}{\\mu_e}\\right)^2 M_\\odot

    Parameters
    ----------
    mu_e:
        Mean molecular weight per free electron (dimensionless; default ``2.0``
        for He, C, O, Ne, Mg cores).

    Returns
    -------
    float
        Chandrasekhar mass in solar masses [:math:`M_\\odot`].
    """
    mu = _validate_positive_finite(mu_e, "mu_e")
    ratio = 2.0 / mu
    return CHANDRASEKHAR_MASS_MU2_MSUN * ratio * ratio


def white_dwarf_radius_rsun(mass_msun: float, *, mu_e: float = DEFAULT_MU_E) -> float:
    """Compute the white dwarf radius via the Nauenberg (1972) mass-radius relation.

    Implements Nauenberg (1972, ApJ, 175, 417, Eq. 27):

    .. math::
        R = R_0 \\left(\\frac{2}{\\mu_e}\\right)
            \\left[ \\left(\\frac{M}{M_{\\rm Ch}}\\right)^{-2/3}
                  - \\left(\\frac{M}{M_{\\rm Ch}}\\right)^{2/3} \\right]^{1/2}

    where :math:`R_0 \\approx 0.0112\\,R_\\odot` for :math:`\\mu_e = 2`.

    Parameters
    ----------
    mass_msun:
        White dwarf mass [:math:`M_\\odot`], strictly between ``0`` and
        ``chandrasekhar_mass_msun(mu_e)``.
    mu_e:
        Mean molecular weight per free electron (default ``2.0``).

    Returns
    -------
    float
        White dwarf radius in solar radii [:math:`R_\\odot`].
    """
    m = _validate_positive_finite(mass_msun, "mass_msun")
    m_ch = chandrasekhar_mass_msun(mu_e)
    if m >= m_ch:
        raise ValueError(f"mass_msun must be strictly less than M_Ch ({m_ch:.6f} M_sun for mu_e={mu_e}), got {m!r}")
    mu = float(mu_e)
    frac = m / m_ch
    term = math.pow(frac, -2.0 / 3.0) - math.pow(frac, 2.0 / 3.0)
    r0_rsun = NAUENBERG_R0_MU2_RSUN * (2.0 / mu)
    return r0_rsun * math.sqrt(term)


def white_dwarf_logg_cgs(mass_msun: float, radius_rsun: float) -> float:
    """Compute the base-10 logarithm of surface gravity :math:`\\log_{10}(g / [\\mathrm{cm\\,s}^{-2}])`.

    Parameters
    ----------
    mass_msun:
        White dwarf mass [:math:`M_\\odot`].
    radius_rsun:
        White dwarf radius [:math:`R_\\odot`].

    Returns
    -------
    float
        Surface gravity :math:`\\log_{10} g` in CGS dex.
    """
    m = _validate_positive_finite(mass_msun, "mass_msun")
    r = _validate_positive_finite(radius_rsun, "radius_rsun")
    r_cm = r * RSUN_CM
    g_cgs = (GM_SUN_CGS * m) / (r_cm * r_cm)
    return math.log10(g_cgs)


def white_dwarf_gravitational_redshift_kms(mass_msun: float, radius_rsun: float) -> float:
    """Compute the weak-field gravitational redshift velocity :math:`v_{\\rm grav} = G M / (R c)`.

    Parameters
    ----------
    mass_msun:
        White dwarf mass [:math:`M_\\odot`].
    radius_rsun:
        White dwarf radius [:math:`R_\\odot`].

    Returns
    -------
    float
        Gravitational redshift expressed as an equivalent Doppler velocity
        [:math:`\\mathrm{km\\,s}^{-1}`].
    """
    m = _validate_positive_finite(mass_msun, "mass_msun")
    r = _validate_positive_finite(radius_rsun, "radius_rsun")
    r_cm = r * RSUN_CM
    v_cm_s = (GM_SUN_CGS * m) / (r_cm * C_CM_S)
    return v_cm_s / KM_CM


def mestel_luminosity_lsun(
    mass_msun: float,
    t_core_k: float,
    *,
    mean_ion_mass_a: float = DEFAULT_MEAN_ION_MASS_A,
    opacity_z: float = DEFAULT_OPACITY_Z,
) -> float:
    """Compute the Mestel (1952) radiative-envelope luminosity of a white dwarf.

    Implements the Kramers-opacity radiative-envelope relation matching an
    isothermal degenerate core (Mestel 1952; Shapiro & Teukolsky 1983,
    Eq. 4.2.9):

    .. math::
        \\frac{L}{L_\\odot} = 1.7 \\times 10^{-3}
            \\left(\\frac{M}{M_\\odot}\\right)
            \\left(\\frac{T_{\\rm core}}{10^7\\,\\mathrm{K}}\\right)^{7/2}
            \\left(\\frac{0.001}{Z}\\right)

    Note that in Mestel's theory the envelope luminosity scales inversely with
    the radiative-envelope heavy-element opacity ``opacity_z``, whereas
    ``mean_ion_mass_a`` controls the core ion heat capacity in
    :func:`mestel_cooling_age_gyr`; ``mean_ion_mass_a`` is validated here for
    consistent core-composition parameter checking across Mestel diagnostics.

    Parameters
    ----------
    mass_msun:
        White dwarf mass [:math:`M_\\odot`].
    t_core_k:
        Isothermal core temperature [K].
    mean_ion_mass_a:
        Mean core ion mass number :math:`A` (default ``14.0`` for 50/50 C/O).
    opacity_z:
        Radiative-envelope heavy-element mass fraction :math:`Z`
        (default ``0.001``).

    Returns
    -------
    float
        Bolometric luminosity in solar luminosities [:math:`L_\\odot`].
    """
    m = _validate_positive_finite(mass_msun, "mass_msun")
    t_c = _validate_positive_finite(t_core_k, "t_core_k")
    _validate_positive_finite(mean_ion_mass_a, "mean_ion_mass_a")
    z_op = _validate_positive_finite(opacity_z, "opacity_z")
    return MESTEL_LUMINOSITY_COEFF_LSUN * m * math.pow(t_c / _MESTEL_T_REF_K, 3.5) * (_MESTEL_Z_REF / z_op)


def mestel_cooling_age_gyr(
    mass_msun: float,
    luminosity_lsun: float,
    *,
    mean_ion_mass_a: float = DEFAULT_MEAN_ION_MASS_A,
    opacity_z: float = DEFAULT_OPACITY_Z,
) -> float:
    """Compute the Mestel (1952) radiative cooling age of a white dwarf.

    Integrates :math:`L = -\\mathrm{d}U_{\\rm th}/\\mathrm{d}t` for ideal
    non-degenerate core ions (:math:`U_{\\rm th} = \\tfrac{3}{2} N_{\\rm ion} k_B T_{\\rm core}`)
    coupled to :func:`mestel_luminosity_lsun`, yielding the exact
    :math:`t_{\\rm cool} \\propto (M / L)^{5/7}` cooling law:

    .. math::
        t_{\\rm cool} = \\frac{3}{5} \\frac{k_B M T_{\\rm core}(M, L)}{A m_u L}

    Parameters
    ----------
    mass_msun:
        White dwarf mass [:math:`M_\\odot`].
    luminosity_lsun:
        Bolometric luminosity [:math:`L_\\odot`].
    mean_ion_mass_a:
        Mean core ion mass number :math:`A` (default ``14.0`` for 50/50 C/O).
    opacity_z:
        Radiative-envelope heavy-element mass fraction :math:`Z`
        (default ``0.001``).

    Returns
    -------
    float
        Mestel cooling age in gigayears [Gyr].
    """
    m = _validate_positive_finite(mass_msun, "mass_msun")
    lum = _validate_positive_finite(luminosity_lsun, "luminosity_lsun")
    a_ion = _validate_positive_finite(mean_ion_mass_a, "mean_ion_mass_a")
    z_op = _validate_positive_finite(opacity_z, "opacity_z")

    coeff_eff = MESTEL_LUMINOSITY_COEFF_LSUN * (_MESTEL_Z_REF / z_op)
    t_core_k = _MESTEL_T_REF_K * math.pow(lum / (coeff_eff * m), 2.0 / 7.0)
    m_g = m * MSUN_G
    lum_erg_s = lum * LSUN_ERG_S
    t_cool_s = (3.0 / 5.0) * (K_B_CGS * m_g * t_core_k) / (a_ion * M_U_G * lum_erg_s)
    return t_cool_s / GYR_S


def coulomb_coupling_gamma(
    z_ion: float,
    rho_cgs: float,
    t_core_k: float,
    *,
    mean_ion_mass_a: float = DEFAULT_MEAN_ION_MASS_A,
) -> float:
    """Compute the one-component plasma Coulomb coupling parameter :math:`\\Gamma`.

    .. math::
        \\Gamma = \\frac{(Z e)^2}{a_i k_B T_{\\rm core}},
        \\qquad a_i = \\left(\\frac{3 A m_u}{4 \\pi \\rho}\\right)^{1/3}

    Parameters
    ----------
    z_ion:
        Mean nuclear charge :math:`Z` of core ions (e.g., ``6.0`` for C,
        ``8.0`` for O, ``7.0`` for 50/50 C/O).
    rho_cgs:
        Core mass density [:math:`\\mathrm{g\\,cm}^{-3}`].
    t_core_k:
        Core temperature [K].
    mean_ion_mass_a:
        Mean ion mass number :math:`A` (default ``14.0``).

    Returns
    -------
    float
        Dimensionless Coulomb coupling parameter :math:`\\Gamma`.
    """
    z = _validate_positive_finite(z_ion, "z_ion")
    rho = _validate_positive_finite(rho_cgs, "rho_cgs")
    t_c = _validate_positive_finite(t_core_k, "t_core_k")
    a_ion = _validate_positive_finite(mean_ion_mass_a, "mean_ion_mass_a")

    a_i_cm = _ion_sphere_radius_cm(rho, a_ion)
    ze = z * E_ESU
    return (ze * ze) / (a_i_cm * K_B_CGS * t_c)


def crystallization_temp_k(
    z_ion: float,
    rho_cgs: float,
    *,
    mean_ion_mass_a: float = DEFAULT_MEAN_ION_MASS_A,
    gamma_cryst: float = DEFAULT_GAMMA_CRYST,
) -> float:
    """Compute the core crystallization temperature :math:`T_{\\rm cryst}` [K].

    Solves :math:`\\Gamma(T_{\\rm cryst}) = \\Gamma_{\\rm cryst}` (default
    ``175.0``; Fontaine, Brassard & Bergeron 2001; Tremblay et al. 2019):

    .. math::
        T_{\\rm cryst} = \\frac{(Z e)^2}{a_i k_B \\Gamma_{\\rm cryst}}

    Parameters
    ----------
    z_ion:
        Mean nuclear charge :math:`Z` of core ions.
    rho_cgs:
        Core mass density [:math:`\\mathrm{g\\,cm}^{-3}`].
    mean_ion_mass_a:
        Mean ion mass number :math:`A` (default ``14.0``).
    gamma_cryst:
        Crystallization threshold coupling parameter (default ``175.0``).

    Returns
    -------
    float
        Crystallization temperature [K].
    """
    z = _validate_positive_finite(z_ion, "z_ion")
    rho = _validate_positive_finite(rho_cgs, "rho_cgs")
    a_ion = _validate_positive_finite(mean_ion_mass_a, "mean_ion_mass_a")
    gamma_c = _validate_positive_finite(gamma_cryst, "gamma_cryst")

    a_i_cm = _ion_sphere_radius_cm(rho, a_ion)
    ze = z * E_ESU
    return (ze * ze) / (a_i_cm * K_B_CGS * gamma_c)


def debye_temp_k(
    z_ion: float,
    rho_cgs: float,
    *,
    mean_ion_mass_a: float = DEFAULT_MEAN_ION_MASS_A,
) -> float:
    """Compute the ion-plasma Debye temperature :math:`\\Theta_D` [K] of a white dwarf crystal.

    Uses the ion plasma frequency
    :math:`\\Omega_p = \\sqrt{4 \\pi n_i (Z e)^2 / (A m_u)}`
    (Shapiro & Teukolsky 1983, Eq. 4.3.7; Fontaine, Brassard & Bergeron 2001):

    .. math::
        \\Theta_D = \\frac{\\hbar \\Omega_p}{k_B}

    Parameters
    ----------
    z_ion:
        Mean nuclear charge :math:`Z` of core ions.
    rho_cgs:
        Core mass density [:math:`\\mathrm{g\\,cm}^{-3}`].
    mean_ion_mass_a:
        Mean ion mass number :math:`A` (default ``14.0``).

    Returns
    -------
    float
        Debye temperature :math:`\\Theta_D` [K].
    """
    z = _validate_positive_finite(z_ion, "z_ion")
    rho = _validate_positive_finite(rho_cgs, "rho_cgs")
    a_ion = _validate_positive_finite(mean_ion_mass_a, "mean_ion_mass_a")

    m_ion = a_ion * M_U_G
    n_i = rho / m_ion
    ze = z * E_ESU
    omega_p = math.sqrt((4.0 * math.pi * n_i * ze * ze) / m_ion)
    return (HBAR_CGS * omega_p) / K_B_CGS


def crystallization_latent_heat_erg(
    mass_msun: float,
    t_cryst_k: float,
    *,
    mean_ion_mass_a: float = DEFAULT_MEAN_ION_MASS_A,
    k_b_per_ion: float = DEFAULT_LATENT_HEAT_KB_PER_ION,
) -> float:
    """Compute the total latent heat released during white dwarf crystallization.

    .. math::
        E_{\\rm lat} = q_{\\rm lat} \\frac{M}{A m_u} k_B T_{\\rm cryst}

    where :math:`q_{\\rm lat} \\approx 0.77` is the canonical one-component
    plasma latent heat per ion in units of :math:`k_B T_{\\rm cryst}`
    (Van Horn 1968; Fontaine, Brassard & Bergeron 2001; Tremblay et al. 2019).

    Parameters
    ----------
    mass_msun:
        White dwarf mass [:math:`M_\\odot`].
    t_cryst_k:
        Core crystallization temperature [K].
    mean_ion_mass_a:
        Mean ion mass number :math:`A` (default ``14.0``).
    k_b_per_ion:
        Dimensionless latent heat per ion in units of :math:`k_B T_{\\rm cryst}`
        (default ``0.77``).

    Returns
    -------
    float
        Total crystallization latent heat energy [erg].
    """
    m = _validate_positive_finite(mass_msun, "mass_msun")
    t_cryst = _validate_positive_finite(t_cryst_k, "t_cryst_k")
    a_ion = _validate_positive_finite(mean_ion_mass_a, "mean_ion_mass_a")
    q_lat = _validate_positive_finite(k_b_per_ion, "k_b_per_ion")

    n_ions = (m * MSUN_G) / (a_ion * M_U_G)
    return q_lat * n_ions * K_B_CGS * t_cryst


@dataclass(frozen=True)
class WhiteDwarfState:
    """Immutable snapshot of a white dwarf's structure and cooling diagnostics."""

    mass_msun: float
    mu_e: float
    z_ion: float
    mean_ion_mass_a: float
    opacity_z: float
    t_core_k: float
    chandrasekhar_mass_msun: float
    radius_rsun: float
    logg_cgs: float
    gravitational_redshift_kms: float
    mean_density_cgs: float
    luminosity_lsun: float
    cooling_age_gyr: float
    coulomb_gamma: float
    crystallization_temp_k: float
    debye_temp_k: float
    crystallization_latent_heat_erg: float
    is_crystallized: bool
    is_debye_regime: bool

    def to_dict(self) -> Dict[str, Union[float, bool]]:
        """Serialize the white dwarf state to a plain JSON-compatible dict."""
        return {
            "mass_msun": self.mass_msun,
            "mu_e": self.mu_e,
            "z_ion": self.z_ion,
            "mean_ion_mass_a": self.mean_ion_mass_a,
            "opacity_z": self.opacity_z,
            "t_core_k": self.t_core_k,
            "chandrasekhar_mass_msun": self.chandrasekhar_mass_msun,
            "radius_rsun": self.radius_rsun,
            "logg_cgs": self.logg_cgs,
            "gravitational_redshift_kms": self.gravitational_redshift_kms,
            "mean_density_cgs": self.mean_density_cgs,
            "luminosity_lsun": self.luminosity_lsun,
            "cooling_age_gyr": self.cooling_age_gyr,
            "coulomb_gamma": self.coulomb_gamma,
            "crystallization_temp_k": self.crystallization_temp_k,
            "debye_temp_k": self.debye_temp_k,
            "crystallization_latent_heat_erg": self.crystallization_latent_heat_erg,
            "is_crystallized": self.is_crystallized,
            "is_debye_regime": self.is_debye_regime,
        }


def evaluate_white_dwarf(
    mass_msun: float,
    t_core_k: float,
    *,
    mu_e: float = DEFAULT_MU_E,
    z_ion: float = DEFAULT_Z_ION,
    mean_ion_mass_a: float = DEFAULT_MEAN_ION_MASS_A,
    opacity_z: float = DEFAULT_OPACITY_Z,
    rho_cgs: Optional[float] = None,
    gamma_cryst: float = DEFAULT_GAMMA_CRYST,
    k_b_per_ion: float = DEFAULT_LATENT_HEAT_KB_PER_ION,
) -> WhiteDwarfState:
    """Evaluate a complete white dwarf structure and cooling state.

    Combines the Chandrasekhar mass limit, Nauenberg (1972) mass-radius
    relation, Mestel (1952) radiative cooling, and one-component plasma
    crystallization / Debye diagnostics into an immutable
    :class:`WhiteDwarfState`.

    If ``rho_cgs`` is omitted (``None``), the mean stellar density
    :math:`\\bar{\\rho} = 3 M / (4 \\pi R^3)` is used as the characteristic
    density for :math:`\\Gamma`, :math:`T_{\\rm cryst}`, and :math:`\\Theta_D`.

    Parameters
    ----------
    mass_msun:
        White dwarf mass [:math:`M_\\odot`], strictly between ``0`` and
        ``chandrasekhar_mass_msun(mu_e)``.
    t_core_k:
        Isothermal core temperature [K].
    mu_e:
        Mean molecular weight per free electron (default ``2.0``).
    z_ion:
        Mean nuclear charge :math:`Z` of core ions (default ``7.0``).
    mean_ion_mass_a:
        Mean ion mass number :math:`A` (default ``14.0``).
    opacity_z:
        Radiative-envelope heavy-element mass fraction :math:`Z`
        (default ``0.001``).
    rho_cgs:
        Optional explicit core mass density [:math:`\\mathrm{g\\,cm}^{-3}`].
        Defaults to the mean density derived from ``mass_msun`` and the
        Nauenberg radius.
    gamma_cryst:
        Crystallization threshold coupling parameter (default ``175.0``).
    k_b_per_ion:
        Latent heat per ion in units of :math:`k_B T_{\\rm cryst}`
        (default ``0.77``).

    Returns
    -------
    WhiteDwarfState
        Frozen summary dataclass of structural and cooling diagnostics.
    """
    m = _validate_positive_finite(mass_msun, "mass_msun")
    t_c = _validate_positive_finite(t_core_k, "t_core_k")
    mu = _validate_positive_finite(mu_e, "mu_e")
    z = _validate_positive_finite(z_ion, "z_ion")
    a_ion = _validate_positive_finite(mean_ion_mass_a, "mean_ion_mass_a")
    z_op = _validate_positive_finite(opacity_z, "opacity_z")
    gamma_c = _validate_positive_finite(gamma_cryst, "gamma_cryst")
    q_lat = _validate_positive_finite(k_b_per_ion, "k_b_per_ion")

    m_ch = chandrasekhar_mass_msun(mu)
    radius_rsun = white_dwarf_radius_rsun(m, mu_e=mu)
    logg = white_dwarf_logg_cgs(m, radius_rsun)
    v_grav = white_dwarf_gravitational_redshift_kms(m, radius_rsun)

    r_cm = radius_rsun * RSUN_CM
    mean_rho_cgs = (m * MSUN_G) / ((4.0 / 3.0) * math.pi * math.pow(r_cm, 3.0))
    eval_rho_cgs = mean_rho_cgs if rho_cgs is None else _validate_positive_finite(rho_cgs, "rho_cgs")

    lum_lsun = mestel_luminosity_lsun(m, t_c, mean_ion_mass_a=a_ion, opacity_z=z_op)
    age_gyr = mestel_cooling_age_gyr(m, lum_lsun, mean_ion_mass_a=a_ion, opacity_z=z_op)

    gamma = coulomb_coupling_gamma(z, eval_rho_cgs, t_c, mean_ion_mass_a=a_ion)
    t_cryst = crystallization_temp_k(z, eval_rho_cgs, mean_ion_mass_a=a_ion, gamma_cryst=gamma_c)
    theta_d = debye_temp_k(z, eval_rho_cgs, mean_ion_mass_a=a_ion)
    e_lat = crystallization_latent_heat_erg(m, t_cryst, mean_ion_mass_a=a_ion, k_b_per_ion=q_lat)

    return WhiteDwarfState(
        mass_msun=m,
        mu_e=mu,
        z_ion=z,
        mean_ion_mass_a=a_ion,
        opacity_z=z_op,
        t_core_k=t_c,
        chandrasekhar_mass_msun=m_ch,
        radius_rsun=radius_rsun,
        logg_cgs=logg,
        gravitational_redshift_kms=v_grav,
        mean_density_cgs=eval_rho_cgs,
        luminosity_lsun=lum_lsun,
        cooling_age_gyr=age_gyr,
        coulomb_gamma=gamma,
        crystallization_temp_k=t_cryst,
        debye_temp_k=theta_d,
        crystallization_latent_heat_erg=e_lat,
        is_crystallized=gamma >= gamma_c,
        is_debye_regime=t_c < theta_d,
    )
