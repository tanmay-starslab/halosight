"""Pure-Python dwarf galaxy dynamics, stellar mass-metallicity, and surface brightness.

Zero-dependency, offline utilities implementing canonical scaling relations and
dynamical mass estimators for Local Group and cosmological dwarf galaxies
without requiring ``astropy`` or ``scipy``:

- **Wolf et al. (2010) half-light dynamical mass estimator**: anisotropy-
  insensitive spherical dynamical mass within the 3D deprojected half-light
  radius :math:`r_{1/2} \\approx \\frac{4}{3} R_e`:

  .. math::

     M_{1/2} = \\frac{4 \\, \\sigma_{\\mathrm{los}}^2 \\, R_e}{G}
     \\approx 930 \\left(\\frac{\\sigma_{\\mathrm{los}}}{\\mathrm{km\\,s^{-1}}}\\right)^2
     \\left(\\frac{R_e}{\\mathrm{pc}}\\right) M_\\odot

- **Walker et al. (2009) half-light mass estimator**: enclosed mass within the
  2D projected half-light radius :math:`R_e`:

  .. math::

     M(< R_e) = \\frac{5 \\, \\sigma_{\\mathrm{los}}^2 \\, R_e}{2 G}
     = \\frac{5}{8} M_{1/2}

- **Half-light circular velocity**: exact Wolf et al. (2010) relation
  :math:`v_{1/2} = \\sqrt{G M_{1/2} / r_{1/2}} = \\sqrt{3}\\,\\sigma_{\\mathrm{los}}`.
- **Kirby et al. (2013) dwarf stellar mass-metallicity relation (MZR)**:
  universal Local Group dwarf galaxy relation
  :math:`\\langle[\\mathrm{Fe/H}]\\rangle = -1.69 + 0.30 \\log_{10}(M_\\star / 10^6\\,M_\\odot)`.
- **Half-light dynamical mass-to-light ratio**, **mean enclosed dark-matter
  density** within :math:`r_{1/2}`, and **mean effective surface brightness**
  in physical (:math:`L_\\odot\\,\\mathrm{pc}^{-2}`) and photometric
  (:math:`\\mathrm{mag\\,arcsec}^{-2}`) units.

References
----------
- Bullock, J. S. & Boylan-Kolchin, M. (2017), ARA&A, 55, 343.
- Kirby, E. N., Cohen, J. G., Guhathakurta, P., Cheng, L., Bullock, J. S., &
  Gallazzi, A. (2013), ApJ, 779, 102 (Eq. 4).
- McConnachie, A. W. (2012), AJ, 144, 4.
- Walker, M. G., Mateo, M., Olszewski, E. W., Peñarrubia, J., Wyn Evans, N.,
  & Gilmore, G. (2009), ApJ, 704, 1274 (Eq. 1).
- Wolf, J., Martinez, G. D., Bullock, J. S., Kaplinghat, M., Geha, M.,
  Muñoz, R. R., Simon, J. D., & Avedo, F. F. (2010), MNRAS, 406, 1220 (Eq. 2).
"""

from __future__ import annotations

from dataclasses import dataclass
import math
from typing import Any

__all__ = [
    "G_PC_KMS2_MSUN",
    "KIRBY13_INTRINSIC_SCATTER_DEX",
    "KIRBY13_PIVOT_MSUN",
    "KIRBY13_SLOPE",
    "KIRBY13_ZERO_POINT",
    "SOLAR_V_ABS_MAG",
    "SURFACE_BRIGHTNESS_ZP_OFFSET",
    "WOLF10_DEPROJECTION_FACTOR",
    "DwarfDynamicsSummary",
    "DwarfGalaxyProperties",
    "deprojected_half_light_radius_pc",
    "dynamical_mass_to_light_half_msun_lsun",
    "half_light_circular_velocity_kms",
    "kirby13_dwarf_fe_h",
    "mean_enclosed_dm_density_msun_pc3",
    "mean_surface_brightness_lsun_pc2",
    "summarize_dwarf_dynamics",
    "surface_brightness_mag_arcsec2_from_lsun_pc2",
    "walker09_half_light_mass_msun",
    "wolf10_half_light_mass_msun",
]

#: Gravitational constant G in pc (km/s)^2 Msun^-1 (IAU 2015 / CODATA),
#: equal to ``1000.0 * G_KPC_KMS2_MSUN``.
G_PC_KMS2_MSUN: float = 4.300_917_270_036_28e-3

#: Ratio of 3D deprojected half-light radius r_{1/2} to 2D projected effective
#: radius R_e for spherical stellar profiles (Wolf et al. 2010, MNRAS, 406, 1220).
WOLF10_DEPROJECTION_FACTOR: float = 4.0 / 3.0

#: Kirby et al. (2013, ApJ, 779, 102, Eq. 4) dwarf MZR zero-point [dex] at 10^6 Msun.
KIRBY13_ZERO_POINT: float = -1.69

#: Kirby et al. (2013, ApJ, 779, 102, Eq. 4) dwarf MZR slope [dex / dex].
KIRBY13_SLOPE: float = 0.30

#: Kirby et al. (2013, ApJ, 779, 102, Eq. 4) pivot stellar mass [Msun].
KIRBY13_PIVOT_MSUN: float = 1.0e6

#: Kirby et al. (2013, ApJ, 779, 102) rms scatter around the dwarf MZR [dex].
KIRBY13_INTRINSIC_SCATTER_DEX: float = 0.17

#: Solar V-band absolute magnitude (McConnachie 2012, AJ, 144, 4).
SOLAR_V_ABS_MAG: float = 4.83

#: Exact conversion offset ``5 * log10(648000 / (10 * pi))`` [mag arcsec^-2]
#: linking physical surface brightness [Lsun pc^-2] to [mag arcsec^-2].
SURFACE_BRIGHTNESS_ZP_OFFSET: float = 5.0 * math.log10(648_000.0 / (10.0 * math.pi))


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


# ---------------------------------------------------------------------------
# Frozen dataclasses
# ---------------------------------------------------------------------------


@dataclass(frozen=True)
class DwarfGalaxyProperties:
    """Observed structural and photometric properties of a dwarf galaxy.

    Parameters
    ----------
    sigma_los_kms : float
        Luminosity-weighted line-of-sight stellar velocity dispersion
        :math:`\\sigma_{\\mathrm{los}}` [km s^-1]. Must be strictly positive.
    r_eff_2d_pc : float
        2D projected half-light (effective) radius :math:`R_e` [pc].
        Must be strictly positive.
    total_luminosity_lsun : float
        Total V-band luminosity :math:`L_{\\mathrm{tot}}` [L_sun].
        Must be strictly positive.
    stellar_mass_msun : float
        Total stellar mass :math:`M_\\star` [M_sun]. Must be strictly positive.
    """

    sigma_los_kms: float
    r_eff_2d_pc: float
    total_luminosity_lsun: float
    stellar_mass_msun: float

    def __post_init__(self) -> None:
        object.__setattr__(self, "sigma_los_kms", _validate_positive(self.sigma_los_kms, "sigma_los_kms"))
        object.__setattr__(self, "r_eff_2d_pc", _validate_positive(self.r_eff_2d_pc, "r_eff_2d_pc"))
        object.__setattr__(
            self,
            "total_luminosity_lsun",
            _validate_positive(self.total_luminosity_lsun, "total_luminosity_lsun"),
        )
        object.__setattr__(
            self,
            "stellar_mass_msun",
            _validate_positive(self.stellar_mass_msun, "stellar_mass_msun"),
        )


@dataclass(frozen=True)
class DwarfDynamicsSummary:
    """Derived dynamical, structural, and metallicity summary for a dwarf galaxy.

    Attributes
    ----------
    r_half_3d_pc : float
        3D deprojected half-light radius :math:`r_{1/2} = \\frac{4}{3} R_e` [pc].
    m_half_wolf10_msun : float
        Wolf et al. (2010) dynamical mass within :math:`r_{1/2}` [M_sun].
    m_half_walker09_msun : float
        Walker et al. (2009) dynamical mass within :math:`R_e` [M_sun].
    v_circ_half_kms : float
        Circular velocity at :math:`r_{1/2}`, :math:`v_{1/2} = \\sqrt{3}\\,\\sigma_{\\mathrm{los}}`
        [km s^-1].
    mass_to_light_half_msun_lsun : float
        Half-light dynamical mass-to-light ratio :math:`(M/L)_{1/2}` [M_sun / L_sun].
    mean_density_half_msun_pc3 : float
        Mean enclosed density within :math:`r_{1/2}` [M_sun pc^-3].
    mean_surface_brightness_lsun_pc2 : float
        Mean effective surface brightness within :math:`R_e` [L_sun pc^-2].
    mean_surface_brightness_v_mag_arcsec2 : float
        Mean effective V-band surface brightness within :math:`R_e` [mag arcsec^-2].
    expected_fe_h_kirby13 : float
        Expected mean stellar metallicity :math:`\\langle[\\mathrm{Fe/H}]\\rangle` [dex]
        from Kirby et al. (2013).
    """

    r_half_3d_pc: float
    m_half_wolf10_msun: float
    m_half_walker09_msun: float
    v_circ_half_kms: float
    mass_to_light_half_msun_lsun: float
    mean_density_half_msun_pc3: float
    mean_surface_brightness_lsun_pc2: float
    mean_surface_brightness_v_mag_arcsec2: float
    expected_fe_h_kirby13: float


# ---------------------------------------------------------------------------
# Dynamical mass & kinematics estimators
# ---------------------------------------------------------------------------


def deprojected_half_light_radius_pc(r_eff_2d_pc: float) -> float:
    """3D deprojected half-light radius :math:`r_{1/2} = \\frac{4}{3} R_e`.

    Accurate to within ~2% for Plummer, King, Sérsic, and Hernquist profiles
    (Wolf et al. 2010, MNRAS, 406, 1220, Appendix B).

    Parameters
    ----------
    r_eff_2d_pc : float
        2D projected half-light (effective) radius :math:`R_e` [pc].

    Returns
    -------
    float
        3D deprojected half-light radius :math:`r_{1/2}` [pc].
    """
    r_eff = _validate_positive(r_eff_2d_pc, "r_eff_2d_pc")
    return WOLF10_DEPROJECTION_FACTOR * r_eff


def wolf10_half_light_mass_msun(sigma_los_kms: float, r_eff_2d_pc: float) -> float:
    """Wolf et al. (2010) anisotropy-insensitive dynamical mass within :math:`r_{1/2}`.

    Evaluates Eq. (2) of Wolf et al. (2010, MNRAS, 406, 1220):

    .. math::

       M_{1/2} = \\frac{3 \\, \\sigma_{\\mathrm{los}}^2 \\, r_{1/2}}{G}
               = \\frac{4 \\, \\sigma_{\\mathrm{los}}^2 \\, R_e}{G}
               \\approx 930 \\left(\\frac{\\sigma_{\\mathrm{los}}}{\\mathrm{km\\,s^{-1}}}\\right)^2
               \\left(\\frac{R_e}{\\mathrm{pc}}\\right) M_\\odot

    where :math:`r_{1/2} = \\frac{4}{3} R_e` is the 3D deprojected half-light
    radius.

    Parameters
    ----------
    sigma_los_kms : float
        Luminosity-weighted line-of-sight velocity dispersion [km s^-1].
    r_eff_2d_pc : float
        2D projected half-light radius :math:`R_e` [pc].

    Returns
    -------
    float
        Dynamical mass enclosed within :math:`r_{1/2}` [M_sun].
    """
    sigma = _validate_positive(sigma_los_kms, "sigma_los_kms")
    r_eff = _validate_positive(r_eff_2d_pc, "r_eff_2d_pc")
    return (4.0 * sigma * sigma * r_eff) / G_PC_KMS2_MSUN


def walker09_half_light_mass_msun(sigma_los_kms: float, r_eff_2d_pc: float) -> float:
    """Walker et al. (2009) dynamical mass enclosed within :math:`R_e`.

    Evaluates Eq. (1) of Walker et al. (2009, ApJ, 704, 1274):

    .. math::

       M(< R_e) = \\frac{5 \\, \\sigma_{\\mathrm{los}}^2 \\, R_e}{2 G}
                \\approx 581.3 \\left(\\frac{\\sigma_{\\mathrm{los}}}{\\mathrm{km\\,s^{-1}}}\\right)^2
                \\left(\\frac{R_e}{\\mathrm{pc}}\\right) M_\\odot

    which is identically :math:`5/8 = 0.625` of the Wolf et al. (2010) mass
    within :math:`r_{1/2} = \\frac{4}{3} R_e`.

    Parameters
    ----------
    sigma_los_kms : float
        Luminosity-weighted line-of-sight velocity dispersion [km s^-1].
    r_eff_2d_pc : float
        2D projected half-light radius :math:`R_e` [pc].

    Returns
    -------
    float
        Dynamical mass enclosed within :math:`R_e` [M_sun].
    """
    sigma = _validate_positive(sigma_los_kms, "sigma_los_kms")
    r_eff = _validate_positive(r_eff_2d_pc, "r_eff_2d_pc")
    return (2.5 * sigma * sigma * r_eff) / G_PC_KMS2_MSUN


def half_light_circular_velocity_kms(sigma_los_kms: float) -> float:
    """Circular velocity at the 3D half-light radius :math:`r_{1/2}`.

    From Wolf et al. (2010, MNRAS, 406, 1220), since
    :math:`M_{1/2} = 4 \\sigma_{\\mathrm{los}}^2 R_e / G` and
    :math:`r_{1/2} = \\frac{4}{3} R_e`:

    .. math::

       v_{1/2} = \\sqrt{\\frac{G M_{1/2}}{r_{1/2}}} = \\sqrt{3}\\,\\sigma_{\\mathrm{los}}

    Parameters
    ----------
    sigma_los_kms : float
        Luminosity-weighted line-of-sight velocity dispersion [km s^-1].

    Returns
    -------
    float
        Circular velocity :math:`v_{1/2}` at :math:`r_{1/2}` [km s^-1].
    """
    sigma = _validate_positive(sigma_los_kms, "sigma_los_kms")
    return math.sqrt(3.0) * sigma


# ---------------------------------------------------------------------------
# Stellar mass-metallicity, M/L, density, and surface brightness
# ---------------------------------------------------------------------------


def kirby13_dwarf_fe_h(
    m_star_msun: float,
    *,
    zero_point: float = KIRBY13_ZERO_POINT,
    slope: float = KIRBY13_SLOPE,
    pivot_msun: float = KIRBY13_PIVOT_MSUN,
) -> float:
    """Kirby et al. (2013) universal Local Group dwarf stellar MZR.

    Evaluates Eq. (4) of Kirby et al. (2013, ApJ, 779, 102):

    .. math::

       \\langle[\\mathrm{Fe/H}]\\rangle = -1.69 + 0.30 \\log_{10}\\!\\left(\\frac{M_\\star}{10^6\\,M_\\odot}\\right)

    Parameters
    ----------
    m_star_msun : float
        Galaxy stellar mass :math:`M_\\star` [M_sun]. Must be strictly positive.
    zero_point : float, optional
        Metallicity zero-point at ``pivot_msun`` [dex]. Default ``-1.69``.
    slope : float, optional
        Power-law slope :math:`d\\langle[\\mathrm{Fe/H}]\\rangle / d\\log_{10} M_\\star`.
        Default ``0.30``.
    pivot_msun : float, optional
        Pivot stellar mass [M_sun]. Default ``1.0e6``.

    Returns
    -------
    float
        Mean stellar iron abundance :math:`\\langle[\\mathrm{Fe/H}]\\rangle` [dex].
    """
    m_star = _validate_positive(m_star_msun, "m_star_msun")
    zp = _require_finite_float(zero_point, "zero_point")
    sl = _require_finite_float(slope, "slope")
    pivot = _validate_positive(pivot_msun, "pivot_msun")
    return zp + sl * math.log10(m_star / pivot)


def dynamical_mass_to_light_half_msun_lsun(
    m_half_msun: float,
    total_luminosity_lsun: float,
) -> float:
    """Half-light dynamical mass-to-light ratio :math:`(M/L)_{1/2}`.

    Because :math:`r_{1/2}` encloses half of the total luminosity
    (:math:`L_{1/2} = 0.5\\,L_{\\mathrm{tot}}`), the dynamical mass-to-light ratio
    within :math:`r_{1/2}` is (Wolf et al. 2010; McConnachie 2012):

    .. math::

       (M/L)_{1/2} = \\frac{M_{1/2}}{0.5\\,L_{\\mathrm{tot}}} = \\frac{2 M_{1/2}}{L_{\\mathrm{tot}}}

    Parameters
    ----------
    m_half_msun : float
        Dynamical mass enclosed within the half-light radius [M_sun].
    total_luminosity_lsun : float
        Total galaxy luminosity :math:`L_{\\mathrm{tot}}` [L_sun].

    Returns
    -------
    float
        Half-light dynamical mass-to-light ratio [M_sun / L_sun].
    """
    m_half = _validate_positive(m_half_msun, "m_half_msun")
    l_tot = _validate_positive(total_luminosity_lsun, "total_luminosity_lsun")
    return (2.0 * m_half) / l_tot


def mean_enclosed_dm_density_msun_pc3(
    m_half_msun: float,
    r_eff_2d_pc: float,
) -> float:
    """Mean enclosed mass density within the 3D half-light sphere :math:`r_{1/2}`.

    Computes the mean density inside the Wolf et al. (2010) 3D deprojected
    half-light sphere of radius :math:`r_{1/2} = \\frac{4}{3} R_e`
    (Bullock & Boylan-Kolchin 2017, ARA&A, 55, 343):

    .. math::

       \\bar{\\rho}_{1/2} = \\frac{M_{1/2}}{\\frac{4}{3}\\pi r_{1/2}^3}

    Parameters
    ----------
    m_half_msun : float
        Dynamical mass enclosed within :math:`r_{1/2}` [M_sun].
    r_eff_2d_pc : float
        2D projected half-light radius :math:`R_e` [pc].

    Returns
    -------
    float
        Mean enclosed density :math:`\\bar{\\rho}_{1/2}` [M_sun pc^-3].
    """
    m_half = _validate_positive(m_half_msun, "m_half_msun")
    r_half_3d = deprojected_half_light_radius_pc(r_eff_2d_pc)
    volume_pc3 = (4.0 / 3.0) * math.pi * (r_half_3d**3)
    return m_half / volume_pc3


def mean_surface_brightness_lsun_pc2(
    total_luminosity_lsun: float,
    r_eff_2d_pc: float,
) -> float:
    """Mean effective surface brightness within the 2D half-light radius :math:`R_e`.

    Since half of the projected luminosity falls inside :math:`\\pi R_e^2`
    (McConnachie 2012, AJ, 144, 4):

    .. math::

       \\Sigma_{L,e} = \\frac{0.5\\,L_{\\mathrm{tot}}}{\\pi R_e^2}
                     = \\frac{L_{\\mathrm{tot}}}{2\\pi R_e^2}

    Parameters
    ----------
    total_luminosity_lsun : float
        Total galaxy luminosity :math:`L_{\\mathrm{tot}}` [L_sun].
    r_eff_2d_pc : float
        2D projected half-light radius :math:`R_e` [pc].

    Returns
    -------
    float
        Mean effective surface brightness [L_sun pc^-2].
    """
    l_tot = _validate_positive(total_luminosity_lsun, "total_luminosity_lsun")
    r_eff = _validate_positive(r_eff_2d_pc, "r_eff_2d_pc")
    return l_tot / (2.0 * math.pi * r_eff * r_eff)


def surface_brightness_mag_arcsec2_from_lsun_pc2(
    sigma_l_lsun_pc2: float,
    *,
    m_sun: float = SOLAR_V_ABS_MAG,
) -> float:
    """Convert physical surface brightness [L_sun pc^-2] to [mag arcsec^-2].

    Uses the exact photometric relation:

    .. math::

       \\mu = M_\\odot + 5\\log_{10}\\!\\left(\\frac{648000}{10\\pi}\\right)
              - 2.5\\log_{10}(\\Sigma_L)
            \\approx M_\\odot + 21.572 - 2.5\\log_{10}(\\Sigma_L)

    Parameters
    ----------
    sigma_l_lsun_pc2 : float
        Surface brightness [L_sun pc^-2]. Must be strictly positive.
    m_sun : float, optional
        Solar absolute magnitude in the target bandpass. Default ``4.83`` (V-band).

    Returns
    -------
    float
        Surface brightness :math:`\\mu` [mag arcsec^-2].
    """
    sigma_l = _validate_positive(sigma_l_lsun_pc2, "sigma_l_lsun_pc2")
    solar_mag = _require_finite_float(m_sun, "m_sun")
    return solar_mag + SURFACE_BRIGHTNESS_ZP_OFFSET - 2.5 * math.log10(sigma_l)


def summarize_dwarf_dynamics(
    props: DwarfGalaxyProperties,
    *,
    m_sun_v: float = SOLAR_V_ABS_MAG,
) -> DwarfDynamicsSummary:
    """Compute a complete dynamical and scaling-relation summary for a dwarf galaxy.

    Parameters
    ----------
    props : DwarfGalaxyProperties
        Validated observed structural and photometric properties.
    m_sun_v : float, optional
        Solar V-band absolute magnitude for surface brightness conversion.
        Default ``4.83``.

    Returns
    -------
    DwarfDynamicsSummary
        Frozen summary of dynamical masses, kinematics, density, surface
        brightness, and expected Kirby et al. (2013) stellar metallicity.
    """
    if not isinstance(props, DwarfGalaxyProperties):
        raise ValueError(f"props must be a DwarfGalaxyProperties instance, got {type(props).__name__}")
    r_half_3d = deprojected_half_light_radius_pc(props.r_eff_2d_pc)
    m_wolf = wolf10_half_light_mass_msun(props.sigma_los_kms, props.r_eff_2d_pc)
    m_walker = walker09_half_light_mass_msun(props.sigma_los_kms, props.r_eff_2d_pc)
    v_half = half_light_circular_velocity_kms(props.sigma_los_kms)
    ml_half = dynamical_mass_to_light_half_msun_lsun(m_wolf, props.total_luminosity_lsun)
    rho_half = mean_enclosed_dm_density_msun_pc3(m_wolf, props.r_eff_2d_pc)
    sb_phys = mean_surface_brightness_lsun_pc2(props.total_luminosity_lsun, props.r_eff_2d_pc)
    sb_mag = surface_brightness_mag_arcsec2_from_lsun_pc2(sb_phys, m_sun=m_sun_v)
    fe_h = kirby13_dwarf_fe_h(props.stellar_mass_msun)
    return DwarfDynamicsSummary(
        r_half_3d_pc=r_half_3d,
        m_half_wolf10_msun=m_wolf,
        m_half_walker09_msun=m_walker,
        v_circ_half_kms=v_half,
        mass_to_light_half_msun_lsun=ml_half,
        mean_density_half_msun_pc3=rho_half,
        mean_surface_brightness_lsun_pc2=sb_phys,
        mean_surface_brightness_v_mag_arcsec2=sb_mag,
        expected_fe_h_kirby13=fe_h,
    )
