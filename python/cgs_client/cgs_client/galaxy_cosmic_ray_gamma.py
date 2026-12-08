"""Pure-Python star-forming galaxy gamma-ray and neutrino calorimetry physics.

Zero-dependency, offline utilities for computing empirical Fermi-LAT GeV
gamma-ray luminosities from total infrared (8--1000 um) luminosities, ideal
proton-calorimetric hadronic gamma-ray upper limits from star formation rates,
empirical calorimetric efficiency fractions, hadronic proton-proton (p-p)
neutrino-to-gamma-ray luminosity conversions, straight-line p-p pion-production
optical depths, and approximate gamma-ray photon fluxes without requiring
``astropy`` or ``scipy``.

All physical constants follow CODATA 2018 / SI 2019 exact CGS values and
IAU 2012/2015 astronomical definitions.

References
----------
- Ackermann, M., Ajello, M., Allafort, A., et al. (Fermi-LAT Collaboration)
  (2012), ApJ, 755, 164 (GeV observations of star-forming galaxies with
  Fermi-LAT; Eq. 1 empirical :math:`L_{0.1-100\\,\\mathrm{GeV}}`--:math:`L_{\\mathrm{IR}}`
  power-law correlation with super-linear slope :math:`\\alpha = 1.17`).
- Lacki, B. C., Thompson, T. A., Quataert, E., Loeb, A., & Waxman, E. (2011),
  ApJ, 734, 107 (GeV gamma-ray emission and cosmic-ray calorimetry in nearby
  starburst galaxies M82, NGC 253, and Arp 220).
- Thompson, T. A., Quataert, E., & Waxman, E. (2007), ApJ, 654, 219 (starburst
  calorimeter limit, hadronic pion decay, and diffuse extragalactic gamma-ray
  and neutrino backgrounds).
- Kornecki, P., Pellizza, L. J., del Palacio, S., Müller, A. L., Albacete-Colombo,
  J. F., & Romero, G. E. (2020), A&A, 641, A147 (updated Fermi-LAT
  :math:`L_\\gamma`--SFR scaling and calorimetric fraction across star-forming
  galaxies).
- Ajello, M., Di Mauro, M., Paliya, V. S., & Garrappa, S. (2020), ApJ, 894, 88
  (10-year Fermi-LAT study of star-forming galaxies and their contribution to
  the extragalactic gamma-ray background).
"""

from __future__ import annotations

import math
from dataclasses import dataclass
from typing import Any

__all__ = [
    "AU_CM",
    "DEFAULT_ACKERMANN12_ALPHA",
    "DEFAULT_ACKERMANN12_BETA",
    "DEFAULT_ACKERMANN12_L_IR_PIVOT_LSUN",
    "DEFAULT_E_SN_PER_MSUN_ERG",
    "DEFAULT_ETA_CR",
    "DEFAULT_GAMMA_TO_ALL_FLAVOR_NU_RATIO",
    "DEFAULT_INELASTICITY_K",
    "DEFAULT_MEAN_PHOTON_GEV",
    "DEFAULT_PI0_FRACTION",
    "DEFAULT_SIGMA_PP_CM2",
    "EV_ERG",
    "GEV_ERG",
    "JULIAN_YEAR_S",
    "MPC_CM",
    "PC_CM",
    "PROTON_MASS_G",
    "GammaCalorimetryParams",
    "GammaCalorimetrySummary",
    "ackermann12_gamma_luminosity_erg_s",
    "calorimetric_gamma_luminosity_erg_s",
    "gamma_calorimetric_efficiency",
    "gamma_calorimetry_summary",
    "gamma_photon_flux_from_luminosity",
    "hadronic_neutrino_from_gamma_luminosity_erg_s",
    "proton_pion_optical_depth",
]

#: Exact astronomical unit [cm] (IAU 2012 Resolution B2).
AU_CM: float = 1.495_978_707e13

#: Parsec [cm] defined as (648000 / pi) au (IAU 2015 Resolution B2).
PC_CM: float = (648_000.0 / math.pi) * AU_CM

#: Megaparsec [cm] (10^6 pc).
MPC_CM: float = 1.0e6 * PC_CM

#: Exact Julian year [s] (365.25 * 86400 s, IAU).
JULIAN_YEAR_S: float = 31_557_600.0

#: Exact electronvolt in CGS [erg] (CODATA 2018 / SI 2019).
EV_ERG: float = 1.602_176_634e-12

#: Exact gigaelectronvolt in CGS [erg] (10^9 eV).
GEV_ERG: float = 1.0e9 * EV_ERG

#: Proton mass in CGS [g] (CODATA 2018).
PROTON_MASS_G: float = 1.672_621_923_69e-24

#: Ackermann et al. (2012, ApJ 755, 164, Eq. 1) power-law slope alpha.
DEFAULT_ACKERMANN12_ALPHA: float = 1.17

#: Ackermann et al. (2012, ApJ 755, 164, Eq. 1) log10 luminosity intercept beta.
DEFAULT_ACKERMANN12_BETA: float = 39.28

#: Ackermann et al. (2012, Eq. 1) total infrared luminosity pivot [L_sun].
DEFAULT_ACKERMANN12_L_IR_PIVOT_LSUN: float = 1.0e10

#: Canonical fraction of supernova kinetic energy accelerated into cosmic rays.
DEFAULT_ETA_CR: float = 0.10

#: Canonical core-collapse supernova kinetic energy per solar mass of stars
#: formed [erg M_sun^-1] (10^51 erg per SN and 1 CCSN per 100 M_sun).
DEFAULT_E_SN_PER_MSUN_ERG: float = 1.0e49

#: Fraction of inelastic p-p pion energy channelled into neutral pions
#: (pi^0 -> 2 gamma; isospin symmetry pi+ : pi- : pi0 = 1 : 1 : 1).
DEFAULT_PI0_FRACTION: float = 1.0 / 3.0

#: Hadronic p-p all-flavor neutrino-to-gamma-ray luminosity ratio
#: (L_nu,all / L_gamma = (3/4 * 2/3) / (1/3) = 3/2).
DEFAULT_GAMMA_TO_ALL_FLAVOR_NU_RATIO: float = 1.5

#: Effective inelastic proton-proton cross-section at GeV energies [cm^2]
#: (Thompson, Quataert & Waxman 2007; Lacki et al. 2011).
DEFAULT_SIGMA_PP_CM2: float = 3.2e-26

#: Average inelasticity kappa per p-p collision (fraction of CR proton kinetic
#: energy lost per interaction).
DEFAULT_INELASTICITY_K: float = 0.5

#: Reference mean gamma-ray photon energy [GeV] for Fermi-LAT 0.1--100 GeV flux
#: conversion.
DEFAULT_MEAN_PHOTON_GEV: float = 1.0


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


def _validate_unit_interval_open_zero(value: float, name: str) -> float:
    out = _require_finite_float(value, name)
    if not (0.0 < out <= 1.0):
        raise ValueError(f"{name} must be in (0, 1], got {value!r}")
    return out


@dataclass(frozen=True)
class GammaCalorimetryParams:
    """Model parameters for star-forming galaxy gamma-ray and neutrino calorimetry.

    Attributes
    ----------
    alpha : float
        Power-law slope of the Ackermann et al. (2012) :math:`L_\\gamma`--:math:`L_{\\mathrm{IR}}`
        relation (default ``1.17``).
    beta : float
        Logarithmic normalization :math:`\\log_{10}(L_\\gamma / \\mathrm{erg\\,s^{-1}})`
        at :math:`L_{\\mathrm{IR}} = 10^{10}\\,L_\\odot` (default ``39.28``).
    eta_cr : float
        Cosmic-ray acceleration efficiency per supernova, in ``(0, 1]``
        (default ``0.10``).
    e_sn_per_msun_erg : float
        Supernova mechanical energy injected per solar mass of star formation
        [:math:`\\mathrm{erg}\\,M_\\odot^{-1}`] (default ``1.0e49``).
    pi0_fraction : float
        Fraction of hadronic p-p energy going into neutral pions, in ``(0, 1]``
        (default ``1/3``).
    gamma_to_all_flavor_nu_ratio : float
        Ratio of all-flavor hadronic neutrino luminosity to gamma-ray luminosity
        (default ``1.5``).
    sigma_pp_cm2 : float
        Inelastic proton-proton cross-section [:math:`\\mathrm{cm}^2`]
        (default ``3.2e-26``).
    inelasticity_k : float
        Hadronic inelasticity :math:`\\kappa` in ``(0, 1]`` (default ``0.5``).
    mean_photon_gev : float
        Representative mean gamma-ray photon energy [:math:`\\mathrm{GeV}`]
        for photon-flux conversion (default ``1.0``).
    """

    alpha: float = DEFAULT_ACKERMANN12_ALPHA
    beta: float = DEFAULT_ACKERMANN12_BETA
    eta_cr: float = DEFAULT_ETA_CR
    e_sn_per_msun_erg: float = DEFAULT_E_SN_PER_MSUN_ERG
    pi0_fraction: float = DEFAULT_PI0_FRACTION
    gamma_to_all_flavor_nu_ratio: float = DEFAULT_GAMMA_TO_ALL_FLAVOR_NU_RATIO
    sigma_pp_cm2: float = DEFAULT_SIGMA_PP_CM2
    inelasticity_k: float = DEFAULT_INELASTICITY_K
    mean_photon_gev: float = DEFAULT_MEAN_PHOTON_GEV

    def __post_init__(self) -> None:
        object.__setattr__(self, "alpha", _require_finite_float(self.alpha, "alpha"))
        object.__setattr__(self, "beta", _require_finite_float(self.beta, "beta"))
        object.__setattr__(self, "eta_cr", _validate_unit_interval_open_zero(self.eta_cr, "eta_cr"))
        object.__setattr__(
            self,
            "e_sn_per_msun_erg",
            _validate_positive(self.e_sn_per_msun_erg, "e_sn_per_msun_erg"),
        )
        object.__setattr__(
            self,
            "pi0_fraction",
            _validate_unit_interval_open_zero(self.pi0_fraction, "pi0_fraction"),
        )
        object.__setattr__(
            self,
            "gamma_to_all_flavor_nu_ratio",
            _validate_positive(self.gamma_to_all_flavor_nu_ratio, "gamma_to_all_flavor_nu_ratio"),
        )
        object.__setattr__(
            self, "sigma_pp_cm2", _validate_positive(self.sigma_pp_cm2, "sigma_pp_cm2")
        )
        object.__setattr__(
            self,
            "inelasticity_k",
            _validate_unit_interval_open_zero(self.inelasticity_k, "inelasticity_k"),
        )
        object.__setattr__(
            self,
            "mean_photon_gev",
            _validate_positive(self.mean_photon_gev, "mean_photon_gev"),
        )


@dataclass(frozen=True)
class GammaCalorimetrySummary:
    """Bundled gamma-ray and neutrino calorimetry diagnostics for a galaxy.

    Attributes
    ----------
    l_ir_lsun : float
        Total infrared (8--1000 um) luminosity [:math:`L_\\odot`].
    sfr_msun_yr : float
        Star formation rate [:math:`M_\\odot\\,\\mathrm{yr}^{-1}`].
    luminosity_distance_mpc : float
        Luminosity distance [:math:`\\mathrm{Mpc}`].
    sigma_gas_g_cm2 : float
        Gas surface mass density [:math:`\\mathrm{g\\,cm}^{-2}`].
    l_gamma_ackermann12_erg_s : float
        Empirical Ackermann et al. (2012) 0.1--100 GeV luminosity
        [:math:`\\mathrm{erg\\,s}^{-1}`].
    l_gamma_used_erg_s : float
        Gamma-ray luminosity used for efficiency, neutrino, and flux metrics
        (either the supplied ``l_gamma_obs_erg_s`` or ``l_gamma_ackermann12_erg_s``)
        [:math:`\\mathrm{erg\\,s}^{-1}`].
    l_gamma_calorimetric_erg_s : float
        Ideal proton-calorimetric gamma-ray upper limit
        [:math:`\\mathrm{erg\\,s}^{-1}`].
    calorimetric_efficiency : float
        Empirical calorimetric fraction :math:`f_{\\mathrm{cal}} = L_{\\gamma} / L_\\gamma^{\\mathrm{cal}}`.
    l_neutrino_all_flavor_erg_s : float
        All-flavor hadronic neutrino luminosity [:math:`\\mathrm{erg\\,s}^{-1}`].
    l_neutrino_single_flavor_erg_s : float
        Single-flavor (e.g., :math:`\\nu_\\mu + \\bar{\\nu}_\\mu`) hadronic neutrino
        luminosity assuming 1:1:1 flavor equipartition after vacuum oscillations
        [:math:`\\mathrm{erg\\,s}^{-1}`].
    gamma_photon_flux_cm2_s : float
        Approximate gamma-ray photon flux [:math:`\\mathrm{photons\\,cm^{-2}\\,s^{-1}}`].
    proton_pion_optical_depth : float
        Straight-line hadronic p-p optical depth :math:`\\tau_{pp}` across
        ``sigma_gas_g_cm2``.
    """

    l_ir_lsun: float
    sfr_msun_yr: float
    luminosity_distance_mpc: float
    sigma_gas_g_cm2: float
    l_gamma_ackermann12_erg_s: float
    l_gamma_used_erg_s: float
    l_gamma_calorimetric_erg_s: float
    calorimetric_efficiency: float
    l_neutrino_all_flavor_erg_s: float
    l_neutrino_single_flavor_erg_s: float
    gamma_photon_flux_cm2_s: float
    proton_pion_optical_depth: float


def ackermann12_gamma_luminosity_erg_s(
    l_ir_lsun: float,
    *,
    alpha: float = DEFAULT_ACKERMANN12_ALPHA,
    beta: float = DEFAULT_ACKERMANN12_BETA,
) -> float:
    r"""Fermi-LAT 0.1--100 GeV gamma-ray luminosity from total IR luminosity.

    Implements the Ackermann et al. (2012, ApJ 755, 164, Eq. 1) empirical
    power-law scaling relation for star-forming galaxies:

    .. math::
        \log_{10}\!\left(\frac{L_{0.1-100\,\mathrm{GeV}}}{\mathrm{erg\,s^{-1}}}\right)
        = \alpha \log_{10}\!\left(\frac{L_{8-1000\,\mu\mathrm{m}}}{10^{10}\,L_\odot}\right)
        + \beta

    The default super-linear slope :math:`\alpha = 1.17 > 1` reflects the
    transition from escape-dominated disks (e.g., the Milky Way) toward the
    proton-calorimetric regime in dense starbursts (e.g., M82, NGC 253, Arp 220;
    Lacki et al. 2011; Kornecki et al. 2020; Ajello et al. 2020).

    Parameters
    ----------
    l_ir_lsun : float
        Total 8--1000 :math:`\mu\mathrm{m}` infrared luminosity [:math:`L_\odot`].
        Must be strictly positive and finite.
    alpha : float, optional
        Power-law slope (default ``1.17``).
    beta : float, optional
        Logarithmic intercept at :math:`L_{\mathrm{IR}} = 10^{10}\,L_\odot`
        (default ``39.28``).

    Returns
    -------
    float
        Predicted 0.1--100 GeV gamma-ray luminosity [:math:`\mathrm{erg\,s^{-1}}`].
        Equals ``10.0 ** beta`` exactly at ``l_ir_lsun == 1.0e10``.

    Raises
    ------
    ValueError
        If inputs are non-finite, booleans, ``l_ir_lsun <= 0``, or the resulting
        luminosity overflows floating-point representation.
    """
    l_ir = _validate_positive(l_ir_lsun, "l_ir_lsun")
    a = _require_finite_float(alpha, "alpha")
    b = _require_finite_float(beta, "beta")

    log10_l_gamma = a * math.log10(l_ir / DEFAULT_ACKERMANN12_L_IR_PIVOT_LSUN) + b
    try:
        result = math.pow(10.0, log10_l_gamma)
    except OverflowError as exc:
        raise ValueError(
            f"ackermann12_gamma_luminosity_erg_s overflowed for log10(L_gamma)={log10_l_gamma!r}"
        ) from exc
    if not math.isfinite(result):
        raise ValueError(
            f"ackermann12_gamma_luminosity_erg_s produced non-finite result for "
            f"log10(L_gamma)={log10_l_gamma!r}"
        )
    return result


def calorimetric_gamma_luminosity_erg_s(
    sfr_msun_yr: float,
    *,
    eta_cr: float = DEFAULT_ETA_CR,
    e_sn_per_msun_erg: float = DEFAULT_E_SN_PER_MSUN_ERG,
    pi0_fraction: float = DEFAULT_PI0_FRACTION,
) -> float:
    r"""Ideal proton-calorimetric hadronic gamma-ray luminosity upper limit.

    Computes the bolometric hadronic :math:`\pi^0 \to 2\gamma` luminosity
    expected if cosmic-ray protons lose all of their injected energy to
    inelastic p-p pion production before escaping the galaxy (Thompson, Quataert
    & Waxman 2007; Lacki et al. 2011; Ackermann et al. 2012):

    .. math::
        L_\gamma^{\mathrm{cal}} = f_{\pi^0}\,\eta_{\mathrm{CR}}\,
        \left(\frac{\mathrm{SFR}}{\mathrm{yr}}\right)
        \left(\frac{E_{\mathrm{SN}}}{M_\odot}\right)

    For the canonical defaults (:math:`\eta_{\mathrm{CR}} = 0.10`,
    :math:`E_{\mathrm{SN}}/M_\odot = 10^{49}\,\mathrm{erg}\,M_\odot^{-1}`,
    :math:`f_{\pi^0} = 1/3`), this yields
    :math:`L_\gamma^{\mathrm{cal}} \approx 1.056 \times 10^{40}\,\mathrm{erg\,s^{-1}}`
    per :math:`M_\odot\,\mathrm{yr}^{-1}`.

    Parameters
    ----------
    sfr_msun_yr : float
        Star formation rate [:math:`M_\odot\,\mathrm{yr}^{-1}`]. Must be strictly
        positive and finite.
    eta_cr : float, optional
        Fraction of supernova kinetic energy accelerated into cosmic rays, in
        ``(0, 1]`` (default ``0.10``).
    e_sn_per_msun_erg : float, optional
        Supernova kinetic energy per unit stellar mass formed
        [:math:`\mathrm{erg}\,M_\odot^{-1}`] (default ``1.0e49``).
    pi0_fraction : float, optional
        Fraction of hadronic pion energy carried by neutral pions
        :math:`\pi^0 \to 2\gamma`, in ``(0, 1]`` (default ``1.0 / 3.0``).

    Returns
    -------
    float
        Calorimetric gamma-ray luminosity upper limit [:math:`\mathrm{erg\,s^{-1}}`].

    Raises
    ------
    ValueError
        If any argument fails domain validation or the result is non-finite.
    """
    sfr = _validate_positive(sfr_msun_yr, "sfr_msun_yr")
    eta = _validate_unit_interval_open_zero(eta_cr, "eta_cr")
    e_sn = _validate_positive(e_sn_per_msun_erg, "e_sn_per_msun_erg")
    f_pi0 = _validate_unit_interval_open_zero(pi0_fraction, "pi0_fraction")

    result = f_pi0 * eta * (sfr / JULIAN_YEAR_S) * e_sn
    if not math.isfinite(result):
        raise ValueError("calorimetric_gamma_luminosity_erg_s overflowed to a non-finite value")
    return result


def gamma_calorimetric_efficiency(
    l_gamma_obs_erg_s: float,
    l_gamma_cal_erg_s: float,
) -> float:
    r"""Empirical proton-calorimetric efficiency fraction :math:`f_{\mathrm{cal}}`.

    Computes the dimensionless ratio of observed (or model) gamma-ray luminosity
    to the ideal proton-calorimetric limit:

    .. math::
        f_{\mathrm{cal}} = \frac{L_{\gamma,\mathrm{obs}}}{L_\gamma^{\mathrm{cal}}}

    Typical values are :math:`f_{\mathrm{cal}} \sim 0.1` for normal Milky Way-like
    disks where cosmic-ray escape dominates over p-p losses, rising to
    :math:`f_{\mathrm{cal}} \sim 0.5\text{--}1.0` in dense starbursts such as
    M82, NGC 253, and Arp 220 (Lacki et al. 2011; Ackermann et al. 2012;
    Kornecki et al. 2020). Values exceeding unity are not clamped so callers can
    flag AGN contamination, leptonic excess, or IMF/acceleration-efficiency
    offsets.

    Parameters
    ----------
    l_gamma_obs_erg_s : float
        Observed (or empirical) gamma-ray luminosity [:math:`\mathrm{erg\,s^{-1}}`].
    l_gamma_cal_erg_s : float
        Calorimetric gamma-ray luminosity limit [:math:`\mathrm{erg\,s^{-1}}`].

    Returns
    -------
    float
        Dimensionless calorimetric efficiency :math:`f_{\mathrm{cal}} > 0`.

    Raises
    ------
    ValueError
        If either input is non-finite, boolean, or non-positive, or if the
        ratio overflows.
    """
    l_obs = _validate_positive(l_gamma_obs_erg_s, "l_gamma_obs_erg_s")
    l_cal = _validate_positive(l_gamma_cal_erg_s, "l_gamma_cal_erg_s")

    result = l_obs / l_cal
    if not math.isfinite(result):
        raise ValueError("gamma_calorimetric_efficiency overflowed to a non-finite value")
    return result


def hadronic_neutrino_from_gamma_luminosity_erg_s(
    l_gamma_erg_s: float,
    *,
    gamma_to_all_flavor_nu_ratio: float = DEFAULT_GAMMA_TO_ALL_FLAVOR_NU_RATIO,
) -> float:
    r"""All-flavor hadronic neutrino luminosity from p-p gamma-ray luminosity.

    In inelastic proton-proton collisions, isospin symmetry produces charged and
    neutral pions in equal numbers (:math:`\pi^+ : \pi^- : \pi^0 = 1 : 1 : 1`).
    Neutral pions decay via :math:`\pi^0 \to 2\gamma` (carrying :math:`1/3` of
    total pion energy), while charged pions decay via
    :math:`\pi^\pm \to \mu^\pm + \nu_\mu \to e^\pm + \nu_e + \bar{\nu}_\mu + \nu_\mu`,
    depositing approximately :math:`3/4` of the charged-pion energy
    (:math:`3/4 \times 2/3 = 1/2` of total pion energy) into three neutrinos.
    Consequently, the all-flavor neutrino-to-gamma-ray luminosity ratio is

    .. math::
        L_{\nu,\mathrm{all}} \approx \frac{1/2}{1/3}\,L_\gamma = \frac{3}{2}\,L_\gamma

    and after vacuum neutrino oscillations (1:1:1 flavor ratio at Earth), the
    single-flavor muon-neutrino luminosity is
    :math:`L_{\nu_\mu + \bar{\nu}_\mu} \approx \frac{1}{2} L_\gamma`
    (Thompson, Quataert & Waxman 2007; Lacki et al. 2011; Ajello et al. 2020).

    Parameters
    ----------
    l_gamma_erg_s : float
        Hadronic gamma-ray luminosity [:math:`\mathrm{erg\,s^{-1}}`]. Must be
        strictly positive and finite.
    gamma_to_all_flavor_nu_ratio : float, optional
        All-flavor neutrino-to-gamma-ray luminosity conversion factor
        (default ``1.5``).

    Returns
    -------
    float
        All-flavor neutrino luminosity [:math:`\mathrm{erg\,s^{-1}}`].

    Raises
    ------
    ValueError
        If either input is non-finite, boolean, or non-positive, or if the
        product overflows.
    """
    l_gamma = _validate_positive(l_gamma_erg_s, "l_gamma_erg_s")
    ratio = _validate_positive(gamma_to_all_flavor_nu_ratio, "gamma_to_all_flavor_nu_ratio")

    result = ratio * l_gamma
    if not math.isfinite(result):
        raise ValueError(
            "hadronic_neutrino_from_gamma_luminosity_erg_s overflowed to a non-finite value"
        )
    return result


def proton_pion_optical_depth(
    sigma_gas_g_cm2: float,
    *,
    sigma_pp_cm2: float = DEFAULT_SIGMA_PP_CM2,
    inelasticity_k: float = DEFAULT_INELASTICITY_K,
) -> float:
    r"""Effective hadronic p-p optical depth for a straight-line gas crossing.

    Computes the dimensionless pion-production optical depth for a relativistic
    proton traversing a gas surface mass density :math:`\Sigma_{\mathrm{gas}}`
    in a straight line (Thompson, Quataert & Waxman 2007; Lacki et al. 2011):

    .. math::
        \tau_{pp} = \frac{\kappa\,\sigma_{pp}\,\Sigma_{\mathrm{gas}}}{m_p}

    where :math:`m_p` is the proton mass, :math:`\sigma_{pp}` is the inelastic
    p-p cross-section, and :math:`\kappa` is the inelasticity per collision.
    Magnetic scattering increases the effective cosmic-ray path length over a
    single straight-line crossing by the confinement factor :math:`c t_{\mathrm{esc}} / h`.

    Parameters
    ----------
    sigma_gas_g_cm2 : float
        Gas surface mass density :math:`\Sigma_{\mathrm{gas}}`
        [:math:`\mathrm{g\,cm^{-2}}`]. Must be strictly positive and finite.
    sigma_pp_cm2 : float, optional
        Inelastic proton-proton cross-section [:math:`\mathrm{cm}^2`]
        (default ``3.2e-26``).
    inelasticity_k : float, optional
        Average hadronic inelasticity :math:`\kappa` in ``(0, 1]``
        (default ``0.5``).

    Returns
    -------
    float
        Dimensionless straight-line hadronic optical depth :math:`\tau_{pp}`.

    Raises
    ------
    ValueError
        If any argument fails domain validation or the result overflows.
    """
    sigma_gas = _validate_positive(sigma_gas_g_cm2, "sigma_gas_g_cm2")
    sigma_pp = _validate_positive(sigma_pp_cm2, "sigma_pp_cm2")
    kappa = _validate_unit_interval_open_zero(inelasticity_k, "inelasticity_k")

    result = (kappa * sigma_pp * sigma_gas) / PROTON_MASS_G
    if not math.isfinite(result):
        raise ValueError("proton_pion_optical_depth overflowed to a non-finite value")
    return result


def gamma_photon_flux_from_luminosity(
    l_gamma_erg_s: float,
    luminosity_distance_mpc: float,
    *,
    mean_photon_gev: float = DEFAULT_MEAN_PHOTON_GEV,
) -> float:
    r"""Approximate gamma-ray photon flux from isotropic luminosity and distance.

    Converts a band-integrated isotropic gamma-ray luminosity :math:`L_\gamma`
    at luminosity distance :math:`D_L` into an approximate photon number flux
    using a representative mean photon energy :math:`\langle E_\gamma \rangle`:

    .. math::
        F_{\mathrm{ph}} = \frac{L_\gamma}{4\pi D_L^2 \langle E_\gamma \rangle}

    Parameters
    ----------
    l_gamma_erg_s : float
        Isotropic gamma-ray luminosity [:math:`\mathrm{erg\,s^{-1}}`]. Must be
        strictly positive and finite.
    luminosity_distance_mpc : float
        Luminosity distance :math:`D_L` [:math:`\mathrm{Mpc}`]. Must be
        strictly positive and finite.
    mean_photon_gev : float, optional
        Representative mean gamma-ray photon energy [:math:`\mathrm{GeV}`]
        (default ``1.0``).

    Returns
    -------
    float
        Approximate photon flux [:math:`\mathrm{photons\,cm^{-2}\,s^{-1}}`].

    Raises
    ------
    ValueError
        If any argument is non-finite, boolean, or non-positive, or if the
        resulting flux overflows or underflows non-finitely.
    """
    l_gamma = _validate_positive(l_gamma_erg_s, "l_gamma_erg_s")
    d_mpc = _validate_positive(luminosity_distance_mpc, "luminosity_distance_mpc")
    e_gev = _validate_positive(mean_photon_gev, "mean_photon_gev")

    d_cm = d_mpc * MPC_CM
    e_erg = e_gev * GEV_ERG
    denom = 4.0 * math.pi * d_cm * d_cm * e_erg
    if not math.isfinite(denom) or denom <= 0.0:
        raise ValueError(
            "gamma_photon_flux_from_luminosity denominator overflowed or underflowed"
        )
    result = l_gamma / denom
    if not math.isfinite(result):
        raise ValueError("gamma_photon_flux_from_luminosity overflowed to a non-finite value")
    return result


def gamma_calorimetry_summary(
    l_ir_lsun: float,
    sfr_msun_yr: float,
    luminosity_distance_mpc: float,
    sigma_gas_g_cm2: float,
    *,
    l_gamma_obs_erg_s: float | None = None,
    params: GammaCalorimetryParams | None = None,
) -> GammaCalorimetrySummary:
    """Compute a complete gamma-ray and neutrino calorimetry summary for a galaxy.

    Parameters
    ----------
    l_ir_lsun : float
        Total infrared (8--1000 um) luminosity [:math:`L_\\odot`].
    sfr_msun_yr : float
        Star formation rate [:math:`M_\\odot\\,\\mathrm{yr}^{-1}`].
    luminosity_distance_mpc : float
        Luminosity distance [:math:`\\mathrm{Mpc}`].
    sigma_gas_g_cm2 : float
        Gas surface mass density [:math:`\\mathrm{g\\,cm}^{-2}`].
    l_gamma_obs_erg_s : float or None, optional
        Optional observed 0.1--100 GeV luminosity [:math:`\\mathrm{erg\\,s}^{-1}`].
        When ``None``, the Ackermann et al. (2012) empirical luminosity is used
        for the calorimetric efficiency, neutrino luminosity, and photon flux.
    params : GammaCalorimetryParams or None, optional
        Optional model parameter bundle. Defaults to standard literature values.

    Returns
    -------
    GammaCalorimetrySummary
        Frozen summary dataclass containing all derived calorimetry metrics.

    Raises
    ------
    ValueError
        If any input or parameter is invalid.
    """
    if params is None:
        p = GammaCalorimetryParams()
    elif isinstance(params, GammaCalorimetryParams):
        p = params
    else:
        raise ValueError(
            f"params must be GammaCalorimetryParams or None, got {type(params).__name__}"
        )

    l_ir = _validate_positive(l_ir_lsun, "l_ir_lsun")
    sfr = _validate_positive(sfr_msun_yr, "sfr_msun_yr")
    d_mpc = _validate_positive(luminosity_distance_mpc, "luminosity_distance_mpc")
    sigma_gas = _validate_positive(sigma_gas_g_cm2, "sigma_gas_g_cm2")

    l_gamma_a12 = ackermann12_gamma_luminosity_erg_s(l_ir, alpha=p.alpha, beta=p.beta)
    l_gamma_used = (
        l_gamma_a12
        if l_gamma_obs_erg_s is None
        else _validate_positive(l_gamma_obs_erg_s, "l_gamma_obs_erg_s")
    )
    l_gamma_cal = calorimetric_gamma_luminosity_erg_s(
        sfr,
        eta_cr=p.eta_cr,
        e_sn_per_msun_erg=p.e_sn_per_msun_erg,
        pi0_fraction=p.pi0_fraction,
    )
    f_cal = gamma_calorimetric_efficiency(l_gamma_used, l_gamma_cal)
    l_nu_all = hadronic_neutrino_from_gamma_luminosity_erg_s(
        l_gamma_used,
        gamma_to_all_flavor_nu_ratio=p.gamma_to_all_flavor_nu_ratio,
    )
    l_nu_single = l_nu_all / 3.0
    flux_ph = gamma_photon_flux_from_luminosity(
        l_gamma_used,
        d_mpc,
        mean_photon_gev=p.mean_photon_gev,
    )
    tau_pp = proton_pion_optical_depth(
        sigma_gas,
        sigma_pp_cm2=p.sigma_pp_cm2,
        inelasticity_k=p.inelasticity_k,
    )

    return GammaCalorimetrySummary(
        l_ir_lsun=l_ir,
        sfr_msun_yr=sfr,
        luminosity_distance_mpc=d_mpc,
        sigma_gas_g_cm2=sigma_gas,
        l_gamma_ackermann12_erg_s=l_gamma_a12,
        l_gamma_used_erg_s=l_gamma_used,
        l_gamma_calorimetric_erg_s=l_gamma_cal,
        calorimetric_efficiency=f_cal,
        l_neutrino_all_flavor_erg_s=l_nu_all,
        l_neutrino_single_flavor_erg_s=l_nu_single,
        gamma_photon_flux_cm2_s=flux_ph,
        proton_pion_optical_depth=tau_pp,
    )
