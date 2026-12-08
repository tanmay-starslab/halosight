"""Pure-Python CGM cloud survival and hydrodynamic/disk instability utilities.

Zero-dependency, offline utilities implementing canonical analytical criteria
for multiphase circumgalactic medium (CGM) cloud survival, cluster
ram-pressure stripping, and gaseous disk gravitational stability without
requiring ``astropy`` or ``scipy``:

* **Cloud-crushing timescale** :math:`t_{\\mathrm{cc}}` (Klein, McKee &
  Colella 1994, ApJ, 420, 213).
* **Radiative cloud survival criterion** :math:`t_{\\mathrm{cool,mix}} / t_{\\mathrm{cc}}`
  and critical cloud radius :math:`r_{\\mathrm{crit}}` (Gronke & Oh 2018,
  MNRAS, 480, L111).
* **Ram pressure** :math:`P_{\\mathrm{ram}} = \\rho_{\\mathrm{ICM}} v_{\\mathrm{rel}}^2`
  and **ram-pressure stripping ratio** (Gunn & Gott 1972, ApJ, 176, 1).
* **Toomre gaseous disk stability parameter** :math:`Q = c_s \\kappa / (\\pi G \\Sigma_{\\mathrm{gas}})`
  (Toomre 1964, ApJ, 139, 1217).

All physical constants follow CODATA 2018 / SI 2019 exact CGS values and
IAU 2012/2015 astronomical length, time, and nominal solar-mass definitions,
matching ``cgs_client.units``.
"""

from __future__ import annotations

import math
import numbers
from typing import Any

__all__ = [
    "AU_CM",
    "G_CGS",
    "GRONKE_OH_MARGINAL_MAX",
    "GRONKE_OH_SURVIVAL_THRESHOLD",
    "JULIAN_YEAR_S",
    "KM_CM",
    "KPC_CM",
    "MSUN_G",
    "MSUN_PC2_TO_G_CM2",
    "MYR_S",
    "PC_CM",
    "cloud_crushing_time_myr",
    "gronke_oh_critical_radius_pc",
    "gronke_oh_survival_ratio",
    "gunn_gott_stripping_ratio",
    "ram_pressure_cgs",
    "toomre_q_gas",
]

#: Exact astronomical unit [cm] (IAU 2012 Resolution B2).
AU_CM: float = 1.495_978_707e13

#: Parsec [cm] defined as (648000 / pi) au (IAU 2015 Resolution B2).
PC_CM: float = (648_000.0 / math.pi) * AU_CM

#: Kiloparsec [cm] (10^3 pc).
KPC_CM: float = 1.0e3 * PC_CM

#: Exact kilometer [cm].
KM_CM: float = 1.0e5

#: Exact Julian year [s] (365.25 * 86400 s, IAU).
JULIAN_YEAR_S: float = 31_557_600.0

#: Exact megayear [s] (10^6 Julian years).
MYR_S: float = 1.0e6 * JULIAN_YEAR_S

#: Newtonian gravitational constant [cm^3 g^-1 s^-2] (CODATA 2018).
G_CGS: float = 6.674_30e-8

#: Nominal solar mass [g] from (GM)_sun^N = 1.3271244e26 cm^3 s^-2 (IAU 2015 B3) / G.
MSUN_G: float = 1.327_124_4e26 / G_CGS

#: Surface mass density conversion factor from Msun pc^-2 to g cm^-2.
MSUN_PC2_TO_G_CM2: float = MSUN_G / (PC_CM * PC_CM)

#: Gronke & Oh (2018) threshold below which radiative mixing-layer cooling saves the cloud.
GRONKE_OH_SURVIVAL_THRESHOLD: float = 1.0

#: Upper bound of the marginal survival transition band (t_cool,mix / t_cc in [1, 2]).
GRONKE_OH_MARGINAL_MAX: float = 2.0

#: Distance in parsecs traveled at 1 km s^-1 over 1 Myr (~1.022712165 pc).
_PC_PER_KMS_MYR: float = (KM_CM * MYR_S) / PC_CM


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


def _validate_overdensity(value: float, name: str = "chi") -> float:
    out = _require_finite_float(value, name)
    if out <= 1.0:
        raise ValueError(f"{name} must be strictly greater than 1.0, got {value!r}")
    return out


def _require_finite_result(value: float, context: str) -> float:
    if not math.isfinite(value):
        raise OverflowError(f"{context} overflowed float range")
    return value


def cloud_crushing_time_myr(
    r_cloud_pc: float,
    v_wind_kms: float,
    chi: float,
) -> float:
    """Klein, McKee & Colella (1994) cloud-crushing timescale :math:`t_{\\mathrm{cc}}`.

    Computes the hydrodynamic shock-crossing timescale for a dense cool cloud
    of radius :math:`r_{\\mathrm{cl}}` and overdensity
    :math:`\\chi = \\rho_{\\mathrm{cl}} / \\rho_{\\mathrm{wind}} > 1` embedded
    in a hot wind of speed :math:`v_{\\mathrm{wind}}`:

    .. math::
        t_{\\mathrm{cc}} = \\frac{\\sqrt{\\chi}\\, r_{\\mathrm{cl}}}{v_{\\mathrm{wind}}}.

    Parameters
    ----------
    r_cloud_pc : float
        Cloud radius :math:`r_{\\mathrm{cl}}` in parsecs (strictly positive, finite).
    v_wind_kms : float
        Relative hot-wind speed :math:`v_{\\mathrm{wind}}` in :math:`\\mathrm{km\\,s^{-1}}`
        (strictly positive, finite).
    chi : float
        Cloud-to-wind density contrast :math:`\\chi = \\rho_{\\mathrm{cl}} / \\rho_{\\mathrm{wind}}`
        (strictly greater than 1.0, finite).

    Returns
    -------
    float
        Cloud-crushing timescale :math:`t_{\\mathrm{cc}}` in Myr.
    """
    r_pc = _validate_positive(r_cloud_pc, "r_cloud_pc")
    v_kms = _validate_positive(v_wind_kms, "v_wind_kms")
    chi_val = _validate_overdensity(chi, "chi")

    t_cc_myr = (math.sqrt(chi_val) * r_pc) / (v_kms * _PC_PER_KMS_MYR)
    return _require_finite_result(t_cc_myr, "cloud_crushing_time_myr")


def gronke_oh_survival_ratio(
    t_cool_mix_myr: float,
    t_cc_myr: float,
) -> tuple[float, str]:
    """Gronke & Oh (2018) radiative cloud survival ratio and regime classification.

    Evaluates :math:`t_{\\mathrm{cool,mix}} / t_{\\mathrm{cc}}` (Gronke & Oh 2018,
    MNRAS, 480, L111) and classifies cloud fate into three regimes:

    * ``"survives_and_grows"`` if :math:`t_{\\mathrm{cool,mix}} / t_{\\mathrm{cc}} < 1`
    * ``"marginal"`` if :math:`1 \\le t_{\\mathrm{cool,mix}} / t_{\\mathrm{cc}} \\le 2`
    * ``"destroyed"`` if :math:`t_{\\mathrm{cool,mix}} / t_{\\mathrm{cc}} > 2`

    Parameters
    ----------
    t_cool_mix_myr : float
        Radiative cooling time of the turbulent mixing layer in Myr
        (strictly positive, finite).
    t_cc_myr : float
        Cloud-crushing timescale :math:`t_{\\mathrm{cc}}` in Myr
        (strictly positive, finite).

    Returns
    -------
    tuple[float, str]
        ``(ratio, regime)`` where ``ratio = t_cool_mix_myr / t_cc_myr`` and
        ``regime`` is ``"survives_and_grows"``, ``"marginal"``, or ``"destroyed"``.
    """
    t_cool = _validate_positive(t_cool_mix_myr, "t_cool_mix_myr")
    t_cc = _validate_positive(t_cc_myr, "t_cc_myr")

    ratio = _require_finite_result(t_cool / t_cc, "gronke_oh_survival_ratio")
    if ratio < GRONKE_OH_SURVIVAL_THRESHOLD:
        regime = "survives_and_grows"
    elif ratio <= GRONKE_OH_MARGINAL_MAX:
        regime = "marginal"
    else:
        regime = "destroyed"
    return (ratio, regime)


def gronke_oh_critical_radius_pc(
    t_cool_mix_myr: float,
    v_wind_kms: float,
    chi: float,
) -> float:
    """Gronke & Oh (2018) critical cloud survival radius :math:`r_{\\mathrm{crit}}`.

    Computes the minimum cloud radius above which radiative cooling in the
    mixing layer outpaces hydrodynamic crushing (:math:`t_{\\mathrm{cool,mix}} / t_{\\mathrm{cc}} < 1`):

    .. math::
        r_{\\mathrm{crit}} = \\frac{v_{\\mathrm{wind}}\\, t_{\\mathrm{cool,mix}}}{\\sqrt{\\chi}}.

    Satisfies the exact algebraic identity
    ``t_cool_mix_myr / cloud_crushing_time_myr(r_crit, v_wind_kms, chi) == 1.0``.

    Parameters
    ----------
    t_cool_mix_myr : float
        Radiative cooling time of the turbulent mixing layer in Myr
        (strictly positive, finite).
    v_wind_kms : float
        Relative hot-wind speed :math:`v_{\\mathrm{wind}}` in :math:`\\mathrm{km\\,s^{-1}}`
        (strictly positive, finite).
    chi : float
        Cloud-to-wind density contrast :math:`\\chi = \\rho_{\\mathrm{cl}} / \\rho_{\\mathrm{wind}}`
        (strictly greater than 1.0, finite).

    Returns
    -------
    float
        Critical cloud radius :math:`r_{\\mathrm{crit}}` in parsecs.
    """
    t_cool = _validate_positive(t_cool_mix_myr, "t_cool_mix_myr")
    v_kms = _validate_positive(v_wind_kms, "v_wind_kms")
    chi_val = _validate_overdensity(chi, "chi")

    r_crit_pc = (v_kms * t_cool * _PC_PER_KMS_MYR) / math.sqrt(chi_val)
    return _require_finite_result(r_crit_pc, "gronke_oh_critical_radius_pc")


def ram_pressure_cgs(
    rho_icm_g_cm3: float,
    v_rel_kms: float,
) -> float:
    """Ram pressure :math:`P_{\\mathrm{ram}} = \\rho_{\\mathrm{ICM}} v_{\\mathrm{rel}}^2` in CGS.

    Parameters
    ----------
    rho_icm_g_cm3 : float
        Ambient ICM/CGM mass density :math:`\\rho_{\\mathrm{ICM}}` in
        :math:`\\mathrm{g\\,cm^{-3}}` (non-negative, finite).
    v_rel_kms : float
        Relative orbital/infall speed :math:`v_{\\mathrm{rel}}` in
        :math:`\\mathrm{km\\,s^{-1}}` (non-negative, finite).

    Returns
    -------
    float
        Ram pressure :math:`P_{\\mathrm{ram}}` in :math:`\\mathrm{dyn\\,cm^{-2}}`.
    """
    rho = _validate_non_negative(rho_icm_g_cm3, "rho_icm_g_cm3")
    v_kms = _validate_non_negative(v_rel_kms, "v_rel_kms")

    v_cm_s = v_kms * KM_CM
    p_ram = rho * v_cm_s * v_cm_s
    return _require_finite_result(p_ram, "ram_pressure_cgs")


def gunn_gott_stripping_ratio(
    rho_icm_g_cm3: float,
    v_rel_kms: float,
    sigma_star_msun_pc2: float,
    sigma_gas_msun_pc2: float,
) -> tuple[float, bool]:
    """Gunn & Gott (1972) ram-pressure stripping ratio and threshold flag.

    Evaluates the ratio of external ram pressure to the gravitational
    restoring force per unit area of a thin stellar-plus-gas disk
    (Gunn & Gott 1972, ApJ, 176, 1):

    .. math::
        \\mathcal{R}_{\\mathrm{GG}} =
        \\frac{\\rho_{\\mathrm{ICM}} v_{\\mathrm{rel}}^2}{2\\pi G \\Sigma_* \\Sigma_{\\mathrm{gas}}}.

    Gas is stripped when :math:`\\mathcal{R}_{\\mathrm{GG}} > 1`.

    Parameters
    ----------
    rho_icm_g_cm3 : float
        Ambient ICM/CGM mass density in :math:`\\mathrm{g\\,cm^{-3}}`
        (non-negative, finite).
    v_rel_kms : float
        Relative speed through the ambient medium in :math:`\\mathrm{km\\,s^{-1}}`
        (non-negative, finite).
    sigma_star_msun_pc2 : float
        Stellar surface mass density :math:`\\Sigma_*` in
        :math:`M_\\odot\\,\\mathrm{pc^{-2}}` (strictly positive, finite).
    sigma_gas_msun_pc2 : float
        ISM gas surface mass density :math:`\\Sigma_{\\mathrm{gas}}` in
        :math:`M_\\odot\\,\\mathrm{pc^{-2}}` (strictly positive, finite).

    Returns
    -------
    tuple[float, bool]
        ``(ratio, is_stripped)`` where ``is_stripped`` is ``ratio > 1.0``.
    """
    p_ram = ram_pressure_cgs(rho_icm_g_cm3, v_rel_kms)
    sigma_star = _validate_positive(sigma_star_msun_pc2, "sigma_star_msun_pc2")
    sigma_gas = _validate_positive(sigma_gas_msun_pc2, "sigma_gas_msun_pc2")

    sigma_star_cgs = sigma_star * MSUN_PC2_TO_G_CM2
    sigma_gas_cgs = sigma_gas * MSUN_PC2_TO_G_CM2
    p_restoring = 2.0 * math.pi * G_CGS * sigma_star_cgs * sigma_gas_cgs
    if not math.isfinite(p_restoring) or p_restoring <= 0.0:
        raise OverflowError("gunn_gott_stripping_ratio restoring pressure out of float range")

    ratio = _require_finite_result(p_ram / p_restoring, "gunn_gott_stripping_ratio")
    return (ratio, ratio > 1.0)


def toomre_q_gas(
    sound_speed_kms: float,
    kappa_kms_kpc: float,
    sigma_gas_msun_pc2: float,
) -> float:
    """Toomre (1964) gaseous disk gravitational stability parameter :math:`Q`.

    Computes the axisymmetric gravitational stability parameter for a thin,
    rotating gaseous disk (Toomre 1964, ApJ, 139, 1217):

    .. math::
        Q = \\frac{c_s \\kappa}{\\pi G \\Sigma_{\\mathrm{gas}}}.

    Values :math:`Q < 1` indicate local axisymmetric gravitational instability
    (fragmentation/clump formation), while :math:`Q > 1` indicates stability.

    Parameters
    ----------
    sound_speed_kms : float
        Effective gas sound speed (or radial velocity dispersion) :math:`c_s`
        in :math:`\\mathrm{km\\,s^{-1}}` (strictly positive, finite).
    kappa_kms_kpc : float
        Epicyclic frequency :math:`\\kappa` in :math:`\\mathrm{km\\,s^{-1}\\,kpc^{-1}}`
        (strictly positive, finite).
    sigma_gas_msun_pc2 : float
        Gas surface mass density :math:`\\Sigma_{\\mathrm{gas}}` in
        :math:`M_\\odot\\,\\mathrm{pc^{-2}}` (strictly positive, finite).

    Returns
    -------
    float
        Dimensionless Toomre stability parameter :math:`Q > 0`.
    """
    cs_kms = _validate_positive(sound_speed_kms, "sound_speed_kms")
    kappa = _validate_positive(kappa_kms_kpc, "kappa_kms_kpc")
    sigma_gas = _validate_positive(sigma_gas_msun_pc2, "sigma_gas_msun_pc2")

    cs_cm_s = cs_kms * KM_CM
    kappa_s_inv = (kappa * KM_CM) / KPC_CM
    sigma_gas_cgs = sigma_gas * MSUN_PC2_TO_G_CM2

    denom = math.pi * G_CGS * sigma_gas_cgs
    if not math.isfinite(denom) or denom <= 0.0:
        raise OverflowError("toomre_q_gas denominator out of float range")

    q_val = (cs_cm_s * kappa_s_inv) / denom
    return _require_finite_result(q_val, "toomre_q_gas")
