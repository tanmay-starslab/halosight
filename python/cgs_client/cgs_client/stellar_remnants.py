"""Pure-Python compact stellar remnants physics (white dwarfs, neutron stars & Kerr black holes).

Zero-dependency, offline utilities implementing canonical analytical relations
and frozen structural summary models for compact stellar remnants without
requiring ``astropy`` or ``scipy``:

- **White dwarfs**:
  - Chandrasekhar (1931) limiting mass
    :math:`M_{\\mathrm{Ch}} = 5.83 / \\mu_e^2\\,M_\\odot`.
  - Nauenberg (1972) analytic relativistic electron-degeneracy mass--radius
    relation :math:`R(M, \\mu_e)`.
  - Mestel (1952) thermal cooling luminosity scaling :math:`L(M, t, A)`.
- **Compact-object relativity (white dwarfs, neutron stars, black holes)**:
  - Schwarzschild radius :math:`r_s = 2 G M / c^2` in km.
  - Dimensionless compactness :math:`\\mathcal{C} = G M / (R c^2) = r_s / (2 R)`.
  - Exact Schwarzschild gravitational redshift
    :math:`z_{\\mathrm{grav}} = (1 - r_s / R)^{-1/2} - 1`.
- **Kerr black holes & Eddington-limited accretion**:
  - Exact Bardeen, Press & Teukolsky (1972) innermost stable circular orbit
    (ISCO) radius :math:`r_{\\mathrm{ISCO}}(a_*) / r_g` for prograde and
    retrograde orbits across :math:`|a_*| \\le 1`.
  - Exact Novikov & Thorne (1973) / BPT72 thin-disk radiative efficiency
    :math:`\\eta(a_*) = 1 - \\sqrt{1 - 2 / (3 r_{\\mathrm{ISCO}} / r_g)}`.
  - Composition-dependent Eddington luminosity :math:`L_{\\mathrm{Edd}}(M, \\mu_e)`
    and Salpeter (1964) :math:`e`-folding growth timescale
    :math:`t_{\\mathrm{Salp}}(\\eta, \\lambda_{\\mathrm{Edd}}, \\mu_e)`.

All physical constants follow CODATA 2018 / SI 2019 exact CGS values and
IAU 2015 astronomical definitions, consistent with ``cgs_client.units``,
``cgs_client.agn_feedback``, and ``cgs_client.accretion_disks``.

References
----------
- Chandrasekhar, S. (1931), ApJ, 74, 81 (the maximum mass of ideal white dwarfs).
- Mestel, L. (1952), MNRAS, 112, 583 (on the theory of white dwarf stars. I.
  The energy sources of white dwarfs).
- Salpeter, E. E. (1964), ApJ, 140, 796 (accretion of interstellar matter by
  massive objects).
- Nauenberg, M. (1972), ApJ, 175, 417 (analytic approximations to the
  mass--radius relation and energy of zero-temperature stars).
- Bardeen, J. M., Press, W. H., & Teukolsky, S. A. (1972), ApJ, 178, 347
  (rotating black holes: locally nonrotating frames, energy extraction, and
  scalar synchrotron radiation; Eq. 2.21).
- Novikov, I. D., & Thorne, K. S. (1973), in *Black Holes (Les Astres
  Occlus)*, ed. C. DeWitt & B. S. DeWitt, Gordon & Breach, p. 343.
- Shapiro, S. L., & Teukolsky, S. A. (1983), *Black Holes, White Dwarfs, and
  Neutron Stars: The Physics of Compact Objects*, Wiley-Interscience.
"""

from __future__ import annotations

from dataclasses import dataclass
import math
from typing import Any

__all__ = [
    "C_CM_S",
    "CHANDRASEKHAR_COEFF_MSUN",
    "DEFAULT_ACCRETION_MU_E",
    "DEFAULT_RAD_EFFICIENCY",
    "DEFAULT_WD_MEAN_ATOMIC_WEIGHT",
    "DEFAULT_WD_MU_E",
    "G_CGS",
    "GM_SUN_CGS",
    "JULIAN_YEAR_S",
    "KM_CM",
    "MESTEL_L_NORM_LSUN",
    "MP_G",
    "MSUN_G",
    "MYR_S",
    "NAUENBERG_R0_MU2_KM",
    "SIGMA_T_CM2",
    "SOLAR_SCHWARZSCHILD_RADIUS_KM",
    "KerrBlackHoleModel",
    "NeutronStarModel",
    "WhiteDwarfModel",
    "chandrasekhar_mass_msun",
    "compactness_parameter",
    "eddington_luminosity_erg_s",
    "gravitational_redshift",
    "kerr_black_hole_model",
    "kerr_isco_rg",
    "kerr_radiative_efficiency",
    "mestel_cooling_luminosity_lsun",
    "neutron_star_model",
    "salpeter_time_myr",
    "schwarzschild_radius_km",
    "white_dwarf_model",
    "white_dwarf_radius_km",
]

#: Exact speed of light in vacuum [cm s^-1] (SI 2019 / CODATA 2018).
C_CM_S: float = 2.997_924_58e10

#: Newtonian gravitational constant [cm^3 g^-1 s^-2] (CODATA 2018).
G_CGS: float = 6.674_30e-8

#: Proton mass [g] (CODATA 2018).
MP_G: float = 1.672_621_923_69e-24

#: Thomson scattering cross section [cm^2] (CODATA 2018).
SIGMA_T_CM2: float = 6.652_458_732_1e-25

#: Nominal solar mass parameter (GM)_sun^N [cm^3 s^-2] (IAU 2015 Resolution B3).
GM_SUN_CGS: float = 1.327_124_4e26

#: Nominal solar mass [g] derived from (GM)_sun^N / G.
MSUN_G: float = GM_SUN_CGS / G_CGS

#: Exact kilometer [cm].
KM_CM: float = 1.0e5

#: Exact Julian year [s] (365.25 * 86400 s, IAU).
JULIAN_YEAR_S: float = 31_557_600.0

#: Exact megayear [s] (10^6 Julian years).
MYR_S: float = 1.0e6 * JULIAN_YEAR_S

#: Solar Schwarzschild radius 2 G M_sun / c^2 [km] (~2.95325 km).
SOLAR_SCHWARZSCHILD_RADIUS_KM: float = (2.0 * GM_SUN_CGS) / (C_CM_S * C_CM_S * KM_CM)

#: Chandrasekhar (1931) limiting mass coefficient [M_sun] in M_Ch = 5.83 / mu_e^2.
CHANDRASEKHAR_COEFF_MSUN: float = 5.83

#: Nauenberg (1972, ApJ, 175, 417) characteristic white-dwarf radius scale R_0
#: at mu_e = 2 [km] (7.795e3 km).
NAUENBERG_R0_MU2_KM: float = 7.795e3

#: Default mean molecular weight per electron for He / C-O white dwarfs (mu_e = 2).
DEFAULT_WD_MU_E: float = 2.0

#: Default mean atomic weight for carbon-dominated white-dwarf cores (A = 12).
DEFAULT_WD_MEAN_ATOMIC_WEIGHT: float = 12.0

#: Mestel (1952) / Shapiro & Teukolsky (1983, Eq. 4.2.15) cooling luminosity
#: normalization [L_sun] at M = 1 M_sun, A = 12, t = 1 Gyr.
MESTEL_L_NORM_LSUN: float = 2.0e-3

#: Default mean molecular weight per free electron for solar-metallicity ionized
#: gas (X ~ 0.71, mu_e = 2 / (1 + X) ~ 1.17).
DEFAULT_ACCRETION_MU_E: float = 1.17

#: Canonical thin-disk radiative conversion efficiency.
DEFAULT_RAD_EFFICIENCY: float = 0.1

#: Threshold for |spin_a| below which the exact Taylor expansion of r_ISCO(a_*)
#: avoids catastrophic cancellation in (3 - Z_1) ~ (8/9) a_*^2.
_KERR_SMALL_SPIN_EPS: float = 1.0e-4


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


def _validate_unit_interval_open(value: float, name: str) -> float:
    out = _require_finite_float(value, name)
    if out <= 0.0 or out >= 1.0:
        raise ValueError(f"{name} must lie strictly in (0, 1), got {value!r}")
    return out


def _validate_kerr_spin(value: float) -> float:
    out = _require_finite_float(value, "spin_a")
    if out < -1.0 or out > 1.0:
        raise ValueError(f"spin_a must lie in [-1, 1], got {value!r}")
    return out


def _validate_bool(value: Any, name: str) -> bool:
    if not isinstance(value, bool):
        raise TypeError(f"{name} must be a bool, got {type(value).__name__}")
    return value


def _cbrt(x: float) -> float:
    """Real cube root compatible with Python >=3.9 (without ``math.cbrt``)."""
    return math.copysign(math.pow(abs(x), 1.0 / 3.0), x)


@dataclass(frozen=True)
class WhiteDwarfModel:
    """Frozen structural summary of a zero-temperature relativistic white dwarf.

    Attributes
    ----------
    mass_msun : float
        White dwarf mass :math:`M` in solar masses.
    mu_e : float
        Mean molecular weight per electron :math:`\\mu_e`.
    chandrasekhar_mass_msun : float
        Chandrasekhar limiting mass :math:`M_{\\mathrm{Ch}}(\\mu_e)` in :math:`M_\\odot`.
    radius_km : float
        Nauenberg (1972) white dwarf radius :math:`R` in km.
    mean_density_g_cm3 : float
        Mean mass density :math:`\\bar{\\rho} = 3 M / (4 \\pi R^3)` in :math:`\\mathrm{g\\,cm^{-3}}`.
    surface_gravity_cm_s2 : float
        Relativistic proper surface gravity
        :math:`g = (G M / R^2)(1 - r_s / R)^{-1/2}` in :math:`\\mathrm{cm\\,s^{-2}}`.
    compactness : float
        Dimensionless compactness :math:`\\mathcal{C} = G M / (R c^2)`.
    gravitational_redshift : float
        Surface gravitational redshift :math:`z_{\\mathrm{grav}}`.
    """

    mass_msun: float
    mu_e: float
    chandrasekhar_mass_msun: float
    radius_km: float
    mean_density_g_cm3: float
    surface_gravity_cm_s2: float
    compactness: float
    gravitational_redshift: float


@dataclass(frozen=True)
class NeutronStarModel:
    """Frozen structural and relativistic summary of a neutron star.

    Attributes
    ----------
    mass_msun : float
        Gravitational mass :math:`M` in solar masses.
    radius_km : float
        Circumferential radius :math:`R` in km.
    schwarzschild_radius_km : float
        Schwarzschild radius :math:`r_s = 2 G M / c^2` in km.
    mean_density_g_cm3 : float
        Mean density :math:`\\bar{\\rho} = 3 M / (4 \\pi R^3)` in :math:`\\mathrm{g\\,cm^{-3}}`.
    surface_gravity_cm_s2 : float
        Relativistic proper surface gravity
        :math:`g = (G M / R^2)(1 - r_s / R)^{-1/2}` in :math:`\\mathrm{cm\\,s^{-2}}`.
    compactness : float
        Dimensionless compactness :math:`\\mathcal{C} = G M / (R c^2)`.
    gravitational_redshift : float
        Surface gravitational redshift :math:`z_{\\mathrm{grav}}`.
    eddington_luminosity_erg_s : float
        Eddington luminosity :math:`L_{\\mathrm{Edd}}` in :math:`\\mathrm{erg\\,s^{-1}}`.
    """

    mass_msun: float
    radius_km: float
    schwarzschild_radius_km: float
    mean_density_g_cm3: float
    surface_gravity_cm_s2: float
    compactness: float
    gravitational_redshift: float
    eddington_luminosity_erg_s: float


@dataclass(frozen=True)
class KerrBlackHoleModel:
    """Frozen relativistic accretion summary of a Kerr black hole.

    Attributes
    ----------
    mass_msun : float
        Black hole mass :math:`M` in solar masses.
    spin_a : float
        Dimensionless Kerr spin parameter :math:`a_* = J c / (G M^2) \\in [-1, 1]`.
    prograde : bool
        Effective orbit orientation (``True`` for prograde, ``False`` for retrograde).
    schwarzschild_radius_km : float
        Schwarzschild radius :math:`r_s = 2 G M / c^2` in km.
    event_horizon_rg : float
        Outer Kerr event horizon radius :math:`r_+ / r_g = 1 + \\sqrt{1 - a_*^2}`.
    isco_rg : float
        Innermost stable circular orbit radius :math:`r_{\\mathrm{ISCO}} / r_g`.
    radiative_efficiency : float
        Thin-disk radiative conversion efficiency :math:`\\eta(a_*)`.
    eddington_luminosity_erg_s : float
        Eddington luminosity :math:`L_{\\mathrm{Edd}}` in :math:`\\mathrm{erg\\,s^{-1}}`.
    salpeter_time_myr : float
        Salpeter :math:`e`-folding growth timescale in Myr evaluated at
        :math:`\\eta(a_*)`.
    """

    mass_msun: float
    spin_a: float
    prograde: bool
    schwarzschild_radius_km: float
    event_horizon_rg: float
    isco_rg: float
    radiative_efficiency: float
    eddington_luminosity_erg_s: float
    salpeter_time_myr: float


def chandrasekhar_mass_msun(mu_e: float = DEFAULT_WD_MU_E) -> float:
    """Chandrasekhar (1931) limiting mass of a relativistic electron-degenerate star.

    Evaluates the classical Chandrasekhar mass limit (Chandrasekhar 1931,
    ApJ, 74, 81; Shapiro & Teukolsky 1983, Eq. 3.4.2):

    .. math::
        M_{\\mathrm{Ch}} = \\frac{5.83}{\\mu_e^2}\\,M_\\odot,

    yielding :math:`M_{\\mathrm{Ch}} = 1.4575\\,M_\\odot` for canonical
    helium / carbon--oxygen white dwarfs (:math:`\\mu_e = 2`).

    Parameters
    ----------
    mu_e : float, optional
        Mean molecular weight per electron (:math:`> 0`). Default is ``2.0``.

    Returns
    -------
    float
        Chandrasekhar limiting mass in solar masses.
    """
    mu = _validate_positive(mu_e, "mu_e")
    return CHANDRASEKHAR_COEFF_MSUN / (mu * mu)


def white_dwarf_radius_km(
    mass_msun: float,
    mu_e: float = DEFAULT_WD_MU_E,
) -> float:
    """Nauenberg (1972) analytic relativistic white-dwarf mass--radius relation.

    Evaluates the Nauenberg (1972, ApJ, 175, 417) interpolation formula for a
    zero-temperature, ideal relativistic electron-degenerate star (see also
    Shapiro & Teukolsky 1983, §3.3):

    .. math::
        R(M, \\mu_e) = R_0 \\left[
            \\left(\\frac{M}{M_{\\mathrm{Ch}}}\\right)^{-2/3}
            - \\left(\\frac{M}{M_{\\mathrm{Ch}}}\\right)^{2/3}
        \\right]^{1/2},
        \\qquad
        R_0 = \\frac{7.795 \\times 10^3}{\\mu_e / 2}\\,\\mathrm{km},

    valid strictly for :math:`0 < M < M_{\\mathrm{Ch}}(\\mu_e)`.

    Limiting behavior:

    - Non-relativistic limit (:math:`M \\ll M_{\\mathrm{Ch}}`):
      :math:`R \\propto M^{-1/3}`.
    - Ultra-relativistic limit (:math:`M \\to M_{\\mathrm{Ch}}^-`):
      :math:`R \\to 0`.

    Parameters
    ----------
    mass_msun : float
        White dwarf mass in solar masses (:math:`0 < M < M_{\\mathrm{Ch}}`).
    mu_e : float, optional
        Mean molecular weight per electron (:math:`> 0`). Default is ``2.0``.

    Returns
    -------
    float
        White dwarf radius in km.
    """
    mass = _validate_positive(mass_msun, "mass_msun")
    mu = _validate_positive(mu_e, "mu_e")
    m_ch = chandrasekhar_mass_msun(mu)
    if mass >= m_ch:
        raise ValueError(
            f"mass_msun must be strictly less than Chandrasekhar mass "
            f"({m_ch:.6g} Msun for mu_e={mu:.6g}), got {mass_msun!r}"
        )
    x = mass / m_ch
    x_2_3 = math.pow(x, 2.0 / 3.0)
    r0_km = NAUENBERG_R0_MU2_KM / (mu / 2.0)
    return r0_km * math.sqrt((1.0 / x_2_3) - x_2_3)


def mestel_cooling_luminosity_lsun(
    mass_msun: float,
    age_gyr: float,
    mean_atomic_weight: float = DEFAULT_WD_MEAN_ATOMIC_WEIGHT,
) -> float:
    """Mestel (1952) thermal cooling luminosity of a white dwarf in :math:`L_\\odot`.

    Evaluates the classical Mestel (1952, MNRAS, 112, 583; Shapiro & Teukolsky
    1983, Eq. 4.2.15) power-law cooling relation for a degenerate isothermal
    core radiating through a Kramers-opacity non-degenerate envelope:

    .. math::
        \\frac{L}{L_\\odot}
        = 2 \\times 10^{-3}
        \\left(\\frac{M}{M_\\odot}\\right)
        \\left(\\frac{A}{12}\\right)^{-7/5}
        \\left(\\frac{t}{1\\,\\mathrm{Gyr}}\\right)^{-7/5}.

    Parameters
    ----------
    mass_msun : float
        White dwarf mass in solar masses (:math:`> 0`).
    age_gyr : float
        Cooling age :math:`t` in Gyr (:math:`> 0`).
    mean_atomic_weight : float, optional
        Mean ion atomic weight :math:`A` of the core (:math:`> 0`).
        Default is ``12.0`` (carbon).

    Returns
    -------
    float
        Bolometric cooling luminosity in solar luminosities (:math:`L_\\odot`).
    """
    mass = _validate_positive(mass_msun, "mass_msun")
    age = _validate_positive(age_gyr, "age_gyr")
    a_ion = _validate_positive(mean_atomic_weight, "mean_atomic_weight")
    return (
        MESTEL_L_NORM_LSUN
        * mass
        * math.pow(a_ion / DEFAULT_WD_MEAN_ATOMIC_WEIGHT, -1.4)
        * math.pow(age, -1.4)
    )


def schwarzschild_radius_km(mass_msun: float) -> float:
    """Schwarzschild radius :math:`r_s = 2 G M / c^2` in kilometers.

    Evaluates the Schwarzschild event-horizon radius for a non-rotating mass
    :math:`M` (Shapiro & Teukolsky 1983, §12.3):

    .. math::
        r_s = \\frac{2 G M}{c^2}
        \\approx 2.95325 \\left(\\frac{M}{M_\\odot}\\right)\\,\\mathrm{km}.

    Parameters
    ----------
    mass_msun : float
        Gravitating mass in solar masses (:math:`> 0`).

    Returns
    -------
    float
        Schwarzschild radius :math:`r_s` in km.
    """
    mass = _validate_positive(mass_msun, "mass_msun")
    return SOLAR_SCHWARZSCHILD_RADIUS_KM * mass


def compactness_parameter(mass_msun: float, radius_km: float) -> float:
    """Dimensionless relativistic compactness parameter :math:`\\mathcal{C} = G M / (R c^2)`.

    Evaluates

    .. math::
        \\mathcal{C} = \\frac{G M}{R c^2} = \\frac{r_s}{2 R}.

    Characteristic values:

    - Sun: :math:`\\mathcal{C} \\approx 2.12 \\times 10^{-6}`.
    - White dwarf (:math:`0.6\\,M_\\odot`, :math:`8700\\,\\mathrm{km}`):
      :math:`\\mathcal{C} \\approx 1.0 \\times 10^{-4}`.
    - Neutron star (:math:`1.4\\,M_\\odot`, :math:`12\\,\\mathrm{km}`):
      :math:`\\mathcal{C} \\approx 0.172`.
    - Schwarzschild horizon (:math:`R = r_s`): :math:`\\mathcal{C} = 0.5`.

    Parameters
    ----------
    mass_msun : float
        Gravitating mass in solar masses (:math:`> 0`).
    radius_km : float
        Radius :math:`R` in km (:math:`> 0`).

    Returns
    -------
    float
        Dimensionless compactness :math:`\\mathcal{C}`.
    """
    r_s = schwarzschild_radius_km(mass_msun)
    radius = _validate_positive(radius_km, "radius_km")
    return r_s / (2.0 * radius)


def gravitational_redshift(mass_msun: float, radius_km: float) -> float:
    """Exact Schwarzschild surface gravitational redshift :math:`z_{\\mathrm{grav}}`.

    Evaluates the gravitational redshift of a photon escaping from radius
    :math:`R > r_s` to spatial infinity in the Schwarzschild metric
    (Shapiro & Teukolsky 1983, §12.3):

    .. math::
        z_{\\mathrm{grav}} = \\left(1 - \\frac{r_s}{R}\\right)^{-1/2} - 1.

    Implemented via the algebraically equivalent cancellation-free form
    :math:`u / [\\sqrt{1 - u}(1 + \\sqrt{1 - u})]` where :math:`u = r_s / R`,
    preserving full floating-point precision in the weak-field limit
    (:math:`u \\ll 1`).

    Parameters
    ----------
    mass_msun : float
        Gravitating mass in solar masses (:math:`> 0`).
    radius_km : float
        Emission radius :math:`R` in km (:math:`R > r_s`).

    Returns
    -------
    float
        Dimensionless gravitational redshift :math:`z_{\\mathrm{grav}} > 0`.
    """
    r_s = schwarzschild_radius_km(mass_msun)
    radius = _validate_positive(radius_km, "radius_km")
    if radius <= r_s:
        raise ValueError(
            f"radius_km must be strictly greater than Schwarzschild radius "
            f"({r_s:.6g} km), got {radius_km!r}"
        )
    u = r_s / radius
    root = math.sqrt(1.0 - u)
    return u / (root * (1.0 + root))


def kerr_isco_rg(spin_a: float, *, prograde: bool = True) -> float:
    """Exact Kerr ISCO radius :math:`r_{\\mathrm{ISCO}} / r_g` (Bardeen, Press & Teukolsky 1972).

    Evaluates Eq. (2.21) of Bardeen, Press & Teukolsky (1972, ApJ, 178, 347)
    in units of the gravitational radius :math:`r_g = G M / c^2` for
    dimensionless Kerr spin :math:`|a_*| \\le 1`:

    .. math::
        Z_1 = 1 + (1 - a_*^2)^{1/3} \\left[(1 + a_*)^{1/3} + (1 - a_*)^{1/3}\\right],
        \\quad
        Z_2 = \\sqrt{3 a_*^2 + Z_1^2},

    .. math::
        \\frac{r_{\\mathrm{ISCO}}}{r_g}
        = 3 + Z_2 \\mp \\sqrt{(3 - Z_1)(3 + Z_1 + 2 Z_2)},

    using ``-`` for prograde (corotating) orbits and ``+`` for retrograde
    (counter-rotating) orbits.

    Convention for signed spin and ``prograde``:
    - When ``spin_a >= 0``, ``prograde=True`` selects prograde (``-``) and
      ``prograde=False`` selects retrograde (``+``).
    - When ``spin_a < 0``, the negative sign already denotes a retrograde
      orbit, so the retrograde branch (``+``) is used regardless of ``prograde``.

    Exact limiting values:

    - Schwarzschild (:math:`a_* = 0`): ``6.0``.
    - Maximal prograde (:math:`a_* = 1, \\text{prograde=True}`): ``1.0``.
    - Maximal retrograde (:math:`a_* = 1, \\text{prograde=False}` or
      :math:`a_* = -1`): ``9.0``.

    Parameters
    ----------
    spin_a : float
        Dimensionless Kerr spin parameter :math:`a_* \\in [-1, 1]`.
    prograde : bool, optional
        If ``True`` (default), compute the prograde ISCO for :math:`a_* \\ge 0`;
        if ``False``, compute the retrograde ISCO.

    Returns
    -------
    float
        ISCO radius in units of :math:`r_g = G M / c^2`.
    """
    a_val = _validate_kerr_spin(spin_a)
    is_prograde_flag = _validate_bool(prograde, "prograde")
    if a_val == 0.0:
        return 6.0

    is_prograde = is_prograde_flag and (a_val >= 0.0)
    a = abs(a_val)
    sign = 1.0 if is_prograde else -1.0

    if a < _KERR_SMALL_SPIN_EPS:
        # Exact Taylor expansion around a_* = 0 to avoid catastrophic
        # cancellation in (3 - Z_1) = (8/9) a_*^2 + O(a_*^4).
        a_signed = sign * a
        sqrt_2_3 = math.sqrt(2.0 / 3.0)
        a2 = a * a
        return (
            6.0
            - 4.0 * sqrt_2_3 * a_signed
            - (7.0 / 18.0) * a2
            - (sqrt_2_3 / 3.0) * a2 * a_signed
        )

    one_minus_a = 1.0 - a
    one_plus_a = 1.0 + a
    z1 = 1.0 + _cbrt(one_minus_a * one_plus_a) * (_cbrt(one_plus_a) + _cbrt(one_minus_a))
    z2 = math.sqrt(3.0 * a * a + z1 * z1)
    radicand = max(0.0, (3.0 - z1) * (3.0 + z1 + 2.0 * z2))
    return 3.0 + z2 - sign * math.sqrt(radicand)


def kerr_radiative_efficiency(spin_a: float, *, prograde: bool = True) -> float:
    """Exact Kerr thin-disk radiative efficiency :math:`\\eta(a_*)` (Novikov & Thorne 1973; BPT72).

    Evaluates the specific binding energy fraction radiated by matter
    spiralling from infinity down to the ISCO:

    .. math::
        \\eta(a_*) = 1 - \\sqrt{1 - \\frac{2}{3\\,(r_{\\mathrm{ISCO}} / r_g)}}.

    Exact limiting values:

    - Schwarzschild (:math:`a_* = 0`): :math:`1 - \\sqrt{8/9} \\approx 0.05719`.
    - Maximal prograde (:math:`a_* = 1, \\text{prograde=True}`):
      :math:`1 - \\sqrt{1/3} \\approx 0.42265`.
    - Maximal retrograde (:math:`a_* = 1, \\text{prograde=False}` or
      :math:`a_* = -1`): :math:`1 - \\sqrt{25/27} \\approx 0.03775`.

    Parameters
    ----------
    spin_a : float
        Dimensionless Kerr spin parameter :math:`a_* \\in [-1, 1]`.
    prograde : bool, optional
        If ``True`` (default), compute the prograde efficiency for :math:`a_* \\ge 0`;
        if ``False``, compute the retrograde efficiency.

    Returns
    -------
    float
        Dimensionless thin-disk radiative efficiency :math:`\\eta \\in (0, 1)`.
    """
    r_isco = kerr_isco_rg(spin_a, prograde=prograde)
    return 1.0 - math.sqrt(1.0 - (2.0 / (3.0 * r_isco)))


def eddington_luminosity_erg_s(
    mass_msun: float,
    mu_e: float = DEFAULT_ACCRETION_MU_E,
) -> float:
    """Composition-dependent Eddington luminosity :math:`L_{\\mathrm{Edd}}` in :math:`\\mathrm{erg\\,s^{-1}}`.

    Evaluates the radiative-pressure balance limit for electron (Thomson)
    scattering in an ionized plasma of mean molecular weight per free electron
    :math:`\\mu_e` (Shapiro & Teukolsky 1983, §14.5):

    .. math::
        L_{\\mathrm{Edd}} = \\frac{4 \\pi G M \\mu_e m_p c}{\\sigma_T}.

    For pure hydrogen (:math:`\\mu_e = 1.0`),
    :math:`L_{\\mathrm{Edd}} \\approx 1.257 \\times 10^{38}\\,(M / M_\\odot)\\,\\mathrm{erg\\,s^{-1}}`;
    for solar composition (:math:`\\mu_e = 1.17`),
    :math:`L_{\\mathrm{Edd}} \\approx 1.471 \\times 10^{38}\\,(M / M_\\odot)\\,\\mathrm{erg\\,s^{-1}}`.

    Parameters
    ----------
    mass_msun : float
        Accretor mass in solar masses (:math:`> 0`).
    mu_e : float, optional
        Mean molecular weight per free electron (:math:`> 0`).
        Default is ``1.17`` (solar-metallicity ionized gas).

    Returns
    -------
    float
        Eddington luminosity in :math:`\\mathrm{erg\\,s^{-1}}`.
    """
    mass = _validate_positive(mass_msun, "mass_msun")
    mu = _validate_positive(mu_e, "mu_e")
    return (4.0 * math.pi * GM_SUN_CGS * mass * mu * MP_G * C_CM_S) / SIGMA_T_CM2


def salpeter_time_myr(
    efficiency: float = DEFAULT_RAD_EFFICIENCY,
    eddington_ratio: float = 1.0,
    mu_e: float = DEFAULT_ACCRETION_MU_E,
) -> float:
    """Salpeter (1964) :math:`e`-folding black-hole growth timescale in Myr.

    For accretion at luminosity :math:`L = \\lambda_{\\mathrm{Edd}} L_{\\mathrm{Edd}}`
    and radiative efficiency :math:`\\eta`, a fraction :math:`(1 - \\eta)` of
    the accreted rest mass adds to the black hole, yielding the exact
    exponential growth timescale (Salpeter 1964, ApJ, 140, 796):

    .. math::
        t_{\\mathrm{Salp}}
        = \\frac{\\eta}{1 - \\eta}
          \\frac{1}{\\lambda_{\\mathrm{Edd}}}
          \\frac{\\sigma_T c}{4 \\pi G \\mu_e m_p}.

    At :math:`\\eta = 0.1`, :math:`\\lambda_{\\mathrm{Edd}} = 1.0`, and
    :math:`\\mu_e = 1.17`, this gives :math:`t_{\\mathrm{Salp}} \\approx 42.78\\,\\mathrm{Myr}`
    (or :math:`\\approx 50.05\\,\\mathrm{Myr}` for pure hydrogen :math:`\\mu_e = 1.0`).

    Parameters
    ----------
    efficiency : float, optional
        Radiative conversion efficiency :math:`\\eta \\in (0, 1)`.
        Default is ``0.1``.
    eddington_ratio : float, optional
        Eddington luminosity ratio :math:`\\lambda_{\\mathrm{Edd}} = L / L_{\\mathrm{Edd}} > 0`.
        Default is ``1.0``.
    mu_e : float, optional
        Mean molecular weight per free electron (:math:`> 0`).
        Default is ``1.17``.

    Returns
    -------
    float
        Salpeter :math:`e`-folding growth timescale in Myr.
    """
    eta = _validate_unit_interval_open(efficiency, "efficiency")
    lam = _validate_positive(eddington_ratio, "eddington_ratio")
    mu = _validate_positive(mu_e, "mu_e")
    t_edd_s = (SIGMA_T_CM2 * C_CM_S) / (4.0 * math.pi * G_CGS * mu * MP_G)
    t_salp_s = (eta / (1.0 - eta)) * (t_edd_s / lam)
    return t_salp_s / MYR_S


def white_dwarf_model(
    mass_msun: float,
    mu_e: float = DEFAULT_WD_MU_E,
) -> WhiteDwarfModel:
    """Construct a frozen :class:`WhiteDwarfModel` from mass and composition.

    Parameters
    ----------
    mass_msun : float
        White dwarf mass in solar masses (:math:`0 < M < M_{\\mathrm{Ch}}`).
    mu_e : float, optional
        Mean molecular weight per electron (:math:`> 0`). Default is ``2.0``.

    Returns
    -------
    WhiteDwarfModel
        Validated frozen white-dwarf summary.
    """
    mass = _validate_positive(mass_msun, "mass_msun")
    mu = _validate_positive(mu_e, "mu_e")
    m_ch = chandrasekhar_mass_msun(mu)
    r_km = white_dwarf_radius_km(mass, mu)
    z_grav = gravitational_redshift(mass, r_km)
    comp = compactness_parameter(mass, r_km)
    r_cm = r_km * KM_CM
    mean_rho = (3.0 * mass * MSUN_G) / (4.0 * math.pi * r_cm * r_cm * r_cm)
    g_proper = ((GM_SUN_CGS * mass) / (r_cm * r_cm)) * (1.0 + z_grav)
    return WhiteDwarfModel(
        mass_msun=mass,
        mu_e=mu,
        chandrasekhar_mass_msun=m_ch,
        radius_km=r_km,
        mean_density_g_cm3=mean_rho,
        surface_gravity_cm_s2=g_proper,
        compactness=comp,
        gravitational_redshift=z_grav,
    )


def neutron_star_model(
    mass_msun: float = 1.4,
    radius_km: float = 12.0,
    mu_e: float = DEFAULT_ACCRETION_MU_E,
) -> NeutronStarModel:
    """Construct a frozen :class:`NeutronStarModel` from mass and radius.

    Parameters
    ----------
    mass_msun : float, optional
        Gravitational mass in solar masses (:math:`> 0`). Default is ``1.4``.
    radius_km : float, optional
        Circumferential radius in km (:math:`R > r_s`). Default is ``12.0``.
    mu_e : float, optional
        Mean molecular weight per free electron for :math:`L_{\\mathrm{Edd}}`
        (:math:`> 0`). Default is ``1.17``.

    Returns
    -------
    NeutronStarModel
        Validated frozen neutron-star summary.
    """
    mass = _validate_positive(mass_msun, "mass_msun")
    r_km = _validate_positive(radius_km, "radius_km")
    r_s_km = schwarzschild_radius_km(mass)
    z_grav = gravitational_redshift(mass, r_km)
    comp = compactness_parameter(mass, r_km)
    l_edd = eddington_luminosity_erg_s(mass, mu_e=mu_e)
    r_cm = r_km * KM_CM
    mean_rho = (3.0 * mass * MSUN_G) / (4.0 * math.pi * r_cm * r_cm * r_cm)
    g_proper = ((GM_SUN_CGS * mass) / (r_cm * r_cm)) * (1.0 + z_grav)
    return NeutronStarModel(
        mass_msun=mass,
        radius_km=r_km,
        schwarzschild_radius_km=r_s_km,
        mean_density_g_cm3=mean_rho,
        surface_gravity_cm_s2=g_proper,
        compactness=comp,
        gravitational_redshift=z_grav,
        eddington_luminosity_erg_s=l_edd,
    )


def kerr_black_hole_model(
    mass_msun: float,
    spin_a: float = 0.0,
    *,
    prograde: bool = True,
    eddington_ratio: float = 1.0,
    mu_e: float = DEFAULT_ACCRETION_MU_E,
) -> KerrBlackHoleModel:
    """Construct a frozen :class:`KerrBlackHoleModel` from mass, spin, and accretion parameters.

    Parameters
    ----------
    mass_msun : float
        Black hole mass in solar masses (:math:`> 0`).
    spin_a : float, optional
        Dimensionless Kerr spin parameter :math:`a_* \\in [-1, 1]`. Default is ``0.0``.
    prograde : bool, optional
        Orbit orientation for :math:`a_* \\ge 0` (``True`` for prograde,
        ``False`` for retrograde). Default is ``True``.
    eddington_ratio : float, optional
        Eddington ratio :math:`\\lambda_{\\mathrm{Edd}} > 0` for Salpeter time.
        Default is ``1.0``.
    mu_e : float, optional
        Mean molecular weight per free electron (:math:`> 0`). Default is ``1.17``.

    Returns
    -------
    KerrBlackHoleModel
        Validated frozen Kerr black-hole summary.
    """
    mass = _validate_positive(mass_msun, "mass_msun")
    a_val = _validate_kerr_spin(spin_a)
    is_prograde_flag = _validate_bool(prograde, "prograde")
    effective_prograde = is_prograde_flag and (a_val >= 0.0)
    r_s_km = schwarzschild_radius_km(mass)
    r_plus_rg = 1.0 + math.sqrt(max(0.0, 1.0 - a_val * a_val))
    r_isco = kerr_isco_rg(a_val, prograde=is_prograde_flag)
    eta = kerr_radiative_efficiency(a_val, prograde=is_prograde_flag)
    l_edd = eddington_luminosity_erg_s(mass, mu_e=mu_e)
    t_salp = salpeter_time_myr(efficiency=eta, eddington_ratio=eddington_ratio, mu_e=mu_e)
    return KerrBlackHoleModel(
        mass_msun=mass,
        spin_a=a_val,
        prograde=effective_prograde,
        schwarzschild_radius_km=r_s_km,
        event_horizon_rg=r_plus_rg,
        isco_rg=r_isco,
        radiative_efficiency=eta,
        eddington_luminosity_erg_s=l_edd,
        salpeter_time_myr=t_salp,
    )
