"""Pure-Python cosmic dust lifecycle: ISM grain growth, SN destruction & sputtering.

Zero-dependency, offline utilities implementing canonical galactic dust
evolution timescales, critical metallicity thresholds, equilibrium
dust-to-metals ratios, hot-phase thermal sputtering, and individual grain
masses:

- McKee (1989) & Draine (2009) supernova shock dust destruction timescale
  :math:`\\tau_{\\mathrm{dest}} = M_{\\mathrm{ISM}} /
  (\\epsilon_{\\mathrm{SN}} M_{\\mathrm{cleared}} R_{\\mathrm{SN}})`.
- Asano et al. (2013, Eq. 20) ISM metal-accretion grain growth timescale
  :math:`\\tau_{\\mathrm{acc}} \\propto a\\,n_H^{-1}\\,T^{-1/2}\\,Z^{-1}`.
- Asano et al. (2013) critical metallicity :math:`Z_{\\mathrm{crit}} \\propto \\tau_{\\mathrm{SF}}^{-1/2}`
  marking the transition from stellar-ejecta-dominated to ISM-accretion-dominated
  dust mass buildup.
- Steady-state equilibrium dust-to-metals (DTM) ratio balancing ISM grain
  accretion against supernova shock destruction, bounded below by a stellar
  ejecta floor :math:`f_{\\mathrm{DTM,floor}}` (Dwek 1998; Hirashita 2015;
  Popping, Somerville & Galametz 2017).
- Tsai & Mathews (1995, Eq. 14) hot-gas (:math:`T > 10^6\\,\\mathrm{K}`)
  thermal sputtering timescale for dust grains in galaxy halos and clusters.
- Spherical dust grain mass :math:`m_{\\mathrm{gr}} = \\frac{4}{3}\\pi a^3 \\rho_s`
  for silicate or carbonaceous grain compositions.

References
----------
- McKee, C. F. (1989), in *Interstellar Dust*, IAU Symp. 135, ed. L. J.
  Allamandola & A. G. G. M. Tielens (Dordrecht: Kluwer), 431
  (supernova shock dust destruction timescale in the multiphase ISM).
- Tsai, J. C., & Mathews, W. G. (1995), ApJ, 448, 84, Eq. 14
  (thermal sputtering of dust grains in hot elliptical-galaxy and cluster gas).
- Dwek, E. (1998), ApJ, 501, 643
  (evolution of elemental abundances and dust-to-metals ratio in galaxies).
- Draine, B. T. (2009), in *Cosmic Dust — Near and Far*, ASP Conf. Ser. 414,
  453 (interstellar dust destruction and grain-growth budgets).
- Asano, R. S., Takeuchi, T. T., Hirashita, H., & Inoue, A. K. (2013),
  Earth, Planets and Space, 65, 213, Eq. 20
  (ISM grain accretion timescale and critical metallicity :math:`Z_{\\mathrm{crit}}`).
- Hirashita, H. (2015), MNRAS, 447, 2937
  (two-size approximation for grain size distribution evolution).
- Popping, G., Somerville, R. S., & Galametz, M. (2017), MNRAS, 471, 3152
  (dust evolution across cosmic time in semi-analytic galaxy formation models).
"""

from __future__ import annotations

from dataclasses import dataclass
import math
from typing import Any

__all__ = [
    "CARBONACEOUS_GRAIN_DENSITY_G_CM3",
    "CM_PER_UM",
    "DEFAULT_ACCRETION_N_H_CM3",
    "DEFAULT_ACCRETION_TAU0_MYR",
    "DEFAULT_ACCRETION_TEMP_K",
    "DEFAULT_ASANO13_Z_CRIT_1GYR_ZSOLAR",
    "DEFAULT_GRAIN_RADIUS_UM",
    "DEFAULT_SN_CLEARED_MASS_MSUN",
    "DEFAULT_SN_DESTRUCTION_EFFICIENCY",
    "DEFAULT_STELLAR_DTM_FLOOR",
    "MYR_PER_GYR",
    "SILICATE_GRAIN_DENSITY_G_CM3",
    "TSAI95_SPUTTERING_N_H_REF_CM3",
    "TSAI95_SPUTTERING_TAU0_GYR",
    "TSAI95_SPUTTERING_TEMP_EXPONENT",
    "TSAI95_SPUTTERING_TEMP_REF_K",
    "YR_PER_GYR",
    "CosmicDustLifecycleState",
    "asano13_critical_metallicity_zsolar",
    "cosmic_dust_lifecycle_state",
    "equilibrium_dust_to_metals_ratio",
    "grain_mass_g",
    "ism_grain_accretion_time_myr",
    "sn_dust_destruction_time_gyr",
    "thermal_sputtering_time_gyr",
]

#: Years per gigayear.
YR_PER_GYR: float = 1.0e9

#: Megayears per gigayear.
MYR_PER_GYR: float = 1.0e3

#: Centimeters per micrometer.
CM_PER_UM: float = 1.0e-4

#: Default ISM gas mass swept and cleared of dust per supernova in :math:`M_\odot`
#: (McKee 1989; Draine 2009).
DEFAULT_SN_CLEARED_MASS_MSUN: float = 1000.0

#: Default dimensionless supernova dust destruction efficiency :math:`\epsilon_{\mathrm{SN}}`.
DEFAULT_SN_DESTRUCTION_EFFICIENCY: float = 0.1

#: Reference hydrogen number density :math:`n_H` in :math:`\mathrm{cm}^{-3}` for
#: Asano et al. (2013, Eq. 20) cold-cloud grain accretion.
DEFAULT_ACCRETION_N_H_CM3: float = 100.0

#: Reference gas temperature :math:`T` in :math:`\mathrm{K}` for Asano et al.
#: (2013, Eq. 20) cold-cloud grain accretion.
DEFAULT_ACCRETION_TEMP_K: float = 50.0

#: Reference dust grain radius :math:`a` in :math:`\mu\mathrm{m}`.
DEFAULT_GRAIN_RADIUS_UM: float = 0.1

#: Reference Asano et al. (2013, Eq. 20) accretion timescale :math:`\tau_0` in Myr
#: at :math:`a = 0.1\,\mu\mathrm{m}`, :math:`n_H = 100\,\mathrm{cm}^{-3}`,
#: :math:`T = 50\,\mathrm{K}`, and :math:`Z = Z_\odot`.
DEFAULT_ACCRETION_TAU0_MYR: float = 20.0

#: Reference Asano et al. (2013) critical metallicity :math:`Z_{\mathrm{crit}} / Z_\odot`
#: at a star-formation timescale :math:`\tau_{\mathrm{SF}} = 1\,\mathrm{Gyr}`.
DEFAULT_ASANO13_Z_CRIT_1GYR_ZSOLAR: float = 0.1

#: Default stellar-ejecta dust-to-metals floor :math:`f_{\mathrm{DTM,floor}}`.
DEFAULT_STELLAR_DTM_FLOOR: float = 0.15

#: Tsai & Mathews (1995, Eq. 14) thermal sputtering timescale normalization in Gyr
#: at :math:`a = 0.1\,\mu\mathrm{m}` and :math:`n_H = 10^{-3}\,\mathrm{cm}^{-3}`.
TSAI95_SPUTTERING_TAU0_GYR: float = 0.17

#: Tsai & Mathews (1995, Eq. 14) reference hydrogen number density in :math:`\mathrm{cm}^{-3}`.
TSAI95_SPUTTERING_N_H_REF_CM3: float = 1.0e-3

#: Tsai & Mathews (1995, Eq. 14) characteristic sputtering temperature in :math:`\mathrm{K}`.
TSAI95_SPUTTERING_TEMP_REF_K: float = 2.0e6

#: Tsai & Mathews (1995, Eq. 14) low-temperature sputtering power-law exponent.
TSAI95_SPUTTERING_TEMP_EXPONENT: float = 2.5

#: Bulk material density of astronomical silicate dust in :math:`\mathrm{g\,cm^{-3}}`
#: (Draine 2009).
SILICATE_GRAIN_DENSITY_G_CM3: float = 3.3

#: Bulk material density of carbonaceous (graphite/amorphous carbon) dust in
#: :math:`\mathrm{g\,cm^{-3}}` (Draine 2009).
CARBONACEOUS_GRAIN_DENSITY_G_CM3: float = 2.2


def _is_bool_like(value: Any) -> bool:
    return isinstance(value, bool) or type(value).__name__ == "bool_"


def _require_finite_float(value: Any, name: str) -> float:
    if _is_bool_like(value) or not isinstance(value, (int, float)):
        raise ValueError(f"{name} must be a finite real number, got {type(value).__name__}")
    out = float(value)
    if not math.isfinite(out):
        raise ValueError(f"{name} must be finite, got {value!r}")
    return out


def _validate_positive(value: Any, name: str) -> float:
    out = _require_finite_float(value, name)
    if out <= 0.0:
        raise ValueError(f"{name} must be strictly positive, got {value!r}")
    return out


def _validate_efficiency(value: Any, name: str) -> float:
    out = _require_finite_float(value, name)
    if out <= 0.0 or out > 1.0:
        raise ValueError(f"{name} must lie in (0, 1], got {value!r}")
    return out


def _validate_open_unit_interval(value: Any, name: str) -> float:
    out = _require_finite_float(value, name)
    if out <= 0.0 or out >= 1.0:
        raise ValueError(f"{name} must lie in (0, 1), got {value!r}")
    return out


def _require_bool(value: Any, name: str) -> bool:
    if not isinstance(value, bool):
        raise ValueError(f"{name} must be a bool, got {type(value).__name__}")
    return value


def _pow_checked(base: float, exponent: float, quantity: str) -> float:
    try:
        out = math.pow(base, exponent)
    except (OverflowError, ValueError) as exc:
        raise ValueError(f"{quantity} failed for base={base!r}, exponent={exponent!r}") from exc
    if not math.isfinite(out):
        raise ValueError(f"{quantity} is non-finite for base={base!r}, exponent={exponent!r}")
    return out


def _check_positive_result(value: float, quantity: str) -> float:
    if not math.isfinite(value) or value <= 0.0:
        raise ValueError(f"{quantity} overflowed or underflowed to {value!r}")
    return value


@dataclass(frozen=True)
class CosmicDustLifecycleState:
    """Frozen summary of a galaxy's cosmic dust lifecycle timescales and regime.

    Attributes
    ----------
    z_solar : float
        Gas-phase metallicity relative to solar :math:`Z / Z_\\odot > 0`.
    z_crit_zsolar : float
        Asano et al. (2013) critical metallicity :math:`Z_{\\mathrm{crit}} / Z_\\odot`.
    tau_dest_gyr : float
        Supernova shock dust destruction timescale :math:`\\tau_{\\mathrm{dest}}` in Gyr.
    tau_acc_myr : float
        ISM metal-accretion grain growth timescale :math:`\\tau_{\\mathrm{acc}}` in Myr.
    equilibrium_dtm : float
        Steady-state equilibrium dust-to-metals ratio in :math:`[f_{\\mathrm{floor}}, 1)`.
    tau_sput_gyr : float
        Hot-gas thermal sputtering timescale :math:`\\tau_{\\mathrm{sput}}` in Gyr.
    grain_mass_g : float
        Individual spherical dust grain mass :math:`m_{\\mathrm{gr}}` in grams.
    is_accretion_dominated : bool
        ``True`` when :math:`\\tau_{\\mathrm{acc}} < \\tau_{\\mathrm{dest}}` (in common units).
    is_above_critical_metallicity : bool
        ``True`` when :math:`Z / Z_\\odot \\ge Z_{\\mathrm{crit}} / Z_\\odot`.
    """

    z_solar: float
    z_crit_zsolar: float
    tau_dest_gyr: float
    tau_acc_myr: float
    equilibrium_dtm: float
    tau_sput_gyr: float
    grain_mass_g: float
    is_accretion_dominated: bool
    is_above_critical_metallicity: bool

    def __post_init__(self) -> None:
        _validate_positive(self.z_solar, "z_solar")
        _validate_positive(self.z_crit_zsolar, "z_crit_zsolar")
        _validate_positive(self.tau_dest_gyr, "tau_dest_gyr")
        _validate_positive(self.tau_acc_myr, "tau_acc_myr")
        _validate_open_unit_interval(self.equilibrium_dtm, "equilibrium_dtm")
        _validate_positive(self.tau_sput_gyr, "tau_sput_gyr")
        _validate_positive(self.grain_mass_g, "grain_mass_g")
        _require_bool(self.is_accretion_dominated, "is_accretion_dominated")
        _require_bool(self.is_above_critical_metallicity, "is_above_critical_metallicity")


def sn_dust_destruction_time_gyr(
    m_ism_msun: float,
    sn_rate_yr_inv: float,
    *,
    m_cleared_msun: float = DEFAULT_SN_CLEARED_MASS_MSUN,
    efficiency_eps: float = DEFAULT_SN_DESTRUCTION_EFFICIENCY,
) -> float:
    """Compute the supernova shock dust destruction timescale in Gyr.

    Implements the McKee (1989) / Draine (2009) interstellar dust destruction
    timescale driven by core-collapse and Type Ia supernova blast waves:

    .. math::

        \\tau_{\\mathrm{dest}} =
            \\frac{M_{\\mathrm{ISM}}}
                 {\\epsilon_{\\mathrm{SN}}\\,M_{\\mathrm{cleared}}\\,R_{\\mathrm{SN}}}

    converted from years to gigayears. For Milky Way parameters
    (:math:`M_{\\mathrm{ISM}} = 5 \\times 10^9\\,M_\\odot`,
    :math:`R_{\\mathrm{SN}} = 0.01\\,\\mathrm{yr}^{-1}`,
    :math:`M_{\\mathrm{cleared}} = 1000\\,M_\\odot`,
    :math:`\\epsilon_{\\mathrm{SN}} = 0.5`), this yields
    :math:`\\tau_{\\mathrm{dest}} = 1.0\\,\\mathrm{Gyr}` (and
    :math:`0.5\\,\\mathrm{Gyr}` for :math:`R_{\\mathrm{SN}} = 0.02\\,\\mathrm{yr}^{-1}`).

    Parameters
    ----------
    m_ism_msun : float
        Total interstellar gas mass :math:`M_{\\mathrm{ISM}}` in :math:`M_\\odot`
        (strictly positive).
    sn_rate_yr_inv : float
        Galactic supernova rate :math:`R_{\\mathrm{SN}}` in :math:`\\mathrm{yr}^{-1}`
        (strictly positive).
    m_cleared_msun : float, optional
        ISM gas mass swept by a single supernova remnant to shock speeds
        sufficient to sputter/shatter dust, in :math:`M_\\odot`
        (default ``1000.0``).
    efficiency_eps : float, optional
        Dimensionless dust destruction efficiency :math:`\\epsilon_{\\mathrm{SN}} \\in (0, 1]`
        within the swept gas mass (default ``0.1``).

    Returns
    -------
    float
        Supernova dust destruction timescale :math:`\\tau_{\\mathrm{dest}}` in Gyr.

    Raises
    ------
    ValueError
        If any input is non-finite, boolean, out of range, or causes
        floating-point overflow/underflow.
    """
    m_ism = _validate_positive(m_ism_msun, "m_ism_msun")
    r_sn = _validate_positive(sn_rate_yr_inv, "sn_rate_yr_inv")
    m_cleared = _validate_positive(m_cleared_msun, "m_cleared_msun")
    eps = _validate_efficiency(efficiency_eps, "efficiency_eps")

    denom = eps * m_cleared * r_sn
    _check_positive_result(denom, "sn_dust_destruction_time_gyr denominator")
    tau_gyr = (m_ism / YR_PER_GYR) / denom
    return _check_positive_result(tau_gyr, "sn_dust_destruction_time_gyr")


def ism_grain_accretion_time_myr(
    z_solar: float,
    n_h_cm3: float = DEFAULT_ACCRETION_N_H_CM3,
    temp_k: float = DEFAULT_ACCRETION_TEMP_K,
    *,
    grain_radius_um: float = DEFAULT_GRAIN_RADIUS_UM,
    tau0_myr: float = DEFAULT_ACCRETION_TAU0_MYR,
) -> float:
    """Compute the ISM metal-accretion grain growth timescale in Myr.

    Implements Asano et al. (2013, Earth, Planets and Space 65, 213, Eq. 20)
    for grain growth by accretion of gas-phase metals in cold dense clouds:

    .. math::

        \\tau_{\\mathrm{acc}} = \\tau_0
            \\left(\\frac{a}{0.1\\,\\mu\\mathrm{m}}\\right)
            \\left(\\frac{n_H}{100\\,\\mathrm{cm}^{-3}}\\right)^{-1}
            \\left(\\frac{T}{50\\,\\mathrm{K}}\\right)^{-1/2}
            \\left(\\frac{Z}{Z_\\odot}\\right)^{-1}

    At the reference conditions (:math:`a = 0.1\\,\\mu\\mathrm{m}`,
    :math:`n_H = 100\\,\\mathrm{cm}^{-3}`, :math:`T = 50\\,\\mathrm{K}`,
    :math:`Z = Z_\\odot`), this returns ``tau0_myr`` (default ``20.0`` Myr)
    exactly.

    Parameters
    ----------
    z_solar : float
        Gas-phase metallicity relative to solar :math:`Z / Z_\\odot > 0`.
    n_h_cm3 : float, optional
        Cold-cloud hydrogen number density :math:`n_H` in :math:`\\mathrm{cm}^{-3}`
        (default ``100.0``).
    temp_k : float, optional
        Cold-cloud gas kinetic temperature :math:`T` in :math:`\\mathrm{K}`
        (default ``50.0``).
    grain_radius_um : float, optional
        Characteristic dust grain radius :math:`a` in :math:`\\mu\\mathrm{m}`
        (default ``0.1``).
    tau0_myr : float, optional
        Normalization timescale :math:`\\tau_0` in Myr at reference conditions
        (default ``20.0``).

    Returns
    -------
    float
        ISM grain accretion growth timescale :math:`\\tau_{\\mathrm{acc}}` in Myr.

    Raises
    ------
    ValueError
        If any input is non-finite, boolean, non-positive, or causes
        floating-point overflow/underflow.
    """
    z_rel = _validate_positive(z_solar, "z_solar")
    n_h = _validate_positive(n_h_cm3, "n_h_cm3")
    temp = _validate_positive(temp_k, "temp_k")
    radius = _validate_positive(grain_radius_um, "grain_radius_um")
    tau0 = _validate_positive(tau0_myr, "tau0_myr")

    a_factor = radius / DEFAULT_GRAIN_RADIUS_UM
    n_factor = DEFAULT_ACCRETION_N_H_CM3 / n_h
    t_factor = math.sqrt(DEFAULT_ACCRETION_TEMP_K / temp)
    z_factor = 1.0 / z_rel

    tau_myr = tau0 * a_factor * n_factor * t_factor * z_factor
    return _check_positive_result(tau_myr, "ism_grain_accretion_time_myr")


def asano13_critical_metallicity_zsolar(
    star_formation_timescale_gyr: float,
    *,
    z_crit_1gyr_zsolar: float = DEFAULT_ASANO13_Z_CRIT_1GYR_ZSOLAR,
) -> float:
    """Compute the Asano et al. (2013) critical metallicity :math:`Z_{\\mathrm{crit}} / Z_\\odot`.

    Above :math:`Z_{\\mathrm{crit}}`, dust mass growth via metal accretion in
    the cold ISM overtakes direct dust condensation in stellar ejecta (AGB
    stars and core-collapse supernovae). Asano et al. (2013) find that the
    critical metallicity scales inversely with the square root of the
    star-formation timescale :math:`\\tau_{\\mathrm{SF}}`:

    .. math::

        \\frac{Z_{\\mathrm{crit}}}{Z_\\odot} =
            \\left(\\frac{Z_{\\mathrm{crit}}}{Z_\\odot}\\right)_{1\\,\\mathrm{Gyr}}
            \\left(\\frac{\\tau_{\\mathrm{SF}}}{1\\,\\mathrm{Gyr}}\\right)^{-1/2}

    Parameters
    ----------
    star_formation_timescale_gyr : float
        Gas depletion / star-formation timescale :math:`\\tau_{\\mathrm{SF}}` in Gyr
        (strictly positive).
    z_crit_1gyr_zsolar : float, optional
        Critical metallicity in solar units at :math:`\\tau_{\\mathrm{SF}} = 1\\,\\mathrm{Gyr}`
        (default ``0.1``).

    Returns
    -------
    float
        Critical metallicity :math:`Z_{\\mathrm{crit}} / Z_\\odot` (dimensionless).

    Raises
    ------
    ValueError
        If any input is non-finite, boolean, non-positive, or causes
        floating-point overflow/underflow.
    """
    tau_sf = _validate_positive(star_formation_timescale_gyr, "star_formation_timescale_gyr")
    z_ref = _validate_positive(z_crit_1gyr_zsolar, "z_crit_1gyr_zsolar")

    z_crit = z_ref / math.sqrt(tau_sf)
    return _check_positive_result(z_crit, "asano13_critical_metallicity_zsolar")


def equilibrium_dust_to_metals_ratio(
    tau_acc_myr: float,
    tau_dest_myr: float,
    *,
    stellar_dtm_floor: float = DEFAULT_STELLAR_DTM_FLOOR,
) -> float:
    """Compute the steady-state equilibrium dust-to-metals (DTM) ratio.

    Balances ISM metal accretion (timescale :math:`\\tau_{\\mathrm{acc}}`)
    against supernova shock destruction (timescale :math:`\\tau_{\\mathrm{dest}}`)
    in a one-zone dust evolution model (Dwek 1998; Hirashita 2015; Popping,
    Somerville & Galametz 2017):

    .. math::

        f_{\\mathrm{DTM,eq}} =
        \\begin{cases}
            \\max\\!\\left(f_{\\mathrm{floor}},\\; 1 - \\dfrac{\\tau_{\\mathrm{acc}}}{\\tau_{\\mathrm{dest}}}\\right),
                & \\tau_{\\mathrm{acc}} < \\tau_{\\mathrm{dest}}, \\\\[6pt]
            f_{\\mathrm{floor}},
                & \\tau_{\\mathrm{acc}} \\ge \\tau_{\\mathrm{dest}}.
        \\end{cases}

    The result transitions continuously onto ``stellar_dtm_floor`` at
    :math:`\\tau_{\\mathrm{acc}} / \\tau_{\\mathrm{dest}} = 1 - f_{\\mathrm{floor}}`
    and is strictly bounded in ``[stellar_dtm_floor, 1.0)``.

    Parameters
    ----------
    tau_acc_myr : float
        ISM grain accretion timescale :math:`\\tau_{\\mathrm{acc}}` in Myr
        (strictly positive).
    tau_dest_myr : float
        Supernova shock dust destruction timescale :math:`\\tau_{\\mathrm{dest}}` in Myr
        (strictly positive).
    stellar_dtm_floor : float, optional
        Minimum dust-to-metals ratio supplied by stellar ejecta (AGB + SNe),
        strictly within ``(0, 1)`` (default ``0.15``).

    Returns
    -------
    float
        Equilibrium dust-to-metals ratio :math:`f_{\\mathrm{DTM,eq}} \\in [f_{\\mathrm{floor}}, 1)`.

    Raises
    ------
    ValueError
        If any input is non-finite, boolean, or outside its valid domain.
    """
    tau_acc = _validate_positive(tau_acc_myr, "tau_acc_myr")
    tau_dest = _validate_positive(tau_dest_myr, "tau_dest_myr")
    floor = _validate_open_unit_interval(stellar_dtm_floor, "stellar_dtm_floor")

    if tau_acc >= tau_dest:
        return floor

    ratio = tau_acc / tau_dest
    dtm = 1.0 - ratio
    if dtm >= 1.0:
        # Guard against IEEE-754 underflow when tau_acc / tau_dest < eps_mach / 2.
        dtm = math.nextafter(1.0, 0.0)
    return max(floor, dtm)


def thermal_sputtering_time_gyr(
    grain_radius_um: float,
    n_h_cm3: float,
    temp_k: float,
) -> float:
    """Compute the Tsai & Mathews (1995) hot-gas thermal sputtering timescale in Gyr.

    Implements Tsai & Mathews (1995, ApJ 448, 84, Eq. 14) for thermal
    sputtering of dust grains embedded in hot (:math:`T \\gtrsim 10^6\\,\\mathrm{K}`)
    circumgalactic, elliptical-galaxy, or intracluster gas:

    .. math::

        \\tau_{\\mathrm{sput}} = 0.17\\,\\mathrm{Gyr}
            \\left(\\frac{a}{0.1\\,\\mu\\mathrm{m}}\\right)
            \\left(\\frac{n_H}{10^{-3}\\,\\mathrm{cm}^{-3}}\\right)^{-1}
            \\left[1 + \\left(\\frac{2 \\times 10^6\\,\\mathrm{K}}{T}\\right)^{2.5}\\right]

    In dense, hot cluster cores (:math:`n_H \\sim 0.1\\,\\mathrm{cm}^{-3}`,
    :math:`T \\gtrsim 10^7\\,\\mathrm{K}`), grains are destroyed in a few Myr,
    whereas at cool temperatures (:math:`T \\ll 10^6\\,\\mathrm{K}`) thermal
    sputtering is negligible (:math:`\\tau_{\\mathrm{sput}} \\gg t_{\\mathrm{Hubble}}`).

    Parameters
    ----------
    grain_radius_um : float
        Dust grain radius :math:`a` in :math:`\\mu\\mathrm{m}` (strictly positive).
    n_h_cm3 : float
        Hot-gas hydrogen number density :math:`n_H` in :math:`\\mathrm{cm}^{-3}`
        (strictly positive).
    temp_k : float
        Gas temperature :math:`T` in :math:`\\mathrm{K}` (strictly positive).

    Returns
    -------
    float
        Thermal sputtering timescale :math:`\\tau_{\\mathrm{sput}}` in Gyr.

    Raises
    ------
    ValueError
        If any input is non-finite, boolean, non-positive, or causes
        floating-point overflow/underflow.
    """
    radius = _validate_positive(grain_radius_um, "grain_radius_um")
    n_h = _validate_positive(n_h_cm3, "n_h_cm3")
    temp = _validate_positive(temp_k, "temp_k")

    a_factor = radius / DEFAULT_GRAIN_RADIUS_UM
    n_factor = TSAI95_SPUTTERING_N_H_REF_CM3 / n_h
    t_term = _pow_checked(
        TSAI95_SPUTTERING_TEMP_REF_K / temp,
        TSAI95_SPUTTERING_TEMP_EXPONENT,
        "(2e6 K / T)**2.5",
    )
    tau_gyr = TSAI95_SPUTTERING_TAU0_GYR * a_factor * n_factor * (1.0 + t_term)
    return _check_positive_result(tau_gyr, "thermal_sputtering_time_gyr")


def grain_mass_g(
    grain_radius_um: float,
    *,
    material_density_g_cm3: float = SILICATE_GRAIN_DENSITY_G_CM3,
) -> float:
    """Compute the mass of a spherical dust grain in grams.

    Evaluates:

    .. math::

        m_{\\mathrm{gr}} = \\frac{4}{3} \\pi a^3 \\rho_s

    converting ``grain_radius_um`` from micrometers to centimeters
    (:math:`1\\,\\mu\\mathrm{m} = 10^{-4}\\,\\mathrm{cm}`). The default material
    density :math:`\\rho_s = 3.3\\,\\mathrm{g\\,cm^{-3}}` corresponds to
    astronomical silicate (Draine 2009); carbonaceous grains typically have
    :math:`\\rho_s \\approx 2.2\\,\\mathrm{g\\,cm^{-3}}`.

    Parameters
    ----------
    grain_radius_um : float
        Spherical dust grain radius :math:`a` in :math:`\\mu\\mathrm{m}`
        (strictly positive).
    material_density_g_cm3 : float, optional
        Solid grain bulk density :math:`\\rho_s` in :math:`\\mathrm{g\\,cm^{-3}}`
        (default ``3.3`` for astronomical silicate).

    Returns
    -------
    float
        Spherical grain mass :math:`m_{\\mathrm{gr}}` in grams.

    Raises
    ------
    ValueError
        If any input is non-finite, boolean, non-positive, or causes
        floating-point overflow/underflow.
    """
    radius = _validate_positive(grain_radius_um, "grain_radius_um")
    rho_s = _validate_positive(material_density_g_cm3, "material_density_g_cm3")

    radius_cm = radius * CM_PER_UM
    volume_cm3 = (4.0 / 3.0) * math.pi * _pow_checked(radius_cm, 3.0, "a_cm**3")
    mass = volume_cm3 * rho_s
    return _check_positive_result(mass, "grain_mass_g")


def cosmic_dust_lifecycle_state(
    m_ism_msun: float,
    sn_rate_yr_inv: float,
    z_solar: float,
    star_formation_timescale_gyr: float,
    *,
    n_h_cold_cm3: float = DEFAULT_ACCRETION_N_H_CM3,
    temp_cold_k: float = DEFAULT_ACCRETION_TEMP_K,
    n_h_hot_cm3: float = TSAI95_SPUTTERING_N_H_REF_CM3,
    temp_hot_k: float = TSAI95_SPUTTERING_TEMP_REF_K,
    grain_radius_um: float = DEFAULT_GRAIN_RADIUS_UM,
    m_cleared_msun: float = DEFAULT_SN_CLEARED_MASS_MSUN,
    efficiency_eps: float = DEFAULT_SN_DESTRUCTION_EFFICIENCY,
    tau0_myr: float = DEFAULT_ACCRETION_TAU0_MYR,
    z_crit_1gyr_zsolar: float = DEFAULT_ASANO13_Z_CRIT_1GYR_ZSOLAR,
    stellar_dtm_floor: float = DEFAULT_STELLAR_DTM_FLOOR,
    material_density_g_cm3: float = SILICATE_GRAIN_DENSITY_G_CM3,
) -> CosmicDustLifecycleState:
    """Evaluate a complete frozen cosmic dust lifecycle state for a galaxy.

    Combines supernova shock destruction (McKee 1989; Draine 2009), cold-ISM
    grain accretion (Asano et al. 2013), the Asano et al. (2013) critical
    metallicity, steady-state equilibrium dust-to-metals ratio (Dwek 1998;
    Hirashita 2015; Popping, Somerville & Galametz 2017), hot-phase thermal
    sputtering (Tsai & Mathews 1995), and individual grain mass into a single
    validated :class:`CosmicDustLifecycleState`.

    Parameters
    ----------
    m_ism_msun : float
        Interstellar gas mass in :math:`M_\\odot`.
    sn_rate_yr_inv : float
        Supernova rate in :math:`\\mathrm{yr}^{-1}`.
    z_solar : float
        Gas-phase metallicity :math:`Z / Z_\\odot > 0`.
    star_formation_timescale_gyr : float
        Star-formation / gas-depletion timescale in Gyr.
    n_h_cold_cm3 : float, optional
        Cold-cloud hydrogen density for grain accretion in :math:`\\mathrm{cm}^{-3}`
        (default ``100.0``).
    temp_cold_k : float, optional
        Cold-cloud temperature for grain accretion in :math:`\\mathrm{K}`
        (default ``50.0``).
    n_h_hot_cm3 : float, optional
        Hot-halo hydrogen density for thermal sputtering in :math:`\\mathrm{cm}^{-3}`
        (default ``1e-3``).
    temp_hot_k : float, optional
        Hot-halo temperature for thermal sputtering in :math:`\\mathrm{K}`
        (default ``2e6``).
    grain_radius_um : float, optional
        Characteristic dust grain radius in :math:`\\mu\\mathrm{m}` (default ``0.1``).
    m_cleared_msun : float, optional
        Gas mass cleared per supernova in :math:`M_\\odot` (default ``1000.0``).
    efficiency_eps : float, optional
        SN dust destruction efficiency in ``(0, 1]`` (default ``0.1``).
    tau0_myr : float, optional
        Asano et al. (2013) reference accretion timescale in Myr (default ``20.0``).
    z_crit_1gyr_zsolar : float, optional
        Asano et al. (2013) critical metallicity at 1 Gyr (default ``0.1``).
    stellar_dtm_floor : float, optional
        Stellar-ejecta dust-to-metals floor in ``(0, 1)`` (default ``0.15``).
    material_density_g_cm3 : float, optional
        Grain bulk density in :math:`\\mathrm{g\\,cm^{-3}}` (default ``3.3``).

    Returns
    -------
    CosmicDustLifecycleState
        Frozen dataclass capturing all dust lifecycle timescales and regime flags.
    """
    z_rel = _validate_positive(z_solar, "z_solar")
    tau_dest_gyr = sn_dust_destruction_time_gyr(
        m_ism_msun,
        sn_rate_yr_inv,
        m_cleared_msun=m_cleared_msun,
        efficiency_eps=efficiency_eps,
    )
    tau_dest_myr = _check_positive_result(
        tau_dest_gyr * MYR_PER_GYR,
        "tau_dest_myr",
    )
    tau_acc_myr = ism_grain_accretion_time_myr(
        z_rel,
        n_h_cm3=n_h_cold_cm3,
        temp_k=temp_cold_k,
        grain_radius_um=grain_radius_um,
        tau0_myr=tau0_myr,
    )
    z_crit = asano13_critical_metallicity_zsolar(
        star_formation_timescale_gyr,
        z_crit_1gyr_zsolar=z_crit_1gyr_zsolar,
    )
    eq_dtm = equilibrium_dust_to_metals_ratio(
        tau_acc_myr,
        tau_dest_myr,
        stellar_dtm_floor=stellar_dtm_floor,
    )
    tau_sput_gyr = thermal_sputtering_time_gyr(
        grain_radius_um,
        n_h_hot_cm3,
        temp_hot_k,
    )
    m_gr = grain_mass_g(
        grain_radius_um,
        material_density_g_cm3=material_density_g_cm3,
    )
    return CosmicDustLifecycleState(
        z_solar=z_rel,
        z_crit_zsolar=z_crit,
        tau_dest_gyr=tau_dest_gyr,
        tau_acc_myr=tau_acc_myr,
        equilibrium_dtm=eq_dtm,
        tau_sput_gyr=tau_sput_gyr,
        grain_mass_g=m_gr,
        is_accretion_dominated=tau_acc_myr < tau_dest_myr,
        is_above_critical_metallicity=z_rel >= z_crit,
    )
