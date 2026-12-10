"""Pure-Python Big Bang Nucleosynthesis (BBN) and primordial radiation utilities.

Zero-dependency, offline utilities for standard Big Bang Nucleosynthesis (SBBN)
light-element yields, deuterium baryometry, and relativistic radiation density
without requiring ``astropy`` or ``scipy``:

- Exact round-trip conversions between the physical baryon density parameter
  :math:`\\Omega_b h^2` and the baryon-to-photon ratio
  :math:`\\eta_{10} \\equiv 10^{10} (n_b / n_\\gamma) = 273.9\\,\\Omega_b h^2`
  (Steigman 2007; Fields et al. 2020).
- Local BBN sensitivity expansion for the primordial :math:`^4\\mathrm{He}` mass
  fraction :math:`Y_p(\\eta_{10}, N_{\\mathrm{eff}}, \\tau_n)` around Planck +
  Standard Model defaults (Steigman 2007; Cyburt et al. 2016; Pitrou et al.
  2018; Fields et al. 2020).
- Primordial deuterium-to-hydrogen abundance ratio
  :math:`(\\mathrm{D/H})_p(\\eta_{10}, N_{\\mathrm{eff}})` and its exact
  round-trip inversion to infer :math:`\\Omega_b h^2` from metal-poor damped
  Lyman-alpha (DLA) systems (Cooke, Pettini & Steidel 2018; Fields et al.
  2020).
- Exact Fermi-Dirac relativistic neutrino-to-photon energy density ratio
  :math:`\\rho_\\nu / \\rho_\\gamma = (7/8)(4/11)^{4/3} N_{\\mathrm{eff}}`.
- Present-day photon radiation density :math:`\\Omega_\\gamma h^2` and total
  relativistic radiation density :math:`\\Omega_r h^2` from CODATA 2018 / SI
  fundamental constants and the CMB monopole temperature
  :math:`T_{\\mathrm{CMB},0}` (Fixsen 2009; Planck Collaboration 2020).

References
----------
- Steigman, G. (2007), Annu. Rev. Nucl. Part. Sci., 57, 463 (primordial
  nucleosynthesis in the precision cosmology era; :math:`\\eta_{10}` conversion
  and :math:`Y_p` / :math:`\\mathrm{D/H}` scaling relations).
- Fixsen, D. J. (2009), ApJ, 707, 916 (COBE/FIRAS CMB monopole temperature
  :math:`T_{\\mathrm{CMB},0} = 2.72548 \\pm 0.00057\\,\\mathrm{K}`).
- Cyburt, R. H., Fields, B. D., Olive, K. A., & Yeh, T.-H. (2016), Rev. Mod.
  Phys., 88, 015004 (Big Bang nucleosynthesis: present status).
- Cooke, R. J., Pettini, M., & Steidel, C. C. (2018), ApJ, 855, 102 (one
  percent determination of the primordial deuterium abundance from metal-poor
  DLA systems: :math:`(\\mathrm{D/H})_p = (2.527 \\pm 0.030) \\times 10^{-5}`).
- Pitrou, C., Coc, A., Uzan, J.-P., & Vangioni, E. (2018), Phys. Rep., 754, 1
  (precision Big Bang nucleosynthesis with improved helium-4 predictions).
- Fields, B. D., Olive, K. A., Yeh, T.-H., & Young, C. (2020), JCAP, 2020(03),
  010 (Big-Bang nucleosynthesis after Planck; reference yields and parameter
  sensitivities around :math:`\\eta_{10} = 6.14`, :math:`N_{\\mathrm{eff}} =
  3.044`, :math:`\\tau_n = 879.4\\,\\mathrm{s}`).
- Planck Collaboration, Aghanim, N., Akrami, Y., et al. (2020), A&A, 641, A6,
  Table 2 (Planck 2018 TT,TE,EE+lowE+lensing+BAO:
  :math:`\\Omega_b h^2 = 0.02242 \\pm 0.00014`).
"""

from __future__ import annotations

import math
from dataclasses import dataclass
from typing import Any

__all__ = [
    "BBN_REF_D_OVER_H",
    "BBN_REF_ETA10",
    "BBN_REF_YP",
    "ETA10_PER_OMEGA_B_H2",
    "FIXSEN09_T_CMB0_K",
    "NEUTRINO_TO_PHOTON_PER_NEFF",
    "PDG_NEUTRON_LIFETIME_S",
    "PLANCK18_OMEGA_B_H2",
    "STANDARD_N_EFF",
    "BBNSummary",
    "bbn_deuterium_to_hydrogen",
    "bbn_helium_mass_fraction_yp",
    "bbn_summary",
    "eta10_from_omega_b_h2",
    "neutrino_to_photon_energy_ratio",
    "omega_b_h2_from_deuterium",
    "omega_b_h2_from_eta10",
    "omega_gamma_h2",
    "omega_rad_h2",
]

#: Conversion factor eta_10 / (Omega_b h^2) (Steigman 2007; Fields et al. 2020).
ETA10_PER_OMEGA_B_H2: float = 273.9

#: Planck 2018 TT,TE,EE+lowE+lensing+BAO physical baryon density Omega_b h^2
#: (Planck Collaboration 2020, Table 2).
PLANCK18_OMEGA_B_H2: float = 0.02242

#: Reference baryon-to-photon ratio eta_10 = 10^10 (n_b / n_gamma) at Planck 2018.
BBN_REF_ETA10: float = 6.14

#: Standard Model effective number of relativistic neutrino species N_eff
#: accounting for non-instantaneous decoupling and QED corrections
#: (Fields et al. 2020; Pitrou et al. 2018).
STANDARD_N_EFF: float = 3.044

#: Reference free neutron mean lifetime tau_n [s] (PDG; Fields et al. 2020).
PDG_NEUTRON_LIFETIME_S: float = 879.4

#: COBE/FIRAS present-day CMB monopole temperature T_CMB,0 [K] (Fixsen 2009).
FIXSEN09_T_CMB0_K: float = 2.72548

#: Reference primordial 4He mass fraction Y_p at Planck + Standard Model defaults
#: (Fields et al. 2020).
BBN_REF_YP: float = 0.2471

#: Reference primordial deuterium-to-hydrogen abundance (D/H)_p at Planck + SM
#: defaults (Fields et al. 2020).
BBN_REF_D_OVER_H: float = 2.45e-5

#: Local BBN sensitivity coefficients for Y_p (Fields et al. 2020; Steigman 2007).
_YP_D_LN_ETA10: float = 0.0096
_YP_D_NEFF: float = 0.0137
_YP_D_TAU_N_S: float = 0.00021

#: Local BBN sensitivity parameters for (D/H)_p (Fields et al. 2020; Cooke et al. 2018).
_DH_ETA10_EXPONENT: float = 1.62
_DH_NEFF_SLOPE: float = 0.135

#: Exact Fermi-Dirac neutrino-to-photon energy density ratio per unit N_eff:
#: (7/8) * (4/11)^(4/3).
NEUTRINO_TO_PHOTON_PER_NEFF: float = (7.0 / 8.0) * (4.0 / 11.0) ** (4.0 / 3.0)

#: Exact SI fundamental constants (CODATA 2018 / SI 2019).
_C_M_S: float = 299_792_458.0
_H_PLANCK_J_S: float = 6.626_070_15e-34
_K_BOLTZMANN_J_K: float = 1.380_649e-23
_G_NEWTON_M3_KG_S2: float = 6.674_30e-11
_MPC_IN_M: float = 3.085_677_581_491_367_3e22

#: Radiation constant a_rad = 8 pi^5 k_B^4 / (15 h^3 c^3) [J m^-3 K^-4].
_RADIATION_CONSTANT_J_M3_K4: float = (
    8.0 * (math.pi**5) * (_K_BOLTZMANN_J_K**4) / (15.0 * (_H_PLANCK_J_S**3) * (_C_M_S**3))
)

#: Critical mass density at H_0 = 100 km s^-1 Mpc^-1 (i.e. rho_crit,0 / h^2) [kg m^-3].
_H100_S_INV: float = 1.0e5 / _MPC_IN_M
_RHO_CRIT_100_KG_M3: float = 3.0 * (_H100_S_INV**2) / (8.0 * math.pi * _G_NEWTON_M3_KG_S2)


@dataclass(frozen=True)
class BBNSummary:
    """Comprehensive Big Bang Nucleosynthesis and relativistic radiation summary.

    Bundles the baryon-to-photon ratio, primordial light-element yields
    (:math:`Y_p`, :math:`(\\mathrm{D/H})_p`), and present-day relativistic
    radiation density parameters (:math:`\\Omega_\\gamma h^2`,
    :math:`\\Omega_r h^2`) evaluated for a consistent set of cosmological and
    nuclear parameters.

    Attributes
    ----------
    omega_b_h2 : float
        Physical baryon density parameter :math:`\\Omega_b h^2`.
    eta10 : float
        Baryon-to-photon ratio :math:`\\eta_{10} = 10^{10} (n_b / n_\\gamma)`.
    n_eff : float
        Effective number of relativistic neutrino species
        :math:`N_{\\mathrm{eff}}`.
    tau_n_s : float
        Free neutron mean lifetime :math:`\\tau_n` in seconds.
    t_cmb0_k : float
        Present-day CMB monopole temperature :math:`T_{\\mathrm{CMB},0}` in K.
    y_p : float
        Primordial :math:`^4\\mathrm{He}` mass fraction :math:`Y_p`.
    d_over_h : float
        Primordial deuterium-to-hydrogen number ratio
        :math:`(\\mathrm{D/H})_p`.
    neutrino_to_photon_ratio : float
        Relativistic neutrino-to-photon energy density ratio
        :math:`\\rho_\\nu / \\rho_\\gamma`.
    omega_gamma_h2 : float
        Present-day photon radiation density parameter
        :math:`\\Omega_\\gamma h^2`.
    omega_rad_h2 : float
        Present-day total relativistic radiation density parameter
        :math:`\\Omega_r h^2 = \\Omega_\\gamma h^2 (1 + \\rho_\\nu / \\rho_\\gamma)`.
    """

    omega_b_h2: float
    eta10: float
    n_eff: float
    tau_n_s: float
    t_cmb0_k: float
    y_p: float
    d_over_h: float
    neutrino_to_photon_ratio: float
    omega_gamma_h2: float
    omega_rad_h2: float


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


def _ensure_finite_positive_result(value: float, label: str) -> float:
    if not math.isfinite(value) or value <= 0.0:
        raise ValueError(f"Computed {label} overflowed or underflowed to {value!r}")
    return value


def _ensure_finite_non_negative_result(value: float, label: str) -> float:
    if not math.isfinite(value) or value < 0.0:
        raise ValueError(f"Computed {label} overflowed to {value!r}")
    return value


def eta10_from_omega_b_h2(omega_b_h2: float) -> float:
    """Convert physical baryon density :math:`\\Omega_b h^2` to :math:`\\eta_{10}`.

    Uses the standard BBN relation (Steigman 2007; Fields et al. 2020):

    .. math::

        \\eta_{10} = 273.9\\,\\Omega_b h^2

    For the Planck 2018 value :math:`\\Omega_b h^2 = 0.02242`, this yields
    :math:`\\eta_{10} \\approx 6.141`.

    Parameters
    ----------
    omega_b_h2 : float
        Physical baryon density parameter :math:`\\Omega_b h^2` (must be
        strictly positive and finite).

    Returns
    -------
    float
        Baryon-to-photon ratio :math:`\\eta_{10} \\equiv 10^{10} (n_b / n_\\gamma)`.

    Raises
    ------
    ValueError
        If ``omega_b_h2`` is not a finite strictly positive real number, or if
        the computed result overflows/underflows.
    """
    obh2 = _validate_positive(omega_b_h2, "omega_b_h2")
    return _ensure_finite_positive_result(ETA10_PER_OMEGA_B_H2 * obh2, "eta10")


def omega_b_h2_from_eta10(eta10: float) -> float:
    """Convert baryon-to-photon ratio :math:`\\eta_{10}` to :math:`\\Omega_b h^2`.

    Exact algebraic inverse of :func:`eta10_from_omega_b_h2`:

    .. math::

        \\Omega_b h^2 = \\frac{\\eta_{10}}{273.9}

    Parameters
    ----------
    eta10 : float
        Baryon-to-photon ratio :math:`\\eta_{10} \\equiv 10^{10} (n_b / n_\\gamma)`
        (must be strictly positive and finite).

    Returns
    -------
    float
        Physical baryon density parameter :math:`\\Omega_b h^2`.

    Raises
    ------
    ValueError
        If ``eta10`` is not a finite strictly positive real number, or if the
        computed result overflows/underflows.
    """
    eta = _validate_positive(eta10, "eta10")
    return _ensure_finite_positive_result(eta / ETA10_PER_OMEGA_B_H2, "omega_b_h2")


def bbn_helium_mass_fraction_yp(
    eta10: float = BBN_REF_ETA10,
    *,
    n_eff: float = STANDARD_N_EFF,
    tau_n_s: float = PDG_NEUTRON_LIFETIME_S,
) -> float:
    """Compute primordial :math:`^4\\mathrm{He}` mass fraction :math:`Y_p`.

    Evaluates the local standard BBN sensitivity expansion around Planck +
    Standard Model defaults (Steigman 2007; Cyburt et al. 2016; Pitrou et al.
    2018; Fields et al. 2020):

    .. math::

        Y_p = 0.2471
            + 0.0096 \\ln\\!\\left(\\frac{\\eta_{10}}{6.14}\\right)
            + 0.0137\\,(N_{\\mathrm{eff}} - 3.044)
            + 0.00021\\,(\\tau_n - 879.4)

    The yield increases monotonically with :math:`\\eta_{10}` (earlier deuterium
    bottleneck), :math:`N_{\\mathrm{eff}}` (faster Hubble expansion and earlier
    neutron-proton freeze-out), and :math:`\\tau_n` (less neutron beta decay
    prior to nucleosynthesis).

    Parameters
    ----------
    eta10 : float, optional
        Baryon-to-photon ratio :math:`\\eta_{10}` (default ``6.14``).
    n_eff : float, optional
        Effective number of relativistic neutrino species
        :math:`N_{\\mathrm{eff}}` (default ``3.044``).
    tau_n_s : float, optional
        Free neutron mean lifetime :math:`\\tau_n` in seconds (default
        ``879.4``).

    Returns
    -------
    float
        Primordial :math:`^4\\mathrm{He}` mass fraction :math:`Y_p \\in (0, 1)`.

    Raises
    ------
    ValueError
        If inputs are invalid, or if the local linear expansion leaves the
        physical mass-fraction domain :math:`(0, 1)`.
    """
    eta = _validate_positive(eta10, "eta10")
    neff = _validate_non_negative(n_eff, "n_eff")
    tau = _validate_positive(tau_n_s, "tau_n_s")

    y_p = (
        BBN_REF_YP
        + _YP_D_LN_ETA10 * math.log(eta / BBN_REF_ETA10)
        + _YP_D_NEFF * (neff - STANDARD_N_EFF)
        + _YP_D_TAU_N_S * (tau - PDG_NEUTRON_LIFETIME_S)
    )
    if not math.isfinite(y_p) or not (0.0 < y_p < 1.0):
        raise ValueError(
            f"Computed primordial helium mass fraction Y_p={y_p!r} is outside the "
            "physical domain (0, 1); inputs are outside the valid local BBN expansion regime"
        )
    return y_p


def bbn_deuterium_to_hydrogen(
    eta10: float = BBN_REF_ETA10,
    *,
    n_eff: float = STANDARD_N_EFF,
) -> float:
    """Compute primordial deuterium-to-hydrogen abundance :math:`(\\mathrm{D/H})_p`.

    Evaluates the sensitive SBBN deuterium baryometer around Planck + Standard
    Model defaults (Steigman 2007; Cyburt et al. 2016; Cooke, Pettini & Steidel
    2018; Fields et al. 2020):

    .. math::

        \\left(\\frac{\\mathrm{D}}{\\mathrm{H}}\\right)_p =
        2.45 \\times 10^{-5}
        \\left(\\frac{\\eta_{10}}{6.14}\\right)^{-1.62}
        \\left[1 + 0.135\\,(N_{\\mathrm{eff}} - 3.044)\\right]

    Because deuterium is a fragile nuclear intermediate burned into
    :math:`^4\\mathrm{He}`, :math:`(\\mathrm{D/H})_p` decreases steeply with
    baryon density (:math:`\\propto \\eta_{10}^{-1.62}`), making it the premier
    BBN baryometer.

    Parameters
    ----------
    eta10 : float, optional
        Baryon-to-photon ratio :math:`\\eta_{10}` (default ``6.14``).
    n_eff : float, optional
        Effective number of relativistic neutrino species
        :math:`N_{\\mathrm{eff}}` (default ``3.044``).

    Returns
    -------
    float
        Primordial deuterium-to-hydrogen number ratio
        :math:`(\\mathrm{D/H})_p > 0`.

    Raises
    ------
    ValueError
        If inputs are invalid, if the :math:`N_{\\mathrm{eff}}` modulation
        factor is non-positive, or if the calculation overflows/underflows.
    """
    eta = _validate_positive(eta10, "eta10")
    neff = _validate_non_negative(n_eff, "n_eff")

    neff_factor = 1.0 + _DH_NEFF_SLOPE * (neff - STANDARD_N_EFF)
    if not math.isfinite(neff_factor) or neff_factor <= 0.0:
        raise ValueError(f"n_eff={n_eff!r} produces a non-positive deuterium sensitivity factor {neff_factor!r}")

    try:
        eta_term = (eta / BBN_REF_ETA10) ** (-_DH_ETA10_EXPONENT)
        d_over_h = BBN_REF_D_OVER_H * eta_term * neff_factor
    except OverflowError as exc:
        raise ValueError(f"Computed (D/H)_p overflowed for eta10={eta10!r}, n_eff={n_eff!r}") from exc

    return _ensure_finite_positive_result(d_over_h, "(D/H)_p")


def omega_b_h2_from_deuterium(
    d_over_h: float,
    *,
    n_eff: float = STANDARD_N_EFF,
) -> float:
    """Infer :math:`\\Omega_b h^2` from an observed primordial :math:`(\\mathrm{D/H})_p`.

    Exact round-trip inversion of :func:`bbn_deuterium_to_hydrogen` combined
    with :func:`omega_b_h2_from_eta10`, suitable for converting high-redshift
    metal-poor DLA deuterium measurements (e.g. Cooke, Pettini & Steidel 2018)
    into a BBN constraint on :math:`\\Omega_b h^2`:

    .. math::

        \\eta_{10} = 6.14
        \\left(
            \\frac{2.45 \\times 10^{-5}\\,[1 + 0.135\\,(N_{\\mathrm{eff}} - 3.044)]}
                 {(\\mathrm{D/H})_p}
        \\right)^{1 / 1.62},
        \\qquad
        \\Omega_b h^2 = \\frac{\\eta_{10}}{273.9}

    Parameters
    ----------
    d_over_h : float
        Observed primordial deuterium-to-hydrogen number ratio
        :math:`(\\mathrm{D/H})_p` (must be strictly positive and finite).
    n_eff : float, optional
        Assumed effective number of relativistic neutrino species
        :math:`N_{\\mathrm{eff}}` (default ``3.044``).

    Returns
    -------
    float
        Inferred physical baryon density parameter :math:`\\Omega_b h^2`.

    Raises
    ------
    ValueError
        If inputs are invalid, if the :math:`N_{\\mathrm{eff}}` modulation
        factor is non-positive, or if the inversion overflows/underflows.
    """
    dh = _validate_positive(d_over_h, "d_over_h")
    neff = _validate_non_negative(n_eff, "n_eff")

    neff_factor = 1.0 + _DH_NEFF_SLOPE * (neff - STANDARD_N_EFF)
    if not math.isfinite(neff_factor) or neff_factor <= 0.0:
        raise ValueError(f"n_eff={n_eff!r} produces a non-positive deuterium sensitivity factor {neff_factor!r}")

    try:
        scaled_ref = BBN_REF_D_OVER_H * neff_factor
        ratio = scaled_ref / dh
        eta10 = BBN_REF_ETA10 * (ratio ** (1.0 / _DH_ETA10_EXPONENT))
    except OverflowError as exc:
        raise ValueError(f"Computed Omega_b h^2 overflowed for d_over_h={d_over_h!r}, n_eff={n_eff!r}") from exc

    eta10 = _ensure_finite_positive_result(eta10, "eta10")
    return omega_b_h2_from_eta10(eta10)


def neutrino_to_photon_energy_ratio(n_eff: float = STANDARD_N_EFF) -> float:
    """Compute relativistic neutrino-to-photon energy density ratio :math:`\\rho_\\nu / \\rho_\\gamma`.

    Uses the exact Fermi-Dirac statistical factor :math:`7/8` and the
    post-:math:`e^+ e^-`-annihilation neutrino-to-photon temperature ratio
    :math:`T_\\nu / T_\\gamma = (4/11)^{1/3}`:

    .. math::

        \\frac{\\rho_\\nu}{\\rho_\\gamma} =
        \\frac{7}{8}\\left(\\frac{4}{11}\\right)^{4/3} N_{\\mathrm{eff}}

    For :math:`N_{\\mathrm{eff}} = 3.044`, this yields
    :math:`\\rho_\\nu / \\rho_\\gamma \\approx 0.6914`.

    Parameters
    ----------
    n_eff : float, optional
        Effective number of relativistic neutrino species
        :math:`N_{\\mathrm{eff}} \\ge 0` (default ``3.044``).

    Returns
    -------
    float
        Dimensionless energy density ratio :math:`\\rho_\\nu / \\rho_\\gamma \\ge 0`.

    Raises
    ------
    ValueError
        If ``n_eff`` is negative, non-finite, or boolean, or if the result
        overflows.
    """
    neff = _validate_non_negative(n_eff, "n_eff")
    return _ensure_finite_non_negative_result(
        NEUTRINO_TO_PHOTON_PER_NEFF * neff,
        "neutrino_to_photon_energy_ratio",
    )


def omega_gamma_h2(t_cmb0_k: float = FIXSEN09_T_CMB0_K) -> float:
    """Compute present-day CMB photon radiation density parameter :math:`\\Omega_\\gamma h^2`.

    Evaluated from CODATA 2018 / SI fundamental constants:

    .. math::

        \\Omega_\\gamma h^2 =
        \\frac{a_{\\mathrm{rad}}\\,T_{\\mathrm{CMB},0}^4 / c^2}
             {3 H_{100}^2 / (8 \\pi G)}

    For :math:`T_{\\mathrm{CMB},0} = 2.72548\\,\\mathrm{K}` (Fixsen 2009),
    this yields :math:`\\Omega_\\gamma h^2 \\approx 2.473 \\times 10^{-5}`.

    Parameters
    ----------
    t_cmb0_k : float, optional
        Present-day CMB monopole temperature :math:`T_{\\mathrm{CMB},0}` in K
        (default ``2.72548``).

    Returns
    -------
    float
        Dimensionless photon density parameter :math:`\\Omega_\\gamma h^2 > 0`.

    Raises
    ------
    ValueError
        If ``t_cmb0_k`` is not a finite strictly positive real number, or if
        the calculation overflows/underflows.
    """
    t_cmb = _validate_positive(t_cmb0_k, "t_cmb0_k")
    try:
        t4 = t_cmb**4
        rho_gamma = _RADIATION_CONSTANT_J_M3_K4 * t4 / (_C_M_S**2)
        result = rho_gamma / _RHO_CRIT_100_KG_M3
    except OverflowError as exc:
        raise ValueError(f"Computed Omega_gamma h^2 overflowed for t_cmb0_k={t_cmb0_k!r}") from exc
    return _ensure_finite_positive_result(result, "omega_gamma_h2")


def omega_rad_h2(
    n_eff: float = STANDARD_N_EFF,
    *,
    t_cmb0_k: float = FIXSEN09_T_CMB0_K,
) -> float:
    """Compute total relativistic radiation density parameter :math:`\\Omega_r h^2`.

    Combines CMB photons and relativistic neutrinos (Steigman 2007; Planck
    Collaboration 2020):

    .. math::

        \\Omega_r h^2 = \\Omega_\\gamma h^2
        \\left[1 + \\frac{7}{8}\\left(\\frac{4}{11}\\right)^{4/3} N_{\\mathrm{eff}}\\right]

    For :math:`N_{\\mathrm{eff}} = 3.044` and
    :math:`T_{\\mathrm{CMB},0} = 2.72548\\,\\mathrm{K}`, this yields
    :math:`\\Omega_r h^2 \\approx 4.183 \\times 10^{-5}`.

    Parameters
    ----------
    n_eff : float, optional
        Effective number of relativistic neutrino species
        :math:`N_{\\mathrm{eff}} \\ge 0` (default ``3.044``).
    t_cmb0_k : float, optional
        Present-day CMB monopole temperature :math:`T_{\\mathrm{CMB},0}` in K
        (default ``2.72548``).

    Returns
    -------
    float
        Total relativistic radiation density parameter :math:`\\Omega_r h^2 > 0`.

    Raises
    ------
    ValueError
        If ``n_eff`` or ``t_cmb0_k`` is invalid, or if the calculation
        overflows/underflows.
    """
    og_h2 = omega_gamma_h2(t_cmb0_k=t_cmb0_k)
    nu_to_gamma = neutrino_to_photon_energy_ratio(n_eff=n_eff)
    return _ensure_finite_positive_result(og_h2 * (1.0 + nu_to_gamma), "omega_rad_h2")


def bbn_summary(
    omega_b_h2: float = PLANCK18_OMEGA_B_H2,
    *,
    n_eff: float = STANDARD_N_EFF,
    tau_n_s: float = PDG_NEUTRON_LIFETIME_S,
    t_cmb0_k: float = FIXSEN09_T_CMB0_K,
) -> BBNSummary:
    """Compute a self-consistent :class:`BBNSummary` for a cosmological model.

    Parameters
    ----------
    omega_b_h2 : float, optional
        Physical baryon density parameter :math:`\\Omega_b h^2` (default
        ``0.02242``, Planck 2018).
    n_eff : float, optional
        Effective number of relativistic neutrino species
        :math:`N_{\\mathrm{eff}}` (default ``3.044``).
    tau_n_s : float, optional
        Free neutron mean lifetime :math:`\\tau_n` in seconds (default
        ``879.4``).
    t_cmb0_k : float, optional
        Present-day CMB monopole temperature :math:`T_{\\mathrm{CMB},0}` in K
        (default ``2.72548``).

    Returns
    -------
    BBNSummary
        Frozen dataclass containing primordial abundances and relativistic
        radiation densities.

    Raises
    ------
    ValueError
        If any input parameter is invalid or outside the valid physical regime.
    """
    obh2 = _validate_positive(omega_b_h2, "omega_b_h2")
    neff = _validate_non_negative(n_eff, "n_eff")
    tau = _validate_positive(tau_n_s, "tau_n_s")
    t_cmb = _validate_positive(t_cmb0_k, "t_cmb0_k")

    eta10 = eta10_from_omega_b_h2(obh2)
    y_p = bbn_helium_mass_fraction_yp(eta10, n_eff=neff, tau_n_s=tau)
    d_over_h = bbn_deuterium_to_hydrogen(eta10, n_eff=neff)
    nu_to_gamma = neutrino_to_photon_energy_ratio(neff)
    og_h2 = omega_gamma_h2(t_cmb0_k=t_cmb)
    or_h2 = _ensure_finite_positive_result(og_h2 * (1.0 + nu_to_gamma), "omega_rad_h2")

    return BBNSummary(
        omega_b_h2=obh2,
        eta10=eta10,
        n_eff=neff,
        tau_n_s=tau,
        t_cmb0_k=t_cmb,
        y_p=y_p,
        d_over_h=d_over_h,
        neutrino_to_photon_ratio=nu_to_gamma,
        omega_gamma_h2=og_h2,
        omega_rad_h2=or_h2,
    )
