"""Pure-Python IGM/CGM photoionization heating and CMB/AGN Compton cooling physics.

Zero-dependency, offline utilities for computing radiative heating and inverse
Compton thermal exchange in the intergalactic medium (IGM) and circumgalactic
medium (CGM):

- Optically-thin mean excess photoelectron energy for a power-law ionizing
  background :math:`J_\\nu \\propto \\nu^{-\\alpha}` interacting with neutral
  hydrogen (:math:`\\sigma_\\nu \\propto \\nu^{-3}`):
  :math:`\\langle E_{\\mathrm{pe}} \\rangle = h\\nu_0 / (\\alpha + 2)`
  (Osterbrock & Ferland 2006, §2.4; Hui & Gnedin 1997; McQuinn 2016).
- Volumetric hydrogen photoionization heating rate
  :math:`\\mathcal{H}_{\\mathrm{PI}} = n_{\\mathrm{HI}} \\Gamma_{\\mathrm{HI}} \\langle E_{\\mathrm{pe}} \\rangle`
  in :math:`\\mathrm{erg\\,cm^{-3}\\,s^{-1}}` (Haardt & Madau 2012).
- Exact non-relativistic Compton cooling timescale off the cosmic microwave
  background (CMB):
  :math:`t_{\\mathrm{Comp}}(z) = \\frac{3 m_e c}{8 \\sigma_T u_{\\mathrm{CMB}}(z)} \\frac{1}{x_e}`
  scaling as :math:`(1 + z)^{-4}` (Weymann 1965; Peebles 1993), together with
  the volumetric Compton cooling/heating rate
  :math:`\\Lambda_C = \\frac{4 \\sigma_T u_{\\mathrm{CMB}}(z) k_B}{m_e c} n_e (T - T_{\\mathrm{CMB}}(z))`.
- Non-relativistic Compton equilibrium temperature
  :math:`T_{\\mathrm{IC}} = \\langle E \\rangle / (4 k_B)` for a power-law AGN
  spectral energy distribution :math:`F_E \\propto E^{-\\alpha}` over
  :math:`[E_{\\min}, E_{\\max}]` with numerically stable transitions at
  :math:`\\alpha = 1` and :math:`\\alpha = 2` (Sazonov, Ostriker & Sunyaev 2004).

All physical constants follow CODATA 2018 / SI 2019 exact CGS values and IAU
2012/2015 astronomical definitions.

References
----------
- Weymann, R. (1965), Phys. Fluids, 8, 2112 (diffusion approximation for
  Compton energy exchange between electrons and a blackbody radiation field).
- Peebles, P. J. E. (1993), *Principles of Physical Cosmology* (Princeton
  Univ. Press), §6 (CMB Compton cooling timescale and thermal coupling).
- Hui, L., & Gnedin, N. Y. (1997), MNRAS, 292, 27 (equation of state of the
  photoionized intergalactic medium; photoheating and Compton cooling).
- Sazonov, S. Y., Ostriker, J. P., & Sunyaev, R. A. (2004), MNRAS, 347, 144
  (quasar broadband SED and Compton equilibrium temperature :math:`T_{\\mathrm{IC}}`).
- Osterbrock, D. E., & Ferland, G. J. (2006), *Astrophysics of Gaseous Nebulae
  and Active Galactic Nuclei*, 2nd ed. (University Science Books), §2.4
  (mean photoelectron energy for power-law ionizing spectra).
- Fixsen, D. J. (2009), ApJ, 707, 916 (present-day CMB monopole temperature
  :math:`T_{\\mathrm{CMB},0} = 2.72548 \\pm 0.00057\\,\\mathrm{K}`).
- Haardt, F., & Madau, P. (2012), ApJ, 746, 125 (radiative transfer in a
  clumpy universe; cosmic UV background photoionization and photoheating rates).
- McQuinn, M. (2016), ARA&A, 54, 313 (evolution of the intergalactic medium;
  photoheating, reionization thermal memory, and Compton cooling).
"""

from __future__ import annotations

import math
from dataclasses import dataclass
from typing import Any

__all__ = [
    "A_RAD_CGS",
    "AGNComptonEquilibrium",
    "C_CGS",
    "CMBComptonState",
    "EV_ERG",
    "GYR_S",
    "H_PLANCK_CGS",
    "JULIAN_YEAR_S",
    "KEV_ERG",
    "K_BOLTZMANN_CGS",
    "M_ELECTRON_CGS",
    "PhotoheatingState",
    "RYDBERG_H_EV",
    "SIGMA_SB_CGS",
    "SIGMA_THOMSON_CGS",
    "T_CMB0_K",
    "agn_compton_temp_k",
    "cmb_compton_cooling_rate_cgs",
    "cmb_compton_cooling_time_gyr",
    "cmb_energy_density_cgs",
    "cmb_temperature_k",
    "evaluate_agn_compton_equilibrium",
    "evaluate_cmb_compton_state",
    "evaluate_photoheating_state",
    "mean_photoelectron_energy_ev",
    "photoionization_heating_rate_cgs",
]

#: Speed of light in vacuum [cm s^-1] (SI 2019 exact).
C_CGS: float = 2.997_924_58e10

#: Planck constant [erg s] (SI 2019 exact).
H_PLANCK_CGS: float = 6.626_070_15e-27

#: Boltzmann constant [erg K^-1] (SI 2019 exact).
K_BOLTZMANN_CGS: float = 1.380_649e-16

#: Electronvolt [erg] (SI 2019 exact).
EV_ERG: float = 1.602_176_634e-12

#: Kiloelectronvolt [erg] (10^3 eV).
KEV_ERG: float = 1.0e3 * EV_ERG

#: Electron rest mass [g] (CODATA 2018).
M_ELECTRON_CGS: float = 9.109_383_7015e-28

#: Thomson scattering cross-section [cm^2] (CODATA 2018).
SIGMA_THOMSON_CGS: float = 6.652_458_7321e-25

#: Stefan-Boltzmann constant [erg cm^-2 s^-1 K^-4] (derived from exact SI 2019).
SIGMA_SB_CGS: float = (2.0 * (math.pi**5) * (K_BOLTZMANN_CGS**4)) / (15.0 * (H_PLANCK_CGS**3) * (C_CGS**2))

#: Radiation energy density constant a_r = 4 sigma_SB / c [erg cm^-3 K^-4].
A_RAD_CGS: float = 4.0 * SIGMA_SB_CGS / C_CGS

#: Hydrogen Lyman-limit ionization threshold energy h nu_0 [eV].
RYDBERG_H_EV: float = 13.5984

#: Present-day CMB monopole temperature [K] (Fixsen 2009, ApJ, 707, 916).
T_CMB0_K: float = 2.72548

#: Exact IAU Julian year [s] (365.25 * 86400 s).
JULIAN_YEAR_S: float = 365.25 * 86_400.0

#: Gigayear [s] (10^9 Julian years).
GYR_S: float = 1.0e9 * JULIAN_YEAR_S


@dataclass(frozen=True)
class PhotoheatingState:
    """Summary of optically-thin hydrogen photoionization heating.

    Attributes
    ----------
    spectral_index_alpha : float
        Ionizing background power-law spectral index :math:`\\alpha` where
        :math:`J_\\nu \\propto \\nu^{-\\alpha}` (:math:`\\alpha > -2`).
    threshold_ev : float
        Photoionization threshold energy :math:`h\\nu_0` in eV.
    mean_photoelectron_energy_ev : float
        Mean excess kinetic energy per photoelectron
        :math:`\\langle E_{\\mathrm{pe}} \\rangle` in eV.
    n_hi_cm3 : float
        Neutral hydrogen number density :math:`n_{\\mathrm{HI}}` in
        :math:`\\mathrm{cm}^{-3}`.
    gamma_hi_s : float
        Hydrogen photoionization rate :math:`\\Gamma_{\\mathrm{HI}}` in
        :math:`\\mathrm{s}^{-1}`.
    heating_rate_cgs : float
        Volumetric photoionization heating rate
        :math:`\\mathcal{H}_{\\mathrm{PI}}` in
        :math:`\\mathrm{erg\\,cm^{-3}\\,s^{-1}}`.
    """

    spectral_index_alpha: float
    threshold_ev: float
    mean_photoelectron_energy_ev: float
    n_hi_cm3: float
    gamma_hi_s: float
    heating_rate_cgs: float


@dataclass(frozen=True)
class CMBComptonState:
    """Summary of non-relativistic CMB Compton thermal coupling for ionized gas.

    Attributes
    ----------
    redshift : float
        Cosmological redshift :math:`z \\ge 0`.
    t_cmb0_k : float
        Present-day CMB temperature :math:`T_{\\mathrm{CMB},0}` in K.
    t_cmb_z_k : float
        CMB temperature at redshift :math:`z`,
        :math:`T_{\\mathrm{CMB}}(z) = T_{\\mathrm{CMB},0}(1 + z)`, in K.
    u_cmb_z_cgs : float
        CMB radiation energy density :math:`u_{\\mathrm{CMB}}(z)` in
        :math:`\\mathrm{erg\\,cm^{-3}}`.
    temp_k : float
        Gas kinetic temperature :math:`T` in K.
    n_e_cm3 : float
        Free electron number density :math:`n_e` in :math:`\\mathrm{cm}^{-3}`.
    x_e_per_particle : float
        Electron fraction per total thermal particle :math:`x_e = n_e / n_{\\mathrm{tot}}`
        (0.5 for pure fully-ionized hydrogen).
    cooling_time_gyr : float
        Compton thermal relaxation timescale :math:`t_{\\mathrm{Comp}}(z)` in Gyr.
    cooling_rate_cgs : float
        Volumetric Compton cooling rate :math:`\\Lambda_C` in
        :math:`\\mathrm{erg\\,cm^{-3}\\,s^{-1}}` (positive for cooling,
        negative for heating, exact ``0.0`` at equilibrium).
    regime : str
        Thermal exchange direction: ``"cooling"`` when :math:`T > T_{\\mathrm{CMB}}(z)`,
        ``"heating"`` when :math:`T < T_{\\mathrm{CMB}}(z)`, or
        ``"equilibrium"`` when :math:`T == T_{\\mathrm{CMB}}(z)`.
    """

    redshift: float
    t_cmb0_k: float
    t_cmb_z_k: float
    u_cmb_z_cgs: float
    temp_k: float
    n_e_cm3: float
    x_e_per_particle: float
    cooling_time_gyr: float
    cooling_rate_cgs: float
    regime: str


@dataclass(frozen=True)
class AGNComptonEquilibrium:
    """Summary of non-relativistic AGN Compton equilibrium temperature.

    Attributes
    ----------
    alpha_energy : float
        Power-law energy spectral index :math:`\\alpha` where
        :math:`F_E \\propto E^{-\\alpha}`.
    e_min_kev : float
        Lower photon energy bound :math:`E_{\\min}` in keV.
    e_max_kev : float
        Upper photon energy bound :math:`E_{\\max}` in keV.
    mean_photon_energy_kev : float
        Flux-weighted mean photon energy :math:`\\langle E \\rangle` in keV.
    compton_temp_k : float
        Compton equilibrium temperature :math:`T_{\\mathrm{IC}} = \\langle E \\rangle / (4 k_B)`
        in K.
    """

    alpha_energy: float
    e_min_kev: float
    e_max_kev: float
    mean_photon_energy_kev: float
    compton_temp_k: float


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


def _phi_expm1_over_x(u: float) -> float:
    """Evaluate (exp(u) - 1) / u smoothly for |u| <= 500."""
    if abs(u) <= 1.0e-8:
        # 4th-order Maclaurin series: exact to < 1e-34 for |u| <= 1e-8.
        return 1.0 + u * (0.5 + u * (1.0 / 6.0 + u / 24.0))
    return math.expm1(u) / u


def _log_phi_expm1_over_x(u: float) -> float:
    """Evaluate log((exp(u) - 1) / u) without overflow for any finite real u."""
    if abs(u) <= 1.0e-8:
        return math.log1p(u * (0.5 + u * (1.0 / 6.0 + u / 24.0)))
    if u > 0.0:
        return u + math.log(-math.expm1(-u)) - math.log(u)
    return math.log(-math.expm1(u)) - math.log(-u)


def _mean_powerlaw_energy_kev(alpha_energy: float, e_max_kev: float, e_min_kev: float) -> float:
    """Compute flux-weighted mean photon energy <E> for F_E ~ E^-alpha on [e_min, e_max]."""
    log_ratio = math.log(e_max_kev / e_min_kev)
    u_num = (2.0 - alpha_energy) * log_ratio
    u_den = (1.0 - alpha_energy) * log_ratio

    if abs(u_num) <= 500.0 and abs(u_den) <= 500.0:
        ratio = _phi_expm1_over_x(u_num) / _phi_expm1_over_x(u_den)
    else:
        ratio = math.exp(_log_phi_expm1_over_x(u_num) - _log_phi_expm1_over_x(u_den))
    return e_min_kev * ratio


def cmb_temperature_k(redshift: float, *, t_cmb0_k: float = T_CMB0_K) -> float:
    """Compute the CMB blackbody temperature at redshift :math:`z`.

    .. math::
        T_{\\mathrm{CMB}}(z) = T_{\\mathrm{CMB},0} (1 + z)

    Parameters
    ----------
    redshift : float
        Cosmological redshift :math:`z \\ge 0`.
    t_cmb0_k : float, optional
        Present-day CMB temperature in K (default ``2.72548``; Fixsen 2009).

    Returns
    -------
    float
        CMB temperature :math:`T_{\\mathrm{CMB}}(z)` in K.
    """
    z = _validate_non_negative(redshift, "redshift")
    t0 = _validate_positive(t_cmb0_k, "t_cmb0_k")
    return t0 * (1.0 + z)


def cmb_energy_density_cgs(redshift: float, *, t_cmb0_k: float = T_CMB0_K) -> float:
    """Compute the CMB radiation energy density at redshift :math:`z`.

    .. math::
        u_{\\mathrm{CMB}}(z) = a_r T_{\\mathrm{CMB},0}^4 (1 + z)^4

    Parameters
    ----------
    redshift : float
        Cosmological redshift :math:`z \\ge 0`.
    t_cmb0_k : float, optional
        Present-day CMB temperature in K (default ``2.72548``; Fixsen 2009).

    Returns
    -------
    float
        CMB radiation energy density :math:`u_{\\mathrm{CMB}}(z)` in
        :math:`\\mathrm{erg\\,cm^{-3}}`.
    """
    t_z = cmb_temperature_k(redshift, t_cmb0_k=t_cmb0_k)
    return A_RAD_CGS * (t_z**4)


def mean_photoelectron_energy_ev(
    spectral_index_alpha: float,
    *,
    threshold_ev: float = RYDBERG_H_EV,
) -> float:
    """Compute the exact optically-thin mean photoelectron energy for a power-law spectrum.

    For an optically-thin hydrogenic absorber with photoionization cross-section
    :math:`\\sigma_\\nu \\propto \\nu^{-3}` illuminated by a power-law ionizing
    radiation field :math:`J_\\nu \\propto \\nu^{-\\alpha}` above threshold
    :math:`h\\nu_0` (Osterbrock & Ferland 2006, §2.4; Hui & Gnedin 1997;
    McQuinn 2016):

    .. math::
        \\langle E_{\\mathrm{pe}} \\rangle
        = \\frac{\\int_{\\nu_0}^{\\infty} h(\\nu - \\nu_0) \\, \\nu^{-(\\alpha + 4)} \\, d\\nu}
               {\\int_{\\nu_0}^{\\infty} \\nu^{-(\\alpha + 4)} \\, d\\nu}
        = \\frac{h\\nu_0}{\\alpha + 2}

    valid for :math:`\\alpha > -2` so that the heating integral converges.
    For a soft galaxy-dominated UV background (:math:`\\alpha = 3`),
    :math:`\\langle E_{\\mathrm{pe}} \\rangle \\approx 2.72\\,\\mathrm{eV}`;
    for a harder quasar spectrum (:math:`\\alpha = 1.5`),
    :math:`\\langle E_{\\mathrm{pe}} \\rangle \\approx 3.89\\,\\mathrm{eV}`.

    Parameters
    ----------
    spectral_index_alpha : float
        Power-law spectral index :math:`\\alpha` of :math:`J_\\nu \\propto \\nu^{-\\alpha}`
        (must satisfy :math:`\\alpha > -2`).
    threshold_ev : float, optional
        Ionization threshold energy :math:`h\\nu_0` in eV (default ``13.5984``
        for neutral hydrogen).

    Returns
    -------
    float
        Mean excess kinetic energy per photoelectron
        :math:`\\langle E_{\\mathrm{pe}} \\rangle` in eV.
    """
    alpha = _require_finite_float(spectral_index_alpha, "spectral_index_alpha")
    if alpha <= -2.0:
        raise ValueError(f"spectral_index_alpha must be strictly greater than -2.0, got {spectral_index_alpha!r}")
    e0 = _validate_positive(threshold_ev, "threshold_ev")
    return e0 / (alpha + 2.0)


def photoionization_heating_rate_cgs(
    n_hi_cm3: float,
    gamma_hi_s: float,
    mean_pe_ev: float,
) -> float:
    """Compute the volumetric hydrogen photoionization heating rate in CGS units.

    Evaluates the optically-thin photoheating rate per unit volume
    (Hui & Gnedin 1997; Haardt & Madau 2012):

    .. math::
        \\mathcal{H}_{\\mathrm{PI}} = n_{\\mathrm{HI}} \\, \\Gamma_{\\mathrm{HI}}
        \\, \\langle E_{\\mathrm{pe}} \\rangle

    Parameters
    ----------
    n_hi_cm3 : float
        Neutral hydrogen number density :math:`n_{\\mathrm{HI}}` in
        :math:`\\mathrm{cm}^{-3}` (:math:`> 0`).
    gamma_hi_s : float
        Hydrogen photoionization rate :math:`\\Gamma_{\\mathrm{HI}}` in
        :math:`\\mathrm{s}^{-1}` (:math:`> 0`).
    mean_pe_ev : float
        Mean excess photoelectron energy :math:`\\langle E_{\\mathrm{pe}} \\rangle`
        in eV (:math:`> 0`).

    Returns
    -------
    float
        Volumetric photoionization heating rate :math:`\\mathcal{H}_{\\mathrm{PI}}`
        in :math:`\\mathrm{erg\\,cm^{-3}\\,s^{-1}}`.
    """
    n_hi = _validate_positive(n_hi_cm3, "n_hi_cm3")
    gamma_hi = _validate_positive(gamma_hi_s, "gamma_hi_s")
    e_pe_ev = _validate_positive(mean_pe_ev, "mean_pe_ev")
    return n_hi * gamma_hi * (e_pe_ev * EV_ERG)


def cmb_compton_cooling_time_gyr(
    redshift: float,
    *,
    t_cmb0_k: float = T_CMB0_K,
    x_e_per_particle: float = 0.5,
) -> float:
    """Compute the non-relativistic CMB Compton cooling timescale in Gyr.

    Evaluates the e-folding thermal relaxation timescale of non-relativistic
    ionized gas scattering off CMB photons (Weymann 1965; Peebles 1993, §6;
    Hui & Gnedin 1997; McQuinn 2016):

    .. math::
        t_{\\mathrm{Comp}}(z)
        = \\frac{3 m_e c}{8 \\sigma_T u_{\\mathrm{CMB}}(z)} \\frac{1}{x_e}

    where :math:`x_e = n_e / n_{\\mathrm{tot}}` is the electron fraction per
    thermal particle (``0.5`` for pure fully-ionized hydrogen, where
    :math:`n_e = n_p = n_{\\mathrm{tot}} / 2`). Because
    :math:`u_{\\mathrm{CMB}}(z) \\propto (1 + z)^4`, :math:`t_{\\mathrm{Comp}}(z)`
    scales as :math:`(1 + z)^{-4}`: at :math:`z = 0`,
    :math:`t_{\\mathrm{Comp}} \\approx 2337\\,\\mathrm{Gyr}` for pure H,
    dropping below the Hubble time at :math:`z \\gtrsim 6\\text{--}8`.

    Parameters
    ----------
    redshift : float
        Cosmological redshift :math:`z \\ge 0`.
    t_cmb0_k : float, optional
        Present-day CMB temperature in K (default ``2.72548``; Fixsen 2009).
    x_e_per_particle : float, optional
        Electron fraction per total thermal particle :math:`n_e / n_{\\mathrm{tot}}`
        satisfying :math:`0 < x_e \\le 1` (default ``0.5`` for pure ionized H).

    Returns
    -------
    float
        Compton cooling timescale :math:`t_{\\mathrm{Comp}}(z)` in Gyr.
    """
    x_e = _validate_positive(x_e_per_particle, "x_e_per_particle")
    if x_e > 1.0:
        raise ValueError(f"x_e_per_particle must be in (0, 1], got {x_e_per_particle!r}")
    u_cmb = cmb_energy_density_cgs(redshift, t_cmb0_k=t_cmb0_k)
    t_comp_s = (3.0 * M_ELECTRON_CGS * C_CGS) / (8.0 * SIGMA_THOMSON_CGS * u_cmb * x_e)
    return t_comp_s / GYR_S


def cmb_compton_cooling_rate_cgs(
    temp_k: float,
    n_e_cm3: float,
    redshift: float,
    *,
    t_cmb0_k: float = T_CMB0_K,
) -> float:
    """Compute the volumetric CMB Compton cooling (or heating) rate in CGS units.

    Evaluates the net volumetric energy loss rate of non-relativistic thermal
    electrons scattering off the CMB blackbody field (Weymann 1965;
    Peebles 1993; Hui & Gnedin 1997):

    .. math::
        \\Lambda_C = \\frac{4 \\sigma_T u_{\\mathrm{CMB}}(z) k_B}{m_e c}
        \\, n_e \\left(T - T_{\\mathrm{CMB}}(z)\\right)

    The returned value is positive for net cooling (:math:`T > T_{\\mathrm{CMB}}(z)`),
    negative for net Compton heating (:math:`T < T_{\\mathrm{CMB}}(z)`), and
    identically ``0.0`` when :math:`T == T_{\\mathrm{CMB}}(z)`.

    Parameters
    ----------
    temp_k : float
        Gas kinetic temperature :math:`T` in K (:math:`> 0`).
    n_e_cm3 : float
        Free electron number density :math:`n_e` in :math:`\\mathrm{cm}^{-3}`
        (:math:`> 0`).
    redshift : float
        Cosmological redshift :math:`z \\ge 0`.
    t_cmb0_k : float, optional
        Present-day CMB temperature in K (default ``2.72548``; Fixsen 2009).

    Returns
    -------
    float
        Volumetric Compton cooling rate :math:`\\Lambda_C` in
        :math:`\\mathrm{erg\\,cm^{-3}\\,s^{-1}}`.
    """
    temp = _validate_positive(temp_k, "temp_k")
    n_e = _validate_positive(n_e_cm3, "n_e_cm3")
    t_cmb_z = cmb_temperature_k(redshift, t_cmb0_k=t_cmb0_k)
    if temp == t_cmb_z:
        return 0.0
    u_cmb = A_RAD_CGS * (t_cmb_z**4)
    prefactor = (4.0 * SIGMA_THOMSON_CGS * u_cmb * K_BOLTZMANN_CGS) / (M_ELECTRON_CGS * C_CGS)
    return prefactor * n_e * (temp - t_cmb_z)


def agn_compton_temp_k(
    alpha_energy: float,
    e_max_kev: float,
    e_min_kev: float,
) -> float:
    """Compute the non-relativistic Compton equilibrium temperature for a power-law AGN SED.

    For an isotropic radiation field with power-law flux density
    :math:`F_E \\propto E^{-\\alpha}` over photon energies
    :math:`E \\in [E_{\\min}, E_{\\max}]`, non-relativistic Compton heating and
    inverse-Compton cooling balance at the Compton temperature
    (Sazonov, Ostriker & Sunyaev 2004, MNRAS, 347, 144):

    .. math::
        T_{\\mathrm{IC}} = \\frac{\\langle E \\rangle}{4 k_B},
        \\qquad
        \\langle E \\rangle = \\frac{\\int_{E_{\\min}}^{E_{\\max}} E \\, F_E \\, dE}
                                   {\\int_{E_{\\min}}^{E_{\\max}} F_E \\, dE}

    In particular, at :math:`\\alpha = 1`,
    :math:`\\langle E \\rangle = (E_{\\max} - E_{\\min}) / \\ln(E_{\\max} / E_{\\min})`;
    at :math:`\\alpha = 2`,
    :math:`\\langle E \\rangle = E_{\\min} E_{\\max} \\ln(E_{\\max} / E_{\\min}) / (E_{\\max} - E_{\\min})`.
    Smooth ``math.expm1`` evaluation guarantees continuous, cancellation-free
    accuracy across :math:`\\alpha = 1` and :math:`\\alpha = 2`.

    Parameters
    ----------
    alpha_energy : float
        Power-law energy spectral index :math:`\\alpha` where
        :math:`F_E \\propto E^{-\\alpha}` (any finite real number).
    e_max_kev : float
        Upper photon energy cutoff :math:`E_{\\max}` in keV
        (:math:`E_{\\max} > E_{\\min} > 0`).
    e_min_kev : float
        Lower photon energy cutoff :math:`E_{\\min}` in keV
        (:math:`0 < E_{\\min} < E_{\\max}`).

    Returns
    -------
    float
        Compton equilibrium temperature :math:`T_{\\mathrm{IC}}` in K.
    """
    alpha = _require_finite_float(alpha_energy, "alpha_energy")
    e_max = _validate_positive(e_max_kev, "e_max_kev")
    e_min = _validate_positive(e_min_kev, "e_min_kev")
    if e_min >= e_max:
        raise ValueError(
            f"e_min_kev must be strictly less than e_max_kev, got e_min_kev={e_min_kev!r}, e_max_kev={e_max_kev!r}"
        )
    mean_e_kev = _mean_powerlaw_energy_kev(alpha, e_max, e_min)
    return (mean_e_kev * KEV_ERG) / (4.0 * K_BOLTZMANN_CGS)


def evaluate_photoheating_state(
    n_hi_cm3: float,
    gamma_hi_s: float,
    spectral_index_alpha: float,
    *,
    threshold_ev: float = RYDBERG_H_EV,
) -> PhotoheatingState:
    """Evaluate a complete optically-thin photoionization heating state.

    Parameters
    ----------
    n_hi_cm3 : float
        Neutral hydrogen number density :math:`n_{\\mathrm{HI}}` in
        :math:`\\mathrm{cm}^{-3}` (:math:`> 0`).
    gamma_hi_s : float
        Hydrogen photoionization rate :math:`\\Gamma_{\\mathrm{HI}}` in
        :math:`\\mathrm{s}^{-1}` (:math:`> 0`).
    spectral_index_alpha : float
        Ionizing spectrum power-law index :math:`\\alpha > -2`.
    threshold_ev : float, optional
        Ionization threshold energy :math:`h\\nu_0` in eV (default ``13.5984``).

    Returns
    -------
    PhotoheatingState
        Frozen summary dataclass containing photoelectron energy and volumetric
        heating rate.
    """
    n_hi = _validate_positive(n_hi_cm3, "n_hi_cm3")
    gamma_hi = _validate_positive(gamma_hi_s, "gamma_hi_s")
    mean_pe = mean_photoelectron_energy_ev(
        spectral_index_alpha,
        threshold_ev=threshold_ev,
    )
    heating_rate = photoionization_heating_rate_cgs(n_hi, gamma_hi, mean_pe)
    return PhotoheatingState(
        spectral_index_alpha=float(spectral_index_alpha),
        threshold_ev=float(threshold_ev),
        mean_photoelectron_energy_ev=mean_pe,
        n_hi_cm3=n_hi,
        gamma_hi_s=gamma_hi,
        heating_rate_cgs=heating_rate,
    )


def evaluate_cmb_compton_state(
    temp_k: float,
    n_e_cm3: float,
    redshift: float,
    *,
    t_cmb0_k: float = T_CMB0_K,
    x_e_per_particle: float = 0.5,
) -> CMBComptonState:
    """Evaluate a complete CMB Compton thermal coupling state.

    Parameters
    ----------
    temp_k : float
        Gas kinetic temperature :math:`T` in K (:math:`> 0`).
    n_e_cm3 : float
        Free electron number density :math:`n_e` in :math:`\\mathrm{cm}^{-3}`
        (:math:`> 0`).
    redshift : float
        Cosmological redshift :math:`z \\ge 0`.
    t_cmb0_k : float, optional
        Present-day CMB temperature in K (default ``2.72548``).
    x_e_per_particle : float, optional
        Electron fraction per thermal particle in :math:`(0, 1]` (default ``0.5``).

    Returns
    -------
    CMBComptonState
        Frozen summary dataclass with CMB radiation properties, Compton
        timescale, volumetric rate, and cooling/heating regime.
    """
    temp = _validate_positive(temp_k, "temp_k")
    n_e = _validate_positive(n_e_cm3, "n_e_cm3")
    z = _validate_non_negative(redshift, "redshift")
    t0 = _validate_positive(t_cmb0_k, "t_cmb0_k")
    t_cmb_z = cmb_temperature_k(z, t_cmb0_k=t0)
    u_cmb_z = cmb_energy_density_cgs(z, t_cmb0_k=t0)
    t_cool_gyr = cmb_compton_cooling_time_gyr(
        z,
        t_cmb0_k=t0,
        x_e_per_particle=x_e_per_particle,
    )
    rate_cgs = cmb_compton_cooling_rate_cgs(temp, n_e, z, t_cmb0_k=t0)
    if rate_cgs > 0.0:
        regime = "cooling"
    elif rate_cgs < 0.0:
        regime = "heating"
    else:
        regime = "equilibrium"
    return CMBComptonState(
        redshift=z,
        t_cmb0_k=t0,
        t_cmb_z_k=t_cmb_z,
        u_cmb_z_cgs=u_cmb_z,
        temp_k=temp,
        n_e_cm3=n_e,
        x_e_per_particle=float(x_e_per_particle),
        cooling_time_gyr=t_cool_gyr,
        cooling_rate_cgs=rate_cgs,
        regime=regime,
    )


def evaluate_agn_compton_equilibrium(
    alpha_energy: float,
    e_max_kev: float,
    e_min_kev: float,
) -> AGNComptonEquilibrium:
    """Evaluate a complete AGN Compton equilibrium summary.

    Parameters
    ----------
    alpha_energy : float
        Power-law energy spectral index :math:`\\alpha` where
        :math:`F_E \\propto E^{-\\alpha}`.
    e_max_kev : float
        Upper photon energy bound :math:`E_{\\max}` in keV.
    e_min_kev : float
        Lower photon energy bound :math:`E_{\\min}` in keV.

    Returns
    -------
    AGNComptonEquilibrium
        Frozen summary dataclass with mean photon energy and Compton temperature.
    """
    t_ic = agn_compton_temp_k(alpha_energy, e_max_kev, e_min_kev)
    mean_e = (4.0 * K_BOLTZMANN_CGS * t_ic) / KEV_ERG
    return AGNComptonEquilibrium(
        alpha_energy=float(alpha_energy),
        e_min_kev=float(e_min_kev),
        e_max_kev=float(e_max_kev),
        mean_photon_energy_kev=mean_e,
        compton_temp_k=t_ic,
    )
