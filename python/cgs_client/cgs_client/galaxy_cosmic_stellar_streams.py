"""Pure-Python stellar tidal stream dynamics, epicyclic structure, and subhalo gap physics.

Zero-dependency, offline utilities for modeling cold stellar tidal streams
formed from disrupting globular clusters and dwarf satellites in galactic
dark-matter halos, together with dark-matter subhalo flyby gap perturbations:

- Tidal (Jacobi) radius :math:`r_t` and dimensionless tidal scale parameter
  :math:`s = [m_{\\mathrm{prog}} / ((3 - \\gamma) M_{\\mathrm{enc}})]^{1/3}`
  for a progenitor orbiting in a spherical/logarithmic galactic potential
  (Johnston 1998; Binney & Tremaine 2008).
- Orbital energy spread :math:`\\Delta E = r_t |\\mathrm{d}\\Phi/\\mathrm{d}r| = s v_c^2`,
  characteristic tidal velocity dispersion :math:`\\sigma_v = \\sqrt{3 - \\gamma}\\, s v_c`,
  physical stream width :math:`w \\propto r_t`, and secular angular length growth
  :math:`\\Delta\\psi(t)` along leading and trailing arms
  (Johnston 1998; Eyre & Binney 2011; Erkal et al. 2016).
- Epicyclic stripping-burst overdensity spacing along leading and trailing
  tidal arms :math:`y_{\\mathrm{epi}} = (4\\pi\\Omega/\\kappa)[(4\\Omega^2 - \\kappa^2)/\\kappa^2] r_t`
  (Küpper, MacLeod & Heggie 2008; Küpper, Lane & Heggie 2012).
- Dark-matter subhalo flyby impulse approximation with Plummer softening:
  perpendicular velocity kick :math:`\\Delta v_\\perp = 2 G M_{\\mathrm{sub}} b / [w (b^2 + r_s^2)]`,
  characteristic gap-opening timescale :math:`t_{\\mathrm{gap}}`, and
  time-evolving angular gap size :math:`\\Delta\\psi_{\\mathrm{gap}}(t)`
  (Carlberg 2012; Erkal & Belokurov 2015).
- Action-angle misalignment angle :math:`\\varphi` between the stream's
  principal frequency-spread vector and the progenitor orbital frequency
  vector :math:`\\boldsymbol{\\Omega}` (Eyre & Binney 2011; Sanders & Binney 2013).

All physical constants follow CODATA 2018 / SI 2019 exact CGS values and
IAU 2012/2015 astronomical definitions.

References
----------
- Johnston, K. V. (1998), ApJ, 495, 297 (analytic tidal scale parameter,
  energy spread, and stream length/width scaling).
- Binney, J., & Tremaine, S. (2008), Galactic Dynamics, 2nd ed., Princeton
  Univ. Press (Jacobi radius and epicyclic frequency relations).
- Küpper, A. H. W., MacLeod, A., & Heggie, D. C. (2008), MNRAS, 387, 1248
  (epicyclic overdensities in tidal tails).
- Eyre, A., & Binney, J. (2011), MNRAS, 413, 1852 (mechanics of tidal
  streams in action-angle coordinates).
- Carlberg, R. G. (2012), ApJ, 748, 20 (dark-matter subhalo impacts and
  stellar stream gaps).
- Küpper, A. H. W., Lane, R. R., & Heggie, D. C. (2012), MNRAS, 420, 2700
  (epicyclic stripping-burst overdensity spacing along tidal streams).
- Sanders, J. L., & Binney, J. (2013), MNRAS, 433, 1813 (stream-orbit
  misalignment in action-angle space).
- Erkal, D., & Belokurov, V. (2015), MNRAS, 450, 1136 (analytic subhalo
  flyby impulse approximation, gap-opening timescale, and gap growth).
- Erkal, D., Sanders, J. L., & Belokurov, V. (2016), MNRAS, 461, 1590
  (analytic stream width and angular length evolution).
"""

from __future__ import annotations

import math
from dataclasses import dataclass
from typing import Sequence

__all__ = [
    "AU_CM",
    "GM_SUN_CGS",
    "GYR_S",
    "G_CGS",
    "G_KPC_KM2_S2_MSUN",
    "JULIAN_YEAR_S",
    "KM_CM",
    "KM_S_TO_KPC_GYR",
    "KPC_CM",
    "MSUN_G",
    "PC_CM",
    "StellarStreamSummary",
    "SubhaloImpactSummary",
    "epicyclic_overdensity_spacing_kpc",
    "evaluate_stellar_stream",
    "evaluate_subhalo_impact",
    "jacobi_tidal_radius_kpc",
    "stream_angular_length_rad",
    "stream_orbit_misalignment_rad",
    "stream_width_kpc",
    "subhalo_gap_size_rad",
    "subhalo_gap_timescale_gyr",
    "subhalo_velocity_kick_km_s",
    "tidal_energy_spread_km2_s2",
    "tidal_scale_parameter",
    "tidal_velocity_dispersion_km_s",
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

#: Gigayear [s] (10^9 Julian years).
GYR_S: float = 1.0e9 * JULIAN_YEAR_S

#: Gravitational constant in galactic dynamical units [kpc (km/s)^2 M_sun^-1].
G_KPC_KM2_S2_MSUN: float = GM_SUN_CGS / (KPC_CM * KM_CM * KM_CM)

#: Conversion factor from km s^-1 to kpc Gyr^-1 (~1.022712).
KM_S_TO_KPC_GYR: float = (KM_CM * GYR_S) / KPC_CM


def _require_positive_finite(value: float, name: str) -> float:
    """Validate that *value* is a finite strictly positive float."""
    val = float(value)
    if not math.isfinite(val) or val <= 0.0:
        raise ValueError(f"{name} must be finite and > 0; got {value!r}")
    return val


def _require_non_negative_finite(value: float, name: str) -> float:
    """Validate that *value* is a finite non-negative float."""
    val = float(value)
    if not math.isfinite(val) or val < 0.0:
        raise ValueError(f"{name} must be finite and >= 0; got {value!r}")
    return val


def _require_potential_slope(potential_slope: float) -> float:
    """Validate local enclosed-mass logarithmic slope ``d ln M / d ln r`` in ``[0, 3)``."""
    gamma = float(potential_slope)
    if not math.isfinite(gamma) or gamma < 0.0 or gamma >= 3.0:
        raise ValueError(f"potential_slope must be finite and in [0, 3); got {potential_slope!r}")
    return gamma


def _shear_factor(potential_slope: float) -> float:
    """Dimensionless Hill/epicyclic shear factor ``(4 Omega^2 - kappa^2) / kappa^2``.

    For a spherical power-law enclosed mass profile ``M(<r) proportional to r^gamma``,
    ``kappa^2 / Omega^2 = 1 + gamma``, yielding ``(3 - gamma) / (1 + gamma)``.
    """
    gamma = _require_potential_slope(potential_slope)
    return (3.0 - gamma) / (1.0 + gamma)


@dataclass(frozen=True)
class StellarStreamSummary:
    """Summary of analytic tidal stream structural and kinematic scales.

    Attributes
    ----------
    galactocentric_radius_kpc : float
        Progenitor Galactocentric orbital radius :math:`R_{\\mathrm{gal}}` [kpc].
    circular_velocity_km_s : float
        Host circular velocity :math:`v_c` at :math:`R_{\\mathrm{gal}}` [km/s].
    progenitor_mass_msun : float
        Progenitor bound mass :math:`m_{\\mathrm{prog}}` [:math:`M_\\odot`].
    enclosed_host_mass_msun : float
        Host mass enclosed within :math:`R_{\\mathrm{gal}}` [:math:`M_\\odot`].
    potential_slope : float
        Local enclosed-mass slope :math:`\\gamma = \\mathrm{d}\\ln M_{\\mathrm{enc}}/\\mathrm{d}\\ln r`.
    age_gyr : float
        Elapsed disruption time :math:`t` [Gyr].
    tidal_scale : float
        Dimensionless tidal scale parameter :math:`s`.
    jacobi_tidal_radius_kpc : float
        Jacobi tidal radius :math:`r_t` [kpc].
    tidal_energy_spread_km2_s2 : float
        Characteristic orbital energy spread :math:`\\Delta E` [(km/s)^2].
    tidal_velocity_dispersion_km_s : float
        Characteristic tidal velocity dispersion :math:`\\sigma_v` [km/s].
    stream_width_kpc : float
        Characteristic physical stream width :math:`w` [kpc].
    stream_angular_length_rad : float
        Total angular length :math:`\\Delta\\psi` [rad].
    epicyclic_overdensity_spacing_kpc : float
        Characteristic spacing between epicyclic overdensities [kpc].
    """

    galactocentric_radius_kpc: float
    circular_velocity_km_s: float
    progenitor_mass_msun: float
    enclosed_host_mass_msun: float
    potential_slope: float
    age_gyr: float
    tidal_scale: float
    jacobi_tidal_radius_kpc: float
    tidal_energy_spread_km2_s2: float
    tidal_velocity_dispersion_km_s: float
    stream_width_kpc: float
    stream_angular_length_rad: float
    epicyclic_overdensity_spacing_kpc: float

    def to_dict(self) -> dict[str, float]:
        """Return a JSON-serializable dictionary of stream diagnostics."""
        return {
            "galactocentric_radius_kpc": self.galactocentric_radius_kpc,
            "circular_velocity_km_s": self.circular_velocity_km_s,
            "progenitor_mass_msun": self.progenitor_mass_msun,
            "enclosed_host_mass_msun": self.enclosed_host_mass_msun,
            "potential_slope": self.potential_slope,
            "age_gyr": self.age_gyr,
            "tidal_scale": self.tidal_scale,
            "jacobi_tidal_radius_kpc": self.jacobi_tidal_radius_kpc,
            "tidal_energy_spread_km2_s2": self.tidal_energy_spread_km2_s2,
            "tidal_velocity_dispersion_km_s": self.tidal_velocity_dispersion_km_s,
            "stream_width_kpc": self.stream_width_kpc,
            "stream_angular_length_rad": self.stream_angular_length_rad,
            "epicyclic_overdensity_spacing_kpc": self.epicyclic_overdensity_spacing_kpc,
        }


@dataclass(frozen=True)
class SubhaloImpactSummary:
    """Summary of a dark-matter subhalo flyby perturbation on a stellar stream.

    Attributes
    ----------
    subhalo_mass_msun : float
        Perturbing subhalo mass :math:`M_{\\mathrm{sub}}` [:math:`M_\\odot`].
    impact_parameter_kpc : float
        Closest-approach impact parameter :math:`b` [kpc].
    plummer_scale_radius_kpc : float
        Plummer softening scale radius :math:`r_s` [kpc].
    relative_velocity_km_s : float
        Relative flyby speed :math:`w` [km/s].
    galactocentric_radius_kpc : float
        Stream Galactocentric radius :math:`R_{\\mathrm{gal}}` [kpc].
    time_since_impact_gyr : float
        Time elapsed since closest approach :math:`t` [Gyr].
    potential_slope : float
        Local enclosed-mass slope :math:`\\gamma = \\mathrm{d}\\ln M_{\\mathrm{enc}}/\\mathrm{d}\\ln r`.
    velocity_kick_km_s : float
        Perpendicular impulse velocity kick :math:`\\Delta v_\\perp` [km/s].
    gap_timescale_gyr : float
        Characteristic gap-opening timescale :math:`t_{\\mathrm{gap}}` [Gyr].
    gap_size_rad : float
        Time-evolving angular gap size :math:`\\Delta\\psi_{\\mathrm{gap}}` [rad].
    central_density_ratio : float
        Fractional central stream density :math:`\\rho(0, t) / \\rho_0 = (1 + t / t_{\\mathrm{gap}})^{-1}`.
    """

    subhalo_mass_msun: float
    impact_parameter_kpc: float
    plummer_scale_radius_kpc: float
    relative_velocity_km_s: float
    galactocentric_radius_kpc: float
    time_since_impact_gyr: float
    potential_slope: float
    velocity_kick_km_s: float
    gap_timescale_gyr: float
    gap_size_rad: float
    central_density_ratio: float

    def to_dict(self) -> dict[str, float]:
        """Return a JSON-serializable dictionary of subhalo impact diagnostics."""
        return {
            "subhalo_mass_msun": self.subhalo_mass_msun,
            "impact_parameter_kpc": self.impact_parameter_kpc,
            "plummer_scale_radius_kpc": self.plummer_scale_radius_kpc,
            "relative_velocity_km_s": self.relative_velocity_km_s,
            "galactocentric_radius_kpc": self.galactocentric_radius_kpc,
            "time_since_impact_gyr": self.time_since_impact_gyr,
            "potential_slope": self.potential_slope,
            "velocity_kick_km_s": self.velocity_kick_km_s,
            "gap_timescale_gyr": self.gap_timescale_gyr,
            "gap_size_rad": self.gap_size_rad,
            "central_density_ratio": self.central_density_ratio,
        }


def tidal_scale_parameter(
    progenitor_mass_msun: float,
    enclosed_host_mass_msun: float,
    *,
    potential_slope: float = 0.0,
) -> float:
    """Compute the dimensionless tidal scale parameter :math:`s`.

    Following Johnston (1998, Eq. 1) and Binney & Tremaine (2008, Eq. 8.91):

    .. math::

        s = \\left(\\frac{m_{\\mathrm{prog}}}{(3 - \\gamma) M_{\\mathrm{enc}}}\\right)^{1/3}

    where :math:`\\gamma = \\mathrm{d}\\ln M_{\\mathrm{enc}}/\\mathrm{d}\\ln r \\in [0, 3)`
    is the local enclosed-mass slope (``potential_slope=0.0`` recovers the
    classical spherical/Keplerian :math:`[m_{\\mathrm{prog}} / (3 M_{\\mathrm{enc}})]^{1/3}`,
    and ``potential_slope=1.0`` corresponds to a flat-rotation-curve logarithmic halo).

    Parameters
    ----------
    progenitor_mass_msun : float
        Bound mass of the disrupting globular cluster or dwarf satellite [:math:`M_\\odot`].
    enclosed_host_mass_msun : float
        Host galaxy mass enclosed within the progenitor's Galactocentric radius [:math:`M_\\odot`].
    potential_slope : float, optional
        Local enclosed-mass slope :math:`\\gamma \\in [0, 3)`. Default is ``0.0``.

    Returns
    -------
    float
        Dimensionless tidal scale parameter :math:`s`.
    """
    m_prog = _require_positive_finite(progenitor_mass_msun, "progenitor_mass_msun")
    m_enc = _require_positive_finite(enclosed_host_mass_msun, "enclosed_host_mass_msun")
    gamma = _require_potential_slope(potential_slope)
    return math.pow(m_prog / ((3.0 - gamma) * m_enc), 1.0 / 3.0)


def jacobi_tidal_radius_kpc(
    galactocentric_radius_kpc: float,
    progenitor_mass_msun: float,
    enclosed_host_mass_msun: float,
    *,
    potential_slope: float = 0.0,
) -> float:
    """Compute the Jacobi (tidal) radius :math:`r_t` [kpc] of a disrupting satellite.

    .. math::

        r_t = R_{\\mathrm{gal}} \\left(
            \\frac{m_{\\mathrm{prog}}}{(3 - \\gamma) M_{\\mathrm{enc}}}
        \\right)^{1/3}

    Parameters
    ----------
    galactocentric_radius_kpc : float
        Galactocentric orbital radius :math:`R_{\\mathrm{gal}}` [kpc].
    progenitor_mass_msun : float
        Progenitor mass :math:`m_{\\mathrm{prog}}` [:math:`M_\\odot`].
    enclosed_host_mass_msun : float
        Enclosed host mass :math:`M_{\\mathrm{enc}}` [:math:`M_\\odot`].
    potential_slope : float, optional
        Local enclosed-mass slope :math:`\\gamma \\in [0, 3)`. Default is ``0.0``.

    Returns
    -------
    float
        Jacobi tidal radius :math:`r_t` [kpc].
    """
    r_gal = _require_positive_finite(galactocentric_radius_kpc, "galactocentric_radius_kpc")
    scale = tidal_scale_parameter(
        progenitor_mass_msun,
        enclosed_host_mass_msun,
        potential_slope=potential_slope,
    )
    return r_gal * scale


def tidal_energy_spread_km2_s2(
    progenitor_mass_msun: float,
    enclosed_host_mass_msun: float,
    circular_velocity_km_s: float,
    *,
    potential_slope: float = 0.0,
) -> float:
    """Compute the characteristic orbital energy spread :math:`\\Delta E` [(km/s)^2].

    Following Johnston (1998, Eq. 3), stars stripped across the Lagrange
    points :math:`L_1, L_2` acquire an orbital energy scale:

    .. math::

        \\Delta E = r_t \\left|\\frac{\\mathrm{d}\\Phi}{\\mathrm{d}r}\\right|
                  = r_t \\frac{v_c^2}{R_{\\mathrm{gal}}} = s v_c^2

    Parameters
    ----------
    progenitor_mass_msun : float
        Progenitor mass :math:`m_{\\mathrm{prog}}` [:math:`M_\\odot`].
    enclosed_host_mass_msun : float
        Enclosed host mass :math:`M_{\\mathrm{enc}}` [:math:`M_\\odot`].
    circular_velocity_km_s : float
        Host circular velocity :math:`v_c` [km/s].
    potential_slope : float, optional
        Local enclosed-mass slope :math:`\\gamma \\in [0, 3)`. Default is ``0.0``.

    Returns
    -------
    float
        Characteristic orbital energy spread :math:`\\Delta E` [(km/s)^2].
    """
    v_c = _require_positive_finite(circular_velocity_km_s, "circular_velocity_km_s")
    scale = tidal_scale_parameter(
        progenitor_mass_msun,
        enclosed_host_mass_msun,
        potential_slope=potential_slope,
    )
    return scale * v_c * v_c


def tidal_velocity_dispersion_km_s(
    progenitor_mass_msun: float,
    enclosed_host_mass_msun: float,
    circular_velocity_km_s: float,
    *,
    potential_slope: float = 0.0,
) -> float:
    """Compute the characteristic tidal velocity dispersion :math:`\\sigma_v` [km/s].

    From :math:`\\sigma_v = (G m_{\\mathrm{prog}} / r_t)^{1/2}` with
    :math:`v_c^2 = G M_{\\mathrm{enc}} / R_{\\mathrm{gal}}`, this reduces to:

    .. math::

        \\sigma_v = \\sqrt{3 - \\gamma}\\, s v_c

    Parameters
    ----------
    progenitor_mass_msun : float
        Progenitor mass :math:`m_{\\mathrm{prog}}` [:math:`M_\\odot`].
    enclosed_host_mass_msun : float
        Enclosed host mass :math:`M_{\\mathrm{enc}}` [:math:`M_\\odot`].
    circular_velocity_km_s : float
        Host circular velocity :math:`v_c` [km/s].
    potential_slope : float, optional
        Local enclosed-mass slope :math:`\\gamma \\in [0, 3)`. Default is ``0.0``.

    Returns
    -------
    float
        Characteristic tidal velocity dispersion :math:`\\sigma_v` [km/s].
    """
    v_c = _require_positive_finite(circular_velocity_km_s, "circular_velocity_km_s")
    gamma = _require_potential_slope(potential_slope)
    scale = tidal_scale_parameter(
        progenitor_mass_msun,
        enclosed_host_mass_msun,
        potential_slope=gamma,
    )
    return math.sqrt(3.0 - gamma) * scale * v_c


def stream_width_kpc(
    galactocentric_radius_kpc: float,
    progenitor_mass_msun: float,
    enclosed_host_mass_msun: float,
    *,
    potential_slope: float = 0.0,
    width_factor: float = 1.0,
) -> float:
    """Compute the characteristic physical width :math:`w` [kpc] of a cold tidal stream.

    Following Johnston (1998) and Erkal et al. (2016), the transverse width of
    a cold stream scales directly with the progenitor Jacobi tidal radius:

    .. math::

        w = f_w r_t

    Parameters
    ----------
    galactocentric_radius_kpc : float
        Galactocentric orbital radius :math:`R_{\\mathrm{gal}}` [kpc].
    progenitor_mass_msun : float
        Progenitor mass :math:`m_{\\mathrm{prog}}` [:math:`M_\\odot`].
    enclosed_host_mass_msun : float
        Enclosed host mass :math:`M_{\\mathrm{enc}}` [:math:`M_\\odot`].
    potential_slope : float, optional
        Local enclosed-mass slope :math:`\\gamma \\in [0, 3)`. Default is ``0.0``.
    width_factor : float, optional
        Dimensionless geometric factor :math:`f_w > 0` relating stream width to
        :math:`r_t`. Default is ``1.0``.

    Returns
    -------
    float
        Physical stream width :math:`w` [kpc].
    """
    f_w = _require_positive_finite(width_factor, "width_factor")
    r_t = jacobi_tidal_radius_kpc(
        galactocentric_radius_kpc,
        progenitor_mass_msun,
        enclosed_host_mass_msun,
        potential_slope=potential_slope,
    )
    return f_w * r_t


def stream_angular_length_rad(
    age_gyr: float,
    galactocentric_radius_kpc: float,
    circular_velocity_km_s: float,
    progenitor_mass_msun: float,
    enclosed_host_mass_msun: float,
    *,
    potential_slope: float = 1.0,
    both_arms: bool = True,
) -> float:
    """Compute secular tidal stream angular length :math:`\\Delta\\psi(t)` [rad].

    In the rotating Hill approximation for stars released at :math:`L_1, L_2`
    (Küpper, Lane & Heggie 2012; Johnston 1998; Erkal et al. 2016), the
    secular drift angular speed of a single tidal arm is:

    .. math::

        |\\Delta\\Omega| = 2 \\frac{4\\Omega^2 - \\kappa^2}{\\kappa^2} s \\Omega
                         = 2 \\frac{3 - \\gamma}{1 + \\gamma} s \\Omega

    where :math:`\\Omega = v_c / R_{\\mathrm{gal}}` is the progenitor orbital
    angular frequency. Including both leading and trailing arms multiplies the
    single-arm angular length by 2 (giving :math:`\\Delta\\psi = 4 s \\Omega t`
    for a flat-rotation-curve halo with :math:`\\gamma = 1`).

    Parameters
    ----------
    age_gyr : float
        Elapsed disruption time :math:`t \\ge 0` [Gyr].
    galactocentric_radius_kpc : float
        Galactocentric orbital radius :math:`R_{\\mathrm{gal}}` [kpc].
    circular_velocity_km_s : float
        Host circular velocity :math:`v_c` [km/s].
    progenitor_mass_msun : float
        Progenitor mass :math:`m_{\\mathrm{prog}}` [:math:`M_\\odot`].
    enclosed_host_mass_msun : float
        Enclosed host mass :math:`M_{\\mathrm{enc}}` [:math:`M_\\odot`].
    potential_slope : float, optional
        Local enclosed-mass slope :math:`\\gamma \\in [0, 3)`. Default is ``1.0``
        (flat rotation curve / logarithmic halo).
    both_arms : bool, optional
        If ``True`` (default), return combined leading + trailing angular length;
        if ``False``, return single-arm angular length.

    Returns
    -------
    float
        Angular length :math:`\\Delta\\psi(t)` [rad].
    """
    t_gyr = _require_non_negative_finite(age_gyr, "age_gyr")
    r_gal = _require_positive_finite(galactocentric_radius_kpc, "galactocentric_radius_kpc")
    v_c = _require_positive_finite(circular_velocity_km_s, "circular_velocity_km_s")
    gamma = _require_potential_slope(potential_slope)
    scale = tidal_scale_parameter(
        progenitor_mass_msun,
        enclosed_host_mass_msun,
        potential_slope=gamma,
    )
    omega_rad_per_gyr = (v_c * KM_S_TO_KPC_GYR) / r_gal
    shear = _shear_factor(gamma)
    arm_factor = 2.0 if both_arms else 1.0
    return arm_factor * 2.0 * shear * scale * omega_rad_per_gyr * t_gyr


def epicyclic_overdensity_spacing_kpc(
    galactocentric_radius_kpc: float,
    progenitor_mass_msun: float,
    enclosed_host_mass_msun: float,
    *,
    potential_slope: float = 1.0,
) -> float:
    """Compute the epicyclic overdensity spacing :math:`y_{\\mathrm{epi}}` [kpc].

    Following Küpper, MacLeod & Heggie (2008, Eq. 12) and Küpper, Lane & Heggie
    (2012, Eq. 12), stars escaping through :math:`L_1, L_2` slow to a cusp once
    every epicyclic period :math:`T_{\\mathrm{epi}} = 2\\pi / \\kappa`, creating
    periodic density enhancements separated along each tidal arm by:

    .. math::

        y_{\\mathrm{epi}} = \\frac{4\\pi\\Omega}{\\kappa}
                            \\frac{4\\Omega^2 - \\kappa^2}{\\kappa^2} r_t
                          = \\frac{4\\pi}{\\sqrt{1 + \\gamma}}
                            \\frac{3 - \\gamma}{1 + \\gamma} r_t

    For a flat rotation curve (:math:`\\gamma = 1`, :math:`\\kappa = \\sqrt{2}\\Omega`),
    :math:`y_{\\mathrm{epi}} = 2\\sqrt{2}\\pi r_t \\approx 8.886\\, r_t`.
    For a Keplerian potential (:math:`\\gamma = 0`, :math:`\\kappa = \\Omega`),
    :math:`y_{\\mathrm{epi}} = 12\\pi r_t \\approx 37.70\\, r_t`.

    Parameters
    ----------
    galactocentric_radius_kpc : float
        Galactocentric orbital radius :math:`R_{\\mathrm{gal}}` [kpc].
    progenitor_mass_msun : float
        Progenitor mass :math:`m_{\\mathrm{prog}}` [:math:`M_\\odot`].
    enclosed_host_mass_msun : float
        Enclosed host mass :math:`M_{\\mathrm{enc}}` [:math:`M_\\odot`].
    potential_slope : float, optional
        Local enclosed-mass slope :math:`\\gamma \\in [0, 3)`. Default is ``1.0``
        (flat rotation curve / logarithmic halo).

    Returns
    -------
    float
        Spatial distance :math:`y_{\\mathrm{epi}}` between consecutive epicyclic
        overdensities [kpc].
    """
    gamma = _require_potential_slope(potential_slope)
    r_t = jacobi_tidal_radius_kpc(
        galactocentric_radius_kpc,
        progenitor_mass_msun,
        enclosed_host_mass_msun,
        potential_slope=gamma,
    )
    omega_over_kappa = 1.0 / math.sqrt(1.0 + gamma)
    shear = _shear_factor(gamma)
    return 4.0 * math.pi * omega_over_kappa * shear * r_t


def subhalo_velocity_kick_km_s(
    subhalo_mass_msun: float,
    impact_parameter_kpc: float,
    relative_velocity_km_s: float,
    *,
    plummer_scale_radius_kpc: float = 0.0,
) -> float:
    """Compute the perpendicular impulse velocity kick :math:`\\Delta v_\\perp` [km/s].

    For a dark-matter subhalo with a Plummer density profile (mass
    :math:`M_{\\mathrm{sub}}`, scale radius :math:`r_s`) passing a stellar stream
    at closest-approach impact parameter :math:`b` with relative speed :math:`w`
    (Erkal & Belokurov 2015, Eq. 2–5):

    .. math::

        \\Delta v_\\perp = \\frac{2 G M_{\\mathrm{sub}} b}{w (b^2 + r_s^2)}

    In the point-mass limit (:math:`r_s = 0, b > 0`), this reduces to the
    classical Spitzer impulse kick :math:`2 G M_{\\mathrm{sub}} / (w b)`.

    Parameters
    ----------
    subhalo_mass_msun : float
        Subhalo mass :math:`M_{\\mathrm{sub}}` [:math:`M_\\odot`].
    impact_parameter_kpc : float
        Closest-approach impact parameter :math:`b \\ge 0` [kpc].
    relative_velocity_km_s : float
        Relative flyby speed :math:`w > 0` [km/s].
    plummer_scale_radius_kpc : float, optional
        Plummer softening scale radius :math:`r_s \\ge 0` [kpc]. Default is ``0.0``.

    Returns
    -------
    float
        Perpendicular velocity impulse :math:`\\Delta v_\\perp` [km/s].
    """
    m_sub = _require_positive_finite(subhalo_mass_msun, "subhalo_mass_msun")
    b = _require_non_negative_finite(impact_parameter_kpc, "impact_parameter_kpc")
    w = _require_positive_finite(relative_velocity_km_s, "relative_velocity_km_s")
    r_s = _require_non_negative_finite(plummer_scale_radius_kpc, "plummer_scale_radius_kpc")
    denom_sq = b * b + r_s * r_s
    if denom_sq <= 0.0:
        raise ValueError("impact_parameter_kpc and plummer_scale_radius_kpc cannot both be zero")
    return (2.0 * G_KPC_KM2_S2_MSUN * m_sub * b) / (w * denom_sq)


def subhalo_gap_timescale_gyr(
    subhalo_mass_msun: float,
    impact_parameter_kpc: float,
    relative_velocity_km_s: float,
    *,
    plummer_scale_radius_kpc: float = 0.0,
    potential_slope: float = 1.0,
) -> float:
    """Compute the characteristic subhalo gap-opening timescale :math:`t_{\\mathrm{gap}}` [Gyr].

    In the Erkal & Belokurov (2015, Eq. 19–22) analytic gap model, the central
    stream density decays after impact as
    :math:`\\rho(0, t) / \\rho_0 = (1 + t / t_{\\mathrm{gap}})^{-1}`, with
    characteristic timescale:

    .. math::

        t_{\\mathrm{gap}} = \\frac{w (b^2 + r_s^2)}{2 f_{\\mathrm{shear}} G M_{\\mathrm{sub}}}

    where :math:`f_{\\mathrm{shear}} = (4\\Omega^2 - \\kappa^2) / \\kappa^2 = (3 - \\gamma) / (1 + \\gamma)`
    equals 1 for a flat-rotation-curve halo (:math:`\\gamma = 1`).

    Parameters
    ----------
    subhalo_mass_msun : float
        Subhalo mass :math:`M_{\\mathrm{sub}}` [:math:`M_\\odot`].
    impact_parameter_kpc : float
        Closest-approach impact parameter :math:`b \\ge 0` [kpc].
    relative_velocity_km_s : float
        Relative flyby speed :math:`w > 0` [km/s].
    plummer_scale_radius_kpc : float, optional
        Plummer softening scale radius :math:`r_s \\ge 0` [kpc]. Default is ``0.0``.
    potential_slope : float, optional
        Local enclosed-mass slope :math:`\\gamma \\in [0, 3)`. Default is ``1.0``.

    Returns
    -------
    float
        Characteristic gap-opening timescale :math:`t_{\\mathrm{gap}}` [Gyr].
    """
    m_sub = _require_positive_finite(subhalo_mass_msun, "subhalo_mass_msun")
    b = _require_non_negative_finite(impact_parameter_kpc, "impact_parameter_kpc")
    w = _require_positive_finite(relative_velocity_km_s, "relative_velocity_km_s")
    r_s = _require_non_negative_finite(plummer_scale_radius_kpc, "plummer_scale_radius_kpc")
    shear = _shear_factor(potential_slope)
    b_eff_sq = b * b + r_s * r_s
    if b_eff_sq <= 0.0:
        raise ValueError("impact_parameter_kpc and plummer_scale_radius_kpc cannot both be zero")
    # Units: [km/s * kpc^2] / [kpc * (km/s)^2] = kpc / (km/s); divide by KM_S_TO_KPC_GYR -> Gyr.
    t_kpc_per_kms = (w * b_eff_sq) / (2.0 * shear * G_KPC_KM2_S2_MSUN * m_sub)
    return t_kpc_per_kms / KM_S_TO_KPC_GYR


def subhalo_gap_size_rad(
    time_since_impact_gyr: float,
    subhalo_mass_msun: float,
    impact_parameter_kpc: float,
    relative_velocity_km_s: float,
    galactocentric_radius_kpc: float,
    *,
    plummer_scale_radius_kpc: float = 0.0,
    potential_slope: float = 1.0,
) -> float:
    """Compute the time-evolving angular gap size :math:`\\Delta\\psi_{\\mathrm{gap}}(t)` [rad].

    Following Erkal & Belokurov (2015, Eq. 24–26), the peak along-stream
    velocity kick :math:`\\Delta v_{\\parallel,\\max} = G M_{\\mathrm{sub}} / (w B)`
    (with effective impact scale :math:`B = \\sqrt{b^2 + r_s^2}`) drives
    secular differential orbital drift that opens an angular gap:

    .. math::

        \\Delta\\psi_{\\mathrm{gap}}(t)
            = \\frac{2 f_{\\mathrm{shear}} G M_{\\mathrm{sub}}}{w B R_{\\mathrm{gal}}} t
            = \\frac{B}{R_{\\mathrm{gal}}} \\frac{t}{t_{\\mathrm{gap}}}

    Parameters
    ----------
    time_since_impact_gyr : float
        Elapsed time since subhalo flyby :math:`t \\ge 0` [Gyr].
    subhalo_mass_msun : float
        Subhalo mass :math:`M_{\\mathrm{sub}}` [:math:`M_\\odot`].
    impact_parameter_kpc : float
        Closest-approach impact parameter :math:`b \\ge 0` [kpc].
    relative_velocity_km_s : float
        Relative flyby speed :math:`w > 0` [km/s].
    galactocentric_radius_kpc : float
        Stream Galactocentric radius :math:`R_{\\mathrm{gal}}` [kpc].
    plummer_scale_radius_kpc : float, optional
        Plummer softening scale radius :math:`r_s \\ge 0` [kpc]. Default is ``0.0``.
    potential_slope : float, optional
        Local enclosed-mass slope :math:`\\gamma \\in [0, 3)`. Default is ``1.0``.

    Returns
    -------
    float
        Angular gap size :math:`\\Delta\\psi_{\\mathrm{gap}}(t)` [rad].
    """
    t_gyr = _require_non_negative_finite(time_since_impact_gyr, "time_since_impact_gyr")
    r_gal = _require_positive_finite(galactocentric_radius_kpc, "galactocentric_radius_kpc")
    b = _require_non_negative_finite(impact_parameter_kpc, "impact_parameter_kpc")
    r_s = _require_non_negative_finite(plummer_scale_radius_kpc, "plummer_scale_radius_kpc")
    t_gap = subhalo_gap_timescale_gyr(
        subhalo_mass_msun,
        b,
        relative_velocity_km_s,
        plummer_scale_radius_kpc=r_s,
        potential_slope=potential_slope,
    )
    b_eff = math.hypot(b, r_s)
    return (b_eff / r_gal) * (t_gyr / t_gap)


def stream_orbit_misalignment_rad(
    orbit_frequency_vec: Sequence[float],
    stream_frequency_vec: Sequence[float],
) -> float:
    """Compute the action-angle misalignment angle :math:`\\varphi` [rad].

    Following Eyre & Binney (2011) and Sanders & Binney (2013, Eq. 5–6), a
    tidal stream elongates along the principal frequency-spread eigenvector
    :math:`\\mathbf{e}_1` rather than the progenitor orbital frequency vector
    :math:`\\boldsymbol{\\Omega}`. Because a stream has symmetric leading and
    trailing directions :math:`\\pm\\mathbf{e}_1`, the undirected misalignment
    angle lies in :math:`[0, \\pi/2]`:

    .. math::

        \\varphi = \\arccos\\left(
            \\frac{|\\boldsymbol{\\Omega} \\cdot \\mathbf{e}_1|}
                  {\\|\\boldsymbol{\\Omega}\\| \\, \\|\\mathbf{e}_1\\|}
        \\right)

    Parameters
    ----------
    orbit_frequency_vec : Sequence[float]
        Progenitor orbital frequency vector :math:`\\boldsymbol{\\Omega}`
        (e.g. 3-component :math:`(\\Omega_r, \\Omega_\\phi, \\Omega_z)`).
    stream_frequency_vec : Sequence[float]
        Stream principal frequency-spread vector :math:`\\mathbf{e}_1`, matching
        the dimensionality of ``orbit_frequency_vec``.

    Returns
    -------
    float
        Misalignment angle :math:`\\varphi \\in [0, \\pi/2]` [rad].
    """
    n_orb = len(orbit_frequency_vec)
    n_str = len(stream_frequency_vec)
    if n_orb < 2 or n_orb != n_str:
        raise ValueError(
            "orbit_frequency_vec and stream_frequency_vec must have the same length >= 2; "
            f"got lengths {n_orb} and {n_str}"
        )

    dot = 0.0
    norm_orb_sq = 0.0
    norm_str_sq = 0.0
    for idx in range(n_orb):
        o_val = float(orbit_frequency_vec[idx])
        s_val = float(stream_frequency_vec[idx])
        if not math.isfinite(o_val):
            raise ValueError(f"orbit_frequency_vec[{idx}] must be finite; got {orbit_frequency_vec[idx]!r}")
        if not math.isfinite(s_val):
            raise ValueError(f"stream_frequency_vec[{idx}] must be finite; got {stream_frequency_vec[idx]!r}")
        dot += o_val * s_val
        norm_orb_sq += o_val * o_val
        norm_str_sq += s_val * s_val

    if norm_orb_sq <= 0.0:
        raise ValueError("orbit_frequency_vec must have non-zero norm")
    if norm_str_sq <= 0.0:
        raise ValueError("stream_frequency_vec must have non-zero norm")

    cos_phi = abs(dot) / math.sqrt(norm_orb_sq * norm_str_sq)
    cos_phi_clamped = min(1.0, max(0.0, cos_phi))
    return math.acos(cos_phi_clamped)


def evaluate_stellar_stream(
    galactocentric_radius_kpc: float,
    circular_velocity_km_s: float,
    progenitor_mass_msun: float,
    enclosed_host_mass_msun: float,
    age_gyr: float,
    *,
    potential_slope: float = 1.0,
    width_factor: float = 1.0,
    both_arms: bool = True,
) -> StellarStreamSummary:
    """Evaluate a complete analytic stellar tidal stream diagnostic bundle.

    Parameters
    ----------
    galactocentric_radius_kpc : float
        Galactocentric orbital radius :math:`R_{\\mathrm{gal}}` [kpc].
    circular_velocity_km_s : float
        Host circular velocity :math:`v_c` [km/s].
    progenitor_mass_msun : float
        Progenitor bound mass :math:`m_{\\mathrm{prog}}` [:math:`M_\\odot`].
    enclosed_host_mass_msun : float
        Enclosed host mass :math:`M_{\\mathrm{enc}}` [:math:`M_\\odot`].
    age_gyr : float
        Elapsed disruption time :math:`t \\ge 0` [Gyr].
    potential_slope : float, optional
        Local enclosed-mass slope :math:`\\gamma \\in [0, 3)`. Default is ``1.0``.
    width_factor : float, optional
        Dimensionless width factor :math:`f_w > 0`. Default is ``1.0``.
    both_arms : bool, optional
        Include both leading and trailing arms in ``stream_angular_length_rad``.
        Default is ``True``.

    Returns
    -------
    StellarStreamSummary
        Frozen dataclass containing all tidal stream scales.
    """
    r_gal = _require_positive_finite(galactocentric_radius_kpc, "galactocentric_radius_kpc")
    v_c = _require_positive_finite(circular_velocity_km_s, "circular_velocity_km_s")
    m_prog = _require_positive_finite(progenitor_mass_msun, "progenitor_mass_msun")
    m_enc = _require_positive_finite(enclosed_host_mass_msun, "enclosed_host_mass_msun")
    t_gyr = _require_non_negative_finite(age_gyr, "age_gyr")
    gamma = _require_potential_slope(potential_slope)

    s = tidal_scale_parameter(m_prog, m_enc, potential_slope=gamma)
    r_t = jacobi_tidal_radius_kpc(r_gal, m_prog, m_enc, potential_slope=gamma)
    d_e = tidal_energy_spread_km2_s2(m_prog, m_enc, v_c, potential_slope=gamma)
    sig_v = tidal_velocity_dispersion_km_s(m_prog, m_enc, v_c, potential_slope=gamma)
    width = stream_width_kpc(r_gal, m_prog, m_enc, potential_slope=gamma, width_factor=width_factor)
    length = stream_angular_length_rad(
        t_gyr,
        r_gal,
        v_c,
        m_prog,
        m_enc,
        potential_slope=gamma,
        both_arms=both_arms,
    )
    y_epi = epicyclic_overdensity_spacing_kpc(r_gal, m_prog, m_enc, potential_slope=gamma)
    return StellarStreamSummary(
        galactocentric_radius_kpc=r_gal,
        circular_velocity_km_s=v_c,
        progenitor_mass_msun=m_prog,
        enclosed_host_mass_msun=m_enc,
        potential_slope=gamma,
        age_gyr=t_gyr,
        tidal_scale=s,
        jacobi_tidal_radius_kpc=r_t,
        tidal_energy_spread_km2_s2=d_e,
        tidal_velocity_dispersion_km_s=sig_v,
        stream_width_kpc=width,
        stream_angular_length_rad=length,
        epicyclic_overdensity_spacing_kpc=y_epi,
    )


def evaluate_subhalo_impact(
    subhalo_mass_msun: float,
    impact_parameter_kpc: float,
    relative_velocity_km_s: float,
    galactocentric_radius_kpc: float,
    time_since_impact_gyr: float,
    *,
    plummer_scale_radius_kpc: float = 0.0,
    potential_slope: float = 1.0,
) -> SubhaloImpactSummary:
    """Evaluate a complete dark-matter subhalo flyby impact diagnostic bundle.

    Parameters
    ----------
    subhalo_mass_msun : float
        Subhalo mass :math:`M_{\\mathrm{sub}}` [:math:`M_\\odot`].
    impact_parameter_kpc : float
        Closest-approach impact parameter :math:`b \\ge 0` [kpc].
    relative_velocity_km_s : float
        Relative flyby speed :math:`w > 0` [km/s].
    galactocentric_radius_kpc : float
        Stream Galactocentric radius :math:`R_{\\mathrm{gal}}` [kpc].
    time_since_impact_gyr : float
        Elapsed time since impact :math:`t \\ge 0` [Gyr].
    plummer_scale_radius_kpc : float, optional
        Plummer softening scale radius :math:`r_s \\ge 0` [kpc]. Default is ``0.0``.
    potential_slope : float, optional
        Local enclosed-mass slope :math:`\\gamma \\in [0, 3)`. Default is ``1.0``.

    Returns
    -------
    SubhaloImpactSummary
        Frozen dataclass containing velocity kick, gap timescale, gap size,
        and central density contrast.
    """
    m_sub = _require_positive_finite(subhalo_mass_msun, "subhalo_mass_msun")
    b = _require_non_negative_finite(impact_parameter_kpc, "impact_parameter_kpc")
    w = _require_positive_finite(relative_velocity_km_s, "relative_velocity_km_s")
    r_gal = _require_positive_finite(galactocentric_radius_kpc, "galactocentric_radius_kpc")
    t_gyr = _require_non_negative_finite(time_since_impact_gyr, "time_since_impact_gyr")
    r_s = _require_non_negative_finite(plummer_scale_radius_kpc, "plummer_scale_radius_kpc")
    gamma = _require_potential_slope(potential_slope)

    dv_perp = subhalo_velocity_kick_km_s(m_sub, b, w, plummer_scale_radius_kpc=r_s)
    t_gap = subhalo_gap_timescale_gyr(m_sub, b, w, plummer_scale_radius_kpc=r_s, potential_slope=gamma)
    gap_rad = subhalo_gap_size_rad(
        t_gyr,
        m_sub,
        b,
        w,
        r_gal,
        plummer_scale_radius_kpc=r_s,
        potential_slope=gamma,
    )
    density_ratio = 1.0 / (1.0 + t_gyr / t_gap)
    return SubhaloImpactSummary(
        subhalo_mass_msun=m_sub,
        impact_parameter_kpc=b,
        plummer_scale_radius_kpc=r_s,
        relative_velocity_km_s=w,
        galactocentric_radius_kpc=r_gal,
        time_since_impact_gyr=t_gyr,
        potential_slope=gamma,
        velocity_kick_km_s=dv_perp,
        gap_timescale_gyr=t_gap,
        gap_size_rad=gap_rad,
        central_density_ratio=density_ratio,
    )
