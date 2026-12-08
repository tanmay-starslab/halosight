"""Pure-Python ram-pressure and tidal stripping physics utilities for HaloSight.

Zero-dependency, offline utilities implementing canonical environmental
stripping and satellite orbital-decay relations for galaxies and circumgalactic
halos moving through an intracluster or intragroup medium (ICM/IGM), without
requiring ``astropy`` or ``scipy``:

- **ICM ram pressure**:
  :math:`P_{\\mathrm{ram}} = \\rho_{\\mathrm{ICM}} v_{\\mathrm{rel}}^2` in CGS
  (:math:`\\mathrm{dyn\\,cm^{-2}}`), with a helper converting electron number
  density :math:`n_e` via :math:`\\rho_{\\mathrm{ICM}} = \\mu_e m_p n_e`.
- **Gunn & Gott (1972) disk restoring pressure & stripping radius**:
  Restoring gravitational force per unit area
  :math:`P_{\\mathrm{rest}} = 2\\pi G \\Sigma_\\star \\Sigma_{\\mathrm{gas}}`
  and exact closed-form stripping radius for concentric exponential stellar and
  gas disks, together with the retained gas mass fraction
  :math:`f_{\\mathrm{ret}} = 1 - (1 + r_{\\mathrm{strip}}/R_{\\mathrm{gas}})\\exp(-r_{\\mathrm{strip}}/R_{\\mathrm{gas}})`.
- **Jacobi / Hill tidal radius** (King 1962; Binney & Tremaine 2008):
  :math:`r_t = r_{\\mathrm{orbit}} [m_{\\mathrm{sat}} / (3 M_{\\mathrm{host}})]^{1/3}`
  for a Keplerian point-mass host and
  :math:`r_t = r_{\\mathrm{orbit}} [m_{\\mathrm{sat}} / (2 M_{\\mathrm{host}})]^{1/3}`
  for a singular isothermal sphere host.
- **Chandrasekhar dynamical friction inspiral timescale**
  (Chandrasekhar 1943; Binney & Tremaine 2008, Eq. 8.13):
  :math:`t_{\\mathrm{df}} = \\frac{1.17}{\\ln\\Lambda} \\frac{r_i^2 v_c}{G M_{\\mathrm{sat}}}`
  in Gyr.
- **McCarthy et al. (2008) spherical hot-halo ram-pressure stripping radius**:
  Stripping criterion
  :math:`P_{\\mathrm{ram}} > \\alpha_{\\mathrm{geom}} \\frac{G M(<r) \\rho_{\\mathrm{gas}}(r)}{r}`
  for a cored isothermal gas halo embedded in a truncated isothermal satellite
  potential.

All physical constants follow CODATA 2018 / SI 2019 and IAU 2012/2015
conventions, matching ``cgs_client.units`` and ``cgs_client.orbital_dynamics``.

References
----------
- Chandrasekhar, S. (1943), ApJ, 97, 255 (dynamical friction).
- King, I. (1962), AJ, 67, 471 (tidal radius of stellar systems).
- Gunn, J. E. & Gott, J. R., III (1972), ApJ, 176, 1 (ram-pressure stripping
  of disk galaxies in clusters).
- Binney, J. & Tremaine, S. (2008), *Galactic Dynamics*, 2nd ed., Princeton
  University Press (Eq. 8.13 dynamical friction; §8.3.1 / Eq. 8.91 Jacobi
  tidal radius).
- McCarthy, I. G., Frenk, C. S., Font, A. S., et al. (2008), MNRAS, 383, 593
  (ram-pressure stripping of hot gaseous halos in groups and clusters).
"""

from __future__ import annotations

from dataclasses import dataclass
import math
from typing import Any, Literal

__all__ = [
    "AU_CM",
    "DEFAULT_ALPHA_GEOM",
    "DEFAULT_COULOMB_LN",
    "DEFAULT_MU_E",
    "DYNAMICAL_FRICTION_PREFACTOR",
    "GM_SUN_CGS",
    "G_CGS",
    "G_KPC_KMS2_MSUN",
    "GYR_S",
    "KM_CM",
    "KPC_CM",
    "KPC_PER_KMS_TO_GYR",
    "MP_G",
    "MSUN_G",
    "MSUN_PER_PC2_TO_G_PER_CM2",
    "PC_CM",
    "StrippingResult",
    "TidalPotential",
    "disk_restoring_pressure_cgs",
    "dynamical_friction_timescale_gyr",
    "gunn_gott_stripping_radius_kpc",
    "halo_gas_stripping_radius_kpc",
    "jacobi_tidal_radius_kpc",
    "ram_pressure_cgs",
    "ram_pressure_from_number_density",
]

#: Newtonian gravitational constant [cm^3 g^-1 s^-2] (CODATA 2018).
G_CGS: float = 6.674_30e-8

#: Proton mass [g] (CODATA 2018).
MP_G: float = 1.672_621_923_69e-24

#: Exact astronomical unit [cm] (IAU 2012 Resolution B2).
AU_CM: float = 1.495_978_707e13

#: Parsec [cm] defined as (648000 / pi) au (IAU 2015 Resolution B2).
PC_CM: float = (648_000.0 / math.pi) * AU_CM

#: Kiloparsec [cm] (10^3 pc).
KPC_CM: float = 1.0e3 * PC_CM

#: Nominal solar mass parameter (GM)_sun^N [cm^3 s^-2] (IAU 2015 Resolution B3).
GM_SUN_CGS: float = 1.327_124_4e26

#: Nominal solar mass [g] from (GM)_sun^N / G.
MSUN_G: float = GM_SUN_CGS / G_CGS

#: Exact kilometer [cm].
KM_CM: float = 1.0e5

#: Exact gigayear [s] (10^9 Julian years of 365.25 * 86400 s, IAU).
GYR_S: float = 3.155_76e16

#: Gravitational constant G in kpc (km/s)^2 Msun^-1 (IAU 2015 / CODATA),
#: matching ``cgs_client.orbital_dynamics.G_KPC_KMS2_MSUN``.
G_KPC_KMS2_MSUN: float = GM_SUN_CGS / (KPC_CM * KM_CM * KM_CM)

#: Conversion factor from kpc / (km s^-1) to Gyr (~0.97779222168 Gyr).
KPC_PER_KMS_TO_GYR: float = (KPC_CM / KM_CM) / GYR_S

#: Surface-density conversion from Msun pc^-2 to g cm^-2 (~2.0885434e-4).
MSUN_PER_PC2_TO_G_PER_CM2: float = MSUN_G / (PC_CM * PC_CM)

#: Default mean molecular weight per free electron for fully ionized ICM plasma.
DEFAULT_MU_E: float = 1.17

#: Default Coulomb logarithm ln(Lambda) for satellite dynamical friction.
DEFAULT_COULOMB_LN: float = 3.0

#: Dimensionless prefactor in Binney & Tremaine (2008, Eq. 8.13) for circular
#: inspiral in a singular isothermal halo: 1 / (2 * 0.428) ~ 1.17.
DYNAMICAL_FRICTION_PREFACTOR: float = 1.17

#: Default geometric factor alpha in McCarthy et al. (2008) spherical halo
#: ram-pressure stripping criterion.
DEFAULT_ALPHA_GEOM: float = 2.0

#: Supported host potential models for the Jacobi / Hill tidal radius.
TidalPotential = Literal["point_mass", "isothermal"]

_VALID_POTENTIALS: tuple[str, ...] = ("point_mass", "isothermal")


@dataclass(frozen=True)
class StrippingResult:
    """Result of Gunn & Gott (1972) exponential-disk ram-pressure stripping.

    Attributes
    ----------
    r_strip_kpc:
        Stripping radius :math:`r_{\\mathrm{strip}} \\ge 0` [kpc]. Gas beyond
        :math:`r_{\\mathrm{strip}}` is stripped; ``0.0`` denotes complete
        stripping.
    retained_gas_fraction:
        Fraction of the total exponential disk gas mass retained inside
        :math:`r_{\\mathrm{strip}}`,
        :math:`f_{\\mathrm{ret}} = 1 - (1 + r_{\\mathrm{strip}} / R_{\\mathrm{gas}}) \\exp(-r_{\\mathrm{strip}} / R_{\\mathrm{gas}})`,
        bounded in :math:`[0, 1]`.
    stripped_gas_fraction:
        Fraction of total disk gas mass stripped, :math:`1 - f_{\\mathrm{ret}}`,
        bounded in :math:`[0, 1]`.
    central_restoring_pressure_cgs:
        Central disk restoring pressure
        :math:`P_{\\mathrm{rest},0} = 2\\pi G \\Sigma_{\\star,0} \\Sigma_{\\mathrm{gas},0}`
        [dyn cm^-2].
    p_ram_cgs:
        Applied ICM ram pressure :math:`P_{\\mathrm{ram}}` [dyn cm^-2].
    completely_stripped:
        ``True`` when :math:`P_{\\mathrm{ram}} \\ge P_{\\mathrm{rest},0}`
        (complete gas removal, :math:`r_{\\mathrm{strip}} = 0`).
    """

    r_strip_kpc: float
    retained_gas_fraction: float
    stripped_gas_fraction: float
    central_restoring_pressure_cgs: float
    p_ram_cgs: float
    completely_stripped: bool


def _is_bool_like(value: Any) -> bool:
    return isinstance(value, bool) or type(value).__name__ == "bool_"


def _validate_positive(value: Any, name: str) -> float:
    if _is_bool_like(value) or not isinstance(value, (int, float)):
        raise ValueError(f"{name} must be a finite real number, got {type(value).__name__}")
    out = float(value)
    if not math.isfinite(out):
        raise ValueError(f"{name} must be finite, got {value!r}")
    if out <= 0.0:
        raise ValueError(f"{name} must be strictly positive, got {value!r}")
    return out


# ---------------------------------------------------------------------------
# Ram pressure
# ---------------------------------------------------------------------------


def ram_pressure_cgs(rho_icm_g_cm3: float, v_rel_km_s: float) -> float:
    """ICM ram pressure :math:`P_{\\mathrm{ram}} = \\rho_{\\mathrm{ICM}} v_{\\mathrm{rel}}^2`.

    Parameters
    ----------
    rho_icm_g_cm3:
        Ambient ICM/IGM mass density :math:`\\rho_{\\mathrm{ICM}} > 0`
        [g cm^-3].
    v_rel_km_s:
        Relative galaxy-ICM speed :math:`v_{\\mathrm{rel}} > 0` [km s^-1].

    Returns
    -------
    float
        Ram pressure :math:`P_{\\mathrm{ram}}` [dyn cm^-2].

    References
    ----------
    Gunn, J. E. & Gott, J. R., III (1972), ApJ, 176, 1.
    """
    rho = _validate_positive(rho_icm_g_cm3, "rho_icm_g_cm3")
    v_kms = _validate_positive(v_rel_km_s, "v_rel_km_s")
    v_cms = v_kms * KM_CM
    return rho * v_cms * v_cms


def ram_pressure_from_number_density(
    n_e_cm3: float,
    v_rel_km_s: float,
    mu_e: float = DEFAULT_MU_E,
) -> float:
    """ICM ram pressure from free-electron number density :math:`n_e`.

    Converts :math:`n_e` to mass density via
    :math:`\\rho_{\\mathrm{ICM}} = \\mu_e m_p n_e` and evaluates
    :math:`P_{\\mathrm{ram}} = \\rho_{\\mathrm{ICM}} v_{\\mathrm{rel}}^2`.

    Parameters
    ----------
    n_e_cm3:
        ICM free-electron number density :math:`n_e > 0` [cm^-3].
    v_rel_km_s:
        Relative galaxy-ICM speed :math:`v_{\\mathrm{rel}} > 0` [km s^-1].
    mu_e:
        Mean molecular weight per free electron :math:`\\mu_e > 0`
        (default ``1.17`` for fully ionized solar-like ICM plasma).

    Returns
    -------
    float
        Ram pressure :math:`P_{\\mathrm{ram}}` [dyn cm^-2].
    """
    n_e = _validate_positive(n_e_cm3, "n_e_cm3")
    v_kms = _validate_positive(v_rel_km_s, "v_rel_km_s")
    mu = _validate_positive(mu_e, "mu_e")
    rho_icm = mu * MP_G * n_e
    return ram_pressure_cgs(rho_icm, v_kms)


# ---------------------------------------------------------------------------
# Gunn & Gott (1972) disk ram-pressure stripping
# ---------------------------------------------------------------------------


def disk_restoring_pressure_cgs(
    sigma_star_msun_pc2: float,
    sigma_gas_msun_pc2: float,
) -> float:
    """Gunn & Gott (1972) gravitational restoring pressure of a thin disk.

    Computes the restoring force per unit area anchoring the gas layer to the
    stellar disk:

    .. math::

        P_{\\mathrm{rest}} = 2\\pi G \\Sigma_\\star \\Sigma_{\\mathrm{gas}}

    Parameters
    ----------
    sigma_star_msun_pc2:
        Stellar surface mass density :math:`\\Sigma_\\star > 0` [Msun pc^-2].
    sigma_gas_msun_pc2:
        Gas surface mass density :math:`\\Sigma_{\\mathrm{gas}} > 0`
        [Msun pc^-2].

    Returns
    -------
    float
        Gravitational restoring pressure :math:`P_{\\mathrm{rest}}`
        [dyn cm^-2].

    References
    ----------
    Gunn, J. E. & Gott, J. R., III (1972), ApJ, 176, 1, Eq. 61.
    """
    sigma_star = _validate_positive(sigma_star_msun_pc2, "sigma_star_msun_pc2")
    sigma_gas = _validate_positive(sigma_gas_msun_pc2, "sigma_gas_msun_pc2")
    sigma_star_cgs = sigma_star * MSUN_PER_PC2_TO_G_PER_CM2
    sigma_gas_cgs = sigma_gas * MSUN_PER_PC2_TO_G_PER_CM2
    return 2.0 * math.pi * G_CGS * sigma_star_cgs * sigma_gas_cgs


def gunn_gott_stripping_radius_kpc(
    sigma_star_0_msun_pc2: float,
    sigma_gas_0_msun_pc2: float,
    r_star_kpc: float,
    r_gas_kpc: float,
    p_ram_cgs: float,
) -> StrippingResult:
    """Exact Gunn & Gott (1972) stripping radius for exponential stellar and gas disks.

    For concentric exponential disks
    :math:`\\Sigma_\\star(r) = \\Sigma_{\\star,0} \\exp(-r / R_\\star)` and
    :math:`\\Sigma_{\\mathrm{gas}}(r) = \\Sigma_{\\mathrm{gas},0} \\exp(-r / R_{\\mathrm{gas}})`,
    equating :math:`P_{\\mathrm{ram}} = 2\\pi G \\Sigma_\\star(r) \\Sigma_{\\mathrm{gas}}(r)`
    yields the closed-form stripping radius:

    .. math::

        r_{\\mathrm{strip}} = \\frac{R_\\star R_{\\mathrm{gas}}}{R_\\star + R_{\\mathrm{gas}}}
        \\ln\\!\\left(\\frac{2\\pi G \\Sigma_{\\star,0} \\Sigma_{\\mathrm{gas},0}}{P_{\\mathrm{ram}}}\\right)

    clamped to ``0.0`` when :math:`P_{\\mathrm{ram}} \\ge P_{\\mathrm{rest},0}`
    (complete stripping). The retained gas mass fraction within
    :math:`r_{\\mathrm{strip}}` is:

    .. math::

        f_{\\mathrm{ret}} = 1 - \\left(1 + \\frac{r_{\\mathrm{strip}}}{R_{\\mathrm{gas}}}\\right)
        \\exp\\!\\left(-\\frac{r_{\\mathrm{strip}}}{R_{\\mathrm{gas}}}\\right)

    Parameters
    ----------
    sigma_star_0_msun_pc2:
        Central stellar surface density :math:`\\Sigma_{\\star,0} > 0`
        [Msun pc^-2].
    sigma_gas_0_msun_pc2:
        Central gas surface density :math:`\\Sigma_{\\mathrm{gas},0} > 0`
        [Msun pc^-2].
    r_star_kpc:
        Exponential stellar disk scale length :math:`R_\\star > 0` [kpc].
    r_gas_kpc:
        Exponential gas disk scale length :math:`R_{\\mathrm{gas}} > 0` [kpc].
    p_ram_cgs:
        ICM ram pressure :math:`P_{\\mathrm{ram}} > 0` [dyn cm^-2].

    Returns
    -------
    StrippingResult
        Frozen dataclass containing ``r_strip_kpc``, ``retained_gas_fraction``,
        ``stripped_gas_fraction``, ``central_restoring_pressure_cgs``,
        ``p_ram_cgs``, and ``completely_stripped``.

    References
    ----------
    Gunn, J. E. & Gott, J. R., III (1972), ApJ, 176, 1.
    """
    sigma_star_0 = _validate_positive(sigma_star_0_msun_pc2, "sigma_star_0_msun_pc2")
    sigma_gas_0 = _validate_positive(sigma_gas_0_msun_pc2, "sigma_gas_0_msun_pc2")
    r_star = _validate_positive(r_star_kpc, "r_star_kpc")
    r_gas = _validate_positive(r_gas_kpc, "r_gas_kpc")
    p_ram = _validate_positive(p_ram_cgs, "p_ram_cgs")

    p_rest_0 = disk_restoring_pressure_cgs(sigma_star_0, sigma_gas_0)

    if p_ram >= p_rest_0:
        return StrippingResult(
            r_strip_kpc=0.0,
            retained_gas_fraction=0.0,
            stripped_gas_fraction=1.0,
            central_restoring_pressure_cgs=p_rest_0,
            p_ram_cgs=p_ram,
            completely_stripped=True,
        )

    r_eff = (r_star * r_gas) / (r_star + r_gas)
    r_strip = r_eff * math.log(p_rest_0 / p_ram)
    x = r_strip / r_gas

    # Use Taylor series for tiny x to avoid catastrophic cancellation in 1 - (1 + x) exp(-x).
    if x < 1.0e-4:
        f_ret = x * x * (0.5 - x / 3.0 + (x * x) / 8.0)
    else:
        f_ret = 1.0 - (1.0 + x) * math.exp(-x)

    f_ret = max(0.0, min(1.0, f_ret))
    f_strip = 1.0 - f_ret

    return StrippingResult(
        r_strip_kpc=r_strip,
        retained_gas_fraction=f_ret,
        stripped_gas_fraction=f_strip,
        central_restoring_pressure_cgs=p_rest_0,
        p_ram_cgs=p_ram,
        completely_stripped=False,
    )


# ---------------------------------------------------------------------------
# Tidal truncation & dynamical friction
# ---------------------------------------------------------------------------


def jacobi_tidal_radius_kpc(
    m_sat_msun: float,
    m_host_msun: float,
    r_orbit_kpc: float,
    potential: TidalPotential = "point_mass",
) -> float:
    """Jacobi / Hill tidal radius :math:`r_t` of a satellite on a circular orbit.

    For a satellite of mass :math:`m_{\\mathrm{sat}}` orbiting at radius
    :math:`r_{\\mathrm{orbit}}` inside a spherical host with enclosed mass
    :math:`M_{\\mathrm{host}} = M(<r_{\\mathrm{orbit}})`:

    - ``"point_mass"`` (Keplerian potential, :math:`\\mathrm{d}\\ln M / \\mathrm{d}\\ln r = 0`):
      :math:`r_t = r_{\\mathrm{orbit}} \\left(\\frac{m_{\\mathrm{sat}}}{3 M_{\\mathrm{host}}}\\right)^{1/3}`.
    - ``"isothermal"`` (singular isothermal sphere, :math:`\\mathrm{d}\\ln M / \\mathrm{d}\\ln r = 1`):
      :math:`r_t = r_{\\mathrm{orbit}} \\left(\\frac{m_{\\mathrm{sat}}}{2 M_{\\mathrm{host}}}\\right)^{1/3}`.

    Parameters
    ----------
    m_sat_msun:
        Satellite mass :math:`m_{\\mathrm{sat}} > 0` [Msun].
    m_host_msun:
        Host enclosed mass within ``r_orbit_kpc``, :math:`M_{\\mathrm{host}} > 0`
        [Msun].
    r_orbit_kpc:
        Orbital radius :math:`r_{\\mathrm{orbit}} > 0` [kpc].
    potential:
        Host potential model: ``"point_mass"`` (default) or ``"isothermal"``.

    Returns
    -------
    float
        Jacobi tidal radius :math:`r_t` [kpc].

    References
    ----------
    - King, I. (1962), AJ, 67, 471.
    - Binney, J. & Tremaine, S. (2008), *Galactic Dynamics*, 2nd ed., §8.3.1,
      Eq. 8.91.
    """
    m_sat = _validate_positive(m_sat_msun, "m_sat_msun")
    m_host = _validate_positive(m_host_msun, "m_host_msun")
    r_orbit = _validate_positive(r_orbit_kpc, "r_orbit_kpc")

    if potential == "point_mass":
        denominator = 3.0 * m_host
    elif potential == "isothermal":
        denominator = 2.0 * m_host
    else:
        raise ValueError(f"potential must be one of {_VALID_POTENTIALS!r}, got {potential!r}")

    return r_orbit * math.pow(m_sat / denominator, 1.0 / 3.0)


def dynamical_friction_timescale_gyr(
    r_init_kpc: float,
    v_circ_km_s: float,
    m_sat_msun: float,
    coulomb_ln_lambda: float = DEFAULT_COULOMB_LN,
) -> float:
    """Chandrasekhar dynamical friction inspiral timescale :math:`t_{\\mathrm{df}}` in Gyr.

    Implements Binney & Tremaine (2008, Eq. 8.13) for a satellite of mass
    :math:`M_{\\mathrm{sat}}` spiralling inward from a circular orbit of initial
    radius :math:`r_i` in a singular isothermal halo with circular velocity
    :math:`v_c`:

    .. math::

        t_{\\mathrm{df}} = \\frac{1.17}{\\ln\\Lambda} \\frac{r_i^2 v_c}{G M_{\\mathrm{sat}}}

    Parameters
    ----------
    r_init_kpc:
        Initial circular orbital radius :math:`r_i > 0` [kpc].
    v_circ_km_s:
        Host halo circular velocity :math:`v_c > 0` [km s^-1].
    m_sat_msun:
        Satellite mass :math:`M_{\\mathrm{sat}} > 0` [Msun].
    coulomb_ln_lambda:
        Coulomb logarithm :math:`\\ln\\Lambda > 0` (default ``3.0``).

    Returns
    -------
    float
        Dynamical friction inspiral timescale :math:`t_{\\mathrm{df}}` [Gyr].

    References
    ----------
    - Chandrasekhar, S. (1943), ApJ, 97, 255.
    - Binney, J. & Tremaine, S. (2008), *Galactic Dynamics*, 2nd ed., Eq. 8.13.
    """
    r_i = _validate_positive(r_init_kpc, "r_init_kpc")
    v_c = _validate_positive(v_circ_km_s, "v_circ_km_s")
    m_sat = _validate_positive(m_sat_msun, "m_sat_msun")
    ln_lambda = _validate_positive(coulomb_ln_lambda, "coulomb_ln_lambda")

    t_kpc_per_kms = (DYNAMICAL_FRICTION_PREFACTOR / ln_lambda) * (r_i * r_i * v_c) / (G_KPC_KMS2_MSUN * m_sat)
    return t_kpc_per_kms * KPC_PER_KMS_TO_GYR


# ---------------------------------------------------------------------------
# McCarthy et al. (2008) spherical hot-halo ram-pressure stripping
# ---------------------------------------------------------------------------


def _solve_unit_depressed_cubic(q: float) -> float:
    """Solve :math:`y^3 + y = q` for its unique positive real root (:math:`q > 0`).

    Uses Cardano's closed-form solution followed by Newton-Raphson polishing to
    achieve full IEEE-754 double precision across all scales.
    """
    half_q = 0.5 * q
    third = 1.0 / 3.0
    disc = math.hypot(half_q, third / math.sqrt(3.0))
    u = math.pow(half_q + disc, third)
    # Use v = -1 / (3 u) to avoid catastrophic cancellation in u + v.
    y = u - third / u

    for _ in range(3):
        f_val = y * (y * y + 1.0) - q
        df_val = 3.0 * y * y + 1.0
        step = f_val / df_val
        y -= step
        if abs(step) <= 1.0e-15 * y:
            break
    return y


def halo_gas_stripping_radius_kpc(
    m_sat_msun: float,
    v_circ_km_s: float,
    rho_gas_0_g_cm3: float,
    r_core_kpc: float,
    p_ram_cgs: float,
    alpha_geom: float = DEFAULT_ALPHA_GEOM,
) -> float:
    """McCarthy et al. (2008) ram-pressure stripping radius of a spherical hot gas halo.

    Evaluates the spherical halo stripping criterion:

    .. math::

        P_{\\mathrm{ram}} > \\alpha_{\\mathrm{geom}} \\frac{G M(<r) \\rho_{\\mathrm{gas}}(r)}{r}

    for a cored isothermal gas density profile
    :math:`\\rho_{\\mathrm{gas}}(r) = \\rho_{\\mathrm{gas},0} / [1 + (r / r_c)^2]`
    residing in a truncated singular isothermal satellite potential with
    enclosed gravitating mass
    :math:`M(<r) = \\min(v_c^2 r / G,\\; M_{\\mathrm{sat}})`.

    - If :math:`P_{\\mathrm{ram}} \\ge \\alpha_{\\mathrm{geom}} v_c^2 \\rho_{\\mathrm{gas},0}`,
      the entire halo is stripped and ``0.0`` is returned.
    - Inside the satellite truncation radius
      :math:`r_{\\mathrm{trunc}} = G M_{\\mathrm{sat}} / v_c^2`,
      :math:`G M(<r) / r = v_c^2` is constant, yielding the closed-form radius
      :math:`r_{\\mathrm{strip}} = r_c \\sqrt{\\alpha_{\\mathrm{geom}} v_c^2 \\rho_{\\mathrm{gas},0} / P_{\\mathrm{ram}} - 1}`.
    - Outside :math:`r_{\\mathrm{trunc}}`, :math:`M(<r) = M_{\\mathrm{sat}}` is
      constant and the balance equation reduces to the depressed cubic
      :math:`r^3 + r_c^2 r - \\alpha_{\\mathrm{geom}} G M_{\\mathrm{sat}} \\rho_{\\mathrm{gas},0} r_c^2 / P_{\\mathrm{ram}} = 0`.

    Parameters
    ----------
    m_sat_msun:
        Total satellite gravitating mass :math:`M_{\\mathrm{sat}} > 0` [Msun].
    v_circ_km_s:
        Satellite halo circular velocity :math:`v_c > 0` [km s^-1].
    rho_gas_0_g_cm3:
        Central hot-halo gas mass density :math:`\\rho_{\\mathrm{gas},0} > 0`
        [g cm^-3].
    r_core_kpc:
        Gas halo core radius :math:`r_c > 0` [kpc].
    p_ram_cgs:
        ICM ram pressure :math:`P_{\\mathrm{ram}} > 0` [dyn cm^-2].
    alpha_geom:
        Dimensionless geometric factor :math:`\\alpha_{\\mathrm{geom}} > 0`
        (default ``2.0``, McCarthy et al. 2008).

    Returns
    -------
    float
        Spherical hot-halo stripping radius :math:`r_{\\mathrm{strip}} \\ge 0`
        [kpc].

    References
    ----------
    McCarthy, I. G., Frenk, C. S., Font, A. S., et al. (2008), MNRAS, 383, 593,
    Eqs. 3–4.
    """
    m_sat = _validate_positive(m_sat_msun, "m_sat_msun")
    v_c = _validate_positive(v_circ_km_s, "v_circ_km_s")
    rho_0 = _validate_positive(rho_gas_0_g_cm3, "rho_gas_0_g_cm3")
    r_c = _validate_positive(r_core_kpc, "r_core_kpc")
    p_ram = _validate_positive(p_ram_cgs, "p_ram_cgs")
    alpha = _validate_positive(alpha_geom, "alpha_geom")

    v_cms = v_c * KM_CM
    p_rest_0 = alpha * v_cms * v_cms * rho_0

    if p_ram >= p_rest_0:
        return 0.0

    # Truncation radius where SIS enclosed mass reaches M_sat: r_trunc = G M_sat / v_c^2 [kpc].
    r_trunc_kpc = (G_KPC_KMS2_MSUN * m_sat) / (v_c * v_c)
    p_rest_trunc = p_rest_0 / (1.0 + (r_trunc_kpc / r_c) ** 2)

    if p_ram >= p_rest_trunc:
        return r_c * math.sqrt((p_rest_0 / p_ram) - 1.0)

    # Outer regime (r > r_trunc_kpc): M(<r) = M_sat.
    # Letting y = r / r_c, the balance equation becomes y^3 + y = q_dimless where
    # q_dimless = (alpha * G M_sat * rho_0) / (p_ram * r_c).
    q_dimless = (alpha * GM_SUN_CGS * m_sat * rho_0) / (p_ram * r_c * KPC_CM)
    return r_c * _solve_unit_depressed_cubic(q_dimless)
