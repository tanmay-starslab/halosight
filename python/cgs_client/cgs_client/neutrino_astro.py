"""Pure-Python high-energy neutrino and gamma-ray multimessenger astrophysics.

Zero-dependency, offline routines for hadronic :math:`pp` neutrino energetics,
photohadronic :math:`p\\gamma \\to \\Delta^+(1232)` threshold proton energies
(including the GZK CMB cutoff), Breit-Wheeler :math:`\\gamma\\gamma \\to e^+ e^-`
pair-production thresholds, the IceCube diffuse astrophysical neutrino flux
spectrum, isotropic-equivalent neutrino energy release :math:`E_{\\nu,\\mathrm{iso}}`,
and pair-production optical-depth attenuation :math:`e^{-\\tau_{\\gamma\\gamma}}`.

All physical constants follow CODATA 2018 / PDG 2022 values and exact IAU
2012/2015 astronomical length definitions.

References
----------
- Kelner, S. R., Aharonian, F. A., & Bugayov, V. V. (2006), PhRvD, 74, 034018
  (hadronic :math:`pp \\to \\pi^\\pm \\to \\nu` energy spectra and
  :math:`E_\\nu \\approx 0.05\\,E_p`).
- Greisen, K. (1966), PhRvL, 16, 748; Zatsepin, G. T., & Kuz'min, V. A.
  (1966), JETP Lett., 4, 78 (photohadronic :math:`p\\gamma \\to \\Delta^+(1232)`
  GZK threshold on the CMB).
- Breit, G., & Wheeler, J. A. (1934), PhRv, 46, 1087; Gould, R. J., &
  Schréder, G. P. (1967), PhRv, 155, 1404 (:math:`\\gamma\\gamma \\to e^+ e^-`
  pair-production threshold and optical-depth attenuation).
- IceCube Collaboration — Abbasi, R., et al. (2022), ApJ, 928, 50
  (diffuse astrophysical muon-neutrino flux
  :math:`\\Phi_0 = 1.44 \\times 10^{-8}\\,\\mathrm{GeV\\,cm^{-2}\\,s^{-1}\\,sr^{-1}}`
  at :math:`100\\,\\mathrm{TeV}` with :math:`\\gamma = 2.37`).
"""

from __future__ import annotations

import math
import numbers
from typing import Any

__all__ = [
    "AU_CM",
    "DELTA_1232_MASS_GEV",
    "ELECTRON_MASS_EV",
    "EV_TO_GEV",
    "EV_TO_TEV",
    "ICECUBE_2022_PHI0_GEV_CM2_S_SR",
    "ICECUBE_2022_SPECTRAL_INDEX",
    "ICECUBE_PIVOT_ENERGY_GEV",
    "MPC_CM",
    "PC_CM",
    "PP_NEUTRINO_ENERGY_FRACTION",
    "PROTON_MASS_GEV",
    "TAU_UNDERFLOW_LIMIT",
    "gamma_gamma_pair_threshold_tev",
    "icecube_diffuse_e2_flux_gev_cm2_s_sr",
    "neutrino_isotropic_energy_erg",
    "optical_depth_pair_attenuation",
    "pgamma_delta_threshold_proton_gev",
    "pp_typical_neutrino_energy_gev",
]

#: Typical per-neutrino energy fraction E_nu / E_p in hadronic pp -> pi^+- -> nu
#: collisions (Kelner, Aharonian & Bugayov 2006).
PP_NEUTRINO_ENERGY_FRACTION: float = 0.05

#: Proton rest energy m_p c^2 [GeV] (CODATA 2018 / PDG 2022).
PROTON_MASS_GEV: float = 0.938_272_088_16

#: Delta+(1232) baryon resonance mass m_Delta c^2 [GeV] (PDG 2022).
DELTA_1232_MASS_GEV: float = 1.232

#: Electron rest energy m_e c^2 [eV] (CODATA 2018).
ELECTRON_MASS_EV: float = 510_998.950_00

#: Conversion factor from electronvolts to gigaelectronvolts [GeV eV^-1].
EV_TO_GEV: float = 1.0e-9

#: Conversion factor from electronvolts to teraelectronvolts [TeV eV^-1].
EV_TO_TEV: float = 1.0e-12

#: IceCube diffuse astrophysical neutrino pivot energy: 100 TeV = 10^5 GeV [GeV].
ICECUBE_PIVOT_ENERGY_GEV: float = 1.0e5

#: IceCube Collaboration (2022) per-flavor E^2 Phi_nu normalization at 100 TeV
#: [GeV cm^-2 s^-1 sr^-1].
ICECUBE_2022_PHI0_GEV_CM2_S_SR: float = 1.44e-8

#: IceCube Collaboration (2022) astrophysical diffuse power-law spectral index.
ICECUBE_2022_SPECTRAL_INDEX: float = 2.37

#: Exact astronomical unit [cm] (IAU 2012 Resolution B2).
AU_CM: float = 1.495_978_707e13

#: Parsec [cm] defined as (648000 / pi) au (IAU 2015 Resolution B2).
PC_CM: float = (648_000.0 / math.pi) * AU_CM

#: Megaparsec [cm] (10^6 pc).
MPC_CM: float = 1.0e6 * PC_CM

#: Optical depth above which exp(-tau) underflows cleanly to 0.0 in IEEE-754 float64.
TAU_UNDERFLOW_LIMIT: float = 745.0


def _is_bool_like(value: Any) -> bool:
    return isinstance(value, bool) or type(value).__name__ == "bool_"


def _require_finite_float(value: Any, name: str) -> float:
    if _is_bool_like(value) or not isinstance(value, numbers.Real):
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


def pp_typical_neutrino_energy_gev(proton_energy_gev: float) -> float:
    """Typical per-neutrino energy from hadronic :math:`pp \\to \\pi^\\pm \\to \\nu` collisions.

    Uses the standard high-energy inelasticity approximation
    (Kelner, Aharonian & Bugayov 2006):

    .. math::
        E_\\nu \\approx 0.05\\,E_p,

    reflecting ~20% proton energy transfer to the leading charged pion and ~1/4
    of the pion energy carried by each decay neutrino.

    Parameters
    ----------
    proton_energy_gev : float
        Incident cosmic-ray proton energy :math:`E_p` in GeV (:math:`> 0`).

    Returns
    -------
    float
        Typical secondary neutrino energy :math:`E_\\nu` in GeV (:math:`> 0`).
    """
    e_p = _validate_positive(proton_energy_gev, "proton_energy_gev")
    return PP_NEUTRINO_ENERGY_FRACTION * e_p


def pgamma_delta_threshold_proton_gev(target_photon_ev: float) -> float:
    """Photohadronic :math:`p\\gamma \\to \\Delta^+(1232)` head-on threshold proton energy [GeV].

    Computes the minimum relativistic proton energy required to excite the
    :math:`\\Delta^+(1232)` resonance in a head-on collision with a target
    photon of energy :math:`\\epsilon_\\gamma`:

    .. math::
        E_{p,\\mathrm{th}} = \\frac{m_\\Delta^2 - m_p^2}{4\\,\\epsilon_\\gamma}.

    For a typical CMB photon (:math:`\\epsilon_\\gamma \\approx 6.3 \\times 10^{-4}\\,\\mathrm{eV}`),
    this yields the GZK cutoff scale
    :math:`E_{p,\\mathrm{th}} \\approx 2.53 \\times 10^{11}\\,\\mathrm{GeV}`.

    Parameters
    ----------
    target_photon_ev : float
        Target photon energy :math:`\\epsilon_\\gamma` in eV (:math:`> 0`).

    Returns
    -------
    float
        Threshold proton energy :math:`E_{p,\\mathrm{th}}` in GeV (:math:`> 0`).
    """
    eps_ev = _validate_positive(target_photon_ev, "target_photon_ev")
    denom_gev = 4.0 * eps_ev * EV_TO_GEV
    if denom_gev == 0.0:
        raise ValueError(
            "target_photon_ev is too small to compute a finite threshold, "
            f"got {target_photon_ev!r}"
        )
    delta_m2 = (DELTA_1232_MASS_GEV * DELTA_1232_MASS_GEV) - (PROTON_MASS_GEV * PROTON_MASS_GEV)
    result = delta_m2 / denom_gev
    if not math.isfinite(result):
        raise ValueError(
            "target_photon_ev is too small to compute a finite threshold, "
            f"got {target_photon_ev!r}"
        )
    return result


def gamma_gamma_pair_threshold_tev(target_photon_ev: float) -> float:
    """Breit-Wheeler :math:`\\gamma\\gamma \\to e^+ e^-` head-on threshold energy [TeV].

    Computes the minimum gamma-ray energy required for electron-positron pair
    production against a target photon of energy :math:`\\epsilon_\\gamma`:

    .. math::
        E_{\\gamma,\\mathrm{th}} = \\frac{(m_e c^2)^2}{\\epsilon_\\gamma}.

    For a :math:`1\\,\\mathrm{eV}` optical/near-IR EBL photon,
    :math:`E_{\\gamma,\\mathrm{th}} \\approx 0.2611\\,\\mathrm{TeV}`.

    Parameters
    ----------
    target_photon_ev : float
        Target photon energy :math:`\\epsilon_\\gamma` in eV (:math:`> 0`).

    Returns
    -------
    float
        Threshold gamma-ray energy :math:`E_{\\gamma,\\mathrm{th}}` in TeV (:math:`> 0`).
    """
    eps_ev = _validate_positive(target_photon_ev, "target_photon_ev")
    me2_ev2 = ELECTRON_MASS_EV * ELECTRON_MASS_EV
    result = (me2_ev2 * EV_TO_TEV) / eps_ev
    if not math.isfinite(result):
        raise ValueError(
            "target_photon_ev is too small to compute a finite threshold, "
            f"got {target_photon_ev!r}"
        )
    return result


def icecube_diffuse_e2_flux_gev_cm2_s_sr(
    energy_gev: float,
    *,
    phi0_100tev: float = ICECUBE_2022_PHI0_GEV_CM2_S_SR,
    spectral_index: float = ICECUBE_2022_SPECTRAL_INDEX,
) -> float:
    """IceCube astrophysical diffuse per-flavor neutrino flux :math:`E^2 \\Phi_\\nu(E)`.

    Evaluates the single power-law parametrization of the astrophysical diffuse
    neutrino flux (IceCube Collaboration 2022, ApJ, 928, 50):

    .. math::
        E^2 \\Phi_\\nu(E) = \\Phi_0 \\left(\\frac{E}{100\\,\\mathrm{TeV}}\\right)^{2 - \\gamma},

    returning :math:`\\Phi_0` exactly at the :math:`100\\,\\mathrm{TeV} = 10^5\\,\\mathrm{GeV}`
    pivot energy.

    Parameters
    ----------
    energy_gev : float
        Neutrino energy :math:`E` in GeV (:math:`> 0`).
    phi0_100tev : float, optional
        Flux normalization :math:`\\Phi_0` at :math:`100\\,\\mathrm{TeV}` in
        :math:`\\mathrm{GeV\\,cm^{-2}\\,s^{-1}\\,sr^{-1}}` (:math:`\\ge 0`).
        Default is ``1.44e-8`` (IceCube Collaboration 2022).
    spectral_index : float, optional
        Differential power-law spectral index :math:`\\gamma` (finite real).
        Default is ``2.37`` (IceCube Collaboration 2022).

    Returns
    -------
    float
        Per-flavor :math:`E^2 \\Phi_\\nu` flux in
        :math:`\\mathrm{GeV\\,cm^{-2}\\,s^{-1}\\,sr^{-1}}` (:math:`\\ge 0`).
    """
    energy = _validate_positive(energy_gev, "energy_gev")
    phi0 = _validate_non_negative(phi0_100tev, "phi0_100tev")
    gamma = _require_finite_float(spectral_index, "spectral_index")
    if phi0 == 0.0:
        return 0.0
    ratio = energy / ICECUBE_PIVOT_ENERGY_GEV
    try:
        scale = math.pow(ratio, 2.0 - gamma)
    except OverflowError as exc:
        raise ValueError(
            f"flux evaluation overflowed for energy_gev={energy_gev!r}, "
            f"spectral_index={spectral_index!r}"
        ) from exc
    result = phi0 * scale
    if not math.isfinite(result):
        raise ValueError(
            f"flux evaluation overflowed for energy_gev={energy_gev!r}, "
            f"spectral_index={spectral_index!r}"
        )
    return result


def neutrino_isotropic_energy_erg(
    fluence_erg_cm2: float,
    luminosity_distance_mpc: float,
    redshift: float,
) -> float:
    """Isotropic-equivalent neutrino energy release :math:`E_{\\nu,\\mathrm{iso}}` [erg].

    Computes the cosmological K-corrected energy release from an observed
    neutrino fluence :math:`F_\\nu`:

    .. math::
        E_{\\nu,\\mathrm{iso}} = \\frac{4 \\pi d_L^2 F_\\nu}{1 + z},

    converting :math:`d_L` from Mpc to cm using the exact IAU 2012/2015 parsec
    definition.

    Parameters
    ----------
    fluence_erg_cm2 : float
        Observed neutrino energy fluence :math:`F_\\nu` in
        :math:`\\mathrm{erg\\,cm^{-2}}` (:math:`\\ge 0`).
    luminosity_distance_mpc : float
        Cosmological luminosity distance :math:`d_L` in Mpc (:math:`\\ge 0`).
    redshift : float
        Source cosmological redshift :math:`z \\ge 0`.

    Returns
    -------
    float
        Isotropic-equivalent neutrino energy :math:`E_{\\nu,\\mathrm{iso}}` in
        erg (:math:`\\ge 0`).
    """
    fluence = _validate_non_negative(fluence_erg_cm2, "fluence_erg_cm2")
    d_l_mpc = _validate_non_negative(luminosity_distance_mpc, "luminosity_distance_mpc")
    z = _validate_non_negative(redshift, "redshift")
    if fluence == 0.0 or d_l_mpc == 0.0:
        return 0.0
    d_l_cm = d_l_mpc * MPC_CM
    try:
        d_l_cm2 = math.pow(d_l_cm, 2.0)
    except OverflowError as exc:
        raise ValueError(
            f"luminosity_distance_mpc overflowed when squared, got {luminosity_distance_mpc!r}"
        ) from exc
    result = (4.0 * math.pi * d_l_cm2 * fluence) / (1.0 + z)
    if not math.isfinite(result):
        raise ValueError(
            f"neutrino isotropic energy overflowed for fluence_erg_cm2={fluence_erg_cm2!r}, "
            f"luminosity_distance_mpc={luminosity_distance_mpc!r}"
        )
    return result


def optical_depth_pair_attenuation(tau_gg: float) -> float:
    """Pair-production optical-depth attenuation factor :math:`e^{-\\tau_{\\gamma\\gamma}}`.

    Computes the gamma-ray transmission factor through an intervening photon
    field of optical depth :math:`\\tau_{\\gamma\\gamma} \\ge 0`, with a clean
    underflow guard returning ``0.0`` when
    :math:`\\tau_{\\gamma\\gamma} > 745`.

    Parameters
    ----------
    tau_gg : float
        Pair-production optical depth :math:`\\tau_{\\gamma\\gamma} \\ge 0`.

    Returns
    -------
    float
        Transmission factor :math:`e^{-\\tau_{\\gamma\\gamma}} \\in [0, 1]`
        (strictly in :math:`(0, 1]` for all :math:`\\tau_{\\gamma\\gamma} \\le 745`,
        ``1.0`` at :math:`\\tau_{\\gamma\\gamma} = 0`, and ``0.0`` for
        :math:`\\tau_{\\gamma\\gamma} > 745`).
    """
    tau = _validate_non_negative(tau_gg, "tau_gg")
    if tau == 0.0:
        return 1.0
    if tau > TAU_UNDERFLOW_LIMIT:
        return 0.0
    return math.exp(-tau)
