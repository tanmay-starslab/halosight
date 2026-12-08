"""Pure-Python galaxy and dark-matter halo specific angular momentum utilities.

Zero-dependency, offline utilities for galaxy stellar specific angular
momentum, dark-matter halo spin, angular momentum retention, and global
atomic-gas disk stability without requiring ``astropy`` or ``scipy``:

- Razor-thin exponential disk specific angular momentum
  (:math:`j_d = 2 R_d v_{\\rm flat}`; Fall 1983; Mo, Mao & White 1998).
- Romanowsky & Fall (2012, ApJS, 203, 17, Eq. 14) Sérsic-index shape factor
  :math:`k_n \\approx 1.15 + 0.029\\,n + 0.062\\,n^2` for
  :math:`j_\\star = k_n v_s R_e` (:math:`0.5 \\le n \\le 10.0`).
- Romanowsky & Fall (2012) and Fall & Romanowsky (2018) stellar specific
  angular momentum–mass (:math:`j_\\star`–:math:`M_\\star`) scaling relations
  for late-type disks and early-type ellipticals.
- Bullock et al. (2001, ApJ, 555, 240, Eq. 5) dark-matter halo specific
  angular momentum :math:`j_{\\rm halo} = \\sqrt{2}\\,\\lambda' R_{\\rm vir} V_{\\rm vir}`.
- Specific angular momentum retention fraction
  :math:`f_j = j_\\star / j_{\\rm halo}` (Posti et al. 2018; Mancera Piña
  et al. 2021).
- Obreschkow et al. (2016, ApJ, 824, 26, Eq. 4) global atomic-gas disk
  stability parameter :math:`q = j_{\\rm disk}\\,\\sigma_{\\rm gas} / (G M_{\\rm disk})`.

All physical constants follow IAU 2012/2015 astronomical definitions.

References
----------
- Fall, S. M. (1983), in *Internal Kinematics and Dynamics of Galaxies*,
  IAU Symp. 100, ed. E. Athanassoula (Dordrecht: Reidel), p. 391
  (galaxy :math:`j_\\star`–:math:`M_\\star` relation).
- Mo, H. J., Mao, S., & White, S. D. M. (1998), MNRAS, 295, 319
  (formation of galactic discs; exponential disk :math:`j_d = 2 R_d v_{\\rm flat}`
  and halo angular momentum retention).
- Bullock, J. S., Dekel, A., Kolatt, T. S., et al. (2001), ApJ, 555, 240, Eq. 5
  (modified halo spin parameter :math:`\\lambda'` and
  :math:`j_{\\rm halo} = \\sqrt{2}\\,\\lambda' R_{\\rm vir} V_{\\rm vir}`).
- Romanowsky, A. J., & Fall, S. M. (2012), ApJS, 203, 17, Eq. 14 & Sec. 4
  (Sérsic shape factor :math:`k_n` and parallel :math:`j_\\star`–:math:`M_\\star`
  tracks for disks and ellipticals).
- Obreschkow, D., Glazebrook, K., Kilborn, V., & Lutz, K. (2016), ApJ, 824, 26,
  Eq. 4 (global atomic-gas disk stability parameter :math:`q`).
- Fall, S. M., & Romanowsky, A. J. (2018), ApJ, 868, 133
  (updated :math:`j_\\star`–:math:`M_\\star` scaling relations with
  :math:`\\alpha = 0.67`).
- Posti, L., Fraternali, F., Di Teodoro, E. M., & Pezzulli, G. (2018),
  A&A, 612, L6 (angular momentum retention fraction :math:`f_j` in spiral galaxies).
- Mancera Piña, P. E., Posti, L., Fraternali, F., Adams, E. A. K., &
  Oosterloo, T. (2021), A&A, 647, A76 (baryonic and stellar angular momentum
  retention in disk galaxies).
"""

from __future__ import annotations

from dataclasses import dataclass
import math
from typing import Any, Literal

__all__ = [
    "AU_CM",
    "FALL_DISK_ALPHA",
    "FALL_DISK_J0_DEX",
    "FALL_DISK_SCATTER_DEX",
    "FALL_ELLIPTICAL_ALPHA",
    "FALL_ELLIPTICAL_J0_DEX",
    "FALL_ELLIPTICAL_SCATTER_DEX",
    "FALL_M_PIVOT_MSUN",
    "FALL_RELATIONS",
    "GM_SUN_CGS",
    "G_KPC_KMS2_PER_MSUN",
    "KM_CM",
    "KPC_CM",
    "PC_CM",
    "SERSIC_N_MAX",
    "SERSIC_N_MIN",
    "AngularMomentumProfile",
    "FallRelationParams",
    "Morphology",
    "angular_momentum_retention_fj",
    "disk_stability_q_from_j",
    "exponential_disk_specific_j_kpc_kms",
    "halo_specific_j_bullock01_kpc_kms",
    "romanowsky_fall12_j_star_kpc_kms",
    "sersic_specific_j_factor_kn",
    "sersic_specific_j_kpc_kms",
    "summarize_galaxy_angular_momentum",
]

#: Supported morphological classes for the Fall / Romanowsky & Fall relation.
Morphology = Literal["disk", "elliptical"]

#: Nominal solar mass parameter :math:`(GM)_\\odot^{\\rm N}` [:math:`\\mathrm{cm^3\\,s^{-2}}`]
#: (IAU 2015 Resolution B3).
GM_SUN_CGS: float = 1.327_124_4e26

#: Exact astronomical unit [cm] (IAU 2012 Resolution B2).
AU_CM: float = 1.495_978_707e13

#: Parsec [cm] defined as :math:`(648000 / \\pi)\\,\\mathrm{au}` (IAU 2015 Resolution B2).
PC_CM: float = (648_000.0 / math.pi) * AU_CM

#: Kiloparsec [cm] (:math:`10^3\\,\\mathrm{pc}`).
KPC_CM: float = 1.0e3 * PC_CM

#: Exact kilometer [cm].
KM_CM: float = 1.0e5

#: Gravitational constant in astrophysical units
#: [:math:`\\mathrm{kpc\\,(km\\,s^{-1})^2\\,M_\\odot^{-1}}`], derived directly
#: from :math:`(GM)_\\odot^{\\rm N} / (\\mathrm{kpc}\\,(\\mathrm{km\\,s^{-1}})^2)
#: \\approx 4.30091727 \\times 10^{-6}`.
G_KPC_KMS2_PER_MSUN: float = GM_SUN_CGS / (KPC_CM * KM_CM * KM_CM)

#: Minimum valid Sérsic index for Romanowsky & Fall (2012) Eq. 14 :math:`k_n`.
SERSIC_N_MIN: float = 0.5

#: Maximum valid Sérsic index for Romanowsky & Fall (2012) Eq. 14 :math:`k_n`.
SERSIC_N_MAX: float = 10.0

#: Pivot stellar mass [:math:`M_\\odot`] for the Romanowsky & Fall (2012) /
#: Fall & Romanowsky (2018) :math:`j_\\star`–:math:`M_\\star` relation.
FALL_M_PIVOT_MSUN: float = 1.0e11

#: Disk :math:`\\log_{10}(j_\\star / [\\mathrm{kpc\\,km\\,s^{-1}}])` zero-point at
#: :math:`M_\\star = 10^{11}\\,M_\\odot` (Romanowsky & Fall 2012; Fall & Romanowsky 2018).
FALL_DISK_J0_DEX: float = 3.24

#: Disk :math:`j_\\star`–:math:`M_\\star` power-law slope :math:`\\alpha = 0.67`.
FALL_DISK_ALPHA: float = 0.67

#: Approximate intrinsic orthogonal scatter [dex] for late-type disks.
FALL_DISK_SCATTER_DEX: float = 0.16

#: Elliptical :math:`\\log_{10}(j_\\star / [\\mathrm{kpc\\,km\\,s^{-1}}])` zero-point at
#: :math:`M_\\star = 10^{11}\\,M_\\odot` (Romanowsky & Fall 2012; Fall & Romanowsky 2018).
FALL_ELLIPTICAL_J0_DEX: float = 2.54

#: Elliptical :math:`j_\\star`–:math:`M_\\star` power-law slope :math:`\\alpha = 0.67`.
FALL_ELLIPTICAL_ALPHA: float = 0.67

#: Approximate intrinsic orthogonal scatter [dex] for early-type ellipticals.
FALL_ELLIPTICAL_SCATTER_DEX: float = 0.20

_SQRT2: float = math.sqrt(2.0)


def _is_bool_like(value: Any) -> bool:
    """Return True if *value* is a Python ``bool`` or NumPy ``bool_``."""
    return isinstance(value, bool) or type(value).__name__ == "bool_"


def _require_finite_float(value: Any, name: str) -> float:
    """Validate that *value* is a finite real scalar (rejecting booleans)."""
    if _is_bool_like(value) or not isinstance(value, (int, float)):
        raise ValueError(f"{name} must be a finite real number, got {type(value).__name__}")
    out = float(value)
    if not math.isfinite(out):
        raise ValueError(f"{name} must be finite, got {value!r}")
    return out


def _validate_positive(value: Any, name: str) -> float:
    """Validate that *value* is a finite strictly positive real number."""
    out = _require_finite_float(value, name)
    if out <= 0.0:
        raise ValueError(f"{name} must be strictly positive, got {value!r}")
    return out


def _validate_non_negative(value: Any, name: str) -> float:
    """Validate that *value* is a finite non-negative real number."""
    out = _require_finite_float(value, name)
    if out < 0.0:
        raise ValueError(f"{name} must be non-negative, got {value!r}")
    return out


def _validate_morphology(morphology: Any) -> Morphology:
    """Validate morphological class is ``'disk'`` or ``'elliptical'``."""
    if not isinstance(morphology, str) or morphology not in ("disk", "elliptical"):
        raise ValueError(
            f"morphology must be 'disk' or 'elliptical', got {morphology!r}"
        )
    if morphology == "disk":
        return "disk"
    return "elliptical"


@dataclass(frozen=True)
class FallRelationParams:
    """Parameters of the Fall (1983) / Romanowsky & Fall (2012) :math:`j_\\star`–:math:`M_\\star` law.

    Encodes the power-law relation

    .. math::

        \\log_{10}\\!\\left(\\frac{j_\\star}{\\mathrm{kpc\\,km\\,s^{-1}}}\\right)
        = j_0 + \\alpha \\log_{10}\\!\\left(\\frac{M_\\star}{M_{\\rm pivot}}\\right).

    Attributes
    ----------
    morphology : {'disk', 'elliptical'}
        Morphological track identifier.
    j0_dex : float
        Base-10 logarithm of :math:`j_\\star\\,[\\mathrm{kpc\\,km\\,s^{-1}}]`
        evaluated at ``m_pivot_msun``.
    alpha : float
        Logarithmic slope :math:`\\mathrm{d}\\log_{10} j_\\star / \\mathrm{d}\\log_{10} M_\\star`.
    m_pivot_msun : float
        Pivot stellar mass [:math:`M_\\odot`]. Defaults to :math:`10^{11}\\,M_\\odot`.
    scatter_dex : float
        Intrinsic log-normal scatter [dex] around the mean relation.
    """

    morphology: Morphology
    j0_dex: float
    alpha: float
    m_pivot_msun: float = FALL_M_PIVOT_MSUN
    scatter_dex: float = FALL_DISK_SCATTER_DEX

    def __post_init__(self) -> None:
        _validate_morphology(self.morphology)
        _require_finite_float(self.j0_dex, "j0_dex")
        _require_finite_float(self.alpha, "alpha")
        _validate_positive(self.m_pivot_msun, "m_pivot_msun")
        _validate_non_negative(self.scatter_dex, "scatter_dex")


#: Canonical Romanowsky & Fall (2012) / Fall & Romanowsky (2018) tracks by morphology.
FALL_RELATIONS: dict[Morphology, FallRelationParams] = {
    "disk": FallRelationParams(
        morphology="disk",
        j0_dex=FALL_DISK_J0_DEX,
        alpha=FALL_DISK_ALPHA,
        m_pivot_msun=FALL_M_PIVOT_MSUN,
        scatter_dex=FALL_DISK_SCATTER_DEX,
    ),
    "elliptical": FallRelationParams(
        morphology="elliptical",
        j0_dex=FALL_ELLIPTICAL_J0_DEX,
        alpha=FALL_ELLIPTICAL_ALPHA,
        m_pivot_msun=FALL_M_PIVOT_MSUN,
        scatter_dex=FALL_ELLIPTICAL_SCATTER_DEX,
    ),
}


@dataclass(frozen=True)
class AngularMomentumProfile:
    """Frozen summary of galaxy and host-halo specific angular momentum diagnostics.

    Attributes
    ----------
    j_star_kpc_kms : float
        Stellar (or disk) specific angular momentum [:math:`\\mathrm{kpc\\,km\\,s^{-1}}`].
    j_halo_kpc_kms : float
        Dark-matter halo specific angular momentum [:math:`\\mathrm{kpc\\,km\\,s^{-1}}`].
    retention_fj : float
        Specific angular momentum retention fraction :math:`f_j = j_\\star / j_{\\rm halo}`
        (dimensionless).
    stability_q : float or None
        Optional Obreschkow et al. (2016) global atomic-gas disk stability
        parameter :math:`q = j_{\\rm disk}\\sigma_{\\rm gas} / (G M_{\\rm disk})`
        (dimensionless), or ``None`` if not evaluated.
    """

    j_star_kpc_kms: float
    j_halo_kpc_kms: float
    retention_fj: float
    stability_q: float | None = None

    def __post_init__(self) -> None:
        _validate_positive(self.j_star_kpc_kms, "j_star_kpc_kms")
        _validate_positive(self.j_halo_kpc_kms, "j_halo_kpc_kms")
        _validate_positive(self.retention_fj, "retention_fj")
        if self.stability_q is not None:
            _validate_positive(self.stability_q, "stability_q")


def exponential_disk_specific_j_kpc_kms(
    r_disk_kpc: float,
    v_flat_kms: float,
) -> float:
    """Exact specific angular momentum of a razor-thin exponential disk with flat rotation.

    For an exponential surface density profile
    :math:`\\Sigma(R) = \\Sigma_0 \\exp(-R / R_d)` rotating at constant circular
    velocity :math:`v(R) = v_{\\rm flat}`, the mass-weighted specific angular
    momentum integrates analytically to

    .. math::

        j_d = \\frac{\\int_0^\\infty 2\\pi R^2 \\Sigma(R) v_{\\rm flat}\\,\\mathrm{d}R}
                   {\\int_0^\\infty 2\\pi R \\Sigma(R)\\,\\mathrm{d}R}
            = 2 R_d v_{\\rm flat}.

    For a Milky Way-like disk (:math:`R_d \\approx 3\\,\\mathrm{kpc}`,
    :math:`v_{\\rm flat} \\approx 220\\,\\mathrm{km\\,s^{-1}}`), this gives
    :math:`j_d \\approx 1320\\,\\mathrm{kpc\\,km\\,s^{-1}}`.

    Parameters
    ----------
    r_disk_kpc : float
        Exponential disk scale length :math:`R_d` [kpc]. Must be finite and > 0.
    v_flat_kms : float
        Asymptotic flat rotation velocity :math:`v_{\\rm flat}`
        [:math:`\\mathrm{km\\,s^{-1}}`]. Must be finite and > 0.

    Returns
    -------
    float
        Disk specific angular momentum :math:`j_d` [:math:`\\mathrm{kpc\\,km\\,s^{-1}}`].

    References
    ----------
    Fall (1983), IAU Symp. 100, 391; Mo, Mao & White (1998), MNRAS, 295, 319.
    """
    r_d = _validate_positive(r_disk_kpc, "r_disk_kpc")
    v_flat = _validate_positive(v_flat_kms, "v_flat_kms")
    return 2.0 * r_d * v_flat


def sersic_specific_j_factor_kn(sersic_n: float) -> float:
    """Romanowsky & Fall (2012) Sérsic-index shape factor :math:`k_n`.

    Computes the dimensionless projection/profile factor relating specific
    angular momentum to the characteristic rotation velocity :math:`v_s`
    (measured at :math:`\\sim 2 R_e`) and effective radius :math:`R_e`,
    :math:`j_\\star = k_n v_s R_e` (Romanowsky & Fall 2012, ApJS, 203, 17, Eq. 14):

    .. math::

        k_n = 1.15 + 0.029\\,n + 0.062\\,n^2,

    valid over :math:`0.5 \\le n \\le 10.0`. For an exponential disk
    (:math:`n = 1`), :math:`k_1 \\approx 1.24`; for a de Vaucouleurs spheroid
    (:math:`n = 4`), :math:`k_4 \\approx 2.26`.

    Parameters
    ----------
    sersic_n : float
        Sérsic index :math:`n`. Must be finite and satisfy
        ``0.5 <= sersic_n <= 10.0``.

    Returns
    -------
    float
        Dimensionless shape factor :math:`k_n`.

    References
    ----------
    Romanowsky & Fall (2012), ApJS, 203, 17, Eq. 14.
    """
    n = _require_finite_float(sersic_n, "sersic_n")
    if n < SERSIC_N_MIN or n > SERSIC_N_MAX:
        raise ValueError(
            f"sersic_n must lie in [{SERSIC_N_MIN}, {SERSIC_N_MAX}], got {sersic_n!r}"
        )
    return 1.15 + 0.029 * n + 0.062 * n * n


def sersic_specific_j_kpc_kms(
    sersic_n: float,
    v_s_kms: float,
    r_eff_kpc: float,
) -> float:
    """Estimate stellar specific angular momentum :math:`j_\\star = k_n v_s R_e`.

    Applies the Romanowsky & Fall (2012, ApJS, 203, 17, Eq. 14) Sérsic shape
    factor :func:`sersic_specific_j_factor_kn` to a galaxy with characteristic
    rotation velocity :math:`v_s` and half-light (effective) radius :math:`R_e`.

    Parameters
    ----------
    sersic_n : float
        Sérsic index :math:`n` (:math:`0.5 \\le n \\le 10.0`).
    v_s_kms : float
        Characteristic rotation velocity :math:`v_s` [:math:`\\mathrm{km\\,s^{-1}}`].
        Must be finite and > 0.
    r_eff_kpc : float
        Effective (half-light) radius :math:`R_e` [kpc]. Must be finite and > 0.

    Returns
    -------
    float
        Estimated stellar specific angular momentum :math:`j_\\star`
        [:math:`\\mathrm{kpc\\,km\\,s^{-1}}`].

    References
    ----------
    Romanowsky & Fall (2012), ApJS, 203, 17, Sec. 3 & Eq. 14.
    """
    k_n = sersic_specific_j_factor_kn(sersic_n)
    v_s = _validate_positive(v_s_kms, "v_s_kms")
    r_e = _validate_positive(r_eff_kpc, "r_eff_kpc")
    return k_n * v_s * r_e


def romanowsky_fall12_j_star_kpc_kms(
    m_star_msun: float,
    *,
    morphology: Morphology = "disk",
) -> float:
    """Romanowsky & Fall (2012) / Fall & Romanowsky (2018) :math:`j_\\star`–:math:`M_\\star` relation.

    Evaluates the mean stellar specific angular momentum at stellar mass
    :math:`M_\\star`:

    .. math::

        \\log_{10}\\!\\left(\\frac{j_\\star}{\\mathrm{kpc\\,km\\,s^{-1}}}\\right)
        = j_0 + \\alpha \\log_{10}\\!\\left(\\frac{M_\\star}{10^{11}\\,M_\\odot}\\right),

    with parallel slope :math:`\\alpha = 0.67` (matching the :math:`M^{2/3}`
    scaling expected for dark-matter halos) and morphological zero-points:

    - ``"disk"``: :math:`j_0 = 3.24`
    - ``"elliptical"``: :math:`j_0 = 2.54` (a factor of
      :math:`10^{0.70} \\approx 5.01` lower specific angular momentum at fixed
      :math:`M_\\star`).

    Parameters
    ----------
    m_star_msun : float
        Galaxy stellar mass :math:`M_\\star` [:math:`M_\\odot`]. Must be finite
        and > 0.
    morphology : {'disk', 'elliptical'}, optional
        Morphological track. Defaults to ``"disk"``.

    Returns
    -------
    float
        Mean stellar specific angular momentum :math:`j_\\star`
        [:math:`\\mathrm{kpc\\,km\\,s^{-1}}`].

    References
    ----------
    Fall (1983), IAU Symp. 100, 391; Romanowsky & Fall (2012), ApJS, 203, 17;
    Fall & Romanowsky (2018), ApJ, 868, 133.
    """
    m_star = _validate_positive(m_star_msun, "m_star_msun")
    morph = _validate_morphology(morphology)
    params = FALL_RELATIONS[morph]
    log10_j = params.j0_dex + params.alpha * math.log10(m_star / params.m_pivot_msun)
    return math.pow(10.0, log10_j)


def halo_specific_j_bullock01_kpc_kms(
    spin_lambda: float,
    r_vir_kpc: float,
    v_vir_kms: float,
) -> float:
    """Bullock et al. (2001) dark-matter halo specific angular momentum.

    From the Bullock et al. (2001, ApJ, 555, 240, Eq. 5) modified spin parameter
    :math:`\\lambda' = J / (\\sqrt{2}\\,M_{\\rm vir} V_{\\rm vir} R_{\\rm vir})`,
    the halo specific angular momentum :math:`j_{\\rm halo} = J / M_{\\rm vir}` is

    .. math::

        j_{\\rm halo} = \\sqrt{2}\\,\\lambda' R_{\\rm vir} V_{\\rm vir}.

    Parameters
    ----------
    spin_lambda : float
        Bullock et al. (2001) dimensionless halo spin parameter :math:`\\lambda'`
        (median :math:`\\lambda' \\approx 0.035` in :math:`\\Lambda`CDM). Must be
        finite and > 0.
    r_vir_kpc : float
        Halo virial radius :math:`R_{\\rm vir}` [kpc]. Must be finite and > 0.
    v_vir_kms : float
        Halo virial circular velocity :math:`V_{\\rm vir}`
        [:math:`\\mathrm{km\\,s^{-1}}`]. Must be finite and > 0.

    Returns
    -------
    float
        Halo specific angular momentum :math:`j_{\\rm halo}`
        [:math:`\\mathrm{kpc\\,km\\,s^{-1}}`].

    References
    ----------
    Bullock et al. (2001), ApJ, 555, 240, Eq. 5; Mo, Mao & White (1998),
    MNRAS, 295, 319.
    """
    lam = _validate_positive(spin_lambda, "spin_lambda")
    r_vir = _validate_positive(r_vir_kpc, "r_vir_kpc")
    v_vir = _validate_positive(v_vir_kms, "v_vir_kms")
    return _SQRT2 * lam * r_vir * v_vir


def angular_momentum_retention_fj(
    j_star_kpc_kms: float,
    j_halo_kpc_kms: float,
) -> float:
    """Specific angular momentum retention fraction :math:`f_j = j_\\star / j_{\\rm halo}`.

    Measures the fraction of the host dark-matter halo's specific angular
    momentum retained by the galaxy's stellar (or baryonic) component. Typical
    observed values are :math:`f_j \\sim 0.6\\text{--}1.0` for late-type disk
    galaxies and :math:`f_j \\sim 0.1\\text{--}0.2` for early-type ellipticals.

    Parameters
    ----------
    j_star_kpc_kms : float
        Galaxy stellar specific angular momentum :math:`j_\\star`
        [:math:`\\mathrm{kpc\\,km\\,s^{-1}}`]. Must be finite and > 0.
    j_halo_kpc_kms : float
        Host dark-matter halo specific angular momentum :math:`j_{\\rm halo}`
        [:math:`\\mathrm{kpc\\,km\\,s^{-1}}`]. Must be finite and > 0.

    Returns
    -------
    float
        Dimensionless angular momentum retention fraction :math:`f_j`.

    References
    ----------
    Romanowsky & Fall (2012), ApJS, 203, 17; Posti et al. (2018), A&A, 612, L6;
    Mancera Piña et al. (2021), A&A, 647, A76.
    """
    j_star = _validate_positive(j_star_kpc_kms, "j_star_kpc_kms")
    j_halo = _validate_positive(j_halo_kpc_kms, "j_halo_kpc_kms")
    return j_star / j_halo


def disk_stability_q_from_j(
    j_disk_kpc_kms: float,
    m_disk_msun: float,
    sigma_gas_kms: float,
) -> float:
    """Obreschkow et al. (2016) global atomic-gas disk stability parameter :math:`q`.

    Computes the dimensionless global gravitational stability parameter
    (Obreschkow et al. 2016, ApJ, 824, 26, Eq. 4) that regulates the atomic
    neutral hydrogen (H I) gas fraction of rotationally supported disks:

    .. math::

        q = \\frac{j_{\\rm disk}\\,\\sigma_{\\rm gas}}{G\\,M_{\\rm disk}},

    where :math:`G = 4.30091727 \\times 10^{-6}\\,\\mathrm{kpc\\,(km\\,s^{-1})^2\\,M_\\odot^{-1}}`.
    Higher :math:`q` corresponds to a more stable disk that retains a larger
    atomic H I fraction.

    Parameters
    ----------
    j_disk_kpc_kms : float
        Baryonic (or stellar) disk specific angular momentum :math:`j_{\\rm disk}`
        [:math:`\\mathrm{kpc\\,km\\,s^{-1}}`]. Must be finite and > 0.
    m_disk_msun : float
        Disk mass :math:`M_{\\rm disk}` [:math:`M_\\odot`]. Must be finite and > 0.
    sigma_gas_kms : float
        Radial velocity dispersion of the warm neutral medium
        :math:`\\sigma_{\\rm gas}` [:math:`\\mathrm{km\\,s^{-1}}`]
        (typically :math:`\\sim 8\\text{--}11\\,\\mathrm{km\\,s^{-1}}`). Must be
        finite and > 0.

    Returns
    -------
    float
        Dimensionless global disk stability parameter :math:`q`.

    References
    ----------
    Obreschkow et al. (2016), ApJ, 824, 26, Eq. 4; Mancera Piña et al. (2021),
    A&A, 647, A76.
    """
    j_disk = _validate_positive(j_disk_kpc_kms, "j_disk_kpc_kms")
    m_disk = _validate_positive(m_disk_msun, "m_disk_msun")
    sigma_gas = _validate_positive(sigma_gas_kms, "sigma_gas_kms")
    return (j_disk / G_KPC_KMS2_PER_MSUN) * (sigma_gas / m_disk)


def summarize_galaxy_angular_momentum(
    j_star_kpc_kms: float,
    spin_lambda: float,
    r_vir_kpc: float,
    v_vir_kms: float,
    *,
    m_disk_msun: float | None = None,
    sigma_gas_kms: float | None = None,
) -> AngularMomentumProfile:
    """Compute a complete :class:`AngularMomentumProfile` for a galaxy–halo pair.

    Evaluates the Bullock et al. (2001) halo specific angular momentum, the
    retention fraction :math:`f_j = j_\\star / j_{\\rm halo}`, and optionally the
    Obreschkow et al. (2016) global disk stability parameter :math:`q` when both
    ``m_disk_msun`` and ``sigma_gas_kms`` are supplied.

    Parameters
    ----------
    j_star_kpc_kms : float
        Galaxy stellar/disk specific angular momentum [:math:`\\mathrm{kpc\\,km\\,s^{-1}}`].
    spin_lambda : float
        Bullock et al. (2001) halo spin parameter :math:`\\lambda'`.
    r_vir_kpc : float
        Host halo virial radius :math:`R_{\\rm vir}` [kpc].
    v_vir_kms : float
        Host halo virial circular velocity :math:`V_{\\rm vir}`
        [:math:`\\mathrm{km\\,s^{-1}}`].
    m_disk_msun : float or None, optional
        Disk mass [:math:`M_\\odot`] for computing :math:`q`. Must be provided
        together with ``sigma_gas_kms``.
    sigma_gas_kms : float or None, optional
        Gas velocity dispersion [:math:`\\mathrm{km\\,s^{-1}}`] for computing
        :math:`q`. Must be provided together with ``m_disk_msun``.

    Returns
    -------
    AngularMomentumProfile
        Frozen summary of :math:`j_\\star`, :math:`j_{\\rm halo}`, :math:`f_j`,
        and optional :math:`q`.

    Raises
    ------
    ValueError
        If only one of ``m_disk_msun`` or ``sigma_gas_kms`` is provided, or if
        any numeric input fails validation.
    """
    if (m_disk_msun is None) != (sigma_gas_kms is None):
        raise ValueError(
            "m_disk_msun and sigma_gas_kms must either both be provided or both be None"
        )
    j_star = _validate_positive(j_star_kpc_kms, "j_star_kpc_kms")
    j_halo = halo_specific_j_bullock01_kpc_kms(spin_lambda, r_vir_kpc, v_vir_kms)
    f_j = angular_momentum_retention_fj(j_star, j_halo)
    q_val: float | None = None
    if m_disk_msun is not None and sigma_gas_kms is not None:
        q_val = disk_stability_q_from_j(j_star, m_disk_msun, sigma_gas_kms)
    return AngularMomentumProfile(
        j_star_kpc_kms=j_star,
        j_halo_kpc_kms=j_halo,
        retention_fj=f_j,
        stability_q=q_val,
    )
