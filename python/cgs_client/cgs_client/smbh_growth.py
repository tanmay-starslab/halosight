"""Pure-Python cosmological SMBH growth, Sołtan (1982) argument & high-z seed mass module.

Zero-dependency, offline utilities for Eddington-limited supermassive black hole
(SMBH) mass assembly, high-redshift quasar seed-mass constraints, and the
Sołtan (1982) cosmological radiative-efficiency argument:

- Effective Salpeter (1964) mass e-folding time
  :math:`t_e = \\frac{\\eta}{1 - \\eta} \\frac{t_{\\mathrm{Edd}}}{\\lambda_{\\mathrm{Edd}} f_{\\mathrm{duty}}}`
  derived from CGS fundamental constants
  :math:`t_{\\mathrm{Edd}} = \\frac{\\sigma_T c}{4 \\pi G \\mu_e m_p}`.
- Exponential Eddington-limited SMBH mass growth
  :math:`M_{\\mathrm{BH}}(t) = M_{\\mathrm{seed}} \\exp(t / t_e)` with explicit
  overflow protection for extreme e-folding counts (:math:`t / t_e > 500`).
- Exact round-trip inversions for the required initial seed mass
  :math:`M_{\\mathrm{seed}} = M_{\\mathrm{target}} \\exp(-t / t_e)` and the
  required growth duration :math:`t = t_e \\ln(M_{\\mathrm{target}} / M_{\\mathrm{seed}})`
  (Inayoshi, Visbal & Haiman 2020).
- Sołtan (1982) local SMBH mass density
  :math:`\\rho_{\\mathrm{BH}} = \\frac{1 - \\eta}{\\eta c^2} u_{\\mathrm{bol}}`
  converted to :math:`M_\\odot\\,\\mathrm{Mpc}^{-3}`, and its exact inverse for
  the population-averaged radiative efficiency
  :math:`\\bar{\\eta} = \\frac{u_{\\mathrm{bol}} / c^2}{\\rho_{\\mathrm{BH}} + u_{\\mathrm{bol}} / c^2}`
  (Sołtan 1982; Yu & Tremaine 2002; Marconi et al. 2004).

All physical constants follow IAU 2015 Resolution B3 and CODATA 2018 / SI 2019
CGS (Gaussian) conventions.

References
----------
- Salpeter, E. E. (1964), ApJ, 140, 796 (accretion of interstellar matter by
  massive objects; exponential mass-growth timescale).
- Sołtan, A. (1982), MNRAS, 200, 115 (masses of quasars; integral constraint
  linking quasar bolometric light to local SMBH mass density).
- Yu, Q., & Tremaine, S. (2002), MNRAS, 335, 965 (observational constraints on
  growth of massive black holes and mean radiative efficiency).
- Marconi, A., Risaliti, G., Gilli, R., Hunt, L. K., Maiolino, R., &
  Salvati, M. (2004), MNRAS, 351, 169 (local supermassive black holes, relics
  of active galactic nuclei, and the X-ray background).
- Inayoshi, K., Visbal, E., & Haiman, Z. (2020), ARA&A, 58, 27 (the assembly of
  the first massive black holes; Pop III vs. direct-collapse seed requirements).
"""

from __future__ import annotations

from dataclasses import dataclass
import math

__all__ = [
    "C_CM_S",
    "DEFAULT_DUTY_CYCLE",
    "DEFAULT_EDDINGTON_RATIO",
    "DEFAULT_EFFICIENCY_ETA",
    "DEFAULT_MU_E",
    "G_CGS",
    "GM_SUN_CGS",
    "MAX_GROWTH_EFOLDINGS",
    "MPC_CM",
    "MP_G",
    "MSUN_G",
    "MYR_S",
    "SIGMA_T_CM2",
    "T_EDD_PURE_H_MYR",
    "YR_S",
    "SMBHSeedGrowthSummary",
    "Soltan82Summary",
    "eddington_grown_bh_mass_msun",
    "growth_time_required_myr",
    "required_seed_mass_msun",
    "salpeter_efolding_time_myr",
    "soltan82_bh_mass_density_msun_mpc3",
    "soltan82_mean_radiative_efficiency",
    "summarize_smbh_growth",
    "summarize_soltan82",
]

#: Exact speed of light in vacuum [cm s^-1] (SI 2019 / CODATA 2018).
C_CM_S: float = 2.997_924_58e10

#: Newtonian gravitational constant [cm^3 g^-1 s^-2] (CODATA 2018).
G_CGS: float = 6.674_30e-8

#: Nominal solar mass parameter (GM)_sun [cm^3 s^-2] (IAU 2015 Resolution B3 exact).
GM_SUN_CGS: float = 1.327_124_4e26

#: Solar mass M_sun = (GM)_sun / G [g].
MSUN_G: float = GM_SUN_CGS / G_CGS

#: Proton mass m_p [g] (CODATA 2018).
MP_G: float = 1.672_621_923_69e-24

#: Thomson electron-scattering cross section sigma_T [cm^2] (CODATA 2018).
SIGMA_T_CM2: float = 6.652_458_732_1e-25

#: Megaparsec in centimetres [cm] (IAU 2012/2015 exact au definition).
MPC_CM: float = 3.085_677_581_491_367_3e24

#: Julian year in seconds [s] (365.25 * 86400 s).
YR_S: float = 3.155_76e7

#: Megayear in seconds [s].
MYR_S: float = 1.0e6 * YR_S

#: Pure-hydrogen (mu_e = 1) Eddington timescale t_Edd = sigma_T c / (4 pi G m_p) [Myr].
T_EDD_PURE_H_MYR: float = (SIGMA_T_CM2 * C_CM_S) / (4.0 * math.pi * G_CGS * MP_G * MYR_S)

#: Canonical thin-disk radiative efficiency eta (Shakura & Sunyaev 1973; Yu & Tremaine 2002).
DEFAULT_EFFICIENCY_ETA: float = 0.1

#: Default Eddington ratio lambda_Edd = L_bol / L_Edd.
DEFAULT_EDDINGTON_RATIO: float = 1.0

#: Default active accretion duty cycle f_duty in (0, 1].
DEFAULT_DUTY_CYCLE: float = 1.0

#: Default mean molecular weight per free electron mu_e for ionized H+He plasma.
DEFAULT_MU_E: float = 1.17

#: Maximum permitted exponential e-foldings t / t_e before guarding against overflow.
MAX_GROWTH_EFOLDINGS: float = 500.0

#: Conversion factor from g cm^-3 to M_sun Mpc^-3.
_G_CM3_TO_MSUN_MPC3: float = (MPC_CM**3) / MSUN_G


def _require_finite_float(value: object, name: str) -> float:
    """Validate that ``value`` is a finite real number (rejecting booleans)."""
    if isinstance(value, bool) or not isinstance(value, (int, float)):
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


def _validate_efficiency_eta(efficiency_eta: float) -> float:
    eta = _require_finite_float(efficiency_eta, "efficiency_eta")
    if eta <= 0.0 or eta >= 1.0:
        raise ValueError(f"efficiency_eta must satisfy 0 < efficiency_eta < 1, got {efficiency_eta!r}")
    return eta


def _validate_duty_cycle(duty_cycle: float) -> float:
    f_duty = _require_finite_float(duty_cycle, "duty_cycle")
    if f_duty <= 0.0 or f_duty > 1.0:
        raise ValueError(f"duty_cycle must satisfy 0 < duty_cycle <= 1, got {duty_cycle!r}")
    return f_duty


@dataclass(frozen=True)
class SMBHSeedGrowthSummary:
    """Frozen summary of Eddington-limited exponential SMBH mass growth.

    Attributes
    ----------
    m_seed_msun:
        Initial seed black hole mass :math:`M_{\\mathrm{seed}}` [:math:`M_\\odot`].
    m_final_msun:
        Final black hole mass :math:`M_{\\mathrm{BH}}(t)` [:math:`M_\\odot`].
    growth_time_myr:
        Elapsed growth duration :math:`t` [Myr].
    efficiency_eta:
        Radiative efficiency :math:`\\eta \\in (0, 1)`.
    eddington_ratio:
        Bolometric Eddington ratio :math:`\\lambda_{\\mathrm{Edd}} = L_{\\mathrm{bol}} / L_{\\mathrm{Edd}} > 0`.
    duty_cycle:
        Active accretion duty cycle :math:`f_{\\mathrm{duty}} \\in (0, 1]`.
    mu_e:
        Mean molecular weight per free electron :math:`\\mu_e > 0`.
    salpeter_efolding_time_myr:
        Effective e-folding timescale :math:`t_e` [Myr].
    n_efoldings:
        Number of mass e-foldings :math:`t / t_e`.
    mass_growth_factor:
        Multiplicative mass ratio :math:`M_{\\mathrm{BH}}(t) / M_{\\mathrm{seed}} = \\exp(t / t_e)`.
    """

    m_seed_msun: float
    m_final_msun: float
    growth_time_myr: float
    efficiency_eta: float
    eddington_ratio: float
    duty_cycle: float
    mu_e: float
    salpeter_efolding_time_myr: float
    n_efoldings: float
    mass_growth_factor: float


@dataclass(frozen=True)
class Soltan82Summary:
    """Frozen summary of the Sołtan (1982) cosmological SMBH mass density budget.

    Attributes
    ----------
    integrated_bol_energy_density_erg_cm3:
        Integrated comoving bolometric AGN energy density :math:`u_{\\mathrm{bol}}`
        [:math:`\\mathrm{erg\\,cm^{-3}}`].
    efficiency_eta:
        Mean radiative efficiency :math:`\\eta \\in (0, 1)`.
    rho_bh_msun_mpc3:
        Implied local SMBH mass density :math:`\\rho_{\\mathrm{BH}}`
        [:math:`M_\\odot\\,\\mathrm{Mpc}^{-3}`].
    rho_bh_g_cm3:
        Implied local SMBH mass density :math:`\\rho_{\\mathrm{BH}}`
        [:math:`\\mathrm{g\\,cm^{-3}}`].
    radiative_mass_equivalent_msun_mpc3:
        Radiated rest-mass equivalent density :math:`u_{\\mathrm{bol}} / c^2`
        [:math:`M_\\odot\\,\\mathrm{Mpc}^{-3}`].
    total_accreted_mass_density_msun_mpc3:
        Total accreted baryonic mass density
        :math:`\\rho_{\\mathrm{acc}} = \\rho_{\\mathrm{BH}} / (1 - \\eta) = u_{\\mathrm{bol}} / (\\eta c^2)`
        [:math:`M_\\odot\\,\\mathrm{Mpc}^{-3}`].
    """

    integrated_bol_energy_density_erg_cm3: float
    efficiency_eta: float
    rho_bh_msun_mpc3: float
    rho_bh_g_cm3: float
    radiative_mass_equivalent_msun_mpc3: float
    total_accreted_mass_density_msun_mpc3: float


def salpeter_efolding_time_myr(
    efficiency_eta: float = DEFAULT_EFFICIENCY_ETA,
    *,
    eddington_ratio: float = DEFAULT_EDDINGTON_RATIO,
    duty_cycle: float = DEFAULT_DUTY_CYCLE,
    mu_e: float = DEFAULT_MU_E,
) -> float:
    """Compute the effective Salpeter (1964) SMBH mass e-folding time [Myr].

    For accretion at Eddington ratio :math:`\\lambda_{\\mathrm{Edd}} = L / L_{\\mathrm{Edd}}`,
    radiative efficiency :math:`\\eta`, and active duty cycle :math:`f_{\\mathrm{duty}}`,
    a fraction :math:`(1 - \\eta)` of accreted rest mass is retained by the black hole,
    yielding exponential mass growth :math:`M_{\\mathrm{BH}}(t) = M_{\\mathrm{seed}} \\exp(t / t_e)`
    with e-folding timescale

    .. math::

        t_e = \\frac{\\eta}{1 - \\eta} \\frac{t_{\\mathrm{Edd}}}{\\lambda_{\\mathrm{Edd}} f_{\\mathrm{duty}}},
        \\qquad
        t_{\\mathrm{Edd}} = \\frac{\\sigma_T c}{4 \\pi G \\mu_e m_p}.

    For pure hydrogen (:math:`\\mu_e = 1`), :math:`t_{\\mathrm{Edd}} \\approx 450.5\\,\\mathrm{Myr}`
    and :math:`t_e \\approx 50.1\\,\\mathrm{Myr}` at :math:`\\eta = 0.1, \\lambda_{\\mathrm{Edd}} = 1, f_{\\mathrm{duty}} = 1`.
    For ionized primordial/cosmic H+He plasma (:math:`\\mu_e = 1.17`),
    :math:`t_{\\mathrm{Edd}} \\approx 385.0\\,\\mathrm{Myr}` and :math:`t_e \\approx 42.8\\,\\mathrm{Myr}`.

    Parameters
    ----------
    efficiency_eta:
        Radiative efficiency :math:`\\eta \\in (0, 1)` (default ``0.1``).
    eddington_ratio:
        Eddington ratio :math:`\\lambda_{\\mathrm{Edd}} > 0` (default ``1.0``).
    duty_cycle:
        Active accretion duty cycle :math:`f_{\\mathrm{duty}} \\in (0, 1]` (default ``1.0``).
    mu_e:
        Mean molecular weight per free electron :math:`\\mu_e > 0` (default ``1.17``).

    Returns
    -------
    float
        Effective SMBH mass e-folding time :math:`t_e` in Myr.

    Raises
    ------
    ValueError
        If any argument is non-finite, boolean, or outside its physical domain.
    """
    eta = _validate_efficiency_eta(efficiency_eta)
    lam = _validate_positive(eddington_ratio, "eddington_ratio")
    f_duty = _validate_duty_cycle(duty_cycle)
    mu = _validate_positive(mu_e, "mu_e")

    t_edd_myr = T_EDD_PURE_H_MYR / mu
    return (eta / (1.0 - eta)) * (t_edd_myr / (lam * f_duty))


def eddington_grown_bh_mass_msun(
    m_seed_msun: float,
    growth_time_myr: float,
    *,
    efficiency_eta: float = DEFAULT_EFFICIENCY_ETA,
    eddington_ratio: float = DEFAULT_EDDINGTON_RATIO,
    duty_cycle: float = DEFAULT_DUTY_CYCLE,
    mu_e: float = DEFAULT_MU_E,
) -> float:
    """Compute final SMBH mass after exponential Eddington-limited growth [:math:`M_\\odot`].

    Evaluates

    .. math::

        M_{\\mathrm{BH}}(t) = M_{\\mathrm{seed}} \\exp\\!\\left(\\frac{t}{t_e}\\right)

    where :math:`t_e` is returned by :func:`salpeter_efolding_time_myr`.

    Parameters
    ----------
    m_seed_msun:
        Initial seed black hole mass :math:`M_{\\mathrm{seed}} > 0` [:math:`M_\\odot`].
    growth_time_myr:
        Elapsed growth time :math:`t \\ge 0` [Myr].
    efficiency_eta:
        Radiative efficiency :math:`\\eta \\in (0, 1)` (default ``0.1``).
    eddington_ratio:
        Eddington ratio :math:`\\lambda_{\\mathrm{Edd}} > 0` (default ``1.0``).
    duty_cycle:
        Active accretion duty cycle :math:`f_{\\mathrm{duty}} \\in (0, 1]` (default ``1.0``).
    mu_e:
        Mean molecular weight per free electron :math:`\\mu_e > 0` (default ``1.17``).

    Returns
    -------
    float
        Grown SMBH mass :math:`M_{\\mathrm{BH}}(t)` [:math:`M_\\odot`].

    Raises
    ------
    ValueError
        If any argument fails physical-domain validation.
    OverflowError
        If :math:`t / t_e > 500` or the resulting mass overflows finite float64 range.
    """
    m_seed = _validate_positive(m_seed_msun, "m_seed_msun")
    t_myr = _validate_non_negative(growth_time_myr, "growth_time_myr")
    t_e = salpeter_efolding_time_myr(
        efficiency_eta,
        eddington_ratio=eddington_ratio,
        duty_cycle=duty_cycle,
        mu_e=mu_e,
    )

    n_efoldings = t_myr / t_e
    if n_efoldings > MAX_GROWTH_EFOLDINGS:
        raise OverflowError(
            f"Growth requires {n_efoldings:.2f} e-foldings, exceeding overflow guard "
            f"MAX_GROWTH_EFOLDINGS={MAX_GROWTH_EFOLDINGS:.1f}"
        )

    m_final = m_seed * math.exp(n_efoldings)
    if not math.isfinite(m_final):
        raise OverflowError("eddington_grown_bh_mass_msun overflowed finite float64 range")
    return m_final


def required_seed_mass_msun(
    m_target_msun: float,
    growth_time_myr: float,
    *,
    efficiency_eta: float = DEFAULT_EFFICIENCY_ETA,
    eddington_ratio: float = DEFAULT_EDDINGTON_RATIO,
    duty_cycle: float = DEFAULT_DUTY_CYCLE,
    mu_e: float = DEFAULT_MU_E,
) -> float:
    """Invert Eddington growth to find the required initial seed mass [:math:`M_\\odot`].

    Evaluates

    .. math::

        M_{\\mathrm{seed}} = M_{\\mathrm{target}} \\exp\\!\\left(-\\frac{t}{t_e}\\right)

    providing the exact round-trip inverse of :func:`eddington_grown_bh_mass_msun`.
    For example, assembling a :math:`10^9\\,M_\\odot` quasar at :math:`z \\approx 7`
    over :math:`t \\approx 600\\,\\mathrm{Myr}` at :math:`\\eta = 0.1, \\lambda_{\\mathrm{Edd}} = 1`
    requires :math:`M_{\\mathrm{seed}} \\sim 8 \\times 10^2\\text{--}6 \\times 10^3\\,M_\\odot`
    depending on :math:`\\mu_e` (Inayoshi, Visbal & Haiman 2020).

    Parameters
    ----------
    m_target_msun:
        Observed or target SMBH mass :math:`M_{\\mathrm{target}} > 0` [:math:`M_\\odot`].
    growth_time_myr:
        Available growth time :math:`t \\ge 0` [Myr].
    efficiency_eta:
        Radiative efficiency :math:`\\eta \\in (0, 1)` (default ``0.1``).
    eddington_ratio:
        Eddington ratio :math:`\\lambda_{\\mathrm{Edd}} > 0` (default ``1.0``).
    duty_cycle:
        Active accretion duty cycle :math:`f_{\\mathrm{duty}} \\in (0, 1]` (default ``1.0``).
    mu_e:
        Mean molecular weight per free electron :math:`\\mu_e > 0` (default ``1.17``).

    Returns
    -------
    float
        Required initial seed black hole mass :math:`M_{\\mathrm{seed}}` [:math:`M_\\odot`].

    Raises
    ------
    ValueError
        If any argument fails physical-domain validation.
    """
    m_target = _validate_positive(m_target_msun, "m_target_msun")
    t_myr = _validate_non_negative(growth_time_myr, "growth_time_myr")
    t_e = salpeter_efolding_time_myr(
        efficiency_eta,
        eddington_ratio=eddington_ratio,
        duty_cycle=duty_cycle,
        mu_e=mu_e,
    )

    n_efoldings = t_myr / t_e
    if n_efoldings <= MAX_GROWTH_EFOLDINGS:
        return m_target * math.exp(-n_efoldings)
    log_seed = math.log(m_target) - n_efoldings
    if log_seed < -745.0:
        return 0.0
    return math.exp(log_seed)


def growth_time_required_myr(
    m_seed_msun: float,
    m_target_msun: float,
    *,
    efficiency_eta: float = DEFAULT_EFFICIENCY_ETA,
    eddington_ratio: float = DEFAULT_EDDINGTON_RATIO,
    duty_cycle: float = DEFAULT_DUTY_CYCLE,
    mu_e: float = DEFAULT_MU_E,
) -> float:
    """Compute the time required for an SMBH to grow from seed to target mass [Myr].

    Evaluates

    .. math::

        t = t_e \\ln\\!\\left(\\frac{M_{\\mathrm{target}}}{M_{\\mathrm{seed}}}\\right)

    where :math:`t_e` is the effective Salpeter e-folding time from
    :func:`salpeter_efolding_time_myr`.

    Parameters
    ----------
    m_seed_msun:
        Initial seed black hole mass :math:`M_{\\mathrm{seed}} > 0` [:math:`M_\\odot`].
    m_target_msun:
        Target SMBH mass :math:`M_{\\mathrm{target}} \\ge M_{\\mathrm{seed}} > 0` [:math:`M_\\odot`].
    efficiency_eta:
        Radiative efficiency :math:`\\eta \\in (0, 1)` (default ``0.1``).
    eddington_ratio:
        Eddington ratio :math:`\\lambda_{\\mathrm{Edd}} > 0` (default ``1.0``).
    duty_cycle:
        Active accretion duty cycle :math:`f_{\\mathrm{duty}} \\in (0, 1]` (default ``1.0``).
    mu_e:
        Mean molecular weight per free electron :math:`\\mu_e > 0` (default ``1.17``).

    Returns
    -------
    float
        Required growth time :math:`t \\ge 0` [Myr].

    Raises
    ------
    ValueError
        If any argument fails validation or :math:`M_{\\mathrm{target}} < M_{\\mathrm{seed}}`.
    """
    m_seed = _validate_positive(m_seed_msun, "m_seed_msun")
    m_target = _validate_positive(m_target_msun, "m_target_msun")
    if m_target < m_seed:
        raise ValueError(f"m_target_msun ({m_target!r}) must be >= m_seed_msun ({m_seed!r})")

    t_e = salpeter_efolding_time_myr(
        efficiency_eta,
        eddington_ratio=eddington_ratio,
        duty_cycle=duty_cycle,
        mu_e=mu_e,
    )
    if m_target == m_seed:
        return 0.0
    return t_e * (math.log(m_target) - math.log(m_seed))


def soltan82_bh_mass_density_msun_mpc3(
    integrated_bol_energy_density_erg_cm3: float,
    *,
    efficiency_eta: float = DEFAULT_EFFICIENCY_ETA,
) -> float:
    """Compute local SMBH mass density via the Sołtan (1982) argument [:math:`M_\\odot\\,\\mathrm{Mpc}^{-3}`].

    Relates the integrated comoving bolometric energy density :math:`u_{\\mathrm{bol}}`
    emitted by quasars and AGN over cosmic history to the present-day accreted
    SMBH mass density (Sołtan 1982; Yu & Tremaine 2002; Marconi et al. 2004):

    .. math::

        \\rho_{\\mathrm{BH}} = \\frac{1 - \\eta}{\\eta c^2} u_{\\mathrm{bol}},

    converted from CGS (:math:`\\mathrm{g\\,cm^{-3}}`) to
    :math:`M_\\odot\\,\\mathrm{Mpc}^{-3}`. For
    :math:`u_{\\mathrm{bol}} \\sim 10^{-15}\\,\\mathrm{erg\\,cm^{-3}}` and
    :math:`\\eta = 0.1`, this gives
    :math:`\\rho_{\\mathrm{BH}} \\approx 1.48 \\times 10^5\\,M_\\odot\\,\\mathrm{Mpc}^{-3}`.

    Parameters
    ----------
    integrated_bol_energy_density_erg_cm3:
        Integrated comoving bolometric AGN energy density :math:`u_{\\mathrm{bol}} > 0`
        [:math:`\\mathrm{erg\\,cm^{-3}}`].
    efficiency_eta:
        Mean radiative efficiency :math:`\\eta \\in (0, 1)` (default ``0.1``).

    Returns
    -------
    float
        Local accreted SMBH mass density :math:`\\rho_{\\mathrm{BH}}`
        [:math:`M_\\odot\\,\\mathrm{Mpc}^{-3}`].

    Raises
    ------
    ValueError
        If any argument fails physical-domain validation.
    """
    u_bol = _validate_positive(
        integrated_bol_energy_density_erg_cm3,
        "integrated_bol_energy_density_erg_cm3",
    )
    eta = _validate_efficiency_eta(efficiency_eta)

    rho_rad_g_cm3 = u_bol / (C_CM_S * C_CM_S)
    rho_bh_g_cm3 = ((1.0 - eta) / eta) * rho_rad_g_cm3
    return rho_bh_g_cm3 * _G_CM3_TO_MSUN_MPC3


def soltan82_mean_radiative_efficiency(
    integrated_bol_energy_density_erg_cm3: float,
    rho_bh_msun_mpc3: float,
) -> float:
    """Invert the Sołtan (1982) relation to infer mean radiative efficiency :math:`\\bar{\\eta}`.

    Given the integrated comoving bolometric energy density :math:`u_{\\mathrm{bol}}`
    and the local SMBH mass density :math:`\\rho_{\\mathrm{BH}}`, solves
    :math:`\\rho_{\\mathrm{BH}} = \\frac{1 - \\bar{\\eta}}{\\bar{\\eta} c^2} u_{\\mathrm{bol}}`
    exactly for :math:`\\bar{\\eta} \\in (0, 1)`:

    .. math::

        \\bar{\\eta} = \\frac{u_{\\mathrm{bol}} / c^2}{\\rho_{\\mathrm{BH}} + u_{\\mathrm{bol}} / c^2}.

    Parameters
    ----------
    integrated_bol_energy_density_erg_cm3:
        Integrated comoving bolometric AGN energy density :math:`u_{\\mathrm{bol}} > 0`
        [:math:`\\mathrm{erg\\,cm^{-3}}`].
    rho_bh_msun_mpc3:
        Local SMBH mass density :math:`\\rho_{\\mathrm{BH}} > 0`
        [:math:`M_\\odot\\,\\mathrm{Mpc}^{-3}`].

    Returns
    -------
    float
        Population-averaged radiative efficiency :math:`\\bar{\\eta} \\in (0, 1)`.

    Raises
    ------
    ValueError
        If any argument fails physical-domain validation or extreme dynamic
        range causes float64 rounding outside ``(0, 1)``.
    """
    u_bol = _validate_positive(
        integrated_bol_energy_density_erg_cm3,
        "integrated_bol_energy_density_erg_cm3",
    )
    rho_bh_msun = _validate_positive(rho_bh_msun_mpc3, "rho_bh_msun_mpc3")

    rho_rad_msun_mpc3 = (u_bol / (C_CM_S * C_CM_S)) * _G_CM3_TO_MSUN_MPC3
    eta = rho_rad_msun_mpc3 / (rho_bh_msun + rho_rad_msun_mpc3)
    if not (0.0 < eta < 1.0):
        raise ValueError(
            f"Inputs have extreme dynamic range causing inferred efficiency_eta to round outside (0, 1): got {eta!r}"
        )
    return eta


def summarize_smbh_growth(
    m_seed_msun: float,
    growth_time_myr: float,
    *,
    efficiency_eta: float = DEFAULT_EFFICIENCY_ETA,
    eddington_ratio: float = DEFAULT_EDDINGTON_RATIO,
    duty_cycle: float = DEFAULT_DUTY_CYCLE,
    mu_e: float = DEFAULT_MU_E,
) -> SMBHSeedGrowthSummary:
    """Compute a frozen :class:`SMBHSeedGrowthSummary` bundle for Eddington growth.

    Parameters
    ----------
    m_seed_msun:
        Initial seed black hole mass :math:`M_{\\mathrm{seed}} > 0` [:math:`M_\\odot`].
    growth_time_myr:
        Elapsed growth duration :math:`t \\ge 0` [Myr].
    efficiency_eta:
        Radiative efficiency :math:`\\eta \\in (0, 1)` (default ``0.1``).
    eddington_ratio:
        Eddington ratio :math:`\\lambda_{\\mathrm{Edd}} > 0` (default ``1.0``).
    duty_cycle:
        Active accretion duty cycle :math:`f_{\\mathrm{duty}} \\in (0, 1]` (default ``1.0``).
    mu_e:
        Mean molecular weight per free electron :math:`\\mu_e > 0` (default ``1.17``).

    Returns
    -------
    SMBHSeedGrowthSummary
        Frozen dataclass containing seed mass, final mass, e-folding time,
        number of e-foldings, and multiplicative growth factor.
    """
    m_seed = _validate_positive(m_seed_msun, "m_seed_msun")
    t_myr = _validate_non_negative(growth_time_myr, "growth_time_myr")
    eta = _validate_efficiency_eta(efficiency_eta)
    lam = _validate_positive(eddington_ratio, "eddington_ratio")
    f_duty = _validate_duty_cycle(duty_cycle)
    mu = _validate_positive(mu_e, "mu_e")

    t_e = salpeter_efolding_time_myr(
        eta,
        eddington_ratio=lam,
        duty_cycle=f_duty,
        mu_e=mu,
    )
    n_efold = t_myr / t_e
    m_final = eddington_grown_bh_mass_msun(
        m_seed,
        t_myr,
        efficiency_eta=eta,
        eddington_ratio=lam,
        duty_cycle=f_duty,
        mu_e=mu,
    )
    growth_factor = math.exp(n_efold)

    return SMBHSeedGrowthSummary(
        m_seed_msun=m_seed,
        m_final_msun=m_final,
        growth_time_myr=t_myr,
        efficiency_eta=eta,
        eddington_ratio=lam,
        duty_cycle=f_duty,
        mu_e=mu,
        salpeter_efolding_time_myr=t_e,
        n_efoldings=n_efold,
        mass_growth_factor=growth_factor,
    )


def summarize_soltan82(
    integrated_bol_energy_density_erg_cm3: float,
    *,
    efficiency_eta: float = DEFAULT_EFFICIENCY_ETA,
) -> Soltan82Summary:
    """Compute a frozen :class:`Soltan82Summary` bundle for the Sołtan (1982) budget.

    Parameters
    ----------
    integrated_bol_energy_density_erg_cm3:
        Integrated comoving bolometric AGN energy density :math:`u_{\\mathrm{bol}} > 0`
        [:math:`\\mathrm{erg\\,cm^{-3}}`].
    efficiency_eta:
        Mean radiative efficiency :math:`\\eta \\in (0, 1)` (default ``0.1``).

    Returns
    -------
    Soltan82Summary
        Frozen dataclass containing :math:`\\rho_{\\mathrm{BH}}` in both
        :math:`M_\\odot\\,\\mathrm{Mpc}^{-3}` and :math:`\\mathrm{g\\,cm^{-3}}`,
        radiated mass-equivalent density, and total accreted baryonic mass density.
    """
    u_bol = _validate_positive(
        integrated_bol_energy_density_erg_cm3,
        "integrated_bol_energy_density_erg_cm3",
    )
    eta = _validate_efficiency_eta(efficiency_eta)

    rho_rad_g_cm3 = u_bol / (C_CM_S * C_CM_S)
    rho_bh_g_cm3 = ((1.0 - eta) / eta) * rho_rad_g_cm3
    rho_bh_msun = rho_bh_g_cm3 * _G_CM3_TO_MSUN_MPC3
    rho_rad_msun = rho_rad_g_cm3 * _G_CM3_TO_MSUN_MPC3
    rho_acc_msun = rho_bh_msun + rho_rad_msun

    return Soltan82Summary(
        integrated_bol_energy_density_erg_cm3=u_bol,
        efficiency_eta=eta,
        rho_bh_msun_mpc3=rho_bh_msun,
        rho_bh_g_cm3=rho_bh_g_cm3,
        radiative_mass_equivalent_msun_mpc3=rho_rad_msun,
        total_accreted_mass_density_msun_mpc3=rho_acc_msun,
    )
