"""Pure-Python cosmic-web filament structure, Ostriker (1964) stability, and cold-stream KH dynamics.

Zero-dependency, offline utilities for modeling self-gravitating isothermal
filaments (from molecular cloud filaments to Mpc-scale cosmic-web cold streams)
and shear-driven Kelvin-Helmholtz (KH) instabilities in circumgalactic media:

- Ostriker (1964) critical mass per unit length for an isothermal hydrostatic
  cylinder (:math:`M_{\\mathrm{line,crit}} = 2 c_s^2 / G`) and exact equilibrium
  radial density profile (:math:`\\rho(r) = \\rho_c [1 + (r / r_0)^2]^{-2}`),
  together with the equilibrium core scale radius
  :math:`r_0 = \\sqrt{2 c_s^2 / (\\pi G \\rho_c)}`.
- Filament line-mass stability classification
  (:math:`\\Lambda = M_{\\mathrm{line}} / M_{\\mathrm{line,crit}}`),
  separating thermally supported subcritical filaments from radially collapsing
  supercritical filaments (Inutsuka & Miyama 1997; André et al. 2014).
- Pon et al. (2012) / Toalá et al. (2012) cylindrical radial free-fall collapse
  timescale (:math:`t_{\\mathrm{ff,cyl}} = (2\\pi G \\rho_c)^{-1/2}`).
- Classical incompressible Kelvin-Helmholtz instability e-folding growth time
  for a dense cold stream penetrating a hot halo
  (:math:`t_{\\mathrm{KH}} = \\frac{\\lambda}{2\\pi v_{\\mathrm{sh}}} \\frac{1 + \\chi}{\\sqrt{\\chi}}`)
  and the stream sound-crossing time (:math:`t_{\\mathrm{sc}} = 2 R_s / c_s`)
  following Dekel et al. (2009) and Mandelker et al. (2016, 2018).

All physical constants follow CODATA 2018 / SI 2019 exact CGS values and
IAU 2012/2015 astronomical definitions.

References
----------
- Ostriker, J. (1964), ApJ, 140, 1056 (equilibrium structure and critical line
  mass :math:`M_{\\mathrm{line,crit}} = 2 c_s^2 / G` of an isothermal
  self-gravitating cylinder).
- Inutsuka, S.-I., & Miyama, S. M. (1997), ApJ, 480, 681 (fragmentation and
  collapse of supercritical isothermal filaments).
- Dekel, A., Birnboim, Y., Engel, G., et al. (2009), Nature, 457, 451 (cold
  streams in early massive hot haloes as the main mode of galaxy formation).
- Pon, A., Toalá, J. A., Johnstone, D., Vázquez-Semadeni, E., Heitsch, F., &
  Gómez, G. C. (2012), ApJ, 756, 145 (homologous collapse of cylindrical
  filaments).
- Toalá, J. A., Vázquez-Semadeni, E., & Gómez, G. C. (2012), ApJ, 744, 190
  (free-fall timescales for sheet-like and filamentary molecular clouds).
- André, P., Di Francesco, J., Ward-Thompson, D., et al. (2014), Protostars
  and Planets VI, 27 (observational link between filament criticality and star
  formation; :math:`M_{\\mathrm{line,crit}} \\approx 16.6\\,M_\\odot\\,\\mathrm{pc}^{-1}`
  at :math:`T = 10\\,\\mathrm{K}`).
- Mandelker, N., Padnos, D., Dekel, A., Birnboim, Y., Burkert, A., Krumholz,
  M. R., & Steinberg, E. (2016), MNRAS, 463, 3921 (Kelvin-Helmholtz
  instability of cold streams in hot galactic haloes; sound-crossing time
  :math:`t_{\\mathrm{sc}} = 2 R_s / c_s`).
- Mandelker, N., van den Bosch, F. C., Springel, V., & van de Voort, F. (2018),
  ApJ, 881, L20 / MNRAS, 484, 1100 (self-gravity, cooling, and instability of
  cosmic-web cold streams).
"""

from __future__ import annotations

import math
from dataclasses import dataclass
from typing import Any

__all__ = [
    "AU_CM",
    "ColdStreamInstabilitySummary",
    "FilamentStabilitySummary",
    "G_CGS",
    "GM_SUN_CGS",
    "JULIAN_YEAR_S",
    "KM_CM",
    "KPC_CM",
    "MSUN_G",
    "MYR_S",
    "PC_CM",
    "evaluate_cold_stream_instability",
    "evaluate_filament_stability",
    "filament_freefall_collapse_time_myr",
    "filament_line_mass_stability_ratio",
    "kelvin_helmholtz_growth_time_myr",
    "ostriker64_critical_line_mass_msun_pc",
    "ostriker64_filament_density",
    "ostriker64_scale_radius_pc",
    "stream_sound_crossing_time_myr",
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

#: Exact IAU Julian year [s] (365.25 * 86400 s).
JULIAN_YEAR_S: float = 365.25 * 86_400.0

#: Megayear [s] (10^6 Julian years).
MYR_S: float = 1.0e6 * JULIAN_YEAR_S


@dataclass(frozen=True)
class FilamentStabilitySummary:
    """Summary of Ostriker (1964) line-mass stability for an isothermal filament.

    Attributes
    ----------
    m_line_msun_pc : float
        Actual filament mass per unit length :math:`M_{\\mathrm{line}}` in
        :math:`M_\\odot\\,\\mathrm{pc}^{-1}`.
    sound_speed_kms : float
        Isothermal sound speed :math:`c_s` in :math:`\\mathrm{km\\,s^{-1}}`.
    critical_line_mass_msun_pc : float
        Ostriker (1964) critical line mass
        :math:`M_{\\mathrm{line,crit}} = 2 c_s^2 / G` in
        :math:`M_\\odot\\,\\mathrm{pc}^{-1}`.
    stability_ratio : float
        Dimensionless supercriticality ratio
        :math:`\\Lambda = M_{\\mathrm{line}} / M_{\\mathrm{line,crit}}`.
    regime : str
        Stability classification: ``"supercritical_collapsing"`` when
        :math:`\\Lambda > 1`, or ``"subcritical_stable"`` when
        :math:`\\Lambda \\le 1`.
    is_supercritical : bool
        ``True`` if :math:`\\Lambda > 1`, else ``False``.
    """

    m_line_msun_pc: float
    sound_speed_kms: float
    critical_line_mass_msun_pc: float
    stability_ratio: float
    regime: str
    is_supercritical: bool


@dataclass(frozen=True)
class ColdStreamInstabilitySummary:
    """Kelvin-Helmholtz and sound-crossing diagnostics for a CGM cold stream.

    Attributes
    ----------
    stream_radius_kpc : float
        Cylindrical stream radius :math:`R_s` in :math:`\\mathrm{kpc}`.
    wavelength_kpc : float
        Perturbation wavelength :math:`\\lambda` in :math:`\\mathrm{kpc}`.
    v_shear_kms : float
        Relative shear velocity :math:`v_{\\mathrm{sh}}` between the cold
        stream and ambient hot halo in :math:`\\mathrm{km\\,s^{-1}}`.
    sound_speed_kms : float
        Internal isothermal sound speed :math:`c_s` of the cold stream in
        :math:`\\mathrm{km\\,s^{-1}}`.
    density_contrast_chi : float
        Density contrast :math:`\\chi = \\rho_s / \\rho_h` between the stream
        and hot halo.
    kh_growth_time_myr : float
        Classical incompressible Kelvin-Helmholtz e-folding growth timescale
        :math:`t_{\\mathrm{KH}}` in :math:`\\mathrm{Myr}`.
    sound_crossing_time_myr : float
        Stream diameter sound-crossing timescale
        :math:`t_{\\mathrm{sc}} = 2 R_s / c_s` in :math:`\\mathrm{Myr}`.
    kh_to_sound_crossing_ratio : float
        Dimensionless ratio :math:`t_{\\mathrm{KH}} / t_{\\mathrm{sc}}`.
    mach_number : float
        Stream shear Mach number relative to the stream sound speed,
        :math:`\\mathcal{M}_s = v_{\\mathrm{sh}} / c_s`.
    """

    stream_radius_kpc: float
    wavelength_kpc: float
    v_shear_kms: float
    sound_speed_kms: float
    density_contrast_chi: float
    kh_growth_time_myr: float
    sound_crossing_time_myr: float
    kh_to_sound_crossing_ratio: float
    mach_number: float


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


def ostriker64_critical_line_mass_msun_pc(sound_speed_kms: float) -> float:
    """Compute the Ostriker (1964) critical line mass for an isothermal cylinder.

    Evaluates the maximum mass per unit length that can be supported in
    hydrostatic equilibrium by thermal pressure against radial self-gravity
    (Ostriker 1964, ApJ, 140, 1056; Inutsuka & Miyama 1997, ApJ, 480, 681):

    .. math::
        M_{\\mathrm{line,crit}} = \\frac{2 c_s^2}{G}

    converted to :math:`M_\\odot\\,\\mathrm{pc}^{-1}` using the exact IAU 2015
    nominal solar mass parameter :math:`(GM)_\\odot^N`:

    .. math::
        M_{\\mathrm{line,crit}} \\,[M_\\odot\\,\\mathrm{pc}^{-1}]
        = \\frac{2 c_s^2 \\,\\mathrm{pc}}{(GM)_\\odot^N}

    For :math:`T = 10\\,\\mathrm{K}` molecular gas (:math:`c_s \\approx 0.19\\,\\mathrm{km\\,s^{-1}}`),
    :math:`M_{\\mathrm{line,crit}} \\approx 16.6\\text{--}16.8\\,M_\\odot\\,\\mathrm{pc}^{-1}`
    (André et al. 2014). For :math:`T \\sim 10^4\\,\\mathrm{K}` CGM cold streams
    (:math:`c_s \\approx 15\\,\\mathrm{km\\,s^{-1}}`),
    :math:`M_{\\mathrm{line,crit}} \\approx 1.05 \\times 10^5\\,M_\\odot\\,\\mathrm{pc}^{-1}`
    (Mandelker et al. 2018).

    Parameters
    ----------
    sound_speed_kms : float
        Isothermal sound speed :math:`c_s` in :math:`\\mathrm{km\\,s^{-1}}`
        (:math:`> 0`).

    Returns
    -------
    float
        Critical mass per unit length :math:`M_{\\mathrm{line,crit}}` in
        :math:`M_\\odot\\,\\mathrm{pc}^{-1}`.
    """
    cs_kms = _validate_positive(sound_speed_kms, "sound_speed_kms")
    cs_cms = cs_kms * KM_CM
    return (2.0 * cs_cms * cs_cms * PC_CM) / GM_SUN_CGS


def ostriker64_scale_radius_pc(
    sound_speed_kms: float,
    rho_center_g_cm3: float,
) -> float:
    """Compute the Ostriker (1964) isothermal cylinder core scale radius :math:`r_0`.

    In the exact Ostriker (1964, ApJ, 140, 1056) hydrostatic cylinder solution,
    the characteristic core radius is:

    .. math::
        r_0 = \\sqrt{\\frac{2 c_s^2}{\\pi G \\rho_c}}

    which satisfies :math:`\\pi \\rho_c r_0^2 = 2 c_s^2 / G = M_{\\mathrm{line,crit}}`.

    Parameters
    ----------
    sound_speed_kms : float
        Isothermal sound speed :math:`c_s` in :math:`\\mathrm{km\\,s^{-1}}`
        (:math:`> 0`).
    rho_center_g_cm3 : float
        Central mass density :math:`\\rho_c` on the filament axis in
        :math:`\\mathrm{g\\,cm^{-3}}` (:math:`> 0`).

    Returns
    -------
    float
        Equilibrium core scale radius :math:`r_0` in :math:`\\mathrm{pc}`.
    """
    cs_kms = _validate_positive(sound_speed_kms, "sound_speed_kms")
    rho_c = _validate_positive(rho_center_g_cm3, "rho_center_g_cm3")
    cs_cms = cs_kms * KM_CM
    r0_cm = math.sqrt((2.0 * cs_cms * cs_cms) / (math.pi * G_CGS * rho_c))
    return r0_cm / PC_CM


def ostriker64_filament_density(
    r_pc: float,
    rho_center: float,
    scale_r0_pc: float,
) -> float:
    """Evaluate the Ostriker (1964) isothermal hydrostatic cylinder density profile.

    Computes the exact analytical density distribution of an infinite,
    self-gravitating isothermal cylinder in hydrostatic equilibrium
    (Ostriker 1964, ApJ, 140, 1056, Eq. 14):

    .. math::
        \\rho(r) = \\rho_c \\left[1 + \\left(\\frac{r}{r_0}\\right)^2\\right]^{-2}

    Key properties:

    - :math:`\\rho(0) = \\rho_c` (exact on axis).
    - :math:`\\rho(r_0) = \\rho_c / 4`.
    - :math:`\\rho(r) \\propto r^{-4}` for :math:`r \\gg r_0`.
    - Total integrated mass per unit length
      :math:`\\int_0^\\infty 2\\pi r \\rho(r)\\,dr = \\pi \\rho_c r_0^2`.

    Because the profile is dimensionless in the density ratio
    :math:`\\rho(r) / \\rho_c`, ``rho_center`` may be supplied in any positive
    density unit (e.g., :math:`\\mathrm{g\\,cm^{-3}}`,
    :math:`M_\\odot\\,\\mathrm{pc}^{-3}`, or :math:`\\mathrm{cm}^{-3}`), and the
    returned value has the same unit.

    Parameters
    ----------
    r_pc : float
        Cylindrical radius :math:`r` from the filament axis in
        :math:`\\mathrm{pc}` (:math:`\\ge 0`).
    rho_center : float
        Central density :math:`\\rho_c` at :math:`r = 0` (:math:`> 0`).
    scale_r0_pc : float
        Characteristic core scale radius :math:`r_0` in :math:`\\mathrm{pc}`
        (:math:`> 0`).

    Returns
    -------
    float
        Filament density :math:`\\rho(r)` in the same units as ``rho_center``.
    """
    r = _validate_non_negative(r_pc, "r_pc")
    rho_c = _validate_positive(rho_center, "rho_center")
    r0 = _validate_positive(scale_r0_pc, "scale_r0_pc")

    if r == 0.0:
        return rho_c

    x = r / r0
    inv = 1.0 / (1.0 + x * x)
    return rho_c * (inv * inv)


def filament_line_mass_stability_ratio(
    m_line_msun_pc: float,
    sound_speed_kms: float,
) -> tuple[float, str]:
    """Compute the filament stability ratio :math:`\\Lambda = M_{\\mathrm{line}} / M_{\\mathrm{line,crit}}`.

    Compares a filament's mass per unit length against the Ostriker (1964)
    isothermal critical line mass :math:`M_{\\mathrm{line,crit}} = 2 c_s^2 / G`
    (Inutsuka & Miyama 1997, ApJ, 480, 681; André et al. 2014):

    - ``"supercritical_collapsing"`` if :math:`\\Lambda > 1.0` (self-gravity
      overwhelms thermal pressure support, driving radial collapse and
      fragmentation).
    - ``"subcritical_stable"`` if :math:`\\Lambda \\le 1.0` (thermally
      supported against radial collapse, expanding unless externally confined).

    Parameters
    ----------
    m_line_msun_pc : float
        Filament mass per unit length :math:`M_{\\mathrm{line}}` in
        :math:`M_\\odot\\,\\mathrm{pc}^{-1}` (:math:`> 0`).
    sound_speed_kms : float
        Isothermal sound speed :math:`c_s` in :math:`\\mathrm{km\\,s^{-1}}`
        (:math:`> 0`).

    Returns
    -------
    tuple[float, str]
        ``(ratio, regime)`` where ``ratio`` is
        :math:`\\Lambda = M_{\\mathrm{line}} / M_{\\mathrm{line,crit}}` and
        ``regime`` is ``"supercritical_collapsing"`` or
        ``"subcritical_stable"``.
    """
    m_line = _validate_positive(m_line_msun_pc, "m_line_msun_pc")
    m_crit = ostriker64_critical_line_mass_msun_pc(sound_speed_kms)
    ratio = m_line / m_crit
    regime = "supercritical_collapsing" if ratio > 1.0 else "subcritical_stable"
    return ratio, regime


def kelvin_helmholtz_growth_time_myr(
    wavelength_kpc: float,
    v_shear_kms: float,
    density_contrast_chi: float,
) -> float:
    """Compute the classical incompressible Kelvin-Helmholtz growth timescale.

    Evaluates the linear e-folding growth time of a planar/surface
    Kelvin-Helmholtz perturbation of wavelength :math:`\\lambda` at the shear
    interface between a cold stream of density :math:`\\rho_s = \\chi \\rho_h`
    and a hot halo of density :math:`\\rho_h` moving at relative shear velocity
    :math:`v_{\\mathrm{sh}}` (Chandrasekhar 1961; Dekel et al. 2009;
    Mandelker et al. 2016, MNRAS, 463, 3921):

    .. math::
        t_{\\mathrm{KH}} = \\frac{\\lambda}{2\\pi v_{\\mathrm{sh}}}
        \\frac{1 + \\chi}{\\sqrt{\\chi}}

    converted to :math:`\\mathrm{Myr}`. The density factor
    :math:`(1 + \\chi) / \\sqrt{\\chi}` is exactly symmetric under
    :math:`\\chi \\leftrightarrow 1 / \\chi`, achieves its minimum value of
    ``2`` at :math:`\\chi = 1`, and scales as :math:`\\sqrt{\\chi}` in the
    dense-stream limit :math:`\\chi \\gg 1`.

    Parameters
    ----------
    wavelength_kpc : float
        Perturbation wavelength :math:`\\lambda` in :math:`\\mathrm{kpc}`
        (:math:`> 0`).
    v_shear_kms : float
        Relative shear velocity :math:`v_{\\mathrm{sh}}` in
        :math:`\\mathrm{km\\,s^{-1}}` (:math:`> 0`).
    density_contrast_chi : float
        Density contrast :math:`\\chi = \\rho_s / \\rho_h` (:math:`> 0`).

    Returns
    -------
    float
        Kelvin-Helmholtz e-folding growth time :math:`t_{\\mathrm{KH}}` in
        :math:`\\mathrm{Myr}`.
    """
    lam_kpc = _validate_positive(wavelength_kpc, "wavelength_kpc")
    v_sh_kms = _validate_positive(v_shear_kms, "v_shear_kms")
    chi = _validate_positive(density_contrast_chi, "density_contrast_chi")

    lam_cm = lam_kpc * KPC_CM
    v_sh_cms = v_sh_kms * KM_CM
    density_factor = (1.0 + chi) / math.sqrt(chi)
    t_kh_s = (lam_cm / (2.0 * math.pi * v_sh_cms)) * density_factor
    return t_kh_s / MYR_S


def stream_sound_crossing_time_myr(
    stream_radius_kpc: float,
    sound_speed_kms: float,
) -> float:
    """Compute the cold-stream diameter sound-crossing timescale.

    Evaluates the characteristic acoustic crossing time across the diameter
    :math:`2 R_s` of a cylindrical cold stream (Mandelker et al. 2016, MNRAS,
    463, 3921; Mandelker et al. 2018):

    .. math::
        t_{\\mathrm{sc}} = \\frac{2 R_s}{c_s}

    converted to :math:`\\mathrm{Myr}`.

    Parameters
    ----------
    stream_radius_kpc : float
        Cylindrical stream radius :math:`R_s` in :math:`\\mathrm{kpc}`
        (:math:`> 0`).
    sound_speed_kms : float
        Isothermal sound speed :math:`c_s` inside the stream in
        :math:`\\mathrm{km\\,s^{-1}}` (:math:`> 0`).

    Returns
    -------
    float
        Stream sound-crossing timescale :math:`t_{\\mathrm{sc}}` in
        :math:`\\mathrm{Myr}`.
    """
    r_s_kpc = _validate_positive(stream_radius_kpc, "stream_radius_kpc")
    cs_kms = _validate_positive(sound_speed_kms, "sound_speed_kms")

    t_sc_s = (2.0 * r_s_kpc * KPC_CM) / (cs_kms * KM_CM)
    return t_sc_s / MYR_S


def filament_freefall_collapse_time_myr(rho_center_g_cm3: float) -> float:
    """Compute the cylindrical radial free-fall collapse timescale.

    Evaluates the characteristic radial free-fall timescale for a uniform or
    central-density-dominated self-gravitating cylinder (Pon et al. 2012, ApJ,
    756, 145; Toalá et al. 2012, ApJ, 744, 190):

    .. math::
        t_{\\mathrm{ff,cyl}} = \\sqrt{\\frac{1}{2\\pi G \\rho_c}}

    converted to :math:`\\mathrm{Myr}`.

    Parameters
    ----------
    rho_center_g_cm3 : float
        Central mass density :math:`\\rho_c` in
        :math:`\\mathrm{g\\,cm^{-3}}` (:math:`> 0`).

    Returns
    -------
    float
        Cylindrical radial free-fall timescale :math:`t_{\\mathrm{ff,cyl}}` in
        :math:`\\mathrm{Myr}`.
    """
    rho_c = _validate_positive(rho_center_g_cm3, "rho_center_g_cm3")
    t_ff_s = 1.0 / math.sqrt(2.0 * math.pi * G_CGS * rho_c)
    return t_ff_s / MYR_S


def evaluate_filament_stability(
    m_line_msun_pc: float,
    sound_speed_kms: float,
) -> FilamentStabilitySummary:
    """Evaluate Ostriker (1964) filament stability and return a frozen summary.

    Parameters
    ----------
    m_line_msun_pc : float
        Filament mass per unit length :math:`M_{\\mathrm{line}}` in
        :math:`M_\\odot\\,\\mathrm{pc}^{-1}` (:math:`> 0`).
    sound_speed_kms : float
        Isothermal sound speed :math:`c_s` in :math:`\\mathrm{km\\,s^{-1}}`
        (:math:`> 0`).

    Returns
    -------
    FilamentStabilitySummary
        Frozen summary containing critical line mass, stability ratio, and
        regime classification.
    """
    m_line = _validate_positive(m_line_msun_pc, "m_line_msun_pc")
    cs_kms = _validate_positive(sound_speed_kms, "sound_speed_kms")
    m_crit = ostriker64_critical_line_mass_msun_pc(cs_kms)
    ratio, regime = filament_line_mass_stability_ratio(m_line, cs_kms)
    return FilamentStabilitySummary(
        m_line_msun_pc=m_line,
        sound_speed_kms=cs_kms,
        critical_line_mass_msun_pc=m_crit,
        stability_ratio=ratio,
        regime=regime,
        is_supercritical=(ratio > 1.0),
    )


def evaluate_cold_stream_instability(
    stream_radius_kpc: float,
    wavelength_kpc: float,
    v_shear_kms: float,
    sound_speed_kms: float,
    density_contrast_chi: float,
) -> ColdStreamInstabilitySummary:
    """Evaluate cold-stream KH and sound-crossing timescales as a frozen summary.

    Parameters
    ----------
    stream_radius_kpc : float
        Cylindrical stream radius :math:`R_s` in :math:`\\mathrm{kpc}`
        (:math:`> 0`).
    wavelength_kpc : float
        Perturbation wavelength :math:`\\lambda` in :math:`\\mathrm{kpc}`
        (:math:`> 0`).
    v_shear_kms : float
        Relative shear velocity :math:`v_{\\mathrm{sh}}` in
        :math:`\\mathrm{km\\,s^{-1}}` (:math:`> 0`).
    sound_speed_kms : float
        Internal isothermal sound speed :math:`c_s` of the stream in
        :math:`\\mathrm{km\\,s^{-1}}` (:math:`> 0`).
    density_contrast_chi : float
        Density contrast :math:`\\chi = \\rho_s / \\rho_h` (:math:`> 0`).

    Returns
    -------
    ColdStreamInstabilitySummary
        Frozen summary containing :math:`t_{\\mathrm{KH}}`,
        :math:`t_{\\mathrm{sc}}`, their ratio, and the stream shear Mach
        number.
    """
    r_s = _validate_positive(stream_radius_kpc, "stream_radius_kpc")
    lam = _validate_positive(wavelength_kpc, "wavelength_kpc")
    v_sh = _validate_positive(v_shear_kms, "v_shear_kms")
    cs = _validate_positive(sound_speed_kms, "sound_speed_kms")
    chi = _validate_positive(density_contrast_chi, "density_contrast_chi")

    t_kh = kelvin_helmholtz_growth_time_myr(lam, v_sh, chi)
    t_sc = stream_sound_crossing_time_myr(r_s, cs)
    return ColdStreamInstabilitySummary(
        stream_radius_kpc=r_s,
        wavelength_kpc=lam,
        v_shear_kms=v_sh,
        sound_speed_kms=cs,
        density_contrast_chi=chi,
        kh_growth_time_myr=t_kh,
        sound_crossing_time_myr=t_sc,
        kh_to_sound_crossing_ratio=t_kh / t_sc,
        mach_number=v_sh / cs,
    )
