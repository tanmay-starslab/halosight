"""Pure-Python strong gravitational lensing geometry and SIS lens observables.

Zero-dependency, offline utilities for galaxy-scale strong gravitational
lensing geometry, Singular Isothermal Sphere (SIS) Einstein radii and image
magnifications, point-mass Einstein radii, model-independent Einstein-ring
enclosed masses, strong-lensing cross-sections, and dimensionless convergence
without requiring ``astropy`` or ``scipy``.

All physical constants follow CODATA 2018 / SI 2019 exact values and IAU
2012/2015 astronomical definitions.

References
----------
- Schneider, P., Ehlers, J., & Falco, E. E. (1992), *Gravitational Lenses*
  (Berlin: Springer-Verlag) (foundational thin-lens formalism, critical surface
  mass density, and Einstein-ring mass relations).
- Narayan, R., & Bartelmann, M. (1996), *Lectures on Gravitational Lensing*,
  arXiv:astro-ph/9606001 (point-mass and Singular Isothermal Sphere Einstein
  radii, two-image magnifications, and lensing cross-sections).
- Bolton, A. S., Burles, S., Koopmans, L. V. E., Treu, T., Gavazzi, R.,
  Moustakas, L. A., Wayth, R., & Schlegel, D. J. (2008), ApJ, 682, 964
  (SLACS V: galaxy-scale strong lensing enclosed masses and stellar velocity
  dispersions).
- Treu, T. (2010), ARA&A, 48, 87 (*Strong Lensing by Galaxies*; review of
  isothermal mass profiles, Einstein-ring mass measurements, and lensing
  cross-sections).
"""

from __future__ import annotations

import math
from dataclasses import dataclass
from typing import Any

__all__ = [
    "ARCSEC_PER_RAD",
    "AU_CM",
    "C_KMS",
    "GM_SUN_CGS",
    "G_PC_KMS2_MSUN",
    "KPC_PER_MPC",
    "PC_CM",
    "PC_PER_MPC",
    "SISLensSummary",
    "StrongLensingGeometry",
    "convergence_kappa",
    "critical_surface_density_msun_pc2",
    "einstein_enclosed_mass_msun",
    "lensing_cross_section_arcsec2",
    "point_mass_einstein_radius_arcsec",
    "sis_einstein_radius_arcsec",
    "sis_image_magnifications",
    "sis_lens_summary",
    "sis_velocity_dispersion_from_theta_e_kms",
    "strong_lensing_geometry",
]

#: Exact speed of light in vacuum [km s^-1] (SI 2019 / CODATA 2018).
C_KMS: float = 299_792.458

#: Nominal solar mass parameter (GM)_sun^N [cm^3 s^-2] (IAU 2015 Resolution B3).
GM_SUN_CGS: float = 1.327_124_4e26

#: Exact astronomical unit [cm] (IAU 2012 Resolution B2).
AU_CM: float = 1.495_978_707e13

#: Parsec [cm] defined as (648000 / pi) au (IAU 2015 Resolution B2).
PC_CM: float = (648_000.0 / math.pi) * AU_CM

#: Gravitational constant G in pc (km s^-1)^2 Msun^-1 (IAU 2015 / CODATA 2018).
G_PC_KMS2_MSUN: float = GM_SUN_CGS / (PC_CM * 1.0e10)

#: Parsecs per megaparsec.
PC_PER_MPC: float = 1.0e6

#: Kiloparsecs per megaparsec.
KPC_PER_MPC: float = 1.0e3

#: Arcseconds per radian (180 * 3600 / pi).
ARCSEC_PER_RAD: float = (180.0 * 3600.0) / math.pi


def _is_bool_like(value: Any) -> bool:
    return isinstance(value, bool) or type(value).__name__ == "bool_"


def _validate_finite(value: Any, name: str) -> float:
    if _is_bool_like(value) or not isinstance(value, (int, float)):
        raise ValueError(f"{name} must be a finite real number, got {type(value).__name__}")
    out = float(value)
    if not math.isfinite(out):
        raise ValueError(f"{name} must be finite, got {value!r}")
    return out


def _validate_positive(value: Any, name: str) -> float:
    out = _validate_finite(value, name)
    if out <= 0.0:
        raise ValueError(f"{name} must be strictly positive, got {value!r}")
    return out


def _validate_non_negative(value: Any, name: str) -> float:
    out = _validate_finite(value, name)
    if out < 0.0:
        raise ValueError(f"{name} must be non-negative, got {value!r}")
    return out


@dataclass(frozen=True)
class StrongLensingGeometry:
    """Angular-diameter distance configuration and critical surface density.

    Attributes
    ----------
    d_d_mpc : float
        Observer-to-deflector (lens) angular-diameter distance :math:`D_d` in Mpc.
    d_s_mpc : float
        Observer-to-source angular-diameter distance :math:`D_s` in Mpc.
    d_ds_mpc : float
        Deflector-to-source angular-diameter distance :math:`D_{ds}` in Mpc.
    sigma_crit_msun_pc2 : float
        Critical surface mass density :math:`\\Sigma_{\\mathrm{crit}}` in
        :math:`M_\\odot\\,\\mathrm{pc}^{-2}`.
    """

    d_d_mpc: float
    d_s_mpc: float
    d_ds_mpc: float
    sigma_crit_msun_pc2: float

    def __post_init__(self) -> None:
        _validate_positive(self.d_d_mpc, "d_d_mpc")
        _validate_positive(self.d_s_mpc, "d_s_mpc")
        _validate_positive(self.d_ds_mpc, "d_ds_mpc")
        _validate_positive(self.sigma_crit_msun_pc2, "sigma_crit_msun_pc2")


@dataclass(frozen=True)
class SISLensSummary:
    """Summary of Singular Isothermal Sphere (SIS) strong-lensing observables.

    Attributes
    ----------
    sigma_v_kms : float
        One-dimensional isothermal velocity dispersion :math:`\\sigma_v` in
        :math:`\\mathrm{km\\,s^{-1}}`.
    theta_e_arcsec : float
        SIS Einstein radius :math:`\\theta_E` in arcsec.
    einstein_radius_kpc : float
        Physical Einstein radius :math:`R_E = \\theta_E D_d` in kpc.
    enclosed_mass_msun : float
        Projected mass enclosed within the Einstein ring :math:`M(<\\theta_E)`
        in :math:`M_\\odot`.
    sigma_crit_msun_pc2 : float
        Critical surface mass density :math:`\\Sigma_{\\mathrm{crit}}` in
        :math:`M_\\odot\\,\\mathrm{pc}^{-2}`.
    cross_section_arcsec2 : float
        Circular strong-lensing cross-section :math:`\\pi \\theta_E^2` in
        :math:`\\mathrm{arcsec}^2`.
    mu_plus : float | None
        Signed magnification :math:`\\mu_+ = 1 + \\theta_E / \\beta` of the
        outer positive-parity image, or ``None`` if no source impact parameter
        ``beta_arcsec`` was supplied.
    mu_minus : float | None
        Signed magnification :math:`\\mu_- = 1 - \\theta_E / \\beta` of the
        inner negative-parity image, or ``None`` if no ``beta_arcsec`` was
        supplied.
    total_magnification : float | None
        Total unsigned magnification :math:`|\\mu_+| + |\\mu_-| = 2\\theta_E/\\beta`,
        or ``None`` if no ``beta_arcsec`` was supplied.
    """

    sigma_v_kms: float
    theta_e_arcsec: float
    einstein_radius_kpc: float
    enclosed_mass_msun: float
    sigma_crit_msun_pc2: float
    cross_section_arcsec2: float
    mu_plus: float | None = None
    mu_minus: float | None = None
    total_magnification: float | None = None


def critical_surface_density_msun_pc2(
    d_d_mpc: float,
    d_s_mpc: float,
    d_ds_mpc: float,
) -> float:
    """Critical surface mass density for strong gravitational lensing.

    Computes the thin-lens critical surface mass density (Schneider, Ehlers &
    Falco 1992; Narayan & Bartelmann 1996):

    .. math::
        \\Sigma_{\\mathrm{crit}} = \\frac{c^2}{4\\pi G}
        \\frac{D_s}{D_d D_{ds}} \\quad [M_\\odot\\,\\mathrm{pc}^{-2}],

    where :math:`D_d`, :math:`D_s`, and :math:`D_{ds}` are the observer-lens,
    observer-source, and lens-source angular-diameter distances.

    Parameters
    ----------
    d_d_mpc : float
        Observer-to-deflector angular-diameter distance :math:`D_d` in Mpc
        (:math:`> 0`).
    d_s_mpc : float
        Observer-to-source angular-diameter distance :math:`D_s` in Mpc
        (:math:`> 0`).
    d_ds_mpc : float
        Deflector-to-source angular-diameter distance :math:`D_{ds}` in Mpc
        (:math:`> 0`).

    Returns
    -------
    float
        Critical surface mass density :math:`\\Sigma_{\\mathrm{crit}}` in
        :math:`M_\\odot\\,\\mathrm{pc}^{-2}`.
    """
    d_d = _validate_positive(d_d_mpc, "d_d_mpc")
    d_s = _validate_positive(d_s_mpc, "d_s_mpc")
    d_ds = _validate_positive(d_ds_mpc, "d_ds_mpc")
    c2_over_4pi_g = (C_KMS * C_KMS) / (4.0 * math.pi * G_PC_KMS2_MSUN)
    return c2_over_4pi_g * (d_s / (PC_PER_MPC * d_d * d_ds))


def sis_einstein_radius_arcsec(
    sigma_v_kms: float,
    d_ds_mpc: float,
    d_s_mpc: float,
) -> float:
    """Einstein radius of a Singular Isothermal Sphere (SIS) lens in arcsec.

    Computes (Narayan & Bartelmann 1996; Treu 2010):

    .. math::
        \\theta_E = 4\\pi \\left(\\frac{\\sigma_v}{c}\\right)^2
        \\frac{D_{ds}}{D_s}

    converted from radians to arcseconds.

    Parameters
    ----------
    sigma_v_kms : float
        One-dimensional isothermal velocity dispersion :math:`\\sigma_v` in
        :math:`\\mathrm{km\\,s^{-1}}` (:math:`> 0`).
    d_ds_mpc : float
        Deflector-to-source angular-diameter distance :math:`D_{ds}` in Mpc
        (:math:`> 0`).
    d_s_mpc : float
        Observer-to-source angular-diameter distance :math:`D_s` in Mpc
        (:math:`> 0`).

    Returns
    -------
    float
        SIS Einstein radius :math:`\\theta_E` in arcsec.
    """
    sigma_v = _validate_positive(sigma_v_kms, "sigma_v_kms")
    d_ds = _validate_positive(d_ds_mpc, "d_ds_mpc")
    d_s = _validate_positive(d_s_mpc, "d_s_mpc")
    beta_v = sigma_v / C_KMS
    theta_e_rad = 4.0 * math.pi * (beta_v * beta_v) * (d_ds / d_s)
    return theta_e_rad * ARCSEC_PER_RAD


def sis_velocity_dispersion_from_theta_e_kms(
    theta_e_arcsec: float,
    d_ds_mpc: float,
    d_s_mpc: float,
) -> float:
    """Infer SIS velocity dispersion from an observed Einstein radius.

    Exact analytic inverse of :func:`sis_einstein_radius_arcsec`
    (Bolton et al. 2008; Treu 2010):

    .. math::
        \\sigma_v = c \\sqrt{\\frac{\\theta_E}{4\\pi} \\frac{D_s}{D_{ds}}},

    with :math:`\\theta_E` converted from arcseconds to radians.

    Parameters
    ----------
    theta_e_arcsec : float
        Observed SIS Einstein radius :math:`\\theta_E` in arcsec (:math:`> 0`).
    d_ds_mpc : float
        Deflector-to-source angular-diameter distance :math:`D_{ds}` in Mpc
        (:math:`> 0`).
    d_s_mpc : float
        Observer-to-source angular-diameter distance :math:`D_s` in Mpc
        (:math:`> 0`).

    Returns
    -------
    float
        One-dimensional isothermal velocity dispersion :math:`\\sigma_v` in
        :math:`\\mathrm{km\\,s^{-1}}`.
    """
    theta_e = _validate_positive(theta_e_arcsec, "theta_e_arcsec")
    d_ds = _validate_positive(d_ds_mpc, "d_ds_mpc")
    d_s = _validate_positive(d_s_mpc, "d_s_mpc")
    theta_e_rad = theta_e / ARCSEC_PER_RAD
    return C_KMS * math.sqrt((theta_e_rad / (4.0 * math.pi)) * (d_s / d_ds))


def point_mass_einstein_radius_arcsec(
    mass_msun: float,
    d_d_mpc: float,
    d_s_mpc: float,
    d_ds_mpc: float,
) -> float:
    """Einstein radius of a point-mass gravitational lens in arcseconds.

    Computes (Schneider, Ehlers & Falco 1992; Narayan & Bartelmann 1996):

    .. math::
        \\theta_E = \\sqrt{\\frac{4 G M}{c^2} \\frac{D_{ds}}{D_d D_s}}

    converted from radians to arcseconds.

    Parameters
    ----------
    mass_msun : float
        Lens mass :math:`M` in solar masses (:math:`> 0`).
    d_d_mpc : float
        Observer-to-deflector angular-diameter distance :math:`D_d` in Mpc
        (:math:`> 0`).
    d_s_mpc : float
        Observer-to-source angular-diameter distance :math:`D_s` in Mpc
        (:math:`> 0`).
    d_ds_mpc : float
        Deflector-to-source angular-diameter distance :math:`D_{ds}` in Mpc
        (:math:`> 0`).

    Returns
    -------
    float
        Point-mass Einstein radius :math:`\\theta_E` in arcsec.
    """
    mass = _validate_positive(mass_msun, "mass_msun")
    d_d = _validate_positive(d_d_mpc, "d_d_mpc")
    d_s = _validate_positive(d_s_mpc, "d_s_mpc")
    d_ds = _validate_positive(d_ds_mpc, "d_ds_mpc")
    prefactor = (4.0 * G_PC_KMS2_MSUN * mass) / (C_KMS * C_KMS)
    theta_e_rad = math.sqrt(prefactor * (d_ds / (PC_PER_MPC * d_d * d_s)))
    return theta_e_rad * ARCSEC_PER_RAD


def einstein_enclosed_mass_msun(
    theta_e_arcsec: float,
    d_d_mpc: float,
    d_s_mpc: float,
    d_ds_mpc: float,
) -> float:
    """Model-independent projected mass enclosed within a circular Einstein ring.

    For any axisymmetric mass distribution with Einstein radius
    :math:`\\theta_E`, the mean surface mass density inside :math:`\\theta_E`
    equals :math:`\\Sigma_{\\mathrm{crit}}` (Schneider, Ehlers & Falco 1992;
    Bolton et al. 2008; Treu 2010):

    .. math::
        M(<\\theta_E) = \\pi (\\theta_E D_d)^2 \\Sigma_{\\mathrm{crit}}
        = \\frac{c^2}{4 G} \\theta_E^2 \\frac{D_d D_s}{D_{ds}}
        \\quad [M_\\odot].

    This function is the exact inverse of
    :func:`point_mass_einstein_radius_arcsec` with respect to ``mass_msun``.

    Parameters
    ----------
    theta_e_arcsec : float
        Einstein radius :math:`\\theta_E` in arcsec (:math:`> 0`).
    d_d_mpc : float
        Observer-to-deflector angular-diameter distance :math:`D_d` in Mpc
        (:math:`> 0`).
    d_s_mpc : float
        Observer-to-source angular-diameter distance :math:`D_s` in Mpc
        (:math:`> 0`).
    d_ds_mpc : float
        Deflector-to-source angular-diameter distance :math:`D_{ds}` in Mpc
        (:math:`> 0`).

    Returns
    -------
    float
        Projected mass enclosed within :math:`\\theta_E` in :math:`M_\\odot`.
    """
    theta_e = _validate_positive(theta_e_arcsec, "theta_e_arcsec")
    d_d = _validate_positive(d_d_mpc, "d_d_mpc")
    d_s = _validate_positive(d_s_mpc, "d_s_mpc")
    d_ds = _validate_positive(d_ds_mpc, "d_ds_mpc")
    theta_e_rad = theta_e / ARCSEC_PER_RAD
    c2_over_4g = (C_KMS * C_KMS) / (4.0 * G_PC_KMS2_MSUN)
    return c2_over_4g * (theta_e_rad * theta_e_rad) * ((PC_PER_MPC * d_d * d_s) / d_ds)


def sis_image_magnifications(
    beta_arcsec: float,
    theta_e_arcsec: float,
) -> tuple[float, float]:
    """Signed magnifications of the two images formed by an SIS lens.

    In the strong-lensing two-image regime (:math:`0 < \\beta < \\theta_E`),
    a Singular Isothermal Sphere produces an outer positive-parity image at
    :math:`\\theta_+ = \\beta + \\theta_E` and an inner negative-parity image
    at :math:`\\theta_- = \\beta - \\theta_E` with signed magnifications
    (Narayan & Bartelmann 1996; Treu 2010):

    .. math::
        \\mu_+ = 1 + \\frac{\\theta_E}{\\beta} > 2, \\qquad
        \\mu_- = 1 - \\frac{\\theta_E}{\\beta} < 0,

    giving a total unsigned magnification
    :math:`|\\mu_+| + |\\mu_-| = 2\\theta_E / \\beta`.

    Parameters
    ----------
    beta_arcsec : float
        Unlensed source angular offset :math:`\\beta` from the lens center in
        arcsec (must satisfy :math:`0 < \\beta < \\theta_E`).
    theta_e_arcsec : float
        SIS Einstein radius :math:`\\theta_E` in arcsec (:math:`> 0`).

    Returns
    -------
    tuple[float, float]
        Pair ``(mu_plus, mu_minus)`` of signed image magnifications.

    Raises
    ------
    ValueError
        If inputs are non-finite, non-positive, boolean, or if
        ``beta_arcsec >= theta_e_arcsec`` (outside the two-image regime).
    """
    beta = _validate_positive(beta_arcsec, "beta_arcsec")
    theta_e = _validate_positive(theta_e_arcsec, "theta_e_arcsec")
    if beta >= theta_e:
        raise ValueError(
            "SIS two-image strong lensing requires 0 < beta_arcsec < theta_e_arcsec, "
            f"got beta_arcsec={beta_arcsec!r} >= theta_e_arcsec={theta_e_arcsec!r}"
        )
    ratio = theta_e / beta
    return (1.0 + ratio, 1.0 - ratio)


def lensing_cross_section_arcsec2(theta_e_arcsec: float) -> float:
    """Circular strong-lensing multiple-image cross-section in :math:`\\mathrm{arcsec}^2`.

    For a circularly symmetric lens (such as an SIS), the source-plane solid
    angle inside the radial caustic :math:`\\beta < \\theta_E` is
    (Narayan & Bartelmann 1996; Treu 2010):

    .. math::
        \\sigma_{\\mathrm{lens}} = \\pi \\theta_E^2 \\quad [\\mathrm{arcsec}^2].

    Parameters
    ----------
    theta_e_arcsec : float
        Einstein radius :math:`\\theta_E` in arcsec (:math:`> 0`).

    Returns
    -------
    float
        Strong-lensing cross-section :math:`\\pi \\theta_E^2` in
        :math:`\\mathrm{arcsec}^2`.
    """
    theta_e = _validate_positive(theta_e_arcsec, "theta_e_arcsec")
    return math.pi * theta_e * theta_e


def convergence_kappa(
    surface_density_msun_pc2: float,
    sigma_crit_msun_pc2: float,
) -> float:
    """Dimensionless gravitational lensing convergence :math:`\\kappa = \\Sigma / \\Sigma_{\\mathrm{crit}}`.

    Computes the local lensing convergence (Schneider, Ehlers & Falco 1992;
    Narayan & Bartelmann 1996). Regions with :math:`\\kappa \\ge 1` are
    supercritical and capable of producing multiple images.

    Parameters
    ----------
    surface_density_msun_pc2 : float
        Projected lens surface mass density :math:`\\Sigma` in
        :math:`M_\\odot\\,\\mathrm{pc}^{-2}` (:math:`\\ge 0`).
    sigma_crit_msun_pc2 : float
        Critical surface mass density :math:`\\Sigma_{\\mathrm{crit}}` in
        :math:`M_\\odot\\,\\mathrm{pc}^{-2}` (:math:`> 0`).

    Returns
    -------
    float
        Dimensionless convergence :math:`\\kappa`.
    """
    sigma = _validate_non_negative(surface_density_msun_pc2, "surface_density_msun_pc2")
    sigma_crit = _validate_positive(sigma_crit_msun_pc2, "sigma_crit_msun_pc2")
    return sigma / sigma_crit


def strong_lensing_geometry(
    d_d_mpc: float,
    d_s_mpc: float,
    d_ds_mpc: float,
) -> StrongLensingGeometry:
    """Construct a validated :class:`StrongLensingGeometry` summary.

    Parameters
    ----------
    d_d_mpc : float
        Observer-to-deflector angular-diameter distance :math:`D_d` in Mpc (:math:`> 0`).
    d_s_mpc : float
        Observer-to-source angular-diameter distance :math:`D_s` in Mpc (:math:`> 0`).
    d_ds_mpc : float
        Deflector-to-source angular-diameter distance :math:`D_{ds}` in Mpc (:math:`> 0`).

    Returns
    -------
    StrongLensingGeometry
        Frozen dataclass containing the validated distances and
        :math:`\\Sigma_{\\mathrm{crit}}` in :math:`M_\\odot\\,\\mathrm{pc}^{-2}`.
    """
    d_d = _validate_positive(d_d_mpc, "d_d_mpc")
    d_s = _validate_positive(d_s_mpc, "d_s_mpc")
    d_ds = _validate_positive(d_ds_mpc, "d_ds_mpc")
    sigma_crit = critical_surface_density_msun_pc2(d_d, d_s, d_ds)
    return StrongLensingGeometry(
        d_d_mpc=d_d,
        d_s_mpc=d_s,
        d_ds_mpc=d_ds,
        sigma_crit_msun_pc2=sigma_crit,
    )


def sis_lens_summary(
    sigma_v_kms: float,
    d_d_mpc: float,
    d_s_mpc: float,
    d_ds_mpc: float,
    beta_arcsec: float | None = None,
) -> SISLensSummary:
    """Compute a complete Singular Isothermal Sphere (SIS) strong-lensing summary.

    Combines :func:`critical_surface_density_msun_pc2`,
    :func:`sis_einstein_radius_arcsec`, :func:`einstein_enclosed_mass_msun`,
    :func:`lensing_cross_section_arcsec2`, and optionally
    :func:`sis_image_magnifications` into a frozen :class:`SISLensSummary`.

    Parameters
    ----------
    sigma_v_kms : float
        One-dimensional isothermal velocity dispersion :math:`\\sigma_v` in
        :math:`\\mathrm{km\\,s^{-1}}` (:math:`> 0`).
    d_d_mpc : float
        Observer-to-deflector angular-diameter distance :math:`D_d` in Mpc (:math:`> 0`).
    d_s_mpc : float
        Observer-to-source angular-diameter distance :math:`D_s` in Mpc (:math:`> 0`).
    d_ds_mpc : float
        Deflector-to-source angular-diameter distance :math:`D_{ds}` in Mpc (:math:`> 0`).
    beta_arcsec : float | None, optional
        Unlensed source offset :math:`\\beta` in arcsec. If provided, must
        satisfy :math:`0 < \\beta < \\theta_E`, and the signed and total
        two-image magnifications are populated.

    Returns
    -------
    SISLensSummary
        Frozen summary dataclass of SIS strong-lensing quantities.
    """
    sigma_v = _validate_positive(sigma_v_kms, "sigma_v_kms")
    d_d = _validate_positive(d_d_mpc, "d_d_mpc")
    d_s = _validate_positive(d_s_mpc, "d_s_mpc")
    d_ds = _validate_positive(d_ds_mpc, "d_ds_mpc")

    sigma_crit = critical_surface_density_msun_pc2(d_d, d_s, d_ds)
    theta_e = sis_einstein_radius_arcsec(sigma_v, d_ds, d_s)
    einstein_radius_kpc = (theta_e / ARCSEC_PER_RAD) * (d_d * KPC_PER_MPC)
    enclosed_mass = einstein_enclosed_mass_msun(theta_e, d_d, d_s, d_ds)
    cross_section = lensing_cross_section_arcsec2(theta_e)

    mu_plus: float | None = None
    mu_minus: float | None = None
    total_mag: float | None = None
    if beta_arcsec is not None:
        mu_plus, mu_minus = sis_image_magnifications(beta_arcsec, theta_e)
        total_mag = abs(mu_plus) + abs(mu_minus)

    return SISLensSummary(
        sigma_v_kms=sigma_v,
        theta_e_arcsec=theta_e,
        einstein_radius_kpc=einstein_radius_kpc,
        enclosed_mass_msun=enclosed_mass,
        sigma_crit_msun_pc2=sigma_crit,
        cross_section_arcsec2=cross_section,
        mu_plus=mu_plus,
        mu_minus=mu_minus,
        total_magnification=total_mag,
    )
