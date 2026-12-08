"""Pure-Python high-energy astrophysical neutrino utilities.

Zero-dependency, offline utilities implementing canonical high-energy neutrino
astrophysics relations for extragalactic diffuse backgrounds, flavor mixing,
resonant scattering, and point-source energetics:

- Glashow (1960) resonant scattering lab energy
  :math:`E_{\\rm Glashow} = M_W^2 / (2 m_e) \\approx 6.32\\,\\mathrm{PeV}` for
  :math:`\\bar{\\nu}_e + e^- \\to W^-`.
- IceCube Collaboration (2022) per-flavor astrophysical diffuse power-law flux
  :math:`\\Phi(E) = \\Phi_0 (E / 10^5\\,\\mathrm{GeV})^{-\\gamma}` in
  :math:`\\mathrm{GeV^{-1}\\,cm^{-2}\\,s^{-1}\\,sr^{-1}}`.
- Exact analytical integrated neutrino energy flux
  :math:`\\int_{E_{\\min}}^{E_{\\max}} E \\Phi(E)\\,dE` in
  :math:`\\mathrm{erg\\,cm^{-2}\\,s^{-1}\\,sr^{-1}}`, including the exact
  logarithmic limit at :math:`\\gamma = 2` and a numerically smooth
  ``math.expm1`` transition for :math:`|\\gamma - 2| < 10^{-7}`.
- Averaged long-baseline tribimaximal vacuum neutrino oscillation matrix
  :math:`P_{\\rm TBM}` mapping normalized source flavor ratios
  :math:`(f_e, f_\\mu, f_\\tau)` to Earth flavor ratios
  (Learned & Pakvasa 1995; Harrison, Perkins & Scott 2002; Ahlers & Halzen 2018).
- Isotropic-equivalent neutrino point-source luminosity
  :math:`L_\\nu = 4 \\pi D_L^2 F_\\nu` in :math:`\\mathrm{erg\\,s^{-1}}`.
- Waxman & Bahcall (1998) canonical all-flavor UHECR neutrino flux bound
  :math:`E_\\nu^2 \\Phi_{\\rm WB} \\approx 1.5 \\times 10^{-8}\\,\\xi_z\\,
  \\mathrm{GeV\\,cm^{-2}\\,s^{-1}\\,sr^{-1}}`.

References
----------
- Glashow, S. L. (1960), Phys. Rev., 118, 316 (resonant scattering of
  electron antineutrinos on atomic electrons, :math:`\\bar{\\nu}_e e^- \\to W^-`).
- Learned, J. G., & Pakvasa, S. (1995), Astropart. Phys., 3, 267 (astrophysical
  neutrino flavor oscillations and tau-neutrino appearance over cosmic baselines).
- Waxman, E., & Bahcall, J. (1998), Phys. Rev. D, 59, 023002 (high-energy
  neutrinos from astrophysical sources of ultra-high-energy cosmic rays).
- Ahlers, M., & Halzen, F. (2018), Prog. Part. Nucl. Phys., 102, 73 (review of
  high-energy neutrino astronomy, diffuse flux, and flavor composition).
- IceCube Collaboration (2021), Nature, 591, 220 (detection of a particle
  shower at the Glashow resonance with IceCube).
- IceCube Collaboration (2022), ApJ, 928, 50 (improved characterization of the
  astrophysical muon-neutrino flux with 9.5 years of IceCube data).
"""

from __future__ import annotations

from dataclasses import dataclass
import math
from typing import Any

__all__ = [
    "DiffuseNeutrinoSpectrumSummary",
    "EV_TO_ERG",
    "FlavorComposition",
    "GEV_TO_ERG",
    "GEV_TO_PEV",
    "ICECUBE_2022_GAMMA",
    "ICECUBE_2022_PHI0_100TEV",
    "ICECUBE_PIVOT_ENERGY_GEV",
    "MPC_TO_CM",
    "M_E_GEV",
    "M_W_GEV",
    "NeutrinoFlavorMixingResult",
    "SOURCE_FLAVOR_MUON_DAMPED",
    "SOURCE_FLAVOR_NEUTRON_DECAY",
    "SOURCE_FLAVOR_PION_DECAY",
    "TRIBIMAXIMAL_PROBABILITY_MATRIX",
    "WAXMAN_BAHCALL98_BASE_GEV_CM2_S_SR",
    "WAXMAN_BAHCALL98_XI_Z_NO_EVOLUTION",
    "WAXMAN_BAHCALL98_XI_Z_SFR",
    "diffuse_neutrino_spectrum_summary",
    "evaluate_tribimaximal_mixing",
    "glashow_resonance_energy_pev",
    "icecube_diffuse_flux_gev_inv_cm2_s_sr",
    "integrated_neutrino_energy_flux_erg_cm2_s_sr",
    "neutrino_point_source_luminosity_erg_s",
    "tribimaximal_earth_flavor_ratios",
    "waxman_bahcall98_bound_gev_cm2_s_sr",
]

#: W boson mass [GeV] (PDG 2022/2024: 80.377 +/- 0.012 GeV).
M_W_GEV: float = 80.377

#: Electron rest mass [GeV] (CODATA 2018 / PDG: 0.51099895 MeV).
M_E_GEV: float = 0.00051099895

#: Conversion factor from GeV to PeV [PeV GeV^-1].
GEV_TO_PEV: float = 1.0e-6

#: Exact SI 2019 electronvolt-to-erg conversion [erg eV^-1].
EV_TO_ERG: float = 1.602_176_634e-12

#: Exact SI 2019 GeV-to-erg conversion [erg GeV^-1].
GEV_TO_ERG: float = 1.0e9 * EV_TO_ERG

#: Megaparsec in centimeters [cm Mpc^-1] (IAU 2012 exact parsec definition).
MPC_TO_CM: float = 3.085_677_581_491_367e24

#: IceCube canonical diffuse-flux pivot energy :math:`E_0 = 100\\,\\mathrm{TeV}` [GeV].
ICECUBE_PIVOT_ENERGY_GEV: float = 1.0e5

#: IceCube Collaboration (2022, ApJ 928, 50) best-fit per-flavor diffuse flux
#: normalization at 100 TeV [GeV^-1 cm^-2 s^-1 sr^-1].
ICECUBE_2022_PHI0_100TEV: float = 1.44e-18

#: IceCube Collaboration (2022, ApJ 928, 50) best-fit power-law spectral index.
ICECUBE_2022_GAMMA: float = 2.37

#: Waxman & Bahcall (1998, PRD 59, 023002) canonical all-flavor UHECR neutrino
#: flux bound base coefficient [GeV cm^-2 s^-1 sr^-1].
WAXMAN_BAHCALL98_BASE_GEV_CM2_S_SR: float = 1.5e-8

#: Waxman & Bahcall (1998) redshift evolution parameter for no evolution.
WAXMAN_BAHCALL98_XI_Z_NO_EVOLUTION: float = 0.6

#: Waxman & Bahcall (1998) redshift evolution parameter for SFR / QSO evolution.
WAXMAN_BAHCALL98_XI_Z_SFR: float = 3.0

#: Averaged long-baseline tribimaximal vacuum oscillation probability matrix
#: :math:`P_{\\rm TBM}` (doubly stochastic and symmetric).
TRIBIMAXIMAL_PROBABILITY_MATRIX: tuple[
    tuple[float, float, float],
    tuple[float, float, float],
    tuple[float, float, float],
] = (
    (5.0 / 9.0, 2.0 / 9.0, 2.0 / 9.0),
    (2.0 / 9.0, 7.0 / 18.0, 7.0 / 18.0),
    (2.0 / 9.0, 7.0 / 18.0, 7.0 / 18.0),
)

#: Canonical pion-decay source flavor ratios :math:`(f_e, f_\\mu, f_\\tau) = (1/3, 2/3, 0)`.
SOURCE_FLAVOR_PION_DECAY: tuple[float, float, float] = (1.0 / 3.0, 2.0 / 3.0, 0.0)

#: Canonical muon-damped source flavor ratios :math:`(f_e, f_\\mu, f_\\tau) = (0, 1, 0)`.
SOURCE_FLAVOR_MUON_DAMPED: tuple[float, float, float] = (0.0, 1.0, 0.0)

#: Canonical neutron-decay source flavor ratios :math:`(f_e, f_\\mu, f_\\tau) = (1, 0, 0)`.
SOURCE_FLAVOR_NEUTRON_DECAY: tuple[float, float, float] = (1.0, 0.0, 0.0)

_NEAR_GAMMA_TWO_TOL: float = 1.0e-7


def _is_bool_like(value: Any) -> bool:
    return isinstance(value, bool) or type(value).__name__ == "bool_"


def _require_finite_float(value: Any, name: str) -> float:
    if _is_bool_like(value) or not isinstance(value, (int, float)):
        raise TypeError(f"{name} must be a real number, got {type(value).__name__}")
    out = float(value)
    if not math.isfinite(out):
        raise ValueError(f"{name} must be finite, got {value!r}")
    return out


def _require_positive_float(value: Any, name: str) -> float:
    out = _require_finite_float(value, name)
    if out <= 0.0:
        raise ValueError(f"{name} must be strictly positive, got {value!r}")
    return out


def _require_non_negative_float(value: Any, name: str) -> float:
    out = _require_finite_float(value, name)
    if out < 0.0:
        raise ValueError(f"{name} must be non-negative, got {value!r}")
    return out


@dataclass(frozen=True)
class FlavorComposition:
    """Normalized neutrino flavor composition :math:`(f_e, f_\\mu, f_\\tau)`.

    Attributes
    ----------
    f_e : float
        Electron-neutrino (:math:`\\nu_e + \\bar{\\nu}_e`) fraction.
    f_mu : float
        Muon-neutrino (:math:`\\nu_\\mu + \\bar{\\nu}_\\mu`) fraction.
    f_tau : float
        Tau-neutrino (:math:`\\nu_\\tau + \\bar{\\nu}_\\tau`) fraction.
    """

    f_e: float
    f_mu: float
    f_tau: float

    def as_tuple(self) -> tuple[float, float, float]:
        """Return flavor fractions as ``(f_e, f_mu, f_tau)``."""
        return (self.f_e, self.f_mu, self.f_tau)


@dataclass(frozen=True)
class NeutrinoFlavorMixingResult:
    """Source and Earth neutrino flavor compositions under tribimaximal mixing.

    Attributes
    ----------
    source_normalized : FlavorComposition
        Normalized flavor fractions at the astrophysical source.
    earth : FlavorComposition
        Oscillation-averaged flavor fractions observed at Earth.
    """

    source_normalized: FlavorComposition
    earth: FlavorComposition


@dataclass(frozen=True)
class DiffuseNeutrinoSpectrumSummary:
    """Summary of an IceCube-like diffuse astrophysical neutrino spectrum.

    Attributes
    ----------
    e_min_gev : float
        Lower integration bound [GeV].
    e_max_gev : float
        Upper integration bound [GeV].
    phi0_100tev : float
        Per-flavor flux normalization at 100 TeV [GeV^-1 cm^-2 s^-1 sr^-1].
    gamma_index : float
        Differential power-law spectral index :math:`\\gamma`.
    flux_at_e_min_gev_inv_cm2_s_sr : float
        Differential per-flavor flux at ``e_min_gev`` [GeV^-1 cm^-2 s^-1 sr^-1].
    flux_at_e_max_gev_inv_cm2_s_sr : float
        Differential per-flavor flux at ``e_max_gev`` [GeV^-1 cm^-2 s^-1 sr^-1].
    integrated_energy_flux_erg_cm2_s_sr : float
        Integrated per-flavor energy flux over ``[e_min_gev, e_max_gev]``
        [erg cm^-2 s^-1 sr^-1].
    glashow_resonance_pev : float
        Glashow resonance lab energy [PeV].
    waxman_bahcall98_bound_gev_cm2_s_sr : float
        Waxman-Bahcall (1998) all-flavor bound [GeV cm^-2 s^-1 sr^-1].
    """

    e_min_gev: float
    e_max_gev: float
    phi0_100tev: float
    gamma_index: float
    flux_at_e_min_gev_inv_cm2_s_sr: float
    flux_at_e_max_gev_inv_cm2_s_sr: float
    integrated_energy_flux_erg_cm2_s_sr: float
    glashow_resonance_pev: float
    waxman_bahcall98_bound_gev_cm2_s_sr: float


def glashow_resonance_energy_pev(
    *,
    m_w_gev: float = M_W_GEV,
    m_e_gev: float = M_E_GEV,
) -> float:
    """Compute the Glashow (1960) resonance lab energy in PeV.

    Evaluates the resonant neutrino laboratory energy for
    :math:`\\bar{\\nu}_e + e^- \\to W^-` on a target electron at rest:

    .. math::

        E_{\\rm Glashow} = \\frac{M_W^2}{2 m_e}

    converted from GeV to PeV (:math:`1\\,\\mathrm{PeV} = 10^6\\,\\mathrm{GeV}`).
    For the default PDG values (:math:`M_W = 80.377\\,\\mathrm{GeV}`,
    :math:`m_e = 0.00051099895\\,\\mathrm{GeV}`), this yields
    :math:`E_{\\rm Glashow} \\approx 6.3214\\,\\mathrm{PeV}` (Glashow 1960;
    IceCube Collaboration 2021).

    Parameters
    ----------
    m_w_gev : float, optional
        W-boson rest mass in GeV (default: ``80.377``).
    m_e_gev : float, optional
        Electron rest mass in GeV (default: ``0.00051099895``).

    Returns
    -------
    float
        Glashow resonance lab energy in PeV.
    """
    mw = _require_positive_float(m_w_gev, "m_w_gev")
    me = _require_positive_float(m_e_gev, "m_e_gev")
    energy_gev = (mw * mw) / (2.0 * me)
    return energy_gev * GEV_TO_PEV


def icecube_diffuse_flux_gev_inv_cm2_s_sr(
    energy_gev: float,
    *,
    phi0_100tev: float = ICECUBE_2022_PHI0_100TEV,
    gamma_index: float = ICECUBE_2022_GAMMA,
) -> float:
    """Evaluate the IceCube per-flavor astrophysical diffuse neutrino flux.

    Computes the single power-law differential flux:

    .. math::

        \\Phi(E) = \\Phi_0 \\left(\\frac{E}{10^5\\,\\mathrm{GeV}}\\right)^{-\\gamma}

    in units of :math:`\\mathrm{GeV^{-1}\\,cm^{-2}\\,s^{-1}\\,sr^{-1}}`, using the
    IceCube Collaboration (2022, ApJ 928, 50) best-fit parameters
    :math:`\\Phi_0 = 1.44 \\times 10^{-18}\\,\\mathrm{GeV^{-1}\\,cm^{-2}\\,s^{-1}\\,sr^{-1}}`
    at :math:`E_0 = 100\\,\\mathrm{TeV} = 10^5\\,\\mathrm{GeV}` and
    :math:`\\gamma = 2.37`.

    Parameters
    ----------
    energy_gev : float
        Neutrino energy in GeV (strictly positive).
    phi0_100tev : float, optional
        Per-flavor flux normalization at 100 TeV in
        :math:`\\mathrm{GeV^{-1}\\,cm^{-2}\\,s^{-1}\\,sr^{-1}}`
        (default: ``1.44e-18``).
    gamma_index : float, optional
        Differential power-law spectral index :math:`\\gamma` (default: ``2.37``).

    Returns
    -------
    float
        Differential per-flavor neutrino flux in
        :math:`\\mathrm{GeV^{-1}\\,cm^{-2}\\,s^{-1}\\,sr^{-1}}`.
    """
    energy = _require_positive_float(energy_gev, "energy_gev")
    phi0 = _require_positive_float(phi0_100tev, "phi0_100tev")
    gamma = _require_finite_float(gamma_index, "gamma_index")
    return phi0 * math.pow(energy / ICECUBE_PIVOT_ENERGY_GEV, -gamma)


def integrated_neutrino_energy_flux_erg_cm2_s_sr(
    e_min_gev: float,
    e_max_gev: float,
    *,
    phi0_100tev: float = ICECUBE_2022_PHI0_100TEV,
    gamma_index: float = ICECUBE_2022_GAMMA,
) -> float:
    """Compute the analytical integrated neutrino energy flux in CGS units.

    Evaluates the exact integral over :math:`[E_{\\min}, E_{\\max}]`:

    .. math::

        \\mathcal{F}_\\nu = \\int_{E_{\\min}}^{E_{\\max}} E \\,\\Phi(E)\\,dE
        = \\Phi_0 E_0^\\gamma \\int_{E_{\\min}}^{E_{\\max}} E^{1 - \\gamma}\\,dE

    converted from :math:`\\mathrm{GeV\\,cm^{-2}\\,s^{-1}\\,sr^{-1}}` to
    :math:`\\mathrm{erg\\,cm^{-2}\\,s^{-1}\\,sr^{-1}}`. For :math:`\\gamma = 2`,
    uses the exact logarithmic limit :math:`\\Phi_0 E_0^2 \\ln(E_{\\max}/E_{\\min})`;
    for :math:`|\\gamma - 2| < 10^{-7}`, uses ``math.expm1`` to eliminate
    catastrophic cancellation and preserve smooth continuity across
    :math:`\\gamma = 2` (Ahlers & Halzen 2018; IceCube Collaboration 2022).

    Parameters
    ----------
    e_min_gev : float
        Lower neutrino energy bound in GeV (strictly positive).
    e_max_gev : float
        Upper neutrino energy bound in GeV (strictly greater than ``e_min_gev``).
    phi0_100tev : float, optional
        Per-flavor flux normalization at 100 TeV in
        :math:`\\mathrm{GeV^{-1}\\,cm^{-2}\\,s^{-1}\\,sr^{-1}}`
        (default: ``1.44e-18``).
    gamma_index : float, optional
        Differential power-law spectral index :math:`\\gamma` (default: ``2.37``).

    Returns
    -------
    float
        Integrated per-flavor neutrino energy flux in
        :math:`\\mathrm{erg\\,cm^{-2}\\,s^{-1}\\,sr^{-1}}`.
    """
    e_min = _require_positive_float(e_min_gev, "e_min_gev")
    e_max = _require_positive_float(e_max_gev, "e_max_gev")
    if e_min >= e_max:
        raise ValueError(
            f"e_max_gev must be strictly greater than e_min_gev, got e_min_gev={e_min_gev!r}, e_max_gev={e_max_gev!r}"
        )
    phi0 = _require_positive_float(phi0_100tev, "phi0_100tev")
    gamma = _require_finite_float(gamma_index, "gamma_index")

    e0 = ICECUBE_PIVOT_ENERGY_GEV
    alpha = 2.0 - gamma
    log_ratio = math.log(e_max / e_min)

    if alpha == 0.0:
        integral_gev = phi0 * (e0 * e0) * log_ratio
    elif abs(alpha) < _NEAR_GAMMA_TWO_TOL:
        u = alpha * log_ratio
        scaled_e_min = math.exp(alpha * math.log(e_min / e0))
        factor = log_ratio if u == 0.0 else math.expm1(u) / alpha
        integral_gev = phi0 * (e0 * e0) * scaled_e_min * factor
    else:
        integral_gev = phi0 * (e0 * e0) * (math.pow(e_max / e0, alpha) - math.pow(e_min / e0, alpha)) / alpha

    return integral_gev * GEV_TO_ERG


def tribimaximal_earth_flavor_ratios(
    f_e: float,
    f_mu: float,
    f_tau: float,
) -> tuple[float, float, float]:
    """Map source neutrino flavor fractions to Earth under tribimaximal mixing.

    Normalizes the input source flavor composition :math:`(f_e, f_\\mu, f_\\tau)`
    to unit sum and applies the oscillation-averaged long-baseline tribimaximal
    vacuum mixing probability matrix:

    .. math::

        P_{\\rm TBM} = \\begin{pmatrix}
            5/9 & 2/9  & 2/9 \\\\
            2/9 & 7/18 & 7/18 \\\\
            2/9 & 7/18 & 7/18
        \\end{pmatrix}

    Because :math:`P_{\\rm TBM}` is symmetric and doubly stochastic, total flux
    is strictly conserved (:math:`\\sum f_{\\rm Earth} = 1`). Canonical pion
    decay :math:`(1/3, 2/3, 0)` maps exactly to democratic equipartition
    :math:`(1/3, 1/3, 1/3)`, while neutron decay :math:`(1, 0, 0)` maps to
    :math:`(5/9, 2/9, 2/9)` (Learned & Pakvasa 1995; Ahlers & Halzen 2018).

    Parameters
    ----------
    f_e : float
        Non-negative source electron-neutrino weight.
    f_mu : float
        Non-negative source muon-neutrino weight.
    f_tau : float
        Non-negative source tau-neutrino weight.

    Returns
    -------
    tuple[float, float, float]
        Normalized Earth flavor ratios ``(f_e_earth, f_mu_earth, f_tau_earth)``.
    """
    fe = _require_non_negative_float(f_e, "f_e")
    fmu = _require_non_negative_float(f_mu, "f_mu")
    ftau = _require_non_negative_float(f_tau, "f_tau")
    total = fe + fmu + ftau
    if total <= 0.0:
        raise ValueError("Sum of source flavor fractions (f_e + f_mu + f_tau) must be strictly positive")

    s_e = fe / total
    s_mu = fmu / total
    s_tau = ftau / total

    row_e, row_mu, row_tau = TRIBIMAXIMAL_PROBABILITY_MATRIX
    earth_e = row_e[0] * s_e + row_e[1] * s_mu + row_e[2] * s_tau
    earth_mu = row_mu[0] * s_e + row_mu[1] * s_mu + row_mu[2] * s_tau
    earth_tau = row_tau[0] * s_e + row_tau[1] * s_mu + row_tau[2] * s_tau
    return (earth_e, earth_mu, earth_tau)


def evaluate_tribimaximal_mixing(
    f_e: float,
    f_mu: float,
    f_tau: float,
) -> NeutrinoFlavorMixingResult:
    """Return structured source and Earth flavor compositions under TBM mixing.

    Parameters
    ----------
    f_e : float
        Non-negative source electron-neutrino weight.
    f_mu : float
        Non-negative source muon-neutrino weight.
    f_tau : float
        Non-negative source tau-neutrino weight.

    Returns
    -------
    NeutrinoFlavorMixingResult
        Frozen dataclass containing normalized source and Earth
        :class:`FlavorComposition` objects.
    """
    fe = _require_non_negative_float(f_e, "f_e")
    fmu = _require_non_negative_float(f_mu, "f_mu")
    ftau = _require_non_negative_float(f_tau, "f_tau")
    total = fe + fmu + ftau
    if total <= 0.0:
        raise ValueError("Sum of source flavor fractions (f_e + f_mu + f_tau) must be strictly positive")
    earth_e, earth_mu, earth_tau = tribimaximal_earth_flavor_ratios(fe, fmu, ftau)
    return NeutrinoFlavorMixingResult(
        source_normalized=FlavorComposition(
            f_e=fe / total,
            f_mu=fmu / total,
            f_tau=ftau / total,
        ),
        earth=FlavorComposition(
            f_e=earth_e,
            f_mu=earth_mu,
            f_tau=earth_tau,
        ),
    )


def neutrino_point_source_luminosity_erg_s(
    energy_flux_erg_cm2_s: float,
    luminosity_distance_mpc: float,
) -> float:
    """Compute isotropic-equivalent neutrino point-source luminosity.

    Evaluates:

    .. math::

        L_\\nu = 4 \\pi D_L^2 F_\\nu

    where :math:`D_L` is converted from Mpc to cm via the IAU 2012 exact
    parsec definition (Ahlers & Halzen 2018).

    Parameters
    ----------
    energy_flux_erg_cm2_s : float
        Observed neutrino energy flux :math:`F_\\nu` in
        :math:`\\mathrm{erg\\,cm^{-2}\\,s^{-1}}` (strictly positive).
    luminosity_distance_mpc : float
        Luminosity distance :math:`D_L` in Mpc (strictly positive).

    Returns
    -------
    float
        Isotropic-equivalent neutrino luminosity :math:`L_\\nu` in
        :math:`\\mathrm{erg\\,s^{-1}}`.
    """
    flux = _require_positive_float(energy_flux_erg_cm2_s, "energy_flux_erg_cm2_s")
    d_l_mpc = _require_positive_float(luminosity_distance_mpc, "luminosity_distance_mpc")
    d_l_cm = d_l_mpc * MPC_TO_CM
    return 4.0 * math.pi * (d_l_cm * d_l_cm) * flux


def waxman_bahcall98_bound_gev_cm2_s_sr(
    *,
    evolution_xi_z: float = WAXMAN_BAHCALL98_XI_Z_SFR,
) -> float:
    """Compute the Waxman & Bahcall (1998) all-flavor UHECR neutrino flux bound.

    Evaluates the canonical upper bound on the diffuse extragalactic neutrino
    energy flux produced by optically thin sources of ultra-high-energy cosmic
    rays (Waxman & Bahcall 1998, Phys. Rev. D 59, 023002):

    .. math::

        E_\\nu^2 \\Phi_{\\rm WB} \\approx 1.5 \\times 10^{-8}\\,\\xi_z\\,
        \\mathrm{GeV\\,cm^{-2}\\,s^{-1}\\,sr^{-1}}

    where :math:`\\xi_z \\approx 0.6` corresponds to no redshift evolution and
    :math:`\\xi_z \\approx 3.0` corresponds to star-formation-rate (SFR) / QSO
    evolution.

    Parameters
    ----------
    evolution_xi_z : float, optional
        Dimensionless cosmological source evolution parameter :math:`\\xi_z`
        (strictly positive; default: ``3.0`` for SFR evolution).

    Returns
    -------
    float
        Waxman-Bahcall (1998) all-flavor neutrino energy-flux bound
        :math:`E_\\nu^2 \\Phi_{\\rm WB}` in
        :math:`\\mathrm{GeV\\,cm^{-2}\\,s^{-1}\\,sr^{-1}}`.
    """
    xi_z = _require_positive_float(evolution_xi_z, "evolution_xi_z")
    return WAXMAN_BAHCALL98_BASE_GEV_CM2_S_SR * xi_z


def diffuse_neutrino_spectrum_summary(
    e_min_gev: float,
    e_max_gev: float,
    *,
    phi0_100tev: float = ICECUBE_2022_PHI0_100TEV,
    gamma_index: float = ICECUBE_2022_GAMMA,
    evolution_xi_z: float = WAXMAN_BAHCALL98_XI_Z_SFR,
) -> DiffuseNeutrinoSpectrumSummary:
    """Build a summary of diffuse neutrino flux observables over an energy band.

    Parameters
    ----------
    e_min_gev : float
        Lower energy bound in GeV (strictly positive).
    e_max_gev : float
        Upper energy bound in GeV (strictly greater than ``e_min_gev``).
    phi0_100tev : float, optional
        Per-flavor flux normalization at 100 TeV [GeV^-1 cm^-2 s^-1 sr^-1].
    gamma_index : float, optional
        Differential power-law spectral index :math:`\\gamma`.
    evolution_xi_z : float, optional
        Waxman-Bahcall (1998) redshift evolution parameter :math:`\\xi_z`.

    Returns
    -------
    DiffuseNeutrinoSpectrumSummary
        Frozen dataclass bundling band-edge differential fluxes, integrated
        energy flux in CGS units, Glashow resonance energy, and the
        Waxman-Bahcall bound.
    """
    integrated = integrated_neutrino_energy_flux_erg_cm2_s_sr(
        e_min_gev,
        e_max_gev,
        phi0_100tev=phi0_100tev,
        gamma_index=gamma_index,
    )
    flux_min = icecube_diffuse_flux_gev_inv_cm2_s_sr(
        e_min_gev,
        phi0_100tev=phi0_100tev,
        gamma_index=gamma_index,
    )
    flux_max = icecube_diffuse_flux_gev_inv_cm2_s_sr(
        e_max_gev,
        phi0_100tev=phi0_100tev,
        gamma_index=gamma_index,
    )
    wb_bound = waxman_bahcall98_bound_gev_cm2_s_sr(evolution_xi_z=evolution_xi_z)
    glashow_pev = glashow_resonance_energy_pev()
    return DiffuseNeutrinoSpectrumSummary(
        e_min_gev=float(e_min_gev),
        e_max_gev=float(e_max_gev),
        phi0_100tev=float(phi0_100tev),
        gamma_index=float(gamma_index),
        flux_at_e_min_gev_inv_cm2_s_sr=flux_min,
        flux_at_e_max_gev_inv_cm2_s_sr=flux_max,
        integrated_energy_flux_erg_cm2_s_sr=integrated,
        glashow_resonance_pev=glashow_pev,
        waxman_bahcall98_bound_gev_cm2_s_sr=wb_bound,
    )
