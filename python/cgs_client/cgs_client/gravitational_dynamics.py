"""Pure-Python gravitational dynamics, instability, relaxation, and accretion utilities.

Zero-dependency, offline utilities implementing canonical analytical relations
for self-gravitating astrophysical fluids and stellar systems without requiring
``astropy`` or ``scipy``:

* **Jeans gravitational instability & free-fall collapse** (Jeans 1902, Phil.
  Trans. R. Soc. A, 199, 1; Binney & Tremaine 2008, *Galactic Dynamics*, 2nd
  ed., §§5.1–5.2): Jeans length :math:`\\lambda_J = c_s \\sqrt{\\pi / (G \\rho)}`,
  Jeans mass :math:`M_J = (\\pi / 6) \\rho \\lambda_J^3`, and spherical
  pressureless free-fall time :math:`t_{\\mathrm{ff}} = \\sqrt{3\\pi / (32 G \\rho)}`.
* **Toomre axisymmetric disk stability** (Toomre 1964, ApJ, 139, 1217; Binney
  & Tremaine 2008, Eqs. 6.70–6.71): gaseous disk stability parameter
  :math:`Q_{\\mathrm{gas}} = c_s \\kappa / (\\pi G \\Sigma_{\\mathrm{gas}})` and
  collisionless stellar disk stability parameter
  :math:`Q_\\star = \\sigma_r \\kappa / (3.36 G \\Sigma_\\star)`.
* **Two-body collisional relaxation** (Spitzer 1987, *Dynamical Evolution of
  Globular Clusters*; Binney & Tremaine 2008, Eq. 1.38):
  :math:`t_{\\mathrm{relax}} \\approx \\frac{N}{8 \\ln(\\gamma N)} t_{\\mathrm{cross}}`.
* **Bondi-Hoyle-Lyttleton spherical & wind accretion** (Hoyle & Lyttleton 1939;
  Bondi & Hoyle 1944, MNRAS, 104, 273; Bondi 1952, MNRAS, 112, 195):
  gravitational capture radius :math:`R_{\\mathrm{BHL}} = 2 G M / (c_s^2 + v_{\\mathrm{rel}}^2)`
  and accretion rate
  :math:`\\dot{M}_{\\mathrm{BHL}} = 4\\pi \\lambda_B G^2 M^2 \\rho / (c_s^2 + v_{\\mathrm{rel}}^2)^{3/2}`.

All physical constants follow CODATA 2018 / SI 2019 CGS values and IAU
2012/2015 astronomical length, time, and nominal solar-mass definitions,
consistent with ``cgs_client.units`` and ``cgs_client.cloud_survival``.

References
----------
- Jeans, J. H. (1902), Phil. Trans. R. Soc. Lond. A, 199, 1.
- Hoyle, F., & Lyttleton, R. A. (1939), Proc. Cambridge Philos. Soc., 35, 405.
- Bondi, H., & Hoyle, F. (1944), MNRAS, 104, 273.
- Bondi, H. (1952), MNRAS, 112, 195.
- Toomre, A. (1964), ApJ, 139, 1217.
- Spitzer, L. (1987), *Dynamical Evolution of Globular Clusters*, Princeton
  University Press.
- Binney, J., & Tremaine, S. (2008), *Galactic Dynamics*, 2nd ed., Princeton
  University Press.
"""

from __future__ import annotations

import math
from dataclasses import dataclass
from typing import Any

__all__ = [
    "AU_CM",
    "BONDI_LAMBDA_ADIABATIC_5_3",
    "BONDI_LAMBDA_ISOTHERMAL",
    "DEFAULT_COULOMB_GAMMA",
    "G_CGS",
    "GM_SUN_CGS",
    "GYR_S",
    "JULIAN_YEAR_S",
    "KM_CM",
    "KPC_CM",
    "MSUN_G",
    "MSUN_PC2_TO_G_CM2",
    "MYR_PER_GYR",
    "MYR_S",
    "PC_CM",
    "TOOMRE_STELLAR_FACTOR",
    "BondiHoyleState",
    "JeansAnalysis",
    "ToomreStability",
    "analyze_bondi_hoyle_accretion",
    "analyze_jeans_instability",
    "assess_toomre_gas_stability",
    "assess_toomre_stellar_stability",
    "bondi_hoyle_accretion_rate_msun_yr",
    "bondi_hoyle_radius_pc",
    "free_fall_time_myr",
    "jeans_length_pc",
    "jeans_mass_msun",
    "toomre_q_gas",
    "toomre_q_stars",
    "two_body_relaxation_time_gyr",
]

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

#: Exact Julian year [s] (365.25 * 86400 s, IAU).
JULIAN_YEAR_S: float = 31_557_600.0

#: Exact megayear [s] (10^6 Julian years).
MYR_S: float = 1.0e6 * JULIAN_YEAR_S

#: Exact gigayear [s] (10^9 Julian years).
GYR_S: float = 1.0e9 * JULIAN_YEAR_S

#: Megayears per gigayear.
MYR_PER_GYR: float = 1.0e3

#: Surface mass density conversion factor from Msun pc^-2 to g cm^-2.
MSUN_PC2_TO_G_CM2: float = MSUN_G / (PC_CM * PC_CM)

#: Dimensionless denominator constant in Toomre (1964) stellar disk stability criterion.
TOOMRE_STELLAR_FACTOR: float = 3.36

#: Default Coulomb logarithm argument prefactor gamma for equal-mass systems
#: (Giersz & Heggie 1994; Binney & Tremaine 2008, §1.2.1).
DEFAULT_COULOMB_GAMMA: float = 0.11

#: Dimensionless Bondi (1952) accretion eigenvalue for isothermal gas (gamma = 1):
#: lambda_B = exp(3/2) / 4 ~ 1.1204222676.
BONDI_LAMBDA_ISOTHERMAL: float = math.exp(1.5) / 4.0

#: Dimensionless Bondi (1952) accretion eigenvalue for monatomic adiabatic gas (gamma = 5/3).
BONDI_LAMBDA_ADIABATIC_5_3: float = 0.25


# ---------------------------------------------------------------------------
# Input & numerical validation helpers
# ---------------------------------------------------------------------------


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


def _validate_int_at_least(value: Any, name: str, minimum: int) -> int:
    if _is_bool_like(value) or not isinstance(value, int):
        raise ValueError(f"{name} must be an integer >= {minimum}, got {type(value).__name__}")
    if value < minimum:
        raise ValueError(f"{name} must be >= {minimum}, got {value!r}")
    return value


def _require_finite_positive_result(value: float, context: str) -> float:
    if not math.isfinite(value) or value <= 0.0:
        raise OverflowError(f"{context} produced a non-finite or underflowed result: {value!r}")
    return value


# ---------------------------------------------------------------------------
# Frozen result dataclasses
# ---------------------------------------------------------------------------


@dataclass(frozen=True)
class JeansAnalysis:
    """Summary of Jeans gravitational instability scales for a uniform medium.

    Attributes
    ----------
    sound_speed_km_s : float
        Isothermal or adiabatic gas sound speed :math:`c_s` [:math:`\\mathrm{km\\,s^{-1}}`].
    rho_g_cm3 : float
        Mass density :math:`\\rho` [:math:`\\mathrm{g\\,cm^{-3}}`].
    jeans_length_pc : float
        Jeans wavelength :math:`\\lambda_J` [pc].
    jeans_mass_msun : float
        Jeans mass :math:`M_J = (\\pi / 6) \\rho \\lambda_J^3` [:math:`M_\\odot`].
    free_fall_time_myr : float
        Spherical free-fall collapse timescale :math:`t_{\\mathrm{ff}}` [Myr].
    """

    sound_speed_km_s: float
    rho_g_cm3: float
    jeans_length_pc: float
    jeans_mass_msun: float
    free_fall_time_myr: float

    def __post_init__(self) -> None:
        _validate_positive(self.sound_speed_km_s, "sound_speed_km_s")
        _validate_positive(self.rho_g_cm3, "rho_g_cm3")
        _validate_positive(self.jeans_length_pc, "jeans_length_pc")
        _validate_positive(self.jeans_mass_msun, "jeans_mass_msun")
        _validate_positive(self.free_fall_time_myr, "free_fall_time_myr")


@dataclass(frozen=True)
class ToomreStability:
    """Toomre (1964) local axisymmetric disk gravitational stability assessment.

    Attributes
    ----------
    q_value : float
        Dimensionless Toomre stability parameter :math:`Q > 0`.
    component : str
        Disk component identifier (``"gas"`` or ``"stars"``).
    is_unstable : bool
        ``True`` when :math:`Q < 1` (locally unstable to axisymmetric collapse).
    """

    q_value: float
    component: str
    is_unstable: bool

    def __post_init__(self) -> None:
        _validate_positive(self.q_value, "q_value")
        if self.component not in ("gas", "stars"):
            raise ValueError(f"component must be 'gas' or 'stars', got {self.component!r}")
        if not isinstance(self.is_unstable, bool):
            raise ValueError(f"is_unstable must be a bool, got {type(self.is_unstable).__name__}")


@dataclass(frozen=True)
class BondiHoyleState:
    """Bondi-Hoyle-Lyttleton gravitational capture radius and accretion rate.

    Attributes
    ----------
    mass_msun : float
        Accretor mass :math:`M` [:math:`M_\\odot`].
    rho_g_cm3 : float
        Ambient gas mass density :math:`\\rho` [:math:`\\mathrm{g\\,cm^{-3}}`].
    sound_speed_km_s : float
        Ambient gas sound speed :math:`c_s` [:math:`\\mathrm{km\\,s^{-1}}`].
    v_rel_km_s : float
        Relative speed between accretor and ambient medium :math:`v_{\\mathrm{rel}}`
        [:math:`\\mathrm{km\\,s^{-1}}`].
    lambda_bondi : float
        Dimensionless Bondi accretion eigenvalue :math:`\\lambda_B > 0`.
    bondi_hoyle_radius_pc : float
        Bondi-Hoyle-Lyttleton radius :math:`R_{\\mathrm{BHL}}` [pc].
    accretion_rate_msun_yr : float
        Mass accretion rate :math:`\\dot{M}_{\\mathrm{BHL}}` [:math:`M_\\odot\\,\\mathrm{yr}^{-1}`].
    """

    mass_msun: float
    rho_g_cm3: float
    sound_speed_km_s: float
    v_rel_km_s: float
    lambda_bondi: float
    bondi_hoyle_radius_pc: float
    accretion_rate_msun_yr: float

    def __post_init__(self) -> None:
        _validate_positive(self.mass_msun, "mass_msun")
        _validate_positive(self.rho_g_cm3, "rho_g_cm3")
        _validate_positive(self.sound_speed_km_s, "sound_speed_km_s")
        _validate_non_negative(self.v_rel_km_s, "v_rel_km_s")
        _validate_positive(self.lambda_bondi, "lambda_bondi")
        _validate_positive(self.bondi_hoyle_radius_pc, "bondi_hoyle_radius_pc")
        _validate_positive(self.accretion_rate_msun_yr, "accretion_rate_msun_yr")


# ---------------------------------------------------------------------------
# Jeans instability & free-fall collapse (Jeans 1902; Binney & Tremaine 2008)
# ---------------------------------------------------------------------------


def jeans_length_pc(sound_speed_km_s: float, rho_g_cm3: float) -> float:
    """Jeans gravitational instability wavelength :math:`\\lambda_J` in parsecs.

    Implements Jeans (1902, Phil. Trans. R. Soc. Lond. A, 199, 1) and Binney &
    Tremaine (2008, Eq. 5.23) for a uniform, self-gravitating fluid:

    .. math::
        \\lambda_J = c_s \\sqrt{\\frac{\\pi}{G \\rho}}

    Perturbations with wavelength :math:`\\lambda > \\lambda_J` are
    gravitationally unstable to collapse.

    Parameters
    ----------
    sound_speed_km_s : float
        Gas sound speed :math:`c_s > 0` [:math:`\\mathrm{km\\,s^{-1}}`].
    rho_g_cm3 : float
        Gas mass density :math:`\\rho > 0` [:math:`\\mathrm{g\\,cm^{-3}}`].

    Returns
    -------
    float
        Jeans length :math:`\\lambda_J` [pc].
    """
    cs_kms = _validate_positive(sound_speed_km_s, "sound_speed_km_s")
    rho = _validate_positive(rho_g_cm3, "rho_g_cm3")

    cs_cm_s = cs_kms * KM_CM
    inv_sqrt_grho = math.sqrt(math.pi / G_CGS) / math.sqrt(rho)
    lambda_pc = (cs_cm_s / PC_CM) * inv_sqrt_grho
    return _require_finite_positive_result(lambda_pc, "jeans_length_pc")


def jeans_mass_msun(sound_speed_km_s: float, rho_g_cm3: float) -> float:
    """Jeans gravitational instability mass :math:`M_J` in solar masses.

    Defined as the mass of a uniform sphere of diameter :math:`\\lambda_J`
    (Jeans 1902; Binney & Tremaine 2008, §5.2):

    .. math::
        M_J = \\frac{\\pi}{6} \\rho \\lambda_J^3
            = \\frac{\\pi^{5/2}}{6} \\frac{c_s^3}{G^{3/2} \\rho^{1/2}}

    Parameters
    ----------
    sound_speed_km_s : float
        Gas sound speed :math:`c_s > 0` [:math:`\\mathrm{km\\,s^{-1}}`].
    rho_g_cm3 : float
        Gas mass density :math:`\\rho > 0` [:math:`\\mathrm{g\\,cm^{-3}}`].

    Returns
    -------
    float
        Jeans mass :math:`M_J` [:math:`M_\\odot`].
    """
    cs_kms = _validate_positive(sound_speed_km_s, "sound_speed_km_s")
    rho = _validate_positive(rho_g_cm3, "rho_g_cm3")

    lambda_cm = jeans_length_pc(cs_kms, rho) * PC_CM
    mass_g = (math.pi / 6.0) * rho * (lambda_cm * lambda_cm * lambda_cm)
    mass_msun = mass_g / MSUN_G
    return _require_finite_positive_result(mass_msun, "jeans_mass_msun")


def free_fall_time_myr(rho_g_cm3: float) -> float:
    """Spherical pressureless free-fall collapse time :math:`t_{\\mathrm{ff}}` in Myr.

    Implements the homologous collapse time of a uniform, initially static
    pressureless sphere (Binney & Tremaine 2008, Eq. 5.38):

    .. math::
        t_{\\mathrm{ff}} = \\sqrt{\\frac{3 \\pi}{32 G \\rho}}

    Parameters
    ----------
    rho_g_cm3 : float
        Initial mass density :math:`\\rho > 0` [:math:`\\mathrm{g\\,cm^{-3}}`].

    Returns
    -------
    float
        Free-fall collapse time :math:`t_{\\mathrm{ff}}` [Myr].
    """
    rho = _validate_positive(rho_g_cm3, "rho_g_cm3")
    t_ff_s = math.sqrt((3.0 * math.pi) / (32.0 * G_CGS)) / math.sqrt(rho)
    t_ff_myr = t_ff_s / MYR_S
    return _require_finite_positive_result(t_ff_myr, "free_fall_time_myr")


def analyze_jeans_instability(sound_speed_km_s: float, rho_g_cm3: float) -> JeansAnalysis:
    """Compute a complete :class:`JeansAnalysis` bundle for a uniform medium.

    Parameters
    ----------
    sound_speed_km_s : float
        Gas sound speed :math:`c_s > 0` [:math:`\\mathrm{km\\,s^{-1}}`].
    rho_g_cm3 : float
        Gas mass density :math:`\\rho > 0` [:math:`\\mathrm{g\\,cm^{-3}}`].

    Returns
    -------
    JeansAnalysis
        Frozen summary containing ``jeans_length_pc``, ``jeans_mass_msun``, and
        ``free_fall_time_myr``.
    """
    cs_kms = _validate_positive(sound_speed_km_s, "sound_speed_km_s")
    rho = _validate_positive(rho_g_cm3, "rho_g_cm3")
    return JeansAnalysis(
        sound_speed_km_s=cs_kms,
        rho_g_cm3=rho,
        jeans_length_pc=jeans_length_pc(cs_kms, rho),
        jeans_mass_msun=jeans_mass_msun(cs_kms, rho),
        free_fall_time_myr=free_fall_time_myr(rho),
    )


# ---------------------------------------------------------------------------
# Toomre disk stability (Toomre 1964; Binney & Tremaine 2008)
# ---------------------------------------------------------------------------


def toomre_q_gas(
    sound_speed_km_s: float,
    epicyclic_kappa_km_s_kpc: float,
    sigma_gas_msun_pc2: float,
) -> float:
    """Toomre (1964) gaseous disk stability parameter :math:`Q_{\\mathrm{gas}}`.

    Implements Toomre (1964, ApJ, 139, 1217) and Binney & Tremaine (2008,
    Eq. 6.71) for an infinitesimally thin, rotating gaseous disk:

    .. math::
        Q_{\\mathrm{gas}} = \\frac{c_s \\kappa}{\\pi G \\Sigma_{\\mathrm{gas}}}

    Values :math:`Q_{\\mathrm{gas}} < 1` indicate local axisymmetric
    gravitational instability.

    Parameters
    ----------
    sound_speed_km_s : float
        Effective gas sound speed :math:`c_s > 0` [:math:`\\mathrm{km\\,s^{-1}}`].
    epicyclic_kappa_km_s_kpc : float
        Radial epicyclic frequency :math:`\\kappa > 0` [:math:`\\mathrm{km\\,s^{-1}\\,kpc^{-1}}`].
    sigma_gas_msun_pc2 : float
        Gas surface mass density :math:`\\Sigma_{\\mathrm{gas}} > 0`
        [:math:`M_\\odot\\,\\mathrm{pc}^{-2}`].

    Returns
    -------
    float
        Dimensionless Toomre parameter :math:`Q_{\\mathrm{gas}} > 0`.
    """
    cs_kms = _validate_positive(sound_speed_km_s, "sound_speed_km_s")
    kappa = _validate_positive(epicyclic_kappa_km_s_kpc, "epicyclic_kappa_km_s_kpc")
    sigma_gas = _validate_positive(sigma_gas_msun_pc2, "sigma_gas_msun_pc2")

    cs_cm_s = cs_kms * KM_CM
    kappa_s_inv = (kappa * KM_CM) / KPC_CM
    sigma_cgs = sigma_gas * MSUN_PC2_TO_G_CM2

    denom = math.pi * G_CGS * sigma_cgs
    if not math.isfinite(denom) or denom <= 0.0:
        raise OverflowError("toomre_q_gas denominator out of float range")

    q_val = (cs_cm_s * kappa_s_inv) / denom
    return _require_finite_positive_result(q_val, "toomre_q_gas")


def toomre_q_stars(
    sigma_r_km_s: float,
    epicyclic_kappa_km_s_kpc: float,
    sigma_star_msun_pc2: float,
) -> float:
    """Toomre (1964) stellar disk stability parameter :math:`Q_\\star`.

    Implements Toomre (1964, ApJ, 139, 1217) and Binney & Tremaine (2008,
    Eq. 6.70) for a razor-thin, collisionless stellar disk with a Schwarzschild
    radial velocity distribution:

    .. math::
        Q_\\star = \\frac{\\sigma_r \\kappa}{3.36 G \\Sigma_\\star}

    Values :math:`Q_\\star < 1` indicate local axisymmetric gravitational
    instability.

    Parameters
    ----------
    sigma_r_km_s : float
        Stellar radial velocity dispersion :math:`\\sigma_r > 0`
        [:math:`\\mathrm{km\\,s^{-1}}`].
    epicyclic_kappa_km_s_kpc : float
        Radial epicyclic frequency :math:`\\kappa > 0` [:math:`\\mathrm{km\\,s^{-1}\\,kpc^{-1}}`].
    sigma_star_msun_pc2 : float
        Stellar surface mass density :math:`\\Sigma_\\star > 0`
        [:math:`M_\\odot\\,\\mathrm{pc}^{-2}`].

    Returns
    -------
    float
        Dimensionless Toomre parameter :math:`Q_\\star > 0`.
    """
    sigma_r = _validate_positive(sigma_r_km_s, "sigma_r_km_s")
    kappa = _validate_positive(epicyclic_kappa_km_s_kpc, "epicyclic_kappa_km_s_kpc")
    sigma_star = _validate_positive(sigma_star_msun_pc2, "sigma_star_msun_pc2")

    sigma_r_cm_s = sigma_r * KM_CM
    kappa_s_inv = (kappa * KM_CM) / KPC_CM
    sigma_cgs = sigma_star * MSUN_PC2_TO_G_CM2

    denom = TOOMRE_STELLAR_FACTOR * G_CGS * sigma_cgs
    if not math.isfinite(denom) or denom <= 0.0:
        raise OverflowError("toomre_q_stars denominator out of float range")

    q_val = (sigma_r_cm_s * kappa_s_inv) / denom
    return _require_finite_positive_result(q_val, "toomre_q_stars")


def assess_toomre_gas_stability(
    sound_speed_km_s: float,
    epicyclic_kappa_km_s_kpc: float,
    sigma_gas_msun_pc2: float,
) -> ToomreStability:
    """Evaluate gaseous disk Toomre stability and return a :class:`ToomreStability`."""
    q_val = toomre_q_gas(sound_speed_km_s, epicyclic_kappa_km_s_kpc, sigma_gas_msun_pc2)
    return ToomreStability(q_value=q_val, component="gas", is_unstable=q_val < 1.0)


def assess_toomre_stellar_stability(
    sigma_r_km_s: float,
    epicyclic_kappa_km_s_kpc: float,
    sigma_star_msun_pc2: float,
) -> ToomreStability:
    """Evaluate stellar disk Toomre stability and return a :class:`ToomreStability`."""
    q_val = toomre_q_stars(sigma_r_km_s, epicyclic_kappa_km_s_kpc, sigma_star_msun_pc2)
    return ToomreStability(q_value=q_val, component="stars", is_unstable=q_val < 1.0)


# ---------------------------------------------------------------------------
# Two-body collisional relaxation (Spitzer 1987; Binney & Tremaine 2008)
# ---------------------------------------------------------------------------


def two_body_relaxation_time_gyr(
    n_stars: int,
    crossing_time_myr: float,
    coulomb_gamma: float = DEFAULT_COULOMB_GAMMA,
) -> float:
    """Two-body collisional relaxation time :math:`t_{\\mathrm{relax}}` in Gyr.

    Implements Binney & Tremaine (2008, Eq. 1.38) and Spitzer (1987) for an
    :math:`N`-body self-gravitating stellar system:

    .. math::
        t_{\\mathrm{relax}} \\approx \\frac{N}{8 \\ln(\\gamma N)} t_{\\mathrm{cross}}

    Parameters
    ----------
    n_stars : int
        Number of stars :math:`N \\ge 2` (strict integer; booleans rejected).
    crossing_time_myr : float
        Dynamical crossing time :math:`t_{\\mathrm{cross}} > 0` [Myr].
    coulomb_gamma : float, optional
        Dimensionless Coulomb logarithm prefactor :math:`\\gamma > 0` such that
        :math:`\\gamma N > 1` (default ``0.11`` for equal-mass systems,
        Giersz & Heggie 1994; Binney & Tremaine 2008).

    Returns
    -------
    float
        Two-body relaxation timescale :math:`t_{\\mathrm{relax}}` [Gyr].
    """
    n = _validate_int_at_least(n_stars, "n_stars", 2)
    t_cross_myr = _validate_positive(crossing_time_myr, "crossing_time_myr")
    gamma = _validate_positive(coulomb_gamma, "coulomb_gamma")

    coulomb_arg = gamma * float(n)
    if not math.isfinite(coulomb_arg) or coulomb_arg <= 1.0:
        raise ValueError(
            f"coulomb_gamma * n_stars must be strictly greater than 1.0 so ln(gamma * N) > 0, got {coulomb_arg!r}"
        )

    ln_lambda = math.log(coulomb_arg)
    t_cross_gyr = t_cross_myr / MYR_PER_GYR
    t_relax_gyr = (float(n) / (8.0 * ln_lambda)) * t_cross_gyr
    return _require_finite_positive_result(t_relax_gyr, "two_body_relaxation_time_gyr")


# ---------------------------------------------------------------------------
# Bondi-Hoyle-Lyttleton accretion (Bondi & Hoyle 1944; Bondi 1952)
# ---------------------------------------------------------------------------


def bondi_hoyle_radius_pc(
    mass_msun: float,
    sound_speed_km_s: float,
    v_rel_km_s: float = 0.0,
) -> float:
    """Bondi-Hoyle-Lyttleton gravitational capture radius :math:`R_{\\mathrm{BHL}}` in pc.

    Implements Bondi (1952, MNRAS, 112, 195) and Bondi & Hoyle (1944, MNRAS,
    104, 273) interpolating between spherical Bondi accretion
    (:math:`v_{\\mathrm{rel}} = 0`) and supersonic Hoyle-Lyttleton wind
    accretion (:math:`v_{\\mathrm{rel}} \\gg c_s`):

    .. math::
        R_{\\mathrm{BHL}} = \\frac{2 G M}{c_s^2 + v_{\\mathrm{rel}}^2}

    Parameters
    ----------
    mass_msun : float
        Accretor mass :math:`M > 0` [:math:`M_\\odot`].
    sound_speed_km_s : float
        Ambient gas sound speed :math:`c_s > 0` [:math:`\\mathrm{km\\,s^{-1}}`].
    v_rel_km_s : float, optional
        Relative speed between accretor and ambient medium
        :math:`v_{\\mathrm{rel}} \\ge 0` [:math:`\\mathrm{km\\,s^{-1}}`]
        (default ``0.0``).

    Returns
    -------
    float
        Bondi-Hoyle-Lyttleton radius :math:`R_{\\mathrm{BHL}}` [pc].
    """
    mass = _validate_positive(mass_msun, "mass_msun")
    cs = _validate_positive(sound_speed_km_s, "sound_speed_km_s")
    v_rel = _validate_non_negative(v_rel_km_s, "v_rel_km_s")

    v_eff_cm_s = math.hypot(cs, v_rel) * KM_CM
    gm_cgs = mass * GM_SUN_CGS
    r_bhl_cm = (2.0 * gm_cgs) / (v_eff_cm_s * v_eff_cm_s)
    r_bhl_pc = r_bhl_cm / PC_CM
    return _require_finite_positive_result(r_bhl_pc, "bondi_hoyle_radius_pc")


def bondi_hoyle_accretion_rate_msun_yr(
    mass_msun: float,
    rho_g_cm3: float,
    sound_speed_km_s: float,
    v_rel_km_s: float = 0.0,
    lambda_bondi: float = BONDI_LAMBDA_ISOTHERMAL,
) -> float:
    """Bondi-Hoyle-Lyttleton accretion rate :math:`\\dot{M}_{\\mathrm{BHL}}` in :math:`M_\\odot\\,\\mathrm{yr}^{-1}`.

    Implements the Bondi (1952, MNRAS, 112, 195) interpolation formula:

    .. math::
        \\dot{M}_{\\mathrm{BHL}} = \\frac{4 \\pi \\lambda_B G^2 M^2 \\rho}
                                      {(c_s^2 + v_{\\mathrm{rel}}^2)^{3/2}}

    with default isothermal (:math:`\\gamma = 1`) accretion eigenvalue
    :math:`\\lambda_B = e^{3/2} / 4 \\approx 1.12042`.

    Parameters
    ----------
    mass_msun : float
        Accretor mass :math:`M > 0` [:math:`M_\\odot`].
    rho_g_cm3 : float
        Ambient gas mass density :math:`\\rho > 0` [:math:`\\mathrm{g\\,cm^{-3}}`].
    sound_speed_km_s : float
        Ambient gas sound speed :math:`c_s > 0` [:math:`\\mathrm{km\\,s^{-1}}`].
    v_rel_km_s : float, optional
        Relative speed :math:`v_{\\mathrm{rel}} \\ge 0`
        [:math:`\\mathrm{km\\,s^{-1}}`] (default ``0.0``).
    lambda_bondi : float, optional
        Dimensionless Bondi accretion eigenvalue :math:`\\lambda_B > 0`
        (default ``BONDI_LAMBDA_ISOTHERMAL``, :math:`e^{3/2}/4 \\approx 1.12042`).

    Returns
    -------
    float
        Mass accretion rate :math:`\\dot{M}_{\\mathrm{BHL}}`
        [:math:`M_\\odot\\,\\mathrm{yr}^{-1}`].
    """
    mass = _validate_positive(mass_msun, "mass_msun")
    rho = _validate_positive(rho_g_cm3, "rho_g_cm3")
    cs = _validate_positive(sound_speed_km_s, "sound_speed_km_s")
    v_rel = _validate_non_negative(v_rel_km_s, "v_rel_km_s")
    lam = _validate_positive(lambda_bondi, "lambda_bondi")

    v_eff_cm_s = math.hypot(cs, v_rel) * KM_CM
    gm_cgs = mass * GM_SUN_CGS
    # Evaluate as (4 pi lambda_B) * (GM / v_eff)^2 * (rho / v_eff) * (yr / Msun)
    # to prevent premature intermediate overflow at large black-hole masses.
    gm_over_v = gm_cgs / v_eff_cm_s
    mdot_g_s = (4.0 * math.pi * lam) * (gm_over_v * gm_over_v) * (rho / v_eff_cm_s)
    mdot_msun_yr = mdot_g_s * (JULIAN_YEAR_S / MSUN_G)
    return _require_finite_positive_result(mdot_msun_yr, "bondi_hoyle_accretion_rate_msun_yr")


def analyze_bondi_hoyle_accretion(
    mass_msun: float,
    rho_g_cm3: float,
    sound_speed_km_s: float,
    v_rel_km_s: float = 0.0,
    lambda_bondi: float = BONDI_LAMBDA_ISOTHERMAL,
) -> BondiHoyleState:
    """Compute a complete :class:`BondiHoyleState` bundle for an accretor.

    Parameters
    ----------
    mass_msun : float
        Accretor mass :math:`M > 0` [:math:`M_\\odot`].
    rho_g_cm3 : float
        Ambient gas mass density :math:`\\rho > 0` [:math:`\\mathrm{g\\,cm^{-3}}`].
    sound_speed_km_s : float
        Ambient gas sound speed :math:`c_s > 0` [:math:`\\mathrm{km\\,s^{-1}}`].
    v_rel_km_s : float, optional
        Relative speed :math:`v_{\\mathrm{rel}} \\ge 0` [:math:`\\mathrm{km\\,s^{-1}}`].
    lambda_bondi : float, optional
        Dimensionless Bondi accretion eigenvalue :math:`\\lambda_B > 0`.

    Returns
    -------
    BondiHoyleState
        Frozen summary containing ``bondi_hoyle_radius_pc`` and
        ``accretion_rate_msun_yr``.
    """
    mass = _validate_positive(mass_msun, "mass_msun")
    rho = _validate_positive(rho_g_cm3, "rho_g_cm3")
    cs = _validate_positive(sound_speed_km_s, "sound_speed_km_s")
    v_rel = _validate_non_negative(v_rel_km_s, "v_rel_km_s")
    lam = _validate_positive(lambda_bondi, "lambda_bondi")

    return BondiHoyleState(
        mass_msun=mass,
        rho_g_cm3=rho,
        sound_speed_km_s=cs,
        v_rel_km_s=v_rel,
        lambda_bondi=lam,
        bondi_hoyle_radius_pc=bondi_hoyle_radius_pc(mass, cs, v_rel),
        accretion_rate_msun_yr=bondi_hoyle_accretion_rate_msun_yr(mass, rho, cs, v_rel, lam),
    )
