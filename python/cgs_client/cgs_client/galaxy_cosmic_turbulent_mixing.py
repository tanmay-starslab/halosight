"""Pure-Python Turbulent Radiative Mixing Layers (TRML) & CGM mass-transfer utilities.

Zero-dependency, offline physics routines for modeling turbulent radiative mixing
layers at the interface between cool (:math:`T \\sim 10^4\\,\\mathrm{K}`) clouds
or streams and hot (:math:`T \\sim 10^6\\,\\mathrm{K}`) circumgalactic or
intracluster media:

- Begelman & Fabian (1990) geometric-mean mixing-layer temperature
  (:math:`T_{\\mathrm{mix}} = \\sqrt{T_{\\mathrm{hot}} T_{\\mathrm{cool}}}`) and
  density (:math:`n_{\\mathrm{mix}} = \\sqrt{n_{\\mathrm{hot}} n_{\\mathrm{cool}}}`),
  which preserves exact isobaric pressure equilibrium
  (:math:`n_{\\mathrm{mix}} T_{\\mathrm{mix}} = n_{\\mathrm{hot}} T_{\\mathrm{hot}}
  = n_{\\mathrm{cool}} T_{\\mathrm{cool}}`) and places canonical CGM mixing layers
  at :math:`T_{\\mathrm{mix}} \\approx 10^5\\,\\mathrm{K}`—the peak of both the
  optically thin radiative cooling curve and O VI ionization fraction.
- Turbulent-to-cooling Damköhler number
  (:math:`\\xi = t_{\\mathrm{eddy}} / t_{\\mathrm{cool,mix}}`) separating the
  fast-cooling fractal regime (:math:`\\xi \\ge 1`) from the slow-cooling laminar
  regime (:math:`\\xi < 1`) (Fielding et al. 2020; Tan, Oh & Gronke 2021).
- Fielding et al. (2020) & Tan et al. (2021) hot-gas enthalpy inflow velocity
  scaling into the TRML: :math:`v_{\\mathrm{in}} = C v_{\\mathrm{turb}} \\xi^{1/4}`
  for :math:`\\xi \\ge 1` and :math:`C v_{\\mathrm{turb}} \\xi^{1/2}` for
  :math:`\\xi < 1`.
- Steady-state enthalpy-flux-balanced TRML bolometric radiative surface
  brightness (:math:`Q_{\\mathrm{TRML}} = \\frac{\\gamma}{\\gamma - 1} P v_{\\mathrm{in}}`,
  i.e. :math:`\\frac{5}{2} P v_{\\mathrm{in}}` for :math:`\\gamma = 5/3`).
- Hot-to-cool CGM mass condensation rate
  (:math:`\\dot{M}_{\\mathrm{cond}} = \\rho_{\\mathrm{hot}} v_{\\mathrm{in}} A`)
  in :math:`M_\\odot\\,\\mathrm{yr}^{-1}` governing cloud survival and growth in
  galactic winds and halos (Gronke & Oh 2020; Fielding et al. 2020; Tan et al.
  2021).

All physical constants follow CODATA 2018 / SI 2019 exact CGS values and
IAU 2012/2015 astronomical definitions.

References
----------
- Begelman, M. C., & Fabian, A. C. (1990), MNRAS, 244, 26P (turbulent mixing
  layers; geometric-mean temperature :math:`T_{\\mathrm{mix}} = \\sqrt{T_h T_c}`).
- Ji, S., Oh, S. P., & Masterson, P. (2019), MNRAS, 487, 737 (simulations of
  radiative turbulent mixing layers and intermediate-temperature ion column
  densities).
- Fielding, D. B., Ostriker, E. C., Bryan, G. L., & Jermyn, A. S. (2020), ApJ,
  894, L24 (multiphase gas and the fractal nature of radiative turbulent mixing
  layers; Damköhler number :math:`\\xi` and :math:`v_{\\mathrm{in}}` scaling).
- Gronke, M., & Oh, S. P. (2020), MNRAS, 492, 1970 (how cold gas continuously
  entrains mass and momentum from a hot wind via radiative mixing).
- Tan, B., Oh, S. P., & Gronke, M. (2021), MNRAS, 502, 3179 (radiative mixing
  layers: insights from turbulent combustion and :math:`\\xi^{1/4}` vs
  :math:`\\xi^{1/2}` Damköhler scaling).
"""

from __future__ import annotations

import math
from dataclasses import dataclass
from typing import Any, Literal

__all__ = [
    "AU_CM",
    "DEFAULT_GAMMA_AD",
    "DEFAULT_INFLOW_NORM_C",
    "G_CGS",
    "GM_SUN_CGS",
    "JULIAN_YEAR_S",
    "KM_CM",
    "KPC_CM",
    "K_B_CGS",
    "MSUN_G",
    "MYR_S",
    "MixingLayerState",
    "PC_CM",
    "TRMLMassTransferSummary",
    "TRMLRegime",
    "begelman_fabian90_mixing_temp_k",
    "classify_trml_regime",
    "damkohler_number_xi",
    "evaluate_mixing_layer_state",
    "evaluate_trml_mass_transfer",
    "fielding20_inflow_velocity_kms",
    "mixing_layer_density_cm3",
    "trml_mass_condensation_rate_msun_yr",
    "trml_radiative_surface_brightness_cgs",
]

#: Boltzmann constant [erg K^-1] (SI 2019 exact).
K_B_CGS: float = 1.380_649e-16

#: Newtonian gravitational constant [cm^3 g^-1 s^-2] (CODATA 2018).
G_CGS: float = 6.674_30e-8

#: Nominal solar mass parameter (GM)_sun^N [cm^3 s^-2] (IAU 2015 Resolution B3).
GM_SUN_CGS: float = 1.327_124_4e26

#: Nominal solar mass [g] derived from (GM)_sun^N / G.
MSUN_G: float = GM_SUN_CGS / G_CGS

#: Exact astronomical unit [cm] (IAU 2012 Resolution B2).
AU_CM: float = 1.495_978_707e13

#: Parsec [cm] defined as (648000 / pi) au (IAU 2015 Resolution B2).
PC_CM: float = (648_000.0 / math.pi) * AU_CM

#: Kiloparsec [cm] (10^3 pc).
KPC_CM: float = 1.0e3 * PC_CM

#: Exact kilometer [cm].
KM_CM: float = 1.0e5

#: Exact IAU Julian year [s] (365.25 * 86400 s).
JULIAN_YEAR_S: float = 365.25 * 86_400.0

#: Megayear [s] (10^6 Julian years).
MYR_S: float = 1.0e6 * JULIAN_YEAR_S

#: Fiducial Fielding et al. (2020) / Tan et al. (2021) inflow normalization C.
DEFAULT_INFLOW_NORM_C: float = 0.25

#: Fiducial monatomic ideal-gas adiabatic index gamma = 5/3.
DEFAULT_GAMMA_AD: float = 5.0 / 3.0

#: Damköhler cooling regime label for a turbulent radiative mixing layer.
TRMLRegime = Literal["fast_cooling_fractal", "slow_cooling_laminar"]


@dataclass(frozen=True)
class MixingLayerState:
    """Thermodynamic state of a Begelman & Fabian (1990) two-phase mixing layer.

    Attributes
    ----------
    t_hot_k : float
        Hot ambient phase temperature :math:`T_{\\mathrm{hot}}` in K.
    t_cool_k : float
        Cool cloud/stream phase temperature :math:`T_{\\mathrm{cool}}` in K.
    t_mix_k : float
        Geometric-mean mixing-layer temperature
        :math:`T_{\\mathrm{mix}} = \\sqrt{T_{\\mathrm{hot}} T_{\\mathrm{cool}}}` in K.
    n_hot_cm3 : float
        Hot phase total particle number density :math:`n_{\\mathrm{hot}}` in
        :math:`\\mathrm{cm}^{-3}`.
    n_cool_cm3 : float
        Cool phase total particle number density :math:`n_{\\mathrm{cool}}` in
        :math:`\\mathrm{cm}^{-3}`.
    n_mix_cm3 : float
        Geometric-mean mixing-layer number density
        :math:`n_{\\mathrm{mix}} = \\sqrt{n_{\\mathrm{hot}} n_{\\mathrm{cool}}}` in
        :math:`\\mathrm{cm}^{-3}`.
    density_contrast_chi : float
        Cool-to-hot number density ratio :math:`\\chi = n_{\\mathrm{cool}} / n_{\\mathrm{hot}}`.
    pressure_hot_cgs : float
        Hot-phase thermal pressure :math:`P_{\\mathrm{hot}} = n_{\\mathrm{hot}} k_B T_{\\mathrm{hot}}`
        in :math:`\\mathrm{dyn\\,cm}^{-2}`.
    pressure_cool_cgs : float
        Cool-phase thermal pressure :math:`P_{\\mathrm{cool}} = n_{\\mathrm{cool}} k_B T_{\\mathrm{cool}}`
        in :math:`\\mathrm{dyn\\,cm}^{-2}`.
    pressure_mix_cgs : float
        Mixing-layer thermal pressure :math:`P_{\\mathrm{mix}} = n_{\\mathrm{mix}} k_B T_{\\mathrm{mix}}`
        in :math:`\\mathrm{dyn\\,cm}^{-2}`.
    is_isobaric : bool
        ``True`` if :math:`P_{\\mathrm{hot}}` and :math:`P_{\\mathrm{cool}}` agree
        within the requested relative tolerance.
    """

    t_hot_k: float
    t_cool_k: float
    t_mix_k: float
    n_hot_cm3: float
    n_cool_cm3: float
    n_mix_cm3: float
    density_contrast_chi: float
    pressure_hot_cgs: float
    pressure_cool_cgs: float
    pressure_mix_cgs: float
    is_isobaric: bool


@dataclass(frozen=True)
class TRMLMassTransferSummary:
    """Summary of Fielding+20 / Tan+21 TRML inflow, emission, and mass transfer.

    Attributes
    ----------
    t_eddy_myr : float
        Turbulent eddy turnover time :math:`t_{\\mathrm{eddy}}` in Myr.
    t_cool_mix_myr : float
        Radiative cooling time of the mixed gas :math:`t_{\\mathrm{cool,mix}}` in Myr.
    damkohler_xi : float
        Turbulent-to-cooling Damköhler number
        :math:`\\xi = t_{\\mathrm{eddy}} / t_{\\mathrm{cool,mix}}`.
    regime : TRMLRegime
        Cooling regime classification: ``"fast_cooling_fractal"`` for
        :math:`\\xi \\ge 1.0` or ``"slow_cooling_laminar"`` for :math:`\\xi < 1.0`.
    v_turb_kms : float
        Characteristic turbulent velocity :math:`v_{\\mathrm{turb}}` in
        :math:`\\mathrm{km\\,s}^{-1}`.
    norm_c : float
        Dimensionless inflow-velocity normalization constant :math:`C`.
    v_inflow_kms : float
        Hot-gas inflow velocity :math:`v_{\\mathrm{in}}` into the mixing layer in
        :math:`\\mathrm{km\\,s}^{-1}`.
    pressure_cgs : float
        Thermal pressure :math:`P` across the mixing layer in
        :math:`\\mathrm{dyn\\,cm}^{-2}` (:math:`\\mathrm{erg\\,cm}^{-3}`).
    gamma_ad : float
        Adiabatic index :math:`\\gamma` (:math:`> 1`).
    surface_brightness_cgs : float
        Steady-state bolometric radiative surface brightness
        :math:`Q_{\\mathrm{TRML}} = \\frac{\\gamma}{\\gamma - 1} P v_{\\mathrm{in}}`
        in :math:`\\mathrm{erg\\,s}^{-1}\\,\\mathrm{cm}^{-2}`.
    area_kpc2 : float
        Macroscopic cloud or interface surface area :math:`A` in
        :math:`\\mathrm{kpc}^2`.
    rho_hot_g_cm3 : float
        Hot-phase mass density :math:`\\rho_{\\mathrm{hot}}` in
        :math:`\\mathrm{g\\,cm}^{-3}`.
    mass_condensation_rate_msun_yr : float
        Hot-to-cool mass condensation rate
        :math:`\\dot{M}_{\\mathrm{cond}} = \\rho_{\\mathrm{hot}} v_{\\mathrm{in}} A`
        in :math:`M_\\odot\\,\\mathrm{yr}^{-1}`.
    """

    t_eddy_myr: float
    t_cool_mix_myr: float
    damkohler_xi: float
    regime: TRMLRegime
    v_turb_kms: float
    norm_c: float
    v_inflow_kms: float
    pressure_cgs: float
    gamma_ad: float
    surface_brightness_cgs: float
    area_kpc2: float
    rho_hot_g_cm3: float
    mass_condensation_rate_msun_yr: float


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


def _validate_greater_than(value: float, lower: float, name: str) -> float:
    out = _require_finite_float(value, name)
    if out <= lower:
        raise ValueError(f"{name} must be strictly greater than {lower!r}, got {value!r}")
    return out


def begelman_fabian90_mixing_temp_k(t_hot_k: float, t_cool_k: float) -> float:
    """Compute the Begelman & Fabian (1990) geometric-mean mixing temperature.

    In a turbulent mixing layer between hot ambient gas at
    :math:`T_{\\mathrm{hot}}` and cool dense gas at :math:`T_{\\mathrm{cool}}`,
    mass and energy balance in the isobaric limit yields the characteristic
    intermediate-phase temperature (Begelman & Fabian 1990, MNRAS, 244, 26P;
    Ji, Oh & Masterson 2019, MNRAS, 487, 737):

    .. math::
        T_{\\mathrm{mix}} = \\sqrt{T_{\\mathrm{hot}} T_{\\mathrm{cool}}}

    For canonical CGM phases (:math:`T_{\\mathrm{hot}} = 10^6\\,\\mathrm{K}`,
    :math:`T_{\\mathrm{cool}} = 10^4\\,\\mathrm{K}`), this gives
    :math:`T_{\\mathrm{mix}} = 10^5\\,\\mathrm{K}`, right at the peak of the
    optically thin radiative cooling curve and O VI ionization fraction.

    Parameters
    ----------
    t_hot_k : float
        Hot ambient phase temperature :math:`T_{\\mathrm{hot}}` in K
        (must satisfy :math:`T_{\\mathrm{hot}} > T_{\\mathrm{cool}} > 0`).
    t_cool_k : float
        Cool phase temperature :math:`T_{\\mathrm{cool}}` in K
        (must satisfy :math:`0 < T_{\\mathrm{cool}} < T_{\\mathrm{hot}}`).

    Returns
    -------
    float
        Characteristic mixing-layer temperature :math:`T_{\\mathrm{mix}}` in K.
    """
    t_hot = _validate_positive(t_hot_k, "t_hot_k")
    t_cool = _validate_positive(t_cool_k, "t_cool_k")
    if t_hot <= t_cool:
        raise ValueError(
            f"t_hot_k must be strictly greater than t_cool_k, got t_hot_k={t_hot_k!r}, "
            f"t_cool_k={t_cool_k!r}"
        )
    return math.sqrt(t_hot) * math.sqrt(t_cool)


def mixing_layer_density_cm3(n_hot_cm3: float, n_cool_cm3: float) -> float:
    """Compute the geometric-mean mixing-layer number density :math:`n_{\\mathrm{mix}}`.

    Evaluates the characteristic particle number density of the intermediate
    mixing layer (Begelman & Fabian 1990; Fielding et al. 2020):

    .. math::
        n_{\\mathrm{mix}} = \\sqrt{n_{\\mathrm{hot}} n_{\\mathrm{cool}}}

    When the hot and cool phases are in thermal pressure equilibrium
    (:math:`n_{\\mathrm{hot}} T_{\\mathrm{hot}} = n_{\\mathrm{cool}} T_{\\mathrm{cool}}`),
    combining :math:`n_{\\mathrm{mix}}` with :func:`begelman_fabian90_mixing_temp_k`
    preserves exact isobaric pressure:
    :math:`n_{\\mathrm{mix}} T_{\\mathrm{mix}} = n_{\\mathrm{hot}} T_{\\mathrm{hot}}
    = n_{\\mathrm{cool}} T_{\\mathrm{cool}}`.

    Parameters
    ----------
    n_hot_cm3 : float
        Hot phase particle number density :math:`n_{\\mathrm{hot}}` in
        :math:`\\mathrm{cm}^{-3}` (:math:`> 0`).
    n_cool_cm3 : float
        Cool phase particle number density :math:`n_{\\mathrm{cool}}` in
        :math:`\\mathrm{cm}^{-3}` (:math:`> 0`).

    Returns
    -------
    float
        Mixing-layer particle number density :math:`n_{\\mathrm{mix}}` in
        :math:`\\mathrm{cm}^{-3}`.
    """
    n_hot = _validate_positive(n_hot_cm3, "n_hot_cm3")
    n_cool = _validate_positive(n_cool_cm3, "n_cool_cm3")
    return math.sqrt(n_hot) * math.sqrt(n_cool)


def damkohler_number_xi(t_eddy_myr: float, t_cool_mix_myr: float) -> float:
    """Compute the turbulent-to-cooling Damköhler number :math:`\\xi`.

    Following Fielding et al. (2020, ApJ, 894, L24) and Tan, Oh & Gronke (2021,
    MNRAS, 502, 3179), the dimensionless ratio of the outer-scale turbulent eddy
    turnover time to the radiative cooling time of mixed gas is:

    .. math::
        \\xi = \\frac{t_{\\mathrm{eddy}}}{t_{\\mathrm{cool,mix}}}

    - :math:`\\xi \\ge 1`: fast-cooling (fractal/corrugated) regime where mixed
      gas radiates faster than it can be advected across an eddy, generating a
      fractal cooling surface with area enhancement :math:`\\propto \\xi^{1/4}`.
    - :math:`\\xi < 1`: slow-cooling (laminar/thick) regime where cooling is
      slower than turbulent mixing and the inflow velocity scales as
      :math:`\\xi^{1/2}`.

    Parameters
    ----------
    t_eddy_myr : float
        Turbulent eddy turnover time :math:`t_{\\mathrm{eddy}}` in Myr (:math:`> 0`).
    t_cool_mix_myr : float
        Radiative cooling time of the mixed phase :math:`t_{\\mathrm{cool,mix}}`
        in Myr (:math:`> 0`).

    Returns
    -------
    float
        Dimensionless Damköhler number :math:`\\xi`.
    """
    t_eddy = _validate_positive(t_eddy_myr, "t_eddy_myr")
    t_cool = _validate_positive(t_cool_mix_myr, "t_cool_mix_myr")
    return t_eddy / t_cool


def classify_trml_regime(damkohler_xi: float) -> TRMLRegime:
    """Classify the TRML cooling regime from its Damköhler number :math:`\\xi`.

    Follows Fielding et al. (2020) and Tan, Oh & Gronke (2021):

    - ``"fast_cooling_fractal"`` for :math:`\\xi \\ge 1.0`.
    - ``"slow_cooling_laminar"`` for :math:`\\xi < 1.0`.

    Parameters
    ----------
    damkohler_xi : float
        Dimensionless Damköhler number :math:`\\xi = t_{\\mathrm{eddy}} / t_{\\mathrm{cool,mix}}`
        (:math:`> 0`).

    Returns
    -------
    TRMLRegime
        Either ``"fast_cooling_fractal"`` or ``"slow_cooling_laminar"``.
    """
    xi = _validate_positive(damkohler_xi, "damkohler_xi")
    if xi >= 1.0:
        return "fast_cooling_fractal"
    return "slow_cooling_laminar"


def fielding20_inflow_velocity_kms(
    v_turb_kms: float,
    damkohler_xi: float,
    *,
    norm_c: float = DEFAULT_INFLOW_NORM_C,
) -> float:
    """Compute the Fielding+20 / Tan+21 hot-gas inflow velocity into a TRML.

    Evaluates the steady-state velocity :math:`v_{\\mathrm{in}}` at which hot
    ambient gas is entrained into the radiative mixing layer (Fielding et al.
    2020, ApJ, 894, L24, Eq. 5; Tan, Oh & Gronke 2021, MNRAS, 502, 3179):

    .. math::
        v_{\\mathrm{in}} =
        \\begin{cases}
            C \\, v_{\\mathrm{turb}} \\, \\xi^{1/4}, & \\xi \\ge 1 \\;\\text{(fast-cooling fractal)}, \\\\
            C \\, v_{\\mathrm{turb}} \\, \\xi^{1/2}, & \\xi < 1 \\;\\text{(slow-cooling laminar)}.
        \\end{cases}

    The two branches meet continuously at :math:`\\xi = 1`, where
    :math:`v_{\\mathrm{in}} = C v_{\\mathrm{turb}}`.

    Parameters
    ----------
    v_turb_kms : float
        Characteristic turbulent velocity :math:`v_{\\mathrm{turb}}` in
        :math:`\\mathrm{km\\,s}^{-1}` (:math:`> 0`).
    damkohler_xi : float
        Dimensionless Damköhler number :math:`\\xi` (:math:`> 0`).
    norm_c : float, optional
        Dimensionless normalization prefactor :math:`C` (default ``0.25``,
        corresponding to typical 3D hydrodynamical TRML simulations; must be
        :math:`> 0`).

    Returns
    -------
    float
        Hot-gas inflow velocity :math:`v_{\\mathrm{in}}` in
        :math:`\\mathrm{km\\,s}^{-1}`.
    """
    v_turb = _validate_positive(v_turb_kms, "v_turb_kms")
    xi = _validate_positive(damkohler_xi, "damkohler_xi")
    c_norm = _validate_positive(norm_c, "norm_c")
    if xi >= 1.0:
        return c_norm * v_turb * math.sqrt(math.sqrt(xi))
    return c_norm * v_turb * math.sqrt(xi)


def trml_radiative_surface_brightness_cgs(
    pressure_cgs: float,
    v_inflow_kms: float,
    *,
    gamma_ad: float = DEFAULT_GAMMA_AD,
) -> float:
    """Compute the steady-state TRML bolometric radiative surface brightness.

    In steady state, radiative losses per unit macroscopic interface area
    balance the incoming hot-gas enthalpy flux (Fielding et al. 2020, ApJ, 894,
    L24; Tan, Oh & Gronke 2021, MNRAS, 502, 3179):

    .. math::
        Q_{\\mathrm{TRML}} = \\frac{\\gamma}{\\gamma - 1} P \\, v_{\\mathrm{in}}

    which reduces to :math:`Q_{\\mathrm{TRML}} = \\frac{5}{2} P v_{\\mathrm{in}}`
    for a monatomic ideal gas (:math:`\\gamma = 5/3`).

    Parameters
    ----------
    pressure_cgs : float
        Thermal pressure :math:`P` across the mixing layer in
        :math:`\\mathrm{dyn\\,cm}^{-2}` (:math:`\\mathrm{erg\\,cm}^{-3}`, :math:`> 0`).
    v_inflow_kms : float
        Hot-gas inflow velocity :math:`v_{\\mathrm{in}}` in
        :math:`\\mathrm{km\\,s}^{-1}` (:math:`> 0`).
    gamma_ad : float, optional
        Adiabatic index :math:`\\gamma` (default ``5.0 / 3.0``; must satisfy
        :math:`\\gamma > 1.0`).

    Returns
    -------
    float
        Bolometric radiative surface brightness :math:`Q_{\\mathrm{TRML}}` in
        :math:`\\mathrm{erg\\,s}^{-1}\\,\\mathrm{cm}^{-2}`.
    """
    pressure = _validate_positive(pressure_cgs, "pressure_cgs")
    v_in_kms = _validate_positive(v_inflow_kms, "v_inflow_kms")
    gamma = _validate_greater_than(gamma_ad, 1.0, "gamma_ad")
    v_in_cms = v_in_kms * KM_CM
    return (gamma / (gamma - 1.0)) * pressure * v_in_cms


def trml_mass_condensation_rate_msun_yr(
    area_kpc2: float,
    rho_hot_g_cm3: float,
    v_inflow_kms: float,
) -> float:
    """Compute the hot-to-cool CGM mass condensation rate through a TRML.

    Evaluates the mass flux of hot ambient gas cooling and condensing onto cool
    clouds or streams across macroscopic surface area :math:`A` (Gronke & Oh
    2020, MNRAS, 492, 1970; Fielding et al. 2020; Tan et al. 2021):

    .. math::
        \\dot{M}_{\\mathrm{cond}} = \\rho_{\\mathrm{hot}} \\, v_{\\mathrm{in}} \\, A

    converted from CGS (:math:`\\mathrm{g\\,s}^{-1}`) to
    :math:`M_\\odot\\,\\mathrm{yr}^{-1}` using exact IAU 2015 definitions.

    Parameters
    ----------
    area_kpc2 : float
        Macroscopic mixing-layer surface area :math:`A` in
        :math:`\\mathrm{kpc}^2` (:math:`> 0`).
    rho_hot_g_cm3 : float
        Hot ambient gas mass density :math:`\\rho_{\\mathrm{hot}}` in
        :math:`\\mathrm{g\\,cm}^{-3}` (:math:`> 0`).
    v_inflow_kms : float
        Hot-gas inflow velocity :math:`v_{\\mathrm{in}}` in
        :math:`\\mathrm{km\\,s}^{-1}` (:math:`> 0`).

    Returns
    -------
    float
        Mass condensation rate :math:`\\dot{M}_{\\mathrm{cond}}` in
        :math:`M_\\odot\\,\\mathrm{yr}^{-1}`.
    """
    area = _validate_positive(area_kpc2, "area_kpc2")
    rho_hot = _validate_positive(rho_hot_g_cm3, "rho_hot_g_cm3")
    v_in_kms = _validate_positive(v_inflow_kms, "v_inflow_kms")
    area_cm2 = area * (KPC_CM * KPC_CM)
    v_in_cms = v_in_kms * KM_CM
    mdot_g_s = rho_hot * v_in_cms * area_cm2
    return mdot_g_s * (JULIAN_YEAR_S / MSUN_G)


def evaluate_mixing_layer_state(
    t_hot_k: float,
    t_cool_k: float,
    n_hot_cm3: float,
    n_cool_cm3: float,
    *,
    isobaric_rtol: float = 1.0e-6,
) -> MixingLayerState:
    """Evaluate a complete Begelman & Fabian (1990) two-phase mixing-layer state.

    Parameters
    ----------
    t_hot_k : float
        Hot ambient phase temperature in K (:math:`T_{\\mathrm{hot}} > T_{\\mathrm{cool}} > 0`).
    t_cool_k : float
        Cool phase temperature in K (:math:`0 < T_{\\mathrm{cool}} < T_{\\mathrm{hot}}`).
    n_hot_cm3 : float
        Hot phase particle number density in :math:`\\mathrm{cm}^{-3}` (:math:`> 0`).
    n_cool_cm3 : float
        Cool phase particle number density in :math:`\\mathrm{cm}^{-3}` (:math:`> 0`).
    isobaric_rtol : float, optional
        Relative tolerance for flagging thermal pressure equilibrium between the
        hot and cool phases (default ``1e-6``; must be :math:`> 0`).

    Returns
    -------
    MixingLayerState
        Frozen summary of temperatures, densities, density contrast, pressures,
        and isobaric equilibrium flag.
    """
    rtol = _validate_positive(isobaric_rtol, "isobaric_rtol")
    t_mix = begelman_fabian90_mixing_temp_k(t_hot_k, t_cool_k)
    n_mix = mixing_layer_density_cm3(n_hot_cm3, n_cool_cm3)

    t_hot = float(t_hot_k)
    t_cool = float(t_cool_k)
    n_hot = float(n_hot_cm3)
    n_cool = float(n_cool_cm3)

    p_hot = n_hot * K_B_CGS * t_hot
    p_cool = n_cool * K_B_CGS * t_cool
    p_mix = n_mix * K_B_CGS * t_mix
    is_iso = math.isclose(p_hot, p_cool, rel_tol=rtol, abs_tol=0.0)

    return MixingLayerState(
        t_hot_k=t_hot,
        t_cool_k=t_cool,
        t_mix_k=t_mix,
        n_hot_cm3=n_hot,
        n_cool_cm3=n_cool,
        n_mix_cm3=n_mix,
        density_contrast_chi=n_cool / n_hot,
        pressure_hot_cgs=p_hot,
        pressure_cool_cgs=p_cool,
        pressure_mix_cgs=p_mix,
        is_isobaric=is_iso,
    )


def evaluate_trml_mass_transfer(
    t_eddy_myr: float,
    t_cool_mix_myr: float,
    v_turb_kms: float,
    pressure_cgs: float,
    area_kpc2: float,
    rho_hot_g_cm3: float,
    *,
    norm_c: float = DEFAULT_INFLOW_NORM_C,
    gamma_ad: float = DEFAULT_GAMMA_AD,
) -> TRMLMassTransferSummary:
    """Evaluate a complete Fielding+20 / Tan+21 TRML mass-transfer summary.

    Combines Damköhler number calculation, cooling regime classification,
    inflow velocity scaling, steady-state bolometric radiative surface
    brightness, and hot-to-cool mass condensation rate into a single immutable
    record.

    Parameters
    ----------
    t_eddy_myr : float
        Turbulent eddy turnover time in Myr (:math:`> 0`).
    t_cool_mix_myr : float
        Radiative cooling time of the mixed gas in Myr (:math:`> 0`).
    v_turb_kms : float
        Characteristic turbulent velocity in :math:`\\mathrm{km\\,s}^{-1}` (:math:`> 0`).
    pressure_cgs : float
        Thermal pressure in :math:`\\mathrm{dyn\\,cm}^{-2}` (:math:`> 0`).
    area_kpc2 : float
        Macroscopic interface surface area in :math:`\\mathrm{kpc}^2` (:math:`> 0`).
    rho_hot_g_cm3 : float
        Hot ambient mass density in :math:`\\mathrm{g\\,cm}^{-3}` (:math:`> 0`).
    norm_c : float, optional
        Dimensionless inflow-velocity normalization constant :math:`C`
        (default ``0.25``; :math:`> 0`).
    gamma_ad : float, optional
        Adiabatic index :math:`\\gamma` (default ``5.0 / 3.0``; :math:`> 1.0`).

    Returns
    -------
    TRMLMassTransferSummary
        Frozen summary of TRML energetics, regime, and mass transfer.
    """
    xi = damkohler_number_xi(t_eddy_myr, t_cool_mix_myr)
    regime = classify_trml_regime(xi)
    v_in = fielding20_inflow_velocity_kms(v_turb_kms, xi, norm_c=norm_c)
    q_trml = trml_radiative_surface_brightness_cgs(pressure_cgs, v_in, gamma_ad=gamma_ad)
    mdot = trml_mass_condensation_rate_msun_yr(area_kpc2, rho_hot_g_cm3, v_in)

    return TRMLMassTransferSummary(
        t_eddy_myr=float(t_eddy_myr),
        t_cool_mix_myr=float(t_cool_mix_myr),
        damkohler_xi=xi,
        regime=regime,
        v_turb_kms=float(v_turb_kms),
        norm_c=float(norm_c),
        v_inflow_kms=v_in,
        pressure_cgs=float(pressure_cgs),
        gamma_ad=float(gamma_ad),
        surface_brightness_cgs=q_trml,
        area_kpc2=float(area_kpc2),
        rho_hot_g_cm3=float(rho_hot_g_cm3),
        mass_condensation_rate_msun_yr=mdot,
    )
