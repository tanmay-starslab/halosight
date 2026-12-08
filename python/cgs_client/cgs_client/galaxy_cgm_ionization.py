"""Pure-Python CGM cloud photoionization, pressure equilibrium, and shattering scales.

Zero-dependency, offline utilities for circumgalactic medium (CGM) cool-cloud
photoionization modeling, thermal pressure equilibrium, shattering lengthscales,
and cloud survival in hot galactic halos without requiring ``astropy`` or
``scipy``:

- Dimensionless photoionization parameter :math:`U = \\Phi_H / (n_H c)` and its
  exact round-trip inverse for hydrogen volume density :math:`n_H`
  (Osterbrock & Ferland 2006; Werk et al. 2014; Stern et al. 2016;
  Tumlinson, Peeples & Werk 2017).
- Total hydrogen column density :math:`N_H = N_{\\mathrm{HI}} / x_{\\mathrm{HI}}`
  and line-of-sight cloud path length :math:`L_{\\mathrm{cloud}} = N_H / n_H`
  in parsecs (Werk et al. 2014; Stern et al. 2016).
- Thermal pressure :math:`P / k_B = n T` and isobaric cool-cloud equilibrium
  density :math:`n_{\\mathrm{cool}} = n_{\\mathrm{hot}} T_{\\mathrm{hot}} /
  T_{\\mathrm{cool}}` in a hot virialized corona (Werk et al. 2014;
  Tumlinson, Peeples & Werk 2017).
- Characteristic cooling/shattering cloudlet lengthscale
  :math:`\\ell_{\\mathrm{shatter}} = c_{s,\\mathrm{cool}}\\, t_{\\mathrm{cool}}`,
  cloud sound-crossing time :math:`t_{\\mathrm{sc}} = R_{\\mathrm{cl}} / c_s`,
  and shattering instability classification
  :math:`R_{\\mathrm{cl}} / \\ell_{\\mathrm{shatter}}` (McCourt et al. 2018).
- Turbulent radiative mixing layer cloud survival criterion
  :math:`t_{\\mathrm{cool,mix}} / t_{\\mathrm{cc}} < 1` (Gronke & Oh 2018).

References
----------
- Osterbrock, D. E., & Ferland, G. J. (2006), *Astrophysics of Gaseous Nebulae
  and Active Galactic Nuclei*, 2nd ed. (University Science Books), Ch. 5
  (definition of the dimensionless photoionization parameter :math:`U`).
- Werk, J. K., Prochaska, J. X., Tumlinson, J., Peeples, M. S., Tripp, T. M.,
  Fox, A. J., Lehner, N., Thom, C., O'Meara, J. M., Ford, A. B., Bordoloi, R.,
  Katz, N., Oppenheimer, B. D., & Davé, R. (2014), ApJ, 792, 8 (COS-Halos
  photoionization modeling, cloud densities, path lengths, and pressure
  equilibrium in the cool CGM).
- Stern, J., Hennawi, J. F., Prochaska, J. X., & Werk, J. K. (2016), ApJ, 830,
  87 (universal density structure of the cool CGM and multi-phase
  photoionization constraints).
- Tumlinson, J., Peeples, M. S., & Werk, J. K. (2017), ARA&A, 55, 389 (review
  of the circumgalactic medium, photoionization states, and thermal balance).
- McCourt, M., Oh, S. P., O'Leary, R., & Madigan, A.-M. (2018), MNRAS, 473,
  5407 (characteristic shattering lengthscale
  :math:`\\ell_{\\mathrm{shatter}} = \\min(c_s t_{\\mathrm{cool}})` for
  thermally unstable cool gas clouds).
- Gronke, M., & Oh, S. P. (2018), MNRAS, 480, L111 (growth and entrainment of
  cold gas in a hot wind via turbulent radiative mixing layers when
  :math:`t_{\\mathrm{cool,mix}} / t_{\\mathrm{cc}} < 1`).
"""

from __future__ import annotations

import math
from dataclasses import dataclass
from typing import Any

__all__ = [
    "BOLTZMANN_ERG_K",
    "DEFAULT_MU_COOL",
    "DEFAULT_MU_HOT",
    "KMS_MYR_TO_PC",
    "KM_TO_CM",
    "MYR_TO_S",
    "PC_TO_CM",
    "SPEED_OF_LIGHT_CM_S",
    "CGMCloudIonizationState",
    "cgm_cloud_thickness_pc",
    "cgm_total_nh_from_nhi_cm2",
    "cloud_sound_crossing_time_myr",
    "gronke_oh18_survival_ratio",
    "hydrogen_density_from_u_cm3",
    "ionization_parameter_u",
    "isobaric_cool_cloud_density_cm3",
    "mccourt18_shattering_length_pc",
    "shattering_regime_ratio",
    "summarize_cgm_cloud_ionization",
    "thermal_pressure_k_cm3",
]

#: Exact speed of light in vacuum [cm s^-1] (SI / CODATA).
SPEED_OF_LIGHT_CM_S: float = 2.997_924_58e10

#: Parsec in centimeters [cm pc^-1] (IAU 2012 exact definition).
PC_TO_CM: float = 3.085_677_581_491_367_3e18

#: Kilometers to centimeters conversion factor [cm km^-1].
KM_TO_CM: float = 1.0e5

#: Julian megayear in seconds [s Myr^-1] (10^6 * 365.25 * 86400 s).
MYR_TO_S: float = 3.155_76e13

#: Conversion factor from (km s^-1 * Myr) to parsecs [pc (km s^-1 Myr)^-1].
KMS_MYR_TO_PC: float = (KM_TO_CM * MYR_TO_S) / PC_TO_CM

#: Exact Boltzmann constant in CGS units [erg K^-1] (CODATA 2018).
BOLTZMANN_ERG_K: float = 1.380_649e-16

#: Typical mean molecular weight of a fully ionized hot CGM corona (~10^6 K).
DEFAULT_MU_HOT: float = 0.59

#: Typical mean molecular weight of a photoionized cool CGM cloud (~10^4 K).
DEFAULT_MU_COOL: float = 0.62


@dataclass(frozen=True)
class CGMCloudIonizationState:
    """Summary of derived CGM cool-cloud photoionization and stability properties.

    Attributes
    ----------
    phi_ionizing_cm2_s : float
        Hydrogen-ionizing photon flux :math:`\\Phi_H` in
        :math:`\\mathrm{photons\\,cm^{-2}\\,s^{-1}}`.
    n_h_cm3 : float
        Hydrogen volume number density :math:`n_H` in :math:`\\mathrm{cm^{-3}}`.
    ionization_u : float
        Dimensionless photoionization parameter :math:`U = \\Phi_H / (n_H c)`.
    n_hi_cm2 : float | None
        Neutral hydrogen column density :math:`N_{\\mathrm{HI}}` in
        :math:`\\mathrm{cm^{-2}}`, if provided.
    neutral_fraction_xhi : float | None
        Neutral hydrogen fraction :math:`x_{\\mathrm{HI}} \\in (0, 1]`, if
        provided.
    n_h_col_cm2 : float | None
        Total hydrogen column density :math:`N_H` in :math:`\\mathrm{cm^{-2}}`,
        derived from :math:`N_{\\mathrm{HI}} / x_{\\mathrm{HI}}` when both are
        supplied.
    cloud_thickness_pc : float | None
        Line-of-sight cloud path length :math:`L_{\\mathrm{cloud}} = N_H / n_H`
        in :math:`\\mathrm{pc}`, if :math:`N_H` is available.
    n_cool_isobaric_cm3 : float | None
        Isobaric cool-cloud total particle density :math:`n_{\\mathrm{cool}}` in
        :math:`\\mathrm{cm^{-3}}`, if hot-corona properties and cool temperature
        were provided.
    l_shatter_pc : float | None
        McCourt et al. (2018) characteristic shattering lengthscale
        :math:`\\ell_{\\mathrm{shatter}}` in :math:`\\mathrm{pc}`, if cool sound
        speed and cooling time were provided.
    t_sc_myr : float | None
        Cloud sound-crossing time :math:`t_{\\mathrm{sc}} = R_{\\mathrm{cl}} / c_s`
        in :math:`\\mathrm{Myr}`, if cloud radius and cool sound speed were
        provided.
    shattering_ratio : float | None
        Dimensionless ratio :math:`R_{\\mathrm{cl}} / \\ell_{\\mathrm{shatter}}`,
        if both cloud radius and shattering lengthscale are available.
    shattering_regime : str | None
        Shattering stability classification (``"shattering_unstable"`` or
        ``"coherently_cooling"``), if ``shattering_ratio`` is available.
    survival_ratio : float | None
        Gronke & Oh (2018) mixing-layer cooling-to-crushing time ratio
        :math:`t_{\\mathrm{cool,mix}} / t_{\\mathrm{cc}}`, if provided.
    survives_and_grows : bool | None
        Whether the cloud survives and grows
        (:math:`t_{\\mathrm{cool,mix}} / t_{\\mathrm{cc}} < 1`), if
        ``survival_ratio`` is available.
    """

    phi_ionizing_cm2_s: float
    n_h_cm3: float
    ionization_u: float
    n_hi_cm2: float | None = None
    neutral_fraction_xhi: float | None = None
    n_h_col_cm2: float | None = None
    cloud_thickness_pc: float | None = None
    n_cool_isobaric_cm3: float | None = None
    l_shatter_pc: float | None = None
    t_sc_myr: float | None = None
    shattering_ratio: float | None = None
    shattering_regime: str | None = None
    survival_ratio: float | None = None
    survives_and_grows: bool | None = None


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


def _validate_unit_interval_open_left(value: float, name: str) -> float:
    out = _require_finite_float(value, name)
    if out <= 0.0 or out > 1.0:
        raise ValueError(f"{name} must lie in (0, 1], got {value!r}")
    return out


def _ensure_finite_positive_result(value: float, label: str) -> float:
    if not math.isfinite(value) or value <= 0.0:
        raise ValueError(f"Computed {label} overflowed or underflowed to {value!r}")
    return value


def ionization_parameter_u(phi_ionizing_cm2_s: float, n_h_cm3: float) -> float:
    """Compute the dimensionless photoionization parameter :math:`U`.

    Defined following Osterbrock & Ferland (2006) and Werk et al. (2014, ApJ,
    792, 8) as the ratio of hydrogen-ionizing photon density to total hydrogen
    number density:

    .. math::
        U = \\frac{\\Phi_H}{n_H\\, c}

    Parameters
    ----------
    phi_ionizing_cm2_s : float
        Hydrogen-ionizing photon flux :math:`\\Phi_H` in
        :math:`\\mathrm{photons\\,cm^{-2}\\,s^{-1}}` (:math:`> 0`).
    n_h_cm3 : float
        Total hydrogen volume number density :math:`n_H` in
        :math:`\\mathrm{cm^{-3}}` (:math:`> 0`).

    Returns
    -------
    float
        Dimensionless photoionization parameter :math:`U`.
    """
    phi = _validate_positive(phi_ionizing_cm2_s, "phi_ionizing_cm2_s")
    n_h = _validate_positive(n_h_cm3, "n_h_cm3")
    u_val = phi / (n_h * SPEED_OF_LIGHT_CM_S)
    return _ensure_finite_positive_result(u_val, "ionization_u")


def hydrogen_density_from_u_cm3(phi_ionizing_cm2_s: float, ionization_u: float) -> float:
    """Compute hydrogen volume density :math:`n_H` from :math:`\\Phi_H` and :math:`U`.

    Exact round-trip inverse of :func:`ionization_parameter_u`:

    .. math::
        n_H = \\frac{\\Phi_H}{U\\, c}

    Parameters
    ----------
    phi_ionizing_cm2_s : float
        Hydrogen-ionizing photon flux :math:`\\Phi_H` in
        :math:`\\mathrm{photons\\,cm^{-2}\\,s^{-1}}` (:math:`> 0`).
    ionization_u : float
        Dimensionless photoionization parameter :math:`U` (:math:`> 0`).

    Returns
    -------
    float
        Total hydrogen volume number density :math:`n_H` in
        :math:`\\mathrm{cm^{-3}}`.
    """
    phi = _validate_positive(phi_ionizing_cm2_s, "phi_ionizing_cm2_s")
    u_val = _validate_positive(ionization_u, "ionization_u")
    n_h = phi / (u_val * SPEED_OF_LIGHT_CM_S)
    return _ensure_finite_positive_result(n_h, "n_h_cm3")


def cgm_total_nh_from_nhi_cm2(n_hi_cm2: float, neutral_fraction_xhi: float) -> float:
    """Compute total hydrogen column density :math:`N_H` from :math:`N_{\\mathrm{HI}}`.

    Applies the ionization correction :math:`N_H = N_{\\mathrm{HI}} / x_{\\mathrm{HI}}`
    for optically thin or Lyman-limit CGM absorbers (Werk et al. 2014;
    Stern et al. 2016; Tumlinson, Peeples & Werk 2017).

    Parameters
    ----------
    n_hi_cm2 : float
        Neutral hydrogen column density :math:`N_{\\mathrm{HI}}` in
        :math:`\\mathrm{cm^{-2}}` (:math:`> 0`).
    neutral_fraction_xhi : float
        Neutral hydrogen fraction :math:`x_{\\mathrm{HI}} = n_{\\mathrm{HI}} / n_H`,
        requiring :math:`0 < x_{\\mathrm{HI}} \\le 1`.

    Returns
    -------
    float
        Total hydrogen column density :math:`N_H` in :math:`\\mathrm{cm^{-2}}`.
    """
    n_hi = _validate_positive(n_hi_cm2, "n_hi_cm2")
    x_hi = _validate_unit_interval_open_left(neutral_fraction_xhi, "neutral_fraction_xhi")
    n_h_col = n_hi / x_hi
    return _ensure_finite_positive_result(n_h_col, "n_h_col_cm2")


def cgm_cloud_thickness_pc(n_h_col_cm2: float, n_h_vol_cm3: float) -> float:
    """Compute line-of-sight CGM cloud thickness :math:`L_{\\mathrm{cloud}}` in parsecs.

    Evaluates the characteristic single-cloud path length (Werk et al. 2014;
    Stern et al. 2016):

    .. math::
        L_{\\mathrm{cloud}} = \\frac{N_H}{n_H}

    converted from centimeters to parsecs via the IAU 2012 parsec definition.

    Parameters
    ----------
    n_h_col_cm2 : float
        Total hydrogen column density :math:`N_H` in :math:`\\mathrm{cm^{-2}}`
        (:math:`> 0`).
    n_h_vol_cm3 : float
        Total hydrogen volume number density :math:`n_H` in
        :math:`\\mathrm{cm^{-3}}` (:math:`> 0`).

    Returns
    -------
    float
        Line-of-sight cloud thickness :math:`L_{\\mathrm{cloud}}` in
        :math:`\\mathrm{pc}`.
    """
    n_h_col = _validate_positive(n_h_col_cm2, "n_h_col_cm2")
    n_h_vol = _validate_positive(n_h_vol_cm3, "n_h_vol_cm3")
    thickness_pc = (n_h_col / n_h_vol) / PC_TO_CM
    return _ensure_finite_positive_result(thickness_pc, "cloud_thickness_pc")


def thermal_pressure_k_cm3(n_cm3: float, temperature_k: float) -> float:
    """Compute ideal-gas thermal pressure :math:`P / k_B = n T` in :math:`\\mathrm{K\\,cm^{-3}}`.

    Parameters
    ----------
    n_cm3 : float
        Total particle number density :math:`n` in :math:`\\mathrm{cm^{-3}}`
        (:math:`> 0`).
    temperature_k : float
        Gas kinetic temperature :math:`T` in :math:`\\mathrm{K}` (:math:`> 0`).

    Returns
    -------
    float
        Thermal pressure :math:`P / k_B` in :math:`\\mathrm{K\\,cm^{-3}}`.
    """
    n_val = _validate_positive(n_cm3, "n_cm3")
    t_val = _validate_positive(temperature_k, "temperature_k")
    pressure = n_val * t_val
    return _ensure_finite_positive_result(pressure, "thermal_pressure_k_cm3")


def isobaric_cool_cloud_density_cm3(
    n_hot_cm3: float,
    t_hot_k: float,
    t_cool_k: float,
    *,
    mu_hot: float = DEFAULT_MU_HOT,
    mu_cool: float = DEFAULT_MU_COOL,
) -> float:
    """Compute isobaric cool-cloud total particle density in a hot CGM corona.

    Enforces thermal pressure equilibrium in total particle number density
    (:math:`P = n k_B T`, Werk et al. 2014; Tumlinson, Peeples & Werk 2017):

    .. math::
        P_{\\mathrm{cool}} = P_{\\mathrm{hot}}
        \\implies
        n_{\\mathrm{cool}} = n_{\\mathrm{hot}}\\, \\frac{T_{\\mathrm{hot}}}{T_{\\mathrm{cool}}}

    such that :math:`n_{\\mathrm{cool}} k_B T_{\\mathrm{cool}} =
    n_{\\mathrm{hot}} k_B T_{\\mathrm{hot}}` to machine precision.

    Note that ``mu_hot`` and ``mu_cool`` are validated strictly positive mean
    molecular weights accepted for API consistency with mass-density workflows
    (:math:`\\rho = \\mu m_p n`); total particle number density equilibrium
    :math:`n_{\\mathrm{cool}} T_{\\mathrm{cool}} = n_{\\mathrm{hot}} T_{\\mathrm{hot}}`
    does not depend on :math:`\\mu`.

    Parameters
    ----------
    n_hot_cm3 : float
        Hot-corona total particle number density :math:`n_{\\mathrm{hot}}` in
        :math:`\\mathrm{cm^{-3}}` (:math:`> 0`).
    t_hot_k : float
        Hot-corona temperature :math:`T_{\\mathrm{hot}}` in :math:`\\mathrm{K}`
        (:math:`> 0`).
    t_cool_k : float
        Cool-cloud temperature :math:`T_{\\mathrm{cool}}` in :math:`\\mathrm{K}`
        (:math:`> 0`).
    mu_hot : float, optional
        Mean molecular weight of the hot phase (:math:`> 0`, default ``0.59``).
    mu_cool : float, optional
        Mean molecular weight of the cool phase (:math:`> 0`, default ``0.62``).

    Returns
    -------
    float
        Cool-cloud total particle number density :math:`n_{\\mathrm{cool}}` in
        :math:`\\mathrm{cm^{-3}}`.
    """
    n_hot = _validate_positive(n_hot_cm3, "n_hot_cm3")
    t_hot = _validate_positive(t_hot_k, "t_hot_k")
    t_cool = _validate_positive(t_cool_k, "t_cool_k")
    _validate_positive(mu_hot, "mu_hot")
    _validate_positive(mu_cool, "mu_cool")
    n_cool = n_hot * (t_hot / t_cool)
    return _ensure_finite_positive_result(n_cool, "n_cool_cm3")


def mccourt18_shattering_length_pc(sound_speed_cool_kms: float, t_cool_myr: float) -> float:
    """Compute the McCourt et al. (2018) characteristic shattering lengthscale.

    Evaluates the minimum cooling lengthscale :math:`\\ell_{\\mathrm{shatter}} =
    \\min(c_s t_{\\mathrm{cool}}) \\approx c_{s,\\mathrm{cool}}\\, t_{\\mathrm{cool}}`
    (McCourt et al. 2018, MNRAS, 473, 5407), returning the cloudlet scale in
    parsecs. For typical photoionized cool CGM gas
    (:math:`c_s \\approx 15\\,\\mathrm{km\\,s^{-1}}`,
    :math:`t_{\\mathrm{cool}} \\sim 0.1\\,\\mathrm{Myr}`),
    :math:`\\ell_{\\mathrm{shatter}} \\sim 1.5\\,\\mathrm{pc}`.

    Parameters
    ----------
    sound_speed_cool_kms : float
        Sound speed in the cool phase :math:`c_{s,\\mathrm{cool}}` in
        :math:`\\mathrm{km\\,s^{-1}}` (:math:`> 0`).
    t_cool_myr : float
        Radiative cooling time :math:`t_{\\mathrm{cool}}` in
        :math:`\\mathrm{Myr}` (:math:`> 0`).

    Returns
    -------
    float
        Characteristic shattering lengthscale :math:`\\ell_{\\mathrm{shatter}}`
        in :math:`\\mathrm{pc}`.
    """
    c_s = _validate_positive(sound_speed_cool_kms, "sound_speed_cool_kms")
    t_cool = _validate_positive(t_cool_myr, "t_cool_myr")
    l_shatter_pc = c_s * t_cool * KMS_MYR_TO_PC
    return _ensure_finite_positive_result(l_shatter_pc, "l_shatter_pc")


def cloud_sound_crossing_time_myr(cloud_radius_pc: float, sound_speed_kms: float) -> float:
    """Compute the cloud sound-crossing time :math:`t_{\\mathrm{sc}} = R_{\\mathrm{cl}} / c_s`.

    Parameters
    ----------
    cloud_radius_pc : float
        Cloud radius :math:`R_{\\mathrm{cl}}` in :math:`\\mathrm{pc}` (:math:`> 0`).
    sound_speed_kms : float
        Sound speed :math:`c_s` in :math:`\\mathrm{km\\,s^{-1}}` (:math:`> 0`).

    Returns
    -------
    float
        Sound-crossing time :math:`t_{\\mathrm{sc}}` in :math:`\\mathrm{Myr}`.
    """
    r_cl = _validate_positive(cloud_radius_pc, "cloud_radius_pc")
    c_s = _validate_positive(sound_speed_kms, "sound_speed_kms")
    t_sc = r_cl / (c_s * KMS_MYR_TO_PC)
    return _ensure_finite_positive_result(t_sc, "t_sc_myr")


def shattering_regime_ratio(cloud_radius_pc: float, l_shatter_pc: float) -> tuple[float, str]:
    """Classify a CGM cloud's shattering stability via :math:`R_{\\mathrm{cl}} / \\ell_{\\mathrm{shatter}}`.

    Following McCourt et al. (2018, MNRAS, 473, 5407), clouds larger than
    :math:`\\ell_{\\mathrm{shatter}}` lose sonic contact during rapid cooling
    and fragment ("shatter") into cloudlets of size :math:`\\sim \\ell_{\\mathrm{shatter}}`:

    - :math:`R_{\\mathrm{cl}} / \\ell_{\\mathrm{shatter}} > 1.0`:
      ``"shattering_unstable"``
    - :math:`R_{\\mathrm{cl}} / \\ell_{\\mathrm{shatter}} \\le 1.0`:
      ``"coherently_cooling"``

    Parameters
    ----------
    cloud_radius_pc : float
        Cloud radius :math:`R_{\\mathrm{cl}}` in :math:`\\mathrm{pc}` (:math:`> 0`).
    l_shatter_pc : float
        Characteristic shattering lengthscale :math:`\\ell_{\\mathrm{shatter}}`
        in :math:`\\mathrm{pc}` (:math:`> 0`).

    Returns
    -------
    tuple[float, str]
        Pair ``(ratio, regime)`` where ``ratio`` is
        :math:`R_{\\mathrm{cl}} / \\ell_{\\mathrm{shatter}}` and ``regime`` is
        ``"shattering_unstable"`` or ``"coherently_cooling"``.
    """
    r_cl = _validate_positive(cloud_radius_pc, "cloud_radius_pc")
    l_shatter = _validate_positive(l_shatter_pc, "l_shatter_pc")
    ratio = _ensure_finite_positive_result(r_cl / l_shatter, "shattering_ratio")
    regime = "shattering_unstable" if ratio > 1.0 else "coherently_cooling"
    return ratio, regime


def gronke_oh18_survival_ratio(t_cool_mix_myr: float, t_cc_myr: float) -> tuple[float, bool]:
    """Evaluate the Gronke & Oh (2018) cool-cloud survival criterion.

    Computes the ratio of the radiative cooling time of the turbulent mixing
    layer to the cloud-crushing time (Gronke & Oh 2018, MNRAS, 480, L111):

    .. math::
        \\frac{t_{\\mathrm{cool,mix}}}{t_{\\mathrm{cc}}} < 1

    When this ratio is strictly less than unity, mixed gas cools faster than
    hydrodynamic instabilities disrupt the cloud, allowing the cool cloud to
    survive and accrete mass from the hot background flow.

    Parameters
    ----------
    t_cool_mix_myr : float
        Radiative cooling time of the turbulent mixing layer
        :math:`t_{\\mathrm{cool,mix}}` in :math:`\\mathrm{Myr}` (:math:`> 0`).
    t_cc_myr : float
        Cloud-crushing timescale :math:`t_{\\mathrm{cc}}` in
        :math:`\\mathrm{Myr}` (:math:`> 0`).

    Returns
    -------
    tuple[float, bool]
        Pair ``(ratio, survives_and_grows)`` where ``ratio`` is
        :math:`t_{\\mathrm{cool,mix}} / t_{\\mathrm{cc}}` and
        ``survives_and_grows`` is ``True`` iff ``ratio < 1.0``.
    """
    t_cool_mix = _validate_positive(t_cool_mix_myr, "t_cool_mix_myr")
    t_cc = _validate_positive(t_cc_myr, "t_cc_myr")
    ratio = _ensure_finite_positive_result(t_cool_mix / t_cc, "survival_ratio")
    return ratio, ratio < 1.0


def summarize_cgm_cloud_ionization(
    phi_ionizing_cm2_s: float,
    n_h_cm3: float,
    *,
    n_hi_cm2: float | None = None,
    neutral_fraction_xhi: float | None = None,
    n_hot_cm3: float | None = None,
    t_hot_k: float | None = None,
    t_cool_k: float | None = None,
    mu_hot: float = DEFAULT_MU_HOT,
    mu_cool: float = DEFAULT_MU_COOL,
    sound_speed_cool_kms: float | None = None,
    t_cool_myr: float | None = None,
    cloud_radius_pc: float | None = None,
    t_cool_mix_myr: float | None = None,
    t_cc_myr: float | None = None,
) -> CGMCloudIonizationState:
    """Compute a consolidated :class:`CGMCloudIonizationState` diagnostic summary.

    Parameters
    ----------
    phi_ionizing_cm2_s : float
        Hydrogen-ionizing photon flux :math:`\\Phi_H` in
        :math:`\\mathrm{photons\\,cm^{-2}\\,s^{-1}}` (:math:`> 0`).
    n_h_cm3 : float
        Hydrogen volume number density :math:`n_H` in :math:`\\mathrm{cm^{-3}}`
        (:math:`> 0`).
    n_hi_cm2 : float | None, optional
        Neutral hydrogen column density :math:`N_{\\mathrm{HI}}` in
        :math:`\\mathrm{cm^{-2}}`. Must be paired with ``neutral_fraction_xhi``
        to derive :math:`N_H` and cloud thickness.
    neutral_fraction_xhi : float | None, optional
        Neutral hydrogen fraction :math:`x_{\\mathrm{HI}} \\in (0, 1]`. Must be
        paired with ``n_hi_cm2``.
    n_hot_cm3 : float | None, optional
        Hot-corona total particle density in :math:`\\mathrm{cm^{-3}}`. Must be
        paired with ``t_hot_k`` and ``t_cool_k``.
    t_hot_k : float | None, optional
        Hot-corona temperature in :math:`\\mathrm{K}`.
    t_cool_k : float | None, optional
        Cool-cloud temperature in :math:`\\mathrm{K}`.
    mu_hot : float, optional
        Hot-phase mean molecular weight (default ``0.59``).
    mu_cool : float, optional
        Cool-phase mean molecular weight (default ``0.62``).
    sound_speed_cool_kms : float | None, optional
        Cool-phase sound speed in :math:`\\mathrm{km\\,s^{-1}}`.
    t_cool_myr : float | None, optional
        Cool-phase cooling time in :math:`\\mathrm{Myr}`.
    cloud_radius_pc : float | None, optional
        Cloud radius in :math:`\\mathrm{pc}`.
    t_cool_mix_myr : float | None, optional
        Mixing-layer cooling time in :math:`\\mathrm{Myr}`. Must be paired with
        ``t_cc_myr``.
    t_cc_myr : float | None, optional
        Cloud-crushing time in :math:`\\mathrm{Myr}`. Must be paired with
        ``t_cool_mix_myr``.

    Returns
    -------
    CGMCloudIonizationState
        Frozen dataclass containing all derived photoionization, pressure,
        shattering, and survival diagnostics.
    """
    phi = _validate_positive(phi_ionizing_cm2_s, "phi_ionizing_cm2_s")
    n_h = _validate_positive(n_h_cm3, "n_h_cm3")
    _validate_positive(mu_hot, "mu_hot")
    _validate_positive(mu_cool, "mu_cool")
    if sound_speed_cool_kms is not None:
        _validate_positive(sound_speed_cool_kms, "sound_speed_cool_kms")
    u_val = ionization_parameter_u(phi, n_h)

    if (n_hi_cm2 is None) != (neutral_fraction_xhi is None):
        raise ValueError("n_hi_cm2 and neutral_fraction_xhi must both be provided or both None")
    n_hi_val: float | None = None
    x_hi_val: float | None = None
    n_h_col_val: float | None = None
    thickness_pc: float | None = None
    if n_hi_cm2 is not None and neutral_fraction_xhi is not None:
        n_hi_val = _validate_positive(n_hi_cm2, "n_hi_cm2")
        x_hi_val = _validate_unit_interval_open_left(neutral_fraction_xhi, "neutral_fraction_xhi")
        n_h_col_val = cgm_total_nh_from_nhi_cm2(n_hi_val, x_hi_val)
        thickness_pc = cgm_cloud_thickness_pc(n_h_col_val, n_h)

    isobaric_inputs = (n_hot_cm3, t_hot_k, t_cool_k)
    n_isobaric_present = sum(v is not None for v in isobaric_inputs)
    if n_isobaric_present not in (0, 3):
        raise ValueError("n_hot_cm3, t_hot_k, and t_cool_k must all be provided or all None")
    n_cool_iso: float | None = None
    if n_hot_cm3 is not None and t_hot_k is not None and t_cool_k is not None:
        n_cool_iso = isobaric_cool_cloud_density_cm3(
            n_hot_cm3,
            t_hot_k,
            t_cool_k,
            mu_hot=mu_hot,
            mu_cool=mu_cool,
        )

    l_shatter: float | None = None
    if sound_speed_cool_kms is not None and t_cool_myr is not None:
        l_shatter = mccourt18_shattering_length_pc(sound_speed_cool_kms, t_cool_myr)
    elif t_cool_myr is not None:
        raise ValueError("sound_speed_cool_kms is required when t_cool_myr is provided")

    t_sc: float | None = None
    if cloud_radius_pc is not None and sound_speed_cool_kms is not None:
        t_sc = cloud_sound_crossing_time_myr(cloud_radius_pc, sound_speed_cool_kms)

    s_ratio: float | None = None
    s_regime: str | None = None
    if cloud_radius_pc is not None and l_shatter is not None:
        s_ratio, s_regime = shattering_regime_ratio(cloud_radius_pc, l_shatter)
    elif cloud_radius_pc is not None and sound_speed_cool_kms is None:
        _validate_positive(cloud_radius_pc, "cloud_radius_pc")

    if (t_cool_mix_myr is None) != (t_cc_myr is None):
        raise ValueError("t_cool_mix_myr and t_cc_myr must both be provided or both None")
    surv_ratio: float | None = None
    survives: bool | None = None
    if t_cool_mix_myr is not None and t_cc_myr is not None:
        surv_ratio, survives = gronke_oh18_survival_ratio(t_cool_mix_myr, t_cc_myr)

    return CGMCloudIonizationState(
        phi_ionizing_cm2_s=phi,
        n_h_cm3=n_h,
        ionization_u=u_val,
        n_hi_cm2=n_hi_val,
        neutral_fraction_xhi=x_hi_val,
        n_h_col_cm2=n_h_col_val,
        cloud_thickness_pc=thickness_pc,
        n_cool_isobaric_cm3=n_cool_iso,
        l_shatter_pc=l_shatter,
        t_sc_myr=t_sc,
        shattering_ratio=s_ratio,
        shattering_regime=s_regime,
        survival_ratio=surv_ratio,
        survives_and_grows=survives,
    )
