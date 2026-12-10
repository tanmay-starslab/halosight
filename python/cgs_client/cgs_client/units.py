"""Pure-Python astrophysical unit conversions and CGM/ICM plasma thermodynamics.

Zero-dependency, offline utilities providing CODATA 2018 / IAU 2015 CGS
constants, exact round-trip unit conversions, and standard circumgalactic and
intracluster medium (CGM/ICM) thermodynamic diagnostics without requiring
``astropy`` or ``scipy``.

References
----------
- CODATA 2018 / SI 2019 exact physical constants (:math:`c`, :math:`k_B`,
  :math:`e`, :math:`m_p`, :math:`G`).
- IAU 2012 Resolution B2 (exact astronomical unit) and IAU 2015 Resolutions
  B2/B3 (parsec definition and nominal solar mass parameter
  :math:`(\\mathcal{GM})_\\odot^{\\mathrm{N}}`).
- Voit et al. (2015), ApJ, 808, L30 (precipitation criterion
  :math:`t_{\\mathrm{cool}} / t_{\\mathrm{ff}} \\approx 10`).
"""

from __future__ import annotations

import math
import numbers
from typing import Any

__all__ = [
    "AU_CM",
    "C_CM_S",
    "DEFAULT_GAMMA_MONATOMIC",
    "DEFAULT_MU_IONIZED",
    "DEFAULT_X_H",
    "DEFAULT_Y_HE",
    "EV_ERG",
    "G_CGS",
    "GM_SUN_CGS",
    "GYR_S",
    "JULIAN_YEAR_S",
    "KB_ERG_K",
    "KEV_ERG",
    "KEV_TO_K",
    "KM_CM",
    "KPC_CM",
    "MPC_CM",
    "MP_G",
    "MSUN_G",
    "PC_CM",
    "SIGMA_T_CM2",
    "cm_to_kpc",
    "cm_to_mpc",
    "cooling_time_gyr",
    "eddington_luminosity_erg_s",
    "electron_density_cm3",
    "freefall_time_gyr",
    "g_to_msun",
    "gas_entropy_kev_cm2",
    "gyr_to_s",
    "kelvin_to_kev",
    "kev_to_kelvin",
    "kpc_to_cm",
    "mpc_to_cm",
    "msun_to_g",
    "number_density_h_cm3",
    "s_to_gyr",
    "sound_speed_kms",
    "thermal_pressure_cgs",
    "thermal_pressure_k_cm3",
]

#: Exact speed of light in vacuum [cm s^-1] (SI 2019 / CODATA 2018).
C_CM_S: float = 2.997_924_58e10

#: Exact Boltzmann constant [erg K^-1] (SI 2019 / CODATA 2018).
KB_ERG_K: float = 1.380_649e-16

#: Exact electron-volt [erg] (SI 2019 / CODATA 2018).
EV_ERG: float = 1.602_176_634e-12

#: Exact kiloelectron-volt [erg] (10^3 eV).
KEV_ERG: float = 1.0e3 * EV_ERG

#: Exact conversion factor 1 keV / k_B [K keV^-1] (SI 2019 / CODATA 2018).
KEV_TO_K: float = KEV_ERG / KB_ERG_K

#: Proton mass [g] (CODATA 2018).
MP_G: float = 1.672_621_923_69e-24

#: Newtonian gravitational constant [cm^3 g^-1 s^-2] (CODATA 2018).
G_CGS: float = 6.674_30e-8

#: Exact astronomical unit [cm] (IAU 2012 Resolution B2).
AU_CM: float = 1.495_978_707e13

#: Parsec [cm] defined as (648000 / pi) au (IAU 2015 Resolution B2).
PC_CM: float = (648_000.0 / math.pi) * AU_CM

#: Kiloparsec [cm] (10^3 pc).
KPC_CM: float = 1.0e3 * PC_CM

#: Megaparsec [cm] (10^6 pc).
MPC_CM: float = 1.0e6 * PC_CM

#: Exact nominal solar mass parameter (GM)_sun^N [cm^3 s^-2] (IAU 2015 Resolution B3).
GM_SUN_CGS: float = 1.327_124_4e26

#: Nominal solar mass [g] from (GM)_sun^N / G (IAU 2015 B3, CODATA 2018 G).
MSUN_G: float = GM_SUN_CGS / G_CGS

#: Thomson cross-section [cm^2] (CODATA 2018: 6.6524587321e-29 m^2).
SIGMA_T_CM2: float = 6.652_458_732_1e-25

#: Exact Julian year [s] (365.25 * 86400 s, IAU).
JULIAN_YEAR_S: float = 31_557_600.0

#: Exact gigayear [s] (10^9 Julian years).
GYR_S: float = 1.0e9 * JULIAN_YEAR_S

#: Exact kilometer [cm].
KM_CM: float = 1.0e5

#: Default primordial hydrogen mass fraction X_H.
DEFAULT_X_H: float = 0.76

#: Default primordial helium mass fraction Y_He.
DEFAULT_Y_HE: float = 0.24

#: Default mean molecular weight for fully ionized primordial gas (X=0.76, Y=0.24).
DEFAULT_MU_IONIZED: float = 0.59

#: Adiabatic index for an ideal monatomic gas (5/3).
DEFAULT_GAMMA_MONATOMIC: float = 5.0 / 3.0

#: Tolerance for mass-fraction sum X_H + Y_He <= 1.
_MASS_FRAC_TOL: float = 1.0e-12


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


# ---------------------------------------------------------------------------
# Length / Mass / Time / Energy Unit Converters
# ---------------------------------------------------------------------------


def kpc_to_cm(kpc: float) -> float:
    """Convert a non-negative length from kiloparsecs [kpc] to centimeters [cm]."""
    return _validate_non_negative(kpc, "kpc") * KPC_CM


def cm_to_kpc(cm: float) -> float:
    """Convert a non-negative length from centimeters [cm] to kiloparsecs [kpc]."""
    return _validate_non_negative(cm, "cm") / KPC_CM


def mpc_to_cm(mpc: float) -> float:
    """Convert a non-negative length from megaparsecs [Mpc] to centimeters [cm]."""
    return _validate_non_negative(mpc, "mpc") * MPC_CM


def cm_to_mpc(cm: float) -> float:
    """Convert a non-negative length from centimeters [cm] to megaparsecs [Mpc]."""
    return _validate_non_negative(cm, "cm") / MPC_CM


def msun_to_g(msun: float) -> float:
    """Convert a non-negative mass from solar masses [M_sun] to grams [g]."""
    return _validate_non_negative(msun, "msun") * MSUN_G


def g_to_msun(grams: float) -> float:
    """Convert a non-negative mass from grams [g] to solar masses [M_sun]."""
    return _validate_non_negative(grams, "grams") / MSUN_G


def gyr_to_s(gyr: float) -> float:
    """Convert a non-negative time interval from gigayears [Gyr] to seconds [s]."""
    return _validate_non_negative(gyr, "gyr") * GYR_S


def s_to_gyr(seconds: float) -> float:
    """Convert a non-negative time interval from seconds [s] to gigayears [Gyr]."""
    return _validate_non_negative(seconds, "seconds") / GYR_S


def kev_to_kelvin(kev: float) -> float:
    """Convert a non-negative thermal energy k_B T [keV] to temperature [K]."""
    return _validate_non_negative(kev, "kev") * KEV_TO_K


def kelvin_to_kev(temp_k: float) -> float:
    """Convert a non-negative temperature [K] to thermal energy k_B T [keV]."""
    return _validate_non_negative(temp_k, "temp_k") / KEV_TO_K


# ---------------------------------------------------------------------------
# CGM / ICM Plasma Thermodynamics
# ---------------------------------------------------------------------------


def number_density_h_cm3(rho_g_cm3: float, *, x_h: float = DEFAULT_X_H) -> float:
    """Compute hydrogen number density :math:`n_H = X_H \\rho / m_p` [cm^-3].

    Parameters
    ----------
    rho_g_cm3:
        Total gas mass density [g cm^-3] (non-negative).
    x_h:
        Hydrogen mass fraction in ``[0, 1]`` (default ``0.76``).
    """
    rho_val = _validate_non_negative(rho_g_cm3, "rho_g_cm3")
    xh_val = _require_finite_float(x_h, "x_h")
    if xh_val < 0.0 or xh_val > 1.0:
        raise ValueError(f"x_h must be in [0, 1], got {x_h!r}")
    return xh_val * rho_val / MP_G


def electron_density_cm3(
    n_h_cm3: float,
    *,
    x_h: float = DEFAULT_X_H,
    y_he: float = DEFAULT_Y_HE,
) -> float:
    """Compute free electron number density for fully ionized primordial H+He [cm^-3].

    Uses :math:`n_e = n_H (1 + Y_{\\mathrm{He}} / (2 X_H))`, assuming 1 electron per
    hydrogen nucleus and 2 electrons per helium nucleus with :math:`m_{\\mathrm{He}} \\approx 4 m_p`.

    Parameters
    ----------
    n_h_cm3:
        Hydrogen number density [cm^-3] (non-negative).
    x_h:
        Hydrogen mass fraction in ``(0, 1]`` (default ``0.76``).
    y_he:
        Helium mass fraction in ``[0, 1]`` with ``x_h + y_he <= 1`` (default ``0.24``).
    """
    nh_val = _validate_non_negative(n_h_cm3, "n_h_cm3")
    xh_val = _validate_positive(x_h, "x_h")
    if xh_val > 1.0:
        raise ValueError(f"x_h must be in (0, 1], got {x_h!r}")
    yhe_val = _require_finite_float(y_he, "y_he")
    if yhe_val < 0.0 or yhe_val > 1.0:
        raise ValueError(f"y_he must be in [0, 1], got {y_he!r}")
    if xh_val + yhe_val > 1.0 + _MASS_FRAC_TOL:
        raise ValueError(
            f"x_h + y_he must not exceed 1.0, got {xh_val + yhe_val!r} "
            f"(x_h={x_h!r}, y_he={y_he!r})"
        )
    return nh_val * (1.0 + yhe_val / (2.0 * xh_val))


def thermal_pressure_k_cm3(n_tot_cm3: float, temp_k: float) -> float:
    """Compute thermal pressure :math:`P / k_B = n_{\\mathrm{tot}} T` [K cm^-3]."""
    n_val = _validate_non_negative(n_tot_cm3, "n_tot_cm3")
    t_val = _validate_non_negative(temp_k, "temp_k")
    return n_val * t_val


def thermal_pressure_cgs(n_tot_cm3: float, temp_k: float) -> float:
    """Compute thermal pressure :math:`P = n_{\\mathrm{tot}} k_B T` [erg cm^-3]."""
    return thermal_pressure_k_cm3(n_tot_cm3, temp_k) * KB_ERG_K


def gas_entropy_kev_cm2(temp_k: float, n_e_cm3: float) -> float:
    """Compute X-ray/ICM gas entropy index :math:`K = k_B T / n_e^{2/3}` [keV cm^2].

    Parameters
    ----------
    temp_k:
        Gas temperature [K] (non-negative).
    n_e_cm3:
        Electron number density [cm^-3] (strictly positive).
    """
    t_kev = kelvin_to_kev(temp_k)
    ne_val = _validate_positive(n_e_cm3, "n_e_cm3")
    return t_kev / math.pow(ne_val, 2.0 / 3.0)


def sound_speed_kms(
    temp_k: float,
    *,
    mu: float = DEFAULT_MU_IONIZED,
    gamma: float = DEFAULT_GAMMA_MONATOMIC,
) -> float:
    """Compute adiabatic sound speed :math:`c_s = \\sqrt{\\gamma k_B T / (\\mu m_p)}` [km s^-1].

    Parameters
    ----------
    temp_k:
        Gas temperature [K] (non-negative).
    mu:
        Mean molecular weight (strictly positive; default ``0.59`` for ionized primordial gas).
    gamma:
        Adiabatic index (strictly positive; default ``5/3`` for monatomic ideal gas).
    """
    t_val = _validate_non_negative(temp_k, "temp_k")
    mu_val = _validate_positive(mu, "mu")
    gamma_val = _validate_positive(gamma, "gamma")
    cs_cm_s = math.sqrt((gamma_val * KB_ERG_K * t_val) / (mu_val * MP_G))
    return cs_cm_s / KM_CM


def cooling_time_gyr(
    n_tot_cm3: float,
    n_h_cm3: float,
    temp_k: float,
    lambda_erg_cm3_s: float,
    *,
    gamma: float = DEFAULT_GAMMA_MONATOMIC,
) -> float:
    """Compute isochoric radiative cooling time [Gyr].

    Uses :math:`t_{\\mathrm{cool}} = \\frac{1}{\\gamma - 1} \\frac{n_{\\mathrm{tot}} k_B T}{n_H^2 \\Lambda}`.

    Parameters
    ----------
    n_tot_cm3:
        Total particle number density :math:`n_{\\mathrm{tot}}` [cm^-3] (strictly positive).
    n_h_cm3:
        Hydrogen number density :math:`n_H` [cm^-3] (strictly positive).
    temp_k:
        Gas temperature [K] (strictly positive).
    lambda_erg_cm3_s:
        Normalized cooling function :math:`\\Lambda(T, Z)` [erg cm^3 s^-1] (strictly positive).
    gamma:
        Adiabatic index strictly greater than ``1.0`` (default ``5/3``).
    """
    n_tot_val = _validate_positive(n_tot_cm3, "n_tot_cm3")
    n_h_val = _validate_positive(n_h_cm3, "n_h_cm3")
    t_val = _validate_positive(temp_k, "temp_k")
    lam_val = _validate_positive(lambda_erg_cm3_s, "lambda_erg_cm3_s")
    gamma_val = _require_finite_float(gamma, "gamma")
    if gamma_val <= 1.0:
        raise ValueError(f"gamma must be strictly greater than 1.0, got {gamma!r}")
    t_cool_s = (n_tot_val * KB_ERG_K * t_val) / ((gamma_val - 1.0) * n_h_val * n_h_val * lam_val)
    return t_cool_s / GYR_S


def freefall_time_gyr(rho_g_cm3: float) -> float:
    """Compute gravitational free-fall time :math:`t_{\\mathrm{ff}} = \\sqrt{3\\pi / (32 G \\rho)}` [Gyr].

    Parameters
    ----------
    rho_g_cm3:
        Mean enclosed mass density [g cm^-3] (strictly positive).
    """
    rho_val = _validate_positive(rho_g_cm3, "rho_g_cm3")
    t_ff_s = math.sqrt((3.0 * math.pi) / (32.0 * G_CGS * rho_val))
    return t_ff_s / GYR_S


def eddington_luminosity_erg_s(mass_msun: float, mu_e: float) -> float:
    """Eddington luminosity for Thomson scattering, the one shared implementation.

    .. math::
        L_{\\mathrm{Edd}} = \\frac{4 \\pi G M \\mu_e m_p c}{\\sigma_T}

    ``mu_e`` (mean molecular weight per free electron) has no default on purpose:
    ``1.0`` gives the pure-hydrogen value 1.257e38 (M / Msun) erg/s and ``1.17``
    the solar-composition value 1.471e38 (M / Msun) erg/s (Shapiro & Teukolsky
    1983, Sec. 14.5). Module-level ``eddington_luminosity_erg_s`` functions
    elsewhere in ``cgs_client`` delegate here with their documented ``mu_e``.

    Parameters
    ----------
    mass_msun:
        Accretor mass [Msun], strictly positive.
    mu_e:
        Mean molecular weight per free electron, strictly positive.

    Returns
    -------
    float
        Eddington luminosity [erg s^-1].
    """
    mass = _validate_positive(mass_msun, "mass_msun")
    mu = _validate_positive(mu_e, "mu_e")
    return (4.0 * math.pi * GM_SUN_CGS * mass * mu * MP_G * C_CM_S) / SIGMA_T_CM2
