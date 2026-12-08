"""Pure-Python Spitzer thermal conduction, Field length, and cloud evaporation physics.

Zero-dependency, offline utilities implementing canonical analytical relations
for electron thermal conduction, heat-flux saturation, thermal instability
length scales, and conductive cloud evaporation in the circumgalactic medium
(CGM), intracluster medium (ICM), and multiphase interstellar medium (ISM)
without requiring ``astropy`` or ``scipy``:

* **Electron-ion Coulomb logarithm** :math:`\\ln \\Lambda(T, n_e)` with the
  classical / quantum-diffraction transition at :math:`T = 4.2 \\times 10^5\\,\\mathrm{K}`
  (Spitzer 1962; Cowie & McKee 1977).
* **Spitzer thermal conductivity** :math:`\\kappa_S(T)` with magnetic-field
  suppression factor :math:`f_S \\in (0, 1]` (Spitzer 1962).
* **Saturated electron heat flux** :math:`q_{\\mathrm{sat}}(T, n_e)` and smooth
  harmonic interpolation :math:`q_{\\mathrm{eff}} = (q_{\\mathrm{class}}^{-1} + q_{\\mathrm{sat}}^{-1})^{-1}`
  between classical and saturated regimes (Cowie & McKee 1977).
* **Field length** :math:`\\lambda_F = [\\kappa_S(T)\\,T / (n_H^2 \\Lambda(T))]^{1/2}`
  governing the boundary between conductive evaporation and radiative
  condensation (Begelman & McKee 1990; McKee & Begelman 1990).
* **Classical cloud evaporation mass-loss rate** :math:`\\dot{M}_{\\mathrm{evap}}`
  and **evaporation timescale** :math:`t_{\\mathrm{evap}}` (Cowie & McKee 1977).

All physical constants follow CODATA 2018 / SI 2019 exact CGS values and
IAU 2012/2015 astronomical length, time, and nominal solar-mass definitions,
matching ``cgs_client.units``.

References
----------
- Spitzer, L. (1962), *Physics of Fully Ionized Gases*, 2nd ed., Interscience,
  Ch. 5 (Coulomb logarithm and electron thermal conductivity).
- Cowie, L. L., & McKee, C. F. (1977), ApJ, 211, 135 (saturated heat flux,
  eqs. 14 & 16; classical cloud evaporation rate, eqs. 21-22).
- Begelman, M. C., & McKee, C. F. (1990), ApJ, 358, 375 (Field length and
  global thermal balance of two-phase media).
- McKee, C. F., & Begelman, M. C. (1990), ApJ, 358, 392 (evaporation and
  condensation of clouds relative to the Field length).
"""

from __future__ import annotations

from dataclasses import dataclass
import math
from typing import Any

__all__ = [
    "AU_CM",
    "COULOMB_LOG_TRANSITION_K",
    "DEFAULT_F_SPITZER",
    "DEFAULT_LN_LAMBDA",
    "DEFAULT_MU_IONIZED",
    "DEFAULT_PHI_SAT",
    "G_CGS",
    "JULIAN_YEAR_S",
    "KB_ERG_K",
    "ME_G",
    "MP_G",
    "MSUN_G",
    "MYR_S",
    "PC_CM",
    "PHI_SAT_COWIE_MCKEE",
    "SPITZER_KAPPA_COEFF_CGS",
    "CloudEvaporationSummary",
    "ThermalConductionState",
    "classical_evaporation_rate_msun_yr",
    "cloud_evaporation_time_myr",
    "coulomb_logarithm_electron",
    "effective_heat_flux_cgs",
    "evaluate_cloud_evaporation",
    "evaluate_thermal_conduction",
    "field_length_pc",
    "saturated_heat_flux_cgs",
    "spitzer_conductivity_cgs",
]

#: Exact Boltzmann constant [erg K^-1] (SI 2019 / CODATA 2018).
KB_ERG_K: float = 1.380_649e-16

#: Electron mass [g] (CODATA 2018).
ME_G: float = 9.109_383_7015e-28

#: Proton mass [g] (CODATA 2018).
MP_G: float = 1.672_621_923_69e-24

#: Newtonian gravitational constant [cm^3 g^-1 s^-2] (CODATA 2018).
G_CGS: float = 6.674_30e-8

#: Exact astronomical unit [cm] (IAU 2012 Resolution B2).
AU_CM: float = 1.495_978_707e13

#: Parsec [cm] defined as (648000 / pi) au (IAU 2015 Resolution B2).
PC_CM: float = (648_000.0 / math.pi) * AU_CM

#: Nominal solar mass [g] from (GM)_sun^N = 1.3271244e26 cm^3 s^-2 (IAU 2015 B3) / G.
MSUN_G: float = 1.327_124_4e26 / G_CGS

#: Exact Julian year [s] (365.25 * 86400 s, IAU).
JULIAN_YEAR_S: float = 31_557_600.0

#: Exact megayear [s] (10^6 Julian years).
MYR_S: float = 1.0e6 * JULIAN_YEAR_S

#: Spitzer (1962) electron thermal conductivity prefactor [erg s^-1 cm^-1 K^-7/2].
SPITZER_KAPPA_COEFF_CGS: float = 1.84e-5

#: Classical / quantum-diffraction transition temperature for ln(Lambda) [K] (Spitzer 1962).
COULOMB_LOG_TRANSITION_K: float = 4.2e5

#: Cowie & McKee (1977) eq. (16) phi_s normalization corresponding to eq. (14) prefactor 0.4.
PHI_SAT_COWIE_MCKEE: float = 1.1

#: Default Coulomb logarithm for hot CGM/ICM plasma.
DEFAULT_LN_LAMBDA: float = 30.0

#: Default Spitzer magnetic suppression factor (unsuppressed isotropic plasma).
DEFAULT_F_SPITZER: float = 1.0

#: Default heat-flux saturation parameter phi_s (Balbus & McKee 1982; Begelman & McKee 1990).
DEFAULT_PHI_SAT: float = 0.3

#: Default mean molecular weight for fully ionized cosmic gas.
DEFAULT_MU_IONIZED: float = 0.6

#: Saturation-parameter threshold below which conduction is classical.
_CLASSICAL_SIGMA_MAX: float = 0.1

#: Saturation-parameter threshold above which conduction is saturated.
_SATURATED_SIGMA_MIN: float = 10.0

#: Valid conduction regime labels.
_VALID_CONDUCTION_REGIMES: frozenset[str] = frozenset({"classical", "transitional", "saturated"})

#: Valid cloud evaporation regime labels.
_VALID_EVAPORATION_REGIMES: frozenset[str] = frozenset({"evaporating", "condensing"})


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


def _validate_f_spitzer(value: float, name: str = "f_spitzer") -> float:
    out = _require_finite_float(value, name)
    if out <= 0.0 or out > 1.0:
        raise ValueError(f"{name} must lie in (0, 1], got {value!r}")
    return out


def _require_finite_result(value: float, context: str) -> float:
    if not math.isfinite(value):
        raise OverflowError(f"{context} overflowed float range")
    return value


@dataclass(frozen=True)
class ThermalConductionState:
    """Immutable diagnostic bundle for local electron thermal conduction.

    Attributes
    ----------
    temp_k : float
        Electron / plasma temperature :math:`T` in Kelvin.
    n_e_cm3 : float
        Electron number density :math:`n_e` in :math:`\\mathrm{cm^{-3}}`.
    grad_t_k_cm : float
        Temperature gradient magnitude :math:`|\\nabla T|` in
        :math:`\\mathrm{K\\,cm^{-1}}`.
    ln_lambda : float
        Electron-ion Coulomb logarithm :math:`\\ln \\Lambda`.
    f_spitzer : float
        Magnetic suppression factor :math:`f_S \\in (0, 1]`.
    phi_sat : float
        Dimensionless saturation parameter :math:`\\phi_s`.
    kappa_spitzer_cgs : float
        Spitzer thermal conductivity :math:`\\kappa_S` in
        :math:`\\mathrm{erg\\,s^{-1}\\,cm^{-1}\\,K^{-1}}`.
    classical_flux_cgs : float
        Unsaturated Spitzer heat flux :math:`q_{\\mathrm{class}} = \\kappa_S |\\nabla T|`
        in :math:`\\mathrm{erg\\,s^{-1}\\,cm^{-2}}`.
    saturated_flux_cgs : float
        Saturated heat flux :math:`q_{\\mathrm{sat}}` in
        :math:`\\mathrm{erg\\,s^{-1}\\,cm^{-2}}`.
    effective_flux_cgs : float
        Harmonic-mean effective heat flux :math:`q_{\\mathrm{eff}}` in
        :math:`\\mathrm{erg\\,s^{-1}\\,cm^{-2}}`.
    saturation_parameter : float
        Local saturation ratio :math:`\\sigma_{\\mathrm{loc}} = q_{\\mathrm{class}} / q_{\\mathrm{sat}}`.
    regime : str
        Transport regime classification: ``"classical"``
        (:math:`\\sigma_{\\mathrm{loc}} < 0.1`), ``"transitional"``
        (:math:`0.1 \\le \\sigma_{\\mathrm{loc}} \\le 10`), or ``"saturated"``
        (:math:`\\sigma_{\\mathrm{loc}} > 10`).
    """

    temp_k: float
    n_e_cm3: float
    grad_t_k_cm: float
    ln_lambda: float
    f_spitzer: float
    phi_sat: float
    kappa_spitzer_cgs: float
    classical_flux_cgs: float
    saturated_flux_cgs: float
    effective_flux_cgs: float
    saturation_parameter: float
    regime: str

    def __post_init__(self) -> None:
        _validate_positive(self.temp_k, "temp_k")
        _validate_positive(self.n_e_cm3, "n_e_cm3")
        _validate_non_negative(self.grad_t_k_cm, "grad_t_k_cm")
        _validate_positive(self.ln_lambda, "ln_lambda")
        _validate_f_spitzer(self.f_spitzer, "f_spitzer")
        _validate_positive(self.phi_sat, "phi_sat")
        _validate_positive(self.kappa_spitzer_cgs, "kappa_spitzer_cgs")
        _validate_non_negative(self.classical_flux_cgs, "classical_flux_cgs")
        _validate_positive(self.saturated_flux_cgs, "saturated_flux_cgs")
        _validate_non_negative(self.effective_flux_cgs, "effective_flux_cgs")
        _validate_non_negative(self.saturation_parameter, "saturation_parameter")
        if self.regime not in _VALID_CONDUCTION_REGIMES:
            raise ValueError(f"regime must be one of {sorted(_VALID_CONDUCTION_REGIMES)}, got {self.regime!r}")


@dataclass(frozen=True)
class CloudEvaporationSummary:
    """Immutable diagnostic bundle for conductive cloud evaporation and Field-length stability.

    Attributes
    ----------
    cloud_mass_msun : float
        Cloud mass :math:`M_c` in :math:`M_\\odot`.
    cloud_radius_pc : float
        Cloud radius :math:`R_c` in parsecs.
    temp_hot_k : float
        Ambient hot-phase temperature :math:`T_{\\mathrm{hot}}` in Kelvin.
    n_h_cm3 : float
        Hydrogen number density :math:`n_H` in :math:`\\mathrm{cm^{-3}}`.
    cooling_lambda_cgs : float
        Optically thin cooling function :math:`\\Lambda(T)` in
        :math:`\\mathrm{erg\\,cm^3\\,s^{-1}}`.
    ln_lambda : float
        Electron-ion Coulomb logarithm :math:`\\ln \\Lambda`.
    f_spitzer : float
        Magnetic suppression factor :math:`f_S \\in (0, 1]`.
    mu : float
        Mean molecular weight :math:`\\mu`.
    kappa_spitzer_cgs : float
        Spitzer thermal conductivity :math:`\\kappa_S(T_{\\mathrm{hot}})` in
        :math:`\\mathrm{erg\\,s^{-1}\\,cm^{-1}\\,K^{-1}}`.
    field_length_pc : float
        Begelman & McKee (1990) Field length :math:`\\lambda_F` in parsecs.
    radius_to_field_length : float
        Dimensionless ratio :math:`R_c / \\lambda_F`.
    evaporation_rate_msun_yr : float
        Cowie & McKee (1977) classical mass-loss rate :math:`\\dot{M}_{\\mathrm{evap}}`
        in :math:`M_\\odot\\,\\mathrm{yr^{-1}}`.
    evaporation_time_myr : float
        Classical cloud evaporation timescale :math:`t_{\\mathrm{evap}}` in Myr.
    regime : str
        ``"evaporating"`` if :math:`R_c < \\lambda_F`, else ``"condensing"``
        (Begelman & McKee 1990; McKee & Begelman 1990).
    """

    cloud_mass_msun: float
    cloud_radius_pc: float
    temp_hot_k: float
    n_h_cm3: float
    cooling_lambda_cgs: float
    ln_lambda: float
    f_spitzer: float
    mu: float
    kappa_spitzer_cgs: float
    field_length_pc: float
    radius_to_field_length: float
    evaporation_rate_msun_yr: float
    evaporation_time_myr: float
    regime: str

    def __post_init__(self) -> None:
        _validate_positive(self.cloud_mass_msun, "cloud_mass_msun")
        _validate_positive(self.cloud_radius_pc, "cloud_radius_pc")
        _validate_positive(self.temp_hot_k, "temp_hot_k")
        _validate_positive(self.n_h_cm3, "n_h_cm3")
        _validate_positive(self.cooling_lambda_cgs, "cooling_lambda_cgs")
        _validate_positive(self.ln_lambda, "ln_lambda")
        _validate_f_spitzer(self.f_spitzer, "f_spitzer")
        _validate_positive(self.mu, "mu")
        _validate_positive(self.kappa_spitzer_cgs, "kappa_spitzer_cgs")
        _validate_positive(self.field_length_pc, "field_length_pc")
        _validate_positive(self.radius_to_field_length, "radius_to_field_length")
        _validate_positive(self.evaporation_rate_msun_yr, "evaporation_rate_msun_yr")
        _validate_positive(self.evaporation_time_myr, "evaporation_time_myr")
        if self.regime not in _VALID_EVAPORATION_REGIMES:
            raise ValueError(f"regime must be one of {sorted(_VALID_EVAPORATION_REGIMES)}, got {self.regime!r}")


def coulomb_logarithm_electron(temp_k: float, n_e_cm3: float) -> float:
    """Classical Spitzer electron-ion Coulomb logarithm :math:`\\ln \\Lambda`.

    Evaluates the standard piecewise Spitzer (1962) / Cowie & McKee (1977)
    approximation for a hydrogenic plasma, accounting for the quantum
    diffraction cutoff above :math:`T = 4.2 \\times 10^5\\,\\mathrm{K}`:

    .. math::
        \\ln \\Lambda =
        \\begin{cases}
            29.7 + \\ln\\!\\left(\\dfrac{T / 10^6\\,\\mathrm{K}}
            {\\sqrt{n_e / 1\\,\\mathrm{cm}^{-3}}}\\right), & T > 4.2 \\times 10^5\\,\\mathrm{K}, \\\\[8pt]
            23.2 + \\ln\\!\\left(\\dfrac{(T / 10^4\\,\\mathrm{K})^{3/2}}
            {\\sqrt{n_e / 1\\,\\mathrm{cm}^{-3}}}\\right), & T \\le 4.2 \\times 10^5\\,\\mathrm{K}.
        \\end{cases}

    Parameters
    ----------
    temp_k : float
        Electron temperature :math:`T` in Kelvin (strictly positive, finite).
    n_e_cm3 : float
        Electron number density :math:`n_e` in :math:`\\mathrm{cm^{-3}}`
        (strictly positive, finite).

    Returns
    -------
    float
        Dimensionless Coulomb logarithm :math:`\\ln \\Lambda > 1`.

    Raises
    ------
    ValueError
        If inputs are invalid or if the resulting :math:`\\ln \\Lambda \\le 1`
        (strongly coupled plasma outside the weakly coupled Spitzer regime).
    """
    t = _validate_positive(temp_k, "temp_k")
    ne = _validate_positive(n_e_cm3, "n_e_cm3")

    if t > COULOMB_LOG_TRANSITION_K:
        ln_lambda = 29.7 + math.log(t / 1.0e6) - 0.5 * math.log(ne)
    else:
        ln_lambda = 23.2 + 1.5 * math.log(t / 1.0e4) - 0.5 * math.log(ne)

    ln_lambda = _require_finite_result(ln_lambda, "coulomb_logarithm_electron")
    if ln_lambda <= 1.0:
        raise ValueError(
            f"Strongly coupled regime (ln_lambda={ln_lambda:.4g} <= 1.0) "
            f"for temp_k={t!r}, n_e_cm3={ne!r}; Spitzer approximation invalid"
        )
    return ln_lambda


def spitzer_conductivity_cgs(
    temp_k: float,
    ln_lambda: float = DEFAULT_LN_LAMBDA,
    f_spitzer: float = DEFAULT_F_SPITZER,
) -> float:
    """Spitzer (1962) electron thermal conductivity :math:`\\kappa_S`.

    Computes the classical electron thermal conductivity with an optional
    magnetic-field suppression factor :math:`f_S \\in (0, 1]`:

    .. math::
        \\kappa_S = f_S \\frac{1.84 \\times 10^{-5}\\, T^{5/2}}{\\ln \\Lambda}
        \\;\\mathrm{erg\\,s^{-1}\\,cm^{-1}\\,K^{-1}}.

    Parameters
    ----------
    temp_k : float
        Electron temperature :math:`T` in Kelvin (strictly positive, finite).
    ln_lambda : float, optional
        Coulomb logarithm :math:`\\ln \\Lambda` (strictly positive, finite;
        default ``30.0``).
    f_spitzer : float, optional
        Magnetic suppression factor :math:`f_S \\in (0, 1]` (default ``1.0``).

    Returns
    -------
    float
        Thermal conductivity :math:`\\kappa_S` in
        :math:`\\mathrm{erg\\,s^{-1}\\,cm^{-1}\\,K^{-1}}`.
    """
    t = _validate_positive(temp_k, "temp_k")
    ln_l = _validate_positive(ln_lambda, "ln_lambda")
    f_s = _validate_f_spitzer(f_spitzer, "f_spitzer")

    try:
        t_pow = (t * t) * math.sqrt(t)
    except OverflowError as exc:
        raise OverflowError("spitzer_conductivity_cgs overflowed float range") from exc

    kappa = f_s * SPITZER_KAPPA_COEFF_CGS * t_pow / ln_l
    return _require_finite_result(kappa, "spitzer_conductivity_cgs")


def saturated_heat_flux_cgs(
    temp_k: float,
    n_e_cm3: float,
    phi_sat: float = DEFAULT_PHI_SAT,
) -> float:
    """Cowie & McKee (1977) saturated electron heat flux :math:`q_{\\mathrm{sat}}`.

    Computes the free-streaming upper bound on electron conductive heat flux
    when the electron mean free path approaches or exceeds the temperature
    scale height (Cowie & McKee 1977, ApJ, 211, 135, eqs. 14 & 16):

    .. math::
        q_{\\mathrm{sat}} = 5 \\phi_s \\rho c_{\\mathrm{iso}}^3
        \\simeq 0.4 \\left(\\frac{\\phi_s}{1.1}\\right)
        \\left(\\frac{2 k_B T}{\\pi m_e}\\right)^{1/2} n_e k_B T.

    Setting :math:`\\phi_s = 1.1` recovers Cowie & McKee (1977) eq. (14)
    exactly; the default :math:`\\phi_s = 0.3` reflects the standard plasma-instability
    suppression factor adopted by Balbus & McKee (1982) and Begelman & McKee (1990).

    Parameters
    ----------
    temp_k : float
        Electron temperature :math:`T` in Kelvin (strictly positive, finite).
    n_e_cm3 : float
        Electron number density :math:`n_e` in :math:`\\mathrm{cm^{-3}}`
        (strictly positive, finite).
    phi_sat : float, optional
        Dimensionless saturation parameter :math:`\\phi_s` (strictly positive,
        finite; default ``0.3``).

    Returns
    -------
    float
        Saturated heat flux :math:`q_{\\mathrm{sat}}` in
        :math:`\\mathrm{erg\\,s^{-1}\\,cm^{-2}}`.
    """
    t = _validate_positive(temp_k, "temp_k")
    ne = _validate_positive(n_e_cm3, "n_e_cm3")
    phi_s = _validate_positive(phi_sat, "phi_sat")

    kbt = KB_ERG_K * t
    v_th_factor = math.sqrt((2.0 * kbt) / (math.pi * ME_G))
    q_sat = 0.4 * (phi_s / PHI_SAT_COWIE_MCKEE) * v_th_factor * ne * kbt
    return _require_finite_result(q_sat, "saturated_heat_flux_cgs")


def effective_heat_flux_cgs(
    temp_k: float,
    grad_t_k_cm: float,
    n_e_cm3: float,
    *,
    ln_lambda: float = DEFAULT_LN_LAMBDA,
    f_spitzer: float = DEFAULT_F_SPITZER,
    phi_sat: float = DEFAULT_PHI_SAT,
) -> float:
    """Harmonic-interpolated conductive heat flux :math:`q_{\\mathrm{eff}}`.

    Smoothly bridges the classical Spitzer flux
    :math:`q_{\\mathrm{class}} = \\kappa_S(T) |\\nabla T|` and the saturated
    flux :math:`q_{\\mathrm{sat}}(T, n_e)` via harmonic interpolation:

    .. math::
        q_{\\mathrm{eff}} = \\left(q_{\\mathrm{class}}^{-1} + q_{\\mathrm{sat}}^{-1}\\right)^{-1}.

    Parameters
    ----------
    temp_k : float
        Electron temperature :math:`T` in Kelvin (strictly positive, finite).
    grad_t_k_cm : float
        Magnitude of the temperature gradient :math:`|\\nabla T|` in
        :math:`\\mathrm{K\\,cm^{-1}}` (non-negative, finite).
    n_e_cm3 : float
        Electron number density :math:`n_e` in :math:`\\mathrm{cm^{-3}}`
        (strictly positive, finite).
    ln_lambda : float, optional
        Coulomb logarithm :math:`\\ln \\Lambda` (strictly positive, finite;
        default ``30.0``).
    f_spitzer : float, optional
        Magnetic suppression factor :math:`f_S \\in (0, 1]` (default ``1.0``).
    phi_sat : float, optional
        Dimensionless saturation parameter :math:`\\phi_s` (strictly positive,
        finite; default ``0.3``).

    Returns
    -------
    float
        Effective conductive heat flux :math:`q_{\\mathrm{eff}}` in
        :math:`\\mathrm{erg\\,s^{-1}\\,cm^{-2}}`.
    """
    grad_t = _validate_non_negative(grad_t_k_cm, "grad_t_k_cm")
    kappa_s = spitzer_conductivity_cgs(temp_k, ln_lambda=ln_lambda, f_spitzer=f_spitzer)
    q_sat = saturated_heat_flux_cgs(temp_k, n_e_cm3, phi_sat=phi_sat)

    if grad_t == 0.0:
        return 0.0

    q_class = _require_finite_result(kappa_s * grad_t, "effective_heat_flux_cgs")
    if q_class >= q_sat:
        q_eff = q_sat / (1.0 + q_sat / q_class)
    else:
        q_eff = q_class / (1.0 + q_class / q_sat)
    return _require_finite_result(q_eff, "effective_heat_flux_cgs")


def field_length_pc(
    temp_k: float,
    n_h_cm3: float,
    cooling_lambda_cgs: float,
    *,
    ln_lambda: float = DEFAULT_LN_LAMBDA,
    f_spitzer: float = DEFAULT_F_SPITZER,
) -> float:
    """Begelman & McKee (1990) Field length :math:`\\lambda_F` in parsecs.

    Computes the maximum length scale over which electron thermal conduction
    dominates over radiative cooling (Begelman & McKee 1990, ApJ, 358, 375):

    .. math::
        \\lambda_F = \\sqrt{\\frac{\\kappa_S(T)\\, T}{n_H^2\\, \\Lambda(T)}}.

    Clouds with radius :math:`R_c < \\lambda_F` evaporate via conduction, whereas
    clouds with :math:`R_c > \\lambda_F` grow by radiative condensation
    (McKee & Begelman 1990).

    Parameters
    ----------
    temp_k : float
        Plasma temperature :math:`T` in Kelvin (strictly positive, finite).
    n_h_cm3 : float
        Hydrogen number density :math:`n_H` in :math:`\\mathrm{cm^{-3}}`
        (strictly positive, finite).
    cooling_lambda_cgs : float
        Optically thin cooling function :math:`\\Lambda(T)` in
        :math:`\\mathrm{erg\\,cm^3\\,s^{-1}}` (strictly positive, finite).
    ln_lambda : float, optional
        Coulomb logarithm :math:`\\ln \\Lambda` (strictly positive, finite;
        default ``30.0``).
    f_spitzer : float, optional
        Magnetic suppression factor :math:`f_S \\in (0, 1]` (default ``1.0``).

    Returns
    -------
    float
        Field length :math:`\\lambda_F` in parsecs.
    """
    t = _validate_positive(temp_k, "temp_k")
    n_h = _validate_positive(n_h_cm3, "n_h_cm3")
    cooling_lambda = _validate_positive(cooling_lambda_cgs, "cooling_lambda_cgs")
    kappa_s = spitzer_conductivity_cgs(t, ln_lambda=ln_lambda, f_spitzer=f_spitzer)

    lambda_f_cm = (math.sqrt(kappa_s) * math.sqrt(t / cooling_lambda)) / n_h
    return _require_finite_result(lambda_f_cm / PC_CM, "field_length_pc")


def classical_evaporation_rate_msun_yr(
    cloud_radius_pc: float,
    temp_hot_k: float,
    *,
    ln_lambda: float = DEFAULT_LN_LAMBDA,
    f_spitzer: float = DEFAULT_F_SPITZER,
    mu: float = DEFAULT_MU_IONIZED,
) -> float:
    """Cowie & McKee (1977) classical conductive cloud evaporation rate.

    Computes the steady-state, unsaturated mass-loss rate of a spherical cool
    cloud of radius :math:`R_c` embedded in a hot ambient medium at temperature
    :math:`T_{\\mathrm{hot}}` (Cowie & McKee 1977, ApJ, 211, 135, eq. 21):

    .. math::
        \\dot{M}_{\\mathrm{evap}} = \\frac{16 \\pi \\mu m_p \\kappa_S(T_{\\mathrm{hot}}) R_c}{25 k_B}.

    Parameters
    ----------
    cloud_radius_pc : float
        Cloud radius :math:`R_c` in parsecs (strictly positive, finite).
    temp_hot_k : float
        Ambient hot-phase temperature :math:`T_{\\mathrm{hot}}` in Kelvin
        (strictly positive, finite).
    ln_lambda : float, optional
        Coulomb logarithm :math:`\\ln \\Lambda` (strictly positive, finite;
        default ``30.0``).
    f_spitzer : float, optional
        Magnetic suppression factor :math:`f_S \\in (0, 1]` (default ``1.0``).
    mu : float, optional
        Mean molecular weight :math:`\\mu` (strictly positive, finite;
        default ``0.6``).

    Returns
    -------
    float
        Classical conductive mass-loss rate :math:`\\dot{M}_{\\mathrm{evap}}` in
        :math:`M_\\odot\\,\\mathrm{yr^{-1}}`.
    """
    r_pc = _validate_positive(cloud_radius_pc, "cloud_radius_pc")
    mu_val = _validate_positive(mu, "mu")
    kappa_s = spitzer_conductivity_cgs(temp_hot_k, ln_lambda=ln_lambda, f_spitzer=f_spitzer)

    r_cm = r_pc * PC_CM
    mdot_cgs = (16.0 * math.pi * mu_val * MP_G * kappa_s * r_cm) / (25.0 * KB_ERG_K)
    mdot_msun_yr = mdot_cgs * (JULIAN_YEAR_S / MSUN_G)
    return _require_finite_result(mdot_msun_yr, "classical_evaporation_rate_msun_yr")


def cloud_evaporation_time_myr(
    cloud_mass_msun: float,
    cloud_radius_pc: float,
    temp_hot_k: float,
    *,
    ln_lambda: float = DEFAULT_LN_LAMBDA,
    f_spitzer: float = DEFAULT_F_SPITZER,
    mu: float = DEFAULT_MU_IONIZED,
) -> float:
    """Classical conductive cloud evaporation timescale :math:`t_{\\mathrm{evap}}`.

    Computes the characteristic lifetime of a cool cloud of mass :math:`M_c`
    and radius :math:`R_c` against classical Cowie & McKee (1977) evaporation:

    .. math::
        t_{\\mathrm{evap}} = \\frac{M_c}{\\dot{M}_{\\mathrm{evap}}}.

    Parameters
    ----------
    cloud_mass_msun : float
        Cloud mass :math:`M_c` in :math:`M_\\odot` (strictly positive, finite).
    cloud_radius_pc : float
        Cloud radius :math:`R_c` in parsecs (strictly positive, finite).
    temp_hot_k : float
        Ambient hot-phase temperature :math:`T_{\\mathrm{hot}}` in Kelvin
        (strictly positive, finite).
    ln_lambda : float, optional
        Coulomb logarithm :math:`\\ln \\Lambda` (strictly positive, finite;
        default ``30.0``).
    f_spitzer : float, optional
        Magnetic suppression factor :math:`f_S \\in (0, 1]` (default ``1.0``).
    mu : float, optional
        Mean molecular weight :math:`\\mu` (strictly positive, finite;
        default ``0.6``).

    Returns
    -------
    float
        Evaporation timescale :math:`t_{\\mathrm{evap}}` in Myr.
    """
    m_msun = _validate_positive(cloud_mass_msun, "cloud_mass_msun")
    mdot_msun_yr = classical_evaporation_rate_msun_yr(
        cloud_radius_pc,
        temp_hot_k,
        ln_lambda=ln_lambda,
        f_spitzer=f_spitzer,
        mu=mu,
    )
    t_evap_myr = (m_msun / mdot_msun_yr) / 1.0e6
    return _require_finite_result(t_evap_myr, "cloud_evaporation_time_myr")


def evaluate_thermal_conduction(
    temp_k: float,
    grad_t_k_cm: float,
    n_e_cm3: float,
    *,
    ln_lambda: float | None = None,
    f_spitzer: float = DEFAULT_F_SPITZER,
    phi_sat: float = DEFAULT_PHI_SAT,
) -> ThermalConductionState:
    """Evaluate local thermal conduction diagnostics and return a frozen state.

    Parameters
    ----------
    temp_k : float
        Electron temperature :math:`T` in Kelvin (strictly positive, finite).
    grad_t_k_cm : float
        Temperature gradient magnitude :math:`|\\nabla T|` in
        :math:`\\mathrm{K\\,cm^{-1}}` (non-negative, finite).
    n_e_cm3 : float
        Electron number density :math:`n_e` in :math:`\\mathrm{cm^{-3}}`
        (strictly positive, finite).
    ln_lambda : float or None, optional
        Coulomb logarithm :math:`\\ln \\Lambda`. When ``None`` (default),
        computed automatically via :func:`coulomb_logarithm_electron`.
    f_spitzer : float, optional
        Magnetic suppression factor :math:`f_S \\in (0, 1]` (default ``1.0``).
    phi_sat : float, optional
        Dimensionless saturation parameter :math:`\\phi_s` (strictly positive,
        finite; default ``0.3``).

    Returns
    -------
    ThermalConductionState
        Frozen dataclass containing conductivity, classical/saturated/effective
        fluxes, saturation ratio, and regime label.
    """
    t = _validate_positive(temp_k, "temp_k")
    grad_t = _validate_non_negative(grad_t_k_cm, "grad_t_k_cm")
    ne = _validate_positive(n_e_cm3, "n_e_cm3")
    f_s = _validate_f_spitzer(f_spitzer, "f_spitzer")
    phi_s = _validate_positive(phi_sat, "phi_sat")
    ln_l = coulomb_logarithm_electron(t, ne) if ln_lambda is None else _validate_positive(ln_lambda, "ln_lambda")

    kappa_s = spitzer_conductivity_cgs(t, ln_lambda=ln_l, f_spitzer=f_s)
    q_class = _require_finite_result(kappa_s * grad_t, "evaluate_thermal_conduction")
    q_sat = saturated_heat_flux_cgs(t, ne, phi_sat=phi_s)
    q_eff = effective_heat_flux_cgs(
        t,
        grad_t,
        ne,
        ln_lambda=ln_l,
        f_spitzer=f_s,
        phi_sat=phi_s,
    )
    sigma = _require_finite_result(q_class / q_sat, "evaluate_thermal_conduction")

    if sigma < _CLASSICAL_SIGMA_MAX:
        regime = "classical"
    elif sigma <= _SATURATED_SIGMA_MIN:
        regime = "transitional"
    else:
        regime = "saturated"

    return ThermalConductionState(
        temp_k=t,
        n_e_cm3=ne,
        grad_t_k_cm=grad_t,
        ln_lambda=ln_l,
        f_spitzer=f_s,
        phi_sat=phi_s,
        kappa_spitzer_cgs=kappa_s,
        classical_flux_cgs=q_class,
        saturated_flux_cgs=q_sat,
        effective_flux_cgs=q_eff,
        saturation_parameter=sigma,
        regime=regime,
    )


def evaluate_cloud_evaporation(
    cloud_mass_msun: float,
    cloud_radius_pc: float,
    temp_hot_k: float,
    n_h_cm3: float,
    cooling_lambda_cgs: float,
    *,
    ln_lambda: float = DEFAULT_LN_LAMBDA,
    f_spitzer: float = DEFAULT_F_SPITZER,
    mu: float = DEFAULT_MU_IONIZED,
) -> CloudEvaporationSummary:
    """Evaluate cloud Field-length stability and classical evaporation diagnostics.

    Parameters
    ----------
    cloud_mass_msun : float
        Cloud mass :math:`M_c` in :math:`M_\\odot` (strictly positive, finite).
    cloud_radius_pc : float
        Cloud radius :math:`R_c` in parsecs (strictly positive, finite).
    temp_hot_k : float
        Ambient hot-phase temperature :math:`T_{\\mathrm{hot}}` in Kelvin
        (strictly positive, finite).
    n_h_cm3 : float
        Hydrogen number density :math:`n_H` in :math:`\\mathrm{cm^{-3}}`
        (strictly positive, finite).
    cooling_lambda_cgs : float
        Optically thin cooling function :math:`\\Lambda(T)` in
        :math:`\\mathrm{erg\\,cm^3\\,s^{-1}}` (strictly positive, finite).
    ln_lambda : float, optional
        Coulomb logarithm :math:`\\ln \\Lambda` (strictly positive, finite;
        default ``30.0``).
    f_spitzer : float, optional
        Magnetic suppression factor :math:`f_S \\in (0, 1]` (default ``1.0``).
    mu : float, optional
        Mean molecular weight :math:`\\mu` (strictly positive, finite;
        default ``0.6``).

    Returns
    -------
    CloudEvaporationSummary
        Frozen dataclass containing Field length, :math:`R_c / \\lambda_F`,
        evaporation rate, evaporation timescale, and regime label.
    """
    m_msun = _validate_positive(cloud_mass_msun, "cloud_mass_msun")
    r_pc = _validate_positive(cloud_radius_pc, "cloud_radius_pc")
    t_hot = _validate_positive(temp_hot_k, "temp_hot_k")
    n_h = _validate_positive(n_h_cm3, "n_h_cm3")
    cooling_lambda = _validate_positive(cooling_lambda_cgs, "cooling_lambda_cgs")
    ln_l = _validate_positive(ln_lambda, "ln_lambda")
    f_s = _validate_f_spitzer(f_spitzer, "f_spitzer")
    mu_val = _validate_positive(mu, "mu")

    kappa_s = spitzer_conductivity_cgs(t_hot, ln_lambda=ln_l, f_spitzer=f_s)
    lam_f_pc = field_length_pc(
        t_hot,
        n_h,
        cooling_lambda,
        ln_lambda=ln_l,
        f_spitzer=f_s,
    )
    r_ratio = _require_finite_result(r_pc / lam_f_pc, "evaluate_cloud_evaporation")
    mdot = classical_evaporation_rate_msun_yr(
        r_pc,
        t_hot,
        ln_lambda=ln_l,
        f_spitzer=f_s,
        mu=mu_val,
    )
    t_evap = cloud_evaporation_time_myr(
        m_msun,
        r_pc,
        t_hot,
        ln_lambda=ln_l,
        f_spitzer=f_s,
        mu=mu_val,
    )
    regime = "evaporating" if r_pc < lam_f_pc else "condensing"

    return CloudEvaporationSummary(
        cloud_mass_msun=m_msun,
        cloud_radius_pc=r_pc,
        temp_hot_k=t_hot,
        n_h_cm3=n_h,
        cooling_lambda_cgs=cooling_lambda,
        ln_lambda=ln_l,
        f_spitzer=f_s,
        mu=mu_val,
        kappa_spitzer_cgs=kappa_s,
        field_length_pc=lam_f_pc,
        radius_to_field_length=r_ratio,
        evaporation_rate_msun_yr=mdot,
        evaporation_time_myr=t_evap,
        regime=regime,
    )
