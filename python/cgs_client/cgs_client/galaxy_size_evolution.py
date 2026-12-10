"""Pure-Python galaxy size-mass evolution, halo-disk scaling, and compactness relations.

Zero-dependency, offline utilities implementing canonical extragalactic size-mass,
halo-galaxy size, and compactness relations without requiring third-party packages:

- **Size-Mass-Redshift Relation** — van der Wel et al. (2014, ApJ, 788, 28,
  Table 1 & Section 4):
  :math:`R_e(M_\\star, z) = A_0 (1 + z)^{-\\beta_z} (M_\\star / 5 \\times 10^{10}\\,M_\\odot)^{\\alpha}`
  for late-type (star-forming: :math:`A_0 = 8.9\\,\\mathrm{kpc}`,
  :math:`\\alpha = 0.22`, :math:`\\beta_z = 0.75`) and early-type (quiescent:
  :math:`A_0 = 5.6\\,\\mathrm{kpc}`, :math:`\\alpha = 0.75`,
  :math:`\\beta_z = 1.48`) galaxies.
- **Exponential Disk Scale Length** — Mo, Mao & White (1998, MNRAS, 295, 319,
  Eq. 12):
  :math:`R_d = \\frac{1}{\\sqrt{2}} (j_d / m_d) \\lambda R_{\\mathrm{vir}}`,
  with corresponding exponential-disk half-mass radius
  :math:`R_{e,\\mathrm{exp}} \\approx 1.67834699\\,R_d`.
- **Quasi-Linear Galaxy-Halo Size Relation** — Kravtsov (2013, ApJ, 764, L31):
  :math:`R_{1/2} = 0.015\\,R_{200}`.
- **Effective Stellar Surface Mass Density**:
  :math:`\\Sigma_e = M_\\star / (2 \\pi R_e^2)` in :math:`M_\\odot\\,\\mathrm{kpc}^{-2}`.
- **Galaxy Compactness Parameter** — Barro et al. (2013, ApJ, 765, 104):
  :math:`\\Sigma_{1.5} = M_\\star / R_e^{1.5}` in
  :math:`M_\\odot\\,\\mathrm{kpc}^{-1.5}`, with canonical compactness selection
  threshold :math:`\\log_{10}(\\Sigma_{1.5} / [M_\\odot\\,\\mathrm{kpc}^{-1.5}]) \\ge 10.3`.
- **Apparent Angular Diameter Size**:
  :math:`\\theta = (R_{\\mathrm{phys}} / D_A) \\times (180 \\cdot 3600 / \\pi)`
  in arcseconds.

References
----------
- Mo, H. J., Mao, S., & White, S. D. M. (1998), MNRAS, 295, 319, Eq. 12
  (formation of galactic discs in dark matter haloes).
- Kravtsov, A. V. (2013), ApJ, 764, L31
  (the size-virial radius relation of galaxies).
- Barro, G., et al. (2013), ApJ, 765, 104
  (CANDELS: progenitors of compact quiescent galaxies at z ~ 2).
- van der Wel, A., et al. (2014), ApJ, 788, 28, Table 1 & Section 4
  (3D-HST+CANDELS: evolution of the galaxy size-mass distribution since z = 3).
"""

from __future__ import annotations

import math
from dataclasses import dataclass
from typing import Literal

GalaxyType = Literal["late", "early"]

__all__ = [
    "ARCSEC_PER_RADIAN",
    "BARRO13_COMPACT_LOG10_SIGMA15_THRESHOLD",
    "EXP_DISK_RE_OVER_RD",
    "KPC_PER_MPC",
    "KRAVTSOV13_HALF_MASS_RATIO",
    "MMW98_DEFAULT_JD_OVER_MD",
    "MMW98_DEFAULT_SPIN_LAMBDA",
    "VANDERWEL14_EARLY_A0_KPC",
    "VANDERWEL14_EARLY_ALPHA",
    "VANDERWEL14_EARLY_BETA_Z",
    "VANDERWEL14_LATE_A0_KPC",
    "VANDERWEL14_LATE_ALPHA",
    "VANDERWEL14_LATE_BETA_Z",
    "VANDERWEL14_PIVOT_MASS_MSUN",
    "GalaxySizeProfile",
    "GalaxyType",
    "MMW98DiskSizes",
    "SizeMassRelationParams",
    "angular_diameter_size_arcsec",
    "barro13_compactness_sigma15",
    "effective_stellar_surface_density_msun_kpc2",
    "evaluate_galaxy_size_profile",
    "is_compact_galaxy",
    "kravtsov13_half_mass_radius_kpc",
    "mmw98_disk_half_mass_radius_kpc",
    "mmw98_disk_scale_length_kpc",
    "mmw98_disk_sizes",
    "vanderwel14_effective_radius_kpc",
    "vanderwel14_params",
]

#: Number of arcseconds per radian, 180 * 3600 / pi.
ARCSEC_PER_RADIAN: float = (180.0 * 3600.0) / math.pi

#: Number of kiloparsecs per megaparsec.
KPC_PER_MPC: float = 1000.0

#: Pivot stellar mass [Msun] for van der Wel et al. (2014, ApJ, 788, 28, Table 1).
VANDERWEL14_PIVOT_MASS_MSUN: float = 5.0e10

#: van der Wel et al. (2014, Table 1 & Section 4) late-type z=0 normalization A_0 [kpc].
VANDERWEL14_LATE_A0_KPC: float = 8.9

#: van der Wel et al. (2014, Table 1 & Section 4) late-type mass slope alpha.
VANDERWEL14_LATE_ALPHA: float = 0.22

#: van der Wel et al. (2014, Table 1 & Section 4) late-type redshift slope beta_z.
VANDERWEL14_LATE_BETA_Z: float = 0.75

#: van der Wel et al. (2014, Table 1 & Section 4) early-type z=0 normalization A_0 [kpc].
VANDERWEL14_EARLY_A0_KPC: float = 5.6

#: van der Wel et al. (2014, Table 1 & Section 4) early-type mass slope alpha.
VANDERWEL14_EARLY_ALPHA: float = 0.75

#: van der Wel et al. (2014, Table 1 & Section 4) early-type redshift slope beta_z.
VANDERWEL14_EARLY_BETA_Z: float = 1.48

#: Default dimensionless halo spin parameter lambda (Mo, Mao & White 1998).
MMW98_DEFAULT_SPIN_LAMBDA: float = 0.035

#: Default disk-to-halo specific angular momentum ratio j_d / m_d (Mo, Mao & White 1998).
MMW98_DEFAULT_JD_OVER_MD: float = 1.0

#: Exact half-mass to scale-length ratio R_e / R_d for an exponential disk: (1 + x) e^{-x} = 1/2.
EXP_DISK_RE_OVER_RD: float = 1.6783469900166605

#: Kravtsov (2013, ApJ, 764, L31) quasi-linear galaxy half-mass to halo R_200 ratio.
KRAVTSOV13_HALF_MASS_RATIO: float = 0.015

#: Barro et al. (2013, ApJ, 765, 104) canonical compactness threshold log10(Sigma_1.5 / [Msun kpc^-1.5]).
BARRO13_COMPACT_LOG10_SIGMA15_THRESHOLD: float = 10.3


@dataclass(frozen=True)
class SizeMassRelationParams:
    """Parameters of the van der Wel et al. (2014) size-mass-redshift relation.

    Attributes
    ----------
    galaxy_type : {"late", "early"}
        Morphological / star-formation population class.
    a0_kpc : float
        Effective radius normalization :math:`A_0` at :math:`z = 0` and
        :math:`M_\\star = M_{\\mathrm{pivot}}` in kpc.
    alpha : float
        Power-law stellar mass slope :math:`\\alpha`.
    beta_z : float
        Redshift evolution exponent :math:`\\beta_z` in :math:`(1 + z)^{-\\beta_z}`.
    pivot_mass_msun : float
        Pivot stellar mass :math:`M_{\\mathrm{pivot}}` in :math:`M_\\odot`.
    """

    galaxy_type: GalaxyType
    a0_kpc: float
    alpha: float
    beta_z: float
    pivot_mass_msun: float = VANDERWEL14_PIVOT_MASS_MSUN


@dataclass(frozen=True)
class MMW98DiskSizes:
    """Exponential disk size scales from Mo, Mao & White (1998, Eq. 12).

    Attributes
    ----------
    scale_length_kpc : float
        Exponential disk scale length :math:`R_d` in kpc.
    half_mass_radius_kpc : float
        Corresponding exponential-disk half-mass radius
        :math:`R_{e,\\mathrm{exp}} = 1.67834699\\,R_d` in kpc.
    r_vir_kpc : float
        Host dark-matter halo virial radius :math:`R_{\\mathrm{vir}}` in kpc.
    spin_lambda : float
        Dimensionless halo spin parameter :math:`\\lambda`.
    j_d_over_m_d : float
        Ratio of disk-to-halo specific angular momentum :math:`j_d / m_d`.
    """

    scale_length_kpc: float
    half_mass_radius_kpc: float
    r_vir_kpc: float
    spin_lambda: float
    j_d_over_m_d: float


@dataclass(frozen=True)
class GalaxySizeProfile:
    """Bundled size, surface density, compactness, and optional angular scale.

    Attributes
    ----------
    m_star_msun : float
        Galaxy stellar mass :math:`M_\\star` in :math:`M_\\odot`.
    redshift : float
        Cosmological redshift :math:`z \\ge 0`.
    galaxy_type : {"late", "early"}
        Galaxy population class used for the van der Wel et al. (2014) size relation.
    r_eff_kpc : float
        Effective half-light radius :math:`R_e` in kpc.
    sigma_e_msun_kpc2 : float
        Mean stellar surface mass density within :math:`R_e`,
        :math:`\\Sigma_e = M_\\star / (2 \\pi R_e^2)`, in :math:`M_\\odot\\,\\mathrm{kpc}^{-2}`.
    sigma15_msun_kpc15 : float
        Barro et al. (2013) compactness parameter
        :math:`\\Sigma_{1.5} = M_\\star / R_e^{1.5}` in :math:`M_\\odot\\,\\mathrm{kpc}^{-1.5}`.
    log10_sigma15 : float
        Base-10 logarithm of :math:`\\Sigma_{1.5}` in :math:`M_\\odot\\,\\mathrm{kpc}^{-1.5}`.
    is_compact : bool
        ``True`` if :math:`\\log_{10}(\\Sigma_{1.5})` meets or exceeds the compactness threshold.
    angular_size_arcsec : float | None
        Apparent angular size corresponding to :math:`R_e` in arcsec, or ``None`` if
        no angular diameter distance was supplied.
    """

    m_star_msun: float
    redshift: float
    galaxy_type: GalaxyType
    r_eff_kpc: float
    sigma_e_msun_kpc2: float
    sigma15_msun_kpc15: float
    log10_sigma15: float
    is_compact: bool
    angular_size_arcsec: float | None = None


_VANDERWEL14_PARAMS: dict[GalaxyType, SizeMassRelationParams] = {
    "late": SizeMassRelationParams(
        galaxy_type="late",
        a0_kpc=VANDERWEL14_LATE_A0_KPC,
        alpha=VANDERWEL14_LATE_ALPHA,
        beta_z=VANDERWEL14_LATE_BETA_Z,
        pivot_mass_msun=VANDERWEL14_PIVOT_MASS_MSUN,
    ),
    "early": SizeMassRelationParams(
        galaxy_type="early",
        a0_kpc=VANDERWEL14_EARLY_A0_KPC,
        alpha=VANDERWEL14_EARLY_ALPHA,
        beta_z=VANDERWEL14_EARLY_BETA_Z,
        pivot_mass_msun=VANDERWEL14_PIVOT_MASS_MSUN,
    ),
}


def _is_bool_like(value: object) -> bool:
    """Return True for Python ``bool`` and NumPy-style ``bool_`` scalars."""
    return isinstance(value, bool) or type(value).__name__ == "bool_"


def _require_finite_float(value: object, name: str) -> float:
    """Validate that ``value`` is a finite real scalar (rejecting booleans)."""
    if _is_bool_like(value) or not isinstance(value, (int, float)):
        raise ValueError(f"{name} must be a finite real number, got {type(value).__name__}")
    out = float(value)
    if not math.isfinite(out):
        raise ValueError(f"{name} must be finite, got {value!r}")
    return out


def _validate_positive(value: object, name: str) -> float:
    """Validate that ``value`` is a strictly positive finite real scalar."""
    out = _require_finite_float(value, name)
    if out <= 0.0:
        raise ValueError(f"{name} must be strictly positive, got {value!r}")
    return out


def _validate_non_negative(value: object, name: str) -> float:
    """Validate that ``value`` is a non-negative finite real scalar."""
    out = _require_finite_float(value, name)
    if out < 0.0:
        raise ValueError(f"{name} must be non-negative, got {value!r}")
    return out


def _validate_galaxy_type(galaxy_type: object) -> GalaxyType:
    """Validate that ``galaxy_type`` is ``'late'`` or ``'early'``."""
    if not isinstance(galaxy_type, str) or galaxy_type not in _VANDERWEL14_PARAMS:
        raise ValueError(f"galaxy_type must be 'late' or 'early', got {galaxy_type!r}")
    return "late" if galaxy_type == "late" else "early"


def vanderwel14_params(galaxy_type: GalaxyType = "late") -> SizeMassRelationParams:
    """Return the van der Wel et al. (2014) size-mass-redshift parameters.

    Parameters
    ----------
    galaxy_type : {"late", "early"}, optional
        Galaxy population class (default ``"late"`` for star-forming galaxies;
        ``"early"`` for quiescent galaxies).

    Returns
    -------
    SizeMassRelationParams
        Frozen parameter dataclass for the requested galaxy population.

    Raises
    ------
    ValueError
        If ``galaxy_type`` is not ``"late"`` or ``"early"``.
    """
    validated_type = _validate_galaxy_type(galaxy_type)
    return _VANDERWEL14_PARAMS[validated_type]


def vanderwel14_effective_radius_kpc(
    m_star_msun: float,
    redshift: float,
    *,
    galaxy_type: GalaxyType = "late",
) -> float:
    """Compute effective radius from the van der Wel et al. (2014) size-mass-redshift relation.

    Implements the parameterized relation of van der Wel et al. (2014, ApJ, 788, 28,
    Table 1 & Section 4):

    .. math::

        R_e(M_\\star, z) = A_0 (1 + z)^{-\\beta_z}
        \\left(\\frac{M_\\star}{5 \\times 10^{10}\\,M_\\odot}\\right)^{\\alpha}

    with:

    - ``galaxy_type="late"`` (star-forming): :math:`A_0 = 8.9\\,\\mathrm{kpc}`,
      :math:`\\alpha = 0.22`, :math:`\\beta_z = 0.75`.
    - ``galaxy_type="early"`` (quiescent): :math:`A_0 = 5.6\\,\\mathrm{kpc}`,
      :math:`\\alpha = 0.75`, :math:`\\beta_z = 1.48`.

    Parameters
    ----------
    m_star_msun : float
        Galaxy stellar mass :math:`M_\\star` in solar masses (:math:`M_\\odot`).
    redshift : float
        Cosmological redshift :math:`z \\ge 0`.
    galaxy_type : {"late", "early"}, optional
        Galaxy population class (default ``"late"``).

    Returns
    -------
    float
        Effective half-light radius :math:`R_e` in kpc.

    Raises
    ------
    ValueError
        If ``m_star_msun`` is not finite and positive, ``redshift`` is not finite
        and non-negative, or ``galaxy_type`` is not ``"late"`` or ``"early"``.
    """
    mass = _validate_positive(m_star_msun, "m_star_msun")
    z = _validate_non_negative(redshift, "redshift")
    params = vanderwel14_params(galaxy_type)
    mass_factor = math.pow(mass / params.pivot_mass_msun, params.alpha)
    redshift_factor = math.pow(1.0 + z, -params.beta_z)
    return params.a0_kpc * redshift_factor * mass_factor


def mmw98_disk_scale_length_kpc(
    r_vir_kpc: float,
    spin_lambda: float = MMW98_DEFAULT_SPIN_LAMBDA,
    *,
    j_d_over_m_d: float = MMW98_DEFAULT_JD_OVER_MD,
) -> float:
    """Compute exponential disk scale length from Mo, Mao & White (1998, Eq. 12).

    For an isothermal dark-matter halo with virial radius :math:`R_{\\mathrm{vir}}`
    and dimensionless spin parameter :math:`\\lambda`, angular momentum conservation
    yields an exponential disk scale length:

    .. math::

        R_d = \\frac{1}{\\sqrt{2}} \\left(\\frac{j_d}{m_d}\\right) \\lambda R_{\\mathrm{vir}}

    Parameters
    ----------
    r_vir_kpc : float
        Host halo virial radius :math:`R_{\\mathrm{vir}}` in kpc.
    spin_lambda : float, optional
        Dimensionless halo spin parameter :math:`\\lambda` (default ``0.035``).
    j_d_over_m_d : float, optional
        Ratio of disk-to-halo specific angular momentum :math:`j_d / m_d`
        (default ``1.0``, corresponding to specific angular momentum conservation).

    Returns
    -------
    float
        Exponential disk scale length :math:`R_d` in kpc.

    Raises
    ------
    ValueError
        If any input is not a finite strictly positive real number.
    """
    r_vir = _validate_positive(r_vir_kpc, "r_vir_kpc")
    lam = _validate_positive(spin_lambda, "spin_lambda")
    jm = _validate_positive(j_d_over_m_d, "j_d_over_m_d")
    return (jm * lam * r_vir) / math.sqrt(2.0)


def mmw98_disk_half_mass_radius_kpc(
    r_vir_kpc: float,
    spin_lambda: float = MMW98_DEFAULT_SPIN_LAMBDA,
    *,
    j_d_over_m_d: float = MMW98_DEFAULT_JD_OVER_MD,
) -> float:
    """Compute exponential disk half-mass radius from Mo, Mao & White (1998).

    Converts the Mo, Mao & White (1998, MNRAS, 295, 319, Eq. 12) exponential disk
    scale length :math:`R_d` to its half-mass radius via
    :math:`R_{e,\\mathrm{exp}} = 1.67834699\\,R_d`.

    Parameters
    ----------
    r_vir_kpc : float
        Host halo virial radius :math:`R_{\\mathrm{vir}}` in kpc.
    spin_lambda : float, optional
        Dimensionless halo spin parameter :math:`\\lambda` (default ``0.035``).
    j_d_over_m_d : float, optional
        Ratio of disk-to-halo specific angular momentum :math:`j_d / m_d`
        (default ``1.0``).

    Returns
    -------
    float
        Exponential disk half-mass radius :math:`R_{e,\\mathrm{exp}}` in kpc.

    Raises
    ------
    ValueError
        If any input is not a finite strictly positive real number.
    """
    r_d = mmw98_disk_scale_length_kpc(r_vir_kpc, spin_lambda, j_d_over_m_d=j_d_over_m_d)
    return EXP_DISK_RE_OVER_RD * r_d


def mmw98_disk_sizes(
    r_vir_kpc: float,
    spin_lambda: float = MMW98_DEFAULT_SPIN_LAMBDA,
    *,
    j_d_over_m_d: float = MMW98_DEFAULT_JD_OVER_MD,
) -> MMW98DiskSizes:
    """Compute both Mo, Mao & White (1998) disk scale length and half-mass radius.

    Parameters
    ----------
    r_vir_kpc : float
        Host halo virial radius :math:`R_{\\mathrm{vir}}` in kpc.
    spin_lambda : float, optional
        Dimensionless halo spin parameter :math:`\\lambda` (default ``0.035``).
    j_d_over_m_d : float, optional
        Ratio of disk-to-halo specific angular momentum :math:`j_d / m_d`
        (default ``1.0``).

    Returns
    -------
    MMW98DiskSizes
        Frozen dataclass containing ``scale_length_kpc`` and ``half_mass_radius_kpc``.
    """
    r_vir = _validate_positive(r_vir_kpc, "r_vir_kpc")
    lam = _validate_positive(spin_lambda, "spin_lambda")
    jm = _validate_positive(j_d_over_m_d, "j_d_over_m_d")
    r_d = (jm * lam * r_vir) / math.sqrt(2.0)
    return MMW98DiskSizes(
        scale_length_kpc=r_d,
        half_mass_radius_kpc=EXP_DISK_RE_OVER_RD * r_d,
        r_vir_kpc=r_vir,
        spin_lambda=lam,
        j_d_over_m_d=jm,
    )


def kravtsov13_half_mass_radius_kpc(
    r200_kpc: float,
    *,
    ratio: float = KRAVTSOV13_HALF_MASS_RATIO,
) -> float:
    """Compute galaxy half-mass radius from the Kravtsov (2013) galaxy-halo relation.

    Implements the quasi-linear scaling of Kravtsov (2013, ApJ, 764, L31):

    .. math::

        R_{1/2} = 0.015\\,R_{200}

    Parameters
    ----------
    r200_kpc : float
        Host dark-matter halo radius :math:`R_{200}` in kpc.
    ratio : float, optional
        Proportionality factor :math:`R_{1/2} / R_{200}` (default ``0.015``).

    Returns
    -------
    float
        Galaxy half-mass radius :math:`R_{1/2}` in kpc.

    Raises
    ------
    ValueError
        If ``r200_kpc`` or ``ratio`` is not a finite strictly positive real number.
    """
    r200 = _validate_positive(r200_kpc, "r200_kpc")
    frac = _validate_positive(ratio, "ratio")
    return frac * r200


def effective_stellar_surface_density_msun_kpc2(
    m_star_msun: float,
    r_eff_kpc: float,
) -> float:
    """Compute mean stellar surface mass density within the effective radius.

    Since half of the total stellar mass :math:`M_\\star / 2` is enclosed within
    projected area :math:`\\pi R_e^2`:

    .. math::

        \\Sigma_e = \\frac{M_\\star}{2 \\pi R_e^2}

    Parameters
    ----------
    m_star_msun : float
        Galaxy stellar mass :math:`M_\\star` in :math:`M_\\odot`.
    r_eff_kpc : float
        Effective half-light radius :math:`R_e` in kpc.

    Returns
    -------
    float
        Mean effective stellar surface mass density :math:`\\Sigma_e` in
        :math:`M_\\odot\\,\\mathrm{kpc}^{-2}`.

    Raises
    ------
    ValueError
        If ``m_star_msun`` or ``r_eff_kpc`` is not a finite strictly positive real number.
    """
    mass = _validate_positive(m_star_msun, "m_star_msun")
    r_eff = _validate_positive(r_eff_kpc, "r_eff_kpc")
    return mass / (2.0 * math.pi * r_eff * r_eff)


def barro13_compactness_sigma15(
    m_star_msun: float,
    r_eff_kpc: float,
) -> float:
    """Compute the Barro et al. (2013) galaxy compactness parameter :math:`\\Sigma_{1.5}`.

    Defined by Barro et al. (2013, ApJ, 765, 104) as:

    .. math::

        \\Sigma_{1.5} = \\frac{M_\\star}{R_e^{1.5}}

    in units of :math:`M_\\odot\\,\\mathrm{kpc}^{-1.5}`.

    Parameters
    ----------
    m_star_msun : float
        Galaxy stellar mass :math:`M_\\star` in :math:`M_\\odot`.
    r_eff_kpc : float
        Effective half-light radius :math:`R_e` in kpc.

    Returns
    -------
    float
        Compactness parameter :math:`\\Sigma_{1.5}` in
        :math:`M_\\odot\\,\\mathrm{kpc}^{-1.5}`.

    Raises
    ------
    ValueError
        If ``m_star_msun`` or ``r_eff_kpc`` is not a finite strictly positive real number.
    """
    mass = _validate_positive(m_star_msun, "m_star_msun")
    r_eff = _validate_positive(r_eff_kpc, "r_eff_kpc")
    return mass / math.pow(r_eff, 1.5)


def is_compact_galaxy(
    m_star_msun: float,
    r_eff_kpc: float,
    *,
    log10_sigma15_threshold: float = BARRO13_COMPACT_LOG10_SIGMA15_THRESHOLD,
) -> bool:
    """Classify whether a galaxy meets the Barro et al. (2013) compactness threshold.

    A galaxy is classified as compact when:

    .. math::

        \\log_{10}\\!\\left(\\frac{\\Sigma_{1.5}}{M_\\odot\\,\\mathrm{kpc}^{-1.5}}\\right)
        \\ge \\log_{10}(\\Sigma_{1.5,\\mathrm{thresh}})

    where the canonical threshold from Barro et al. (2013, ApJ, 765, 104) is
    :math:`10.3`.

    Parameters
    ----------
    m_star_msun : float
        Galaxy stellar mass :math:`M_\\star` in :math:`M_\\odot`.
    r_eff_kpc : float
        Effective half-light radius :math:`R_e` in kpc.
    log10_sigma15_threshold : float, optional
        Threshold in :math:`\\log_{10}(\\Sigma_{1.5} / [M_\\odot\\,\\mathrm{kpc}^{-1.5}])`
        (default ``10.3``).

    Returns
    -------
    bool
        ``True`` if :math:`\\log_{10}(\\Sigma_{1.5}) \\ge \\mathrm{log10\\_sigma15\\_threshold}`.

    Raises
    ------
    ValueError
        If ``m_star_msun`` or ``r_eff_kpc`` is not a finite strictly positive real
        number, or ``log10_sigma15_threshold`` is not a finite real number.
    """
    mass = _validate_positive(m_star_msun, "m_star_msun")
    r_eff = _validate_positive(r_eff_kpc, "r_eff_kpc")
    threshold = _require_finite_float(log10_sigma15_threshold, "log10_sigma15_threshold")
    log10_sigma15 = math.log10(mass) - 1.5 * math.log10(r_eff)
    return log10_sigma15 >= threshold


def angular_diameter_size_arcsec(
    physical_size_kpc: float,
    angular_diameter_distance_mpc: float,
) -> float:
    """Compute apparent angular size in arcseconds from physical size and :math:`D_A`.

    Uses the small-angle cosmological angular-diameter distance relation:

    .. math::

        \\theta = \\left(\\frac{R_{\\mathrm{phys}}}{D_A}\\right)
        \\left(\\frac{180 \\cdot 3600}{\\pi}\\right)

    where :math:`R_{\\mathrm{phys}}` is converted from kpc to Mpc
    (:math:`1\\,\\mathrm{Mpc} = 1000\\,\\mathrm{kpc}`). At
    :math:`D_A = 206.2648\\,\\mathrm{Mpc}`, a physical size of :math:`1\\,\\mathrm{kpc}`
    subtends :math:`1.0\\,\\mathrm{arcsec}`.

    Parameters
    ----------
    physical_size_kpc : float
        Physical transverse size :math:`R_{\\mathrm{phys}}` in kpc.
    angular_diameter_distance_mpc : float
        Angular diameter distance :math:`D_A` in Mpc.

    Returns
    -------
    float
        Apparent angular size :math:`\\theta` in arcseconds.

    Raises
    ------
    ValueError
        If ``physical_size_kpc`` or ``angular_diameter_distance_mpc`` is not a
        finite strictly positive real number.
    """
    r_kpc = _validate_positive(physical_size_kpc, "physical_size_kpc")
    d_a_mpc = _validate_positive(angular_diameter_distance_mpc, "angular_diameter_distance_mpc")
    theta_rad = (r_kpc / KPC_PER_MPC) / d_a_mpc
    return theta_rad * ARCSEC_PER_RADIAN


def evaluate_galaxy_size_profile(
    m_star_msun: float,
    redshift: float,
    *,
    galaxy_type: GalaxyType = "late",
    angular_diameter_distance_mpc: float | None = None,
    log10_sigma15_threshold: float = BARRO13_COMPACT_LOG10_SIGMA15_THRESHOLD,
) -> GalaxySizeProfile:
    """Evaluate a complete van der Wel et al. (2014) size and compactness summary.

    Parameters
    ----------
    m_star_msun : float
        Galaxy stellar mass :math:`M_\\star` in :math:`M_\\odot`.
    redshift : float
        Cosmological redshift :math:`z \\ge 0`.
    galaxy_type : {"late", "early"}, optional
        Galaxy population class (default ``"late"``).
    angular_diameter_distance_mpc : float | None, optional
        Optional angular diameter distance :math:`D_A` in Mpc for computing
        ``angular_size_arcsec``.
    log10_sigma15_threshold : float, optional
        Compactness threshold in :math:`\\log_{10}(\\Sigma_{1.5})` (default ``10.3``).

    Returns
    -------
    GalaxySizeProfile
        Frozen summary dataclass containing :math:`R_e`, :math:`\\Sigma_e`,
        :math:`\\Sigma_{1.5}`, compactness flag, and optional angular size.
    """
    mass = _validate_positive(m_star_msun, "m_star_msun")
    z = _validate_non_negative(redshift, "redshift")
    validated_type = _validate_galaxy_type(galaxy_type)
    threshold = _require_finite_float(log10_sigma15_threshold, "log10_sigma15_threshold")

    r_eff = vanderwel14_effective_radius_kpc(mass, z, galaxy_type=validated_type)
    sigma_e = effective_stellar_surface_density_msun_kpc2(mass, r_eff)
    sigma15 = barro13_compactness_sigma15(mass, r_eff)
    log10_s15 = math.log10(mass) - 1.5 * math.log10(r_eff)
    compact = log10_s15 >= threshold
    angular_size = (
        None
        if angular_diameter_distance_mpc is None
        else angular_diameter_size_arcsec(r_eff, angular_diameter_distance_mpc)
    )
    return GalaxySizeProfile(
        m_star_msun=mass,
        redshift=z,
        galaxy_type=validated_type,
        r_eff_kpc=r_eff,
        sigma_e_msun_kpc2=sigma_e,
        sigma15_msun_kpc15=sigma15,
        log10_sigma15=log10_s15,
        is_compact=compact,
        angular_size_arcsec=angular_size,
    )
