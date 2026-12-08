"""Pure-Python early-type galaxy Fundamental Plane, Faber-Jackson, and dynamical mass scaling.

Zero-dependency, offline utilities for early-type galaxy (ETG) structural and
dynamical scaling relations without requiring ``astropy`` or ``scipy``:

- Cappellari et al. (2006) Sersic-dependent virial structural coefficient
  :math:`K(n) = 8.87 - 0.831 n + 0.0241 n^2` (building on Bertin, Ciotti &
  Del Principe 2002).
- Cappellari et al. (2006) virial dynamical mass estimator
  :math:`M_{\\mathrm{dyn}} = \\beta \\sigma_e^2 R_e / G` calibrated against
  SAURON two-integral Jeans models (:math:`\\beta = 5.0`).
- Dark-matter fraction within the effective radius
  :math:`f_{\\mathrm{DM}} = 1 - M_\\star / M_{\\mathrm{dyn}}`.
- Bernardi et al. (2003) SDSS orthogonal Fundamental Plane relation
  :math:`\\log_{10}(R_e/\\mathrm{kpc}) = a \\log_{10}(\\sigma/\\mathrm{km\\,s^{-1}})
  + b \\langle\\mu_e\\rangle + c` (building on Djorgovski & Davis 1987 and
  Kormendy 1977).
- Faber & Jackson (1976) luminosity-velocity dispersion relation
  :math:`L = L_{\\mathrm{ref}} (\\sigma / \\sigma_{\\mathrm{ref}})^{\\gamma_{\\mathrm{FJ}}}`.
- Virial dynamical mass-to-light ratio :math:`(M/L)_{\\mathrm{dyn}} = M_{\\mathrm{dyn}} / L`.
- Mean effective surface brightness within :math:`R_e`,
  :math:`\\langle\\mu_e\\rangle = m_{\\mathrm{app}} + 2.5 \\log_{10}(2 \\pi R_e^2)`.

All physical constants follow CODATA 2018 / SI 2019 exact CGS values and
IAU 2012/2015 astronomical definitions.

References
----------
- Faber, S. M., & Jackson, R. E. (1976), ApJ, 204, 668 (velocity dispersions
  and mass-to-light ratios for elliptical galaxies; :math:`L \\propto \\sigma^4`).
- Kormendy, J. (1977), ApJ, 218, 333 (brightness distributions in compact and
  normal galaxies and the effective surface brightness-radius relation).
- Djorgovski, S., & Davis, M. (1987), ApJ, 313, 59 (Fundamental Plane of
  elliptical galaxies).
- Bertin, G., Ciotti, L., & Del Principe, M. (2002), A&A, 386, 149 (weak
  homology and Sersic-index dependence of the virial coefficient).
- Bernardi, M., et al. (2003), AJ, 125, 1866 (early-type galaxies in the SDSS:
  the Fundamental Plane).
- Cappellari, M., et al. (2006), MNRAS, 366, 1126 (SAURON project IV:
  mass-to-light ratio, virial mass estimator :math:`\\beta = 5.0`, and
  Sersic-dependent virial factor Eq. 20).
"""

from __future__ import annotations

import math
from dataclasses import dataclass
from typing import Any

__all__ = [
    "AU_CM",
    "BERNARDI03_FP_PARAMS",
    "DEFAULT_FJ_L_REF_LSUN",
    "DEFAULT_FJ_SIGMA_REF_KMS",
    "DEFAULT_FJ_SLOPE",
    "DEFAULT_FP_A",
    "DEFAULT_FP_B",
    "DEFAULT_FP_C",
    "DEFAULT_VIRIAL_BETA",
    "EarlyTypeDynamicalSummary",
    "FundamentalPlaneParams",
    "G_CGS",
    "G_KPC_KMS2_PER_MSUN",
    "GM_SUN_CGS",
    "KM_CM",
    "KPC_CM",
    "MAX_ABS_LOG10_RE",
    "MSUN_G",
    "PC_CM",
    "SERSIC_N_MAX",
    "SERSIC_N_MIN",
    "bernardi03_fundamental_plane_re_kpc",
    "cappellari06_sersic_virial_beta",
    "dark_matter_fraction_re",
    "dynamical_mass_msun",
    "early_type_dynamical_summary",
    "faber_jackson_luminosity_lsun",
    "mean_effective_sb_mag_arcsec2",
    "virial_mass_to_light_ratio",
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

#: Gravitational constant in astrophysical units [kpc (km s^-1)^2 Msun^-1],
#: computed directly from (GM)_sun^N / (kpc * (km/s)^2) ~ 4.30091727e-6.
G_KPC_KMS2_PER_MSUN: float = GM_SUN_CGS / (KPC_CM * KM_CM * KM_CM)

#: Minimum valid Sersic index for Cappellari et al. (2006) Eq. 20.
SERSIC_N_MIN: float = 0.5

#: Maximum valid Sersic index for Cappellari et al. (2006) Eq. 20.
SERSIC_N_MAX: float = 10.0

#: Canonical SAURON virial structural coefficient beta = 5.0 (Cappellari et al. 2006).
DEFAULT_VIRIAL_BETA: float = 5.0

#: Bernardi et al. (2003) SDSS orthogonal Fundamental Plane velocity dispersion slope.
DEFAULT_FP_A: float = 1.49

#: Bernardi et al. (2003) SDSS orthogonal Fundamental Plane surface brightness slope.
DEFAULT_FP_B: float = 0.30

#: Bernardi et al. (2003) SDSS orthogonal Fundamental Plane zero-point.
DEFAULT_FP_C: float = -8.78

#: Canonical Faber-Jackson reference luminosity [Lsun] at sigma_ref = 200 km s^-1.
DEFAULT_FJ_L_REF_LSUN: float = 2.0e10

#: Canonical Faber-Jackson reference velocity dispersion [km s^-1].
DEFAULT_FJ_SIGMA_REF_KMS: float = 200.0

#: Canonical Faber-Jackson (1976) power-law slope L ~ sigma^4.
DEFAULT_FJ_SLOPE: float = 4.0

#: Guard bound on |log10(R_e / kpc)| to prevent floating-point overflow/underflow.
MAX_ABS_LOG10_RE: float = 300.0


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


def _validate_sersic_n(value: float, name: str = "sersic_n") -> float:
    out = _require_finite_float(value, name)
    if out < SERSIC_N_MIN or out > SERSIC_N_MAX:
        raise ValueError(
            f"{name} must lie in [{SERSIC_N_MIN}, {SERSIC_N_MAX}], got {value!r}"
        )
    return out


@dataclass(frozen=True)
class FundamentalPlaneParams:
    """Parameters of the Fundamental Plane relation in logarithmic form.

    Represents the plane

    .. math::
        \\log_{10}(R_e / \\mathrm{kpc})
        = a_{\\mathrm{FP}} \\log_{10}(\\sigma / \\mathrm{km\\,s^{-1}})
        + b_{\\mathrm{FP}} \\langle\\mu_e\\rangle
        + c_{\\mathrm{FP}}

    with defaults from the Bernardi et al. (2003, AJ, 125, 1866) SDSS
    orthogonal fit.

    Attributes
    ----------
    a_fp : float
        Slope with respect to :math:`\\log_{10}(\\sigma / \\mathrm{km\\,s^{-1}})`.
    b_fp : float
        Slope with respect to mean effective surface brightness
        :math:`\\langle\\mu_e\\rangle` in :math:`\\mathrm{mag\\,arcsec^{-2}}`.
    c_fp : float
        Zero-point offset in :math:`\\log_{10}(R_e / \\mathrm{kpc})`.
    """

    a_fp: float = DEFAULT_FP_A
    b_fp: float = DEFAULT_FP_B
    c_fp: float = DEFAULT_FP_C

    def __post_init__(self) -> None:
        object.__setattr__(self, "a_fp", _require_finite_float(self.a_fp, "a_fp"))
        object.__setattr__(self, "b_fp", _require_finite_float(self.b_fp, "b_fp"))
        object.__setattr__(self, "c_fp", _require_finite_float(self.c_fp, "c_fp"))


#: Default Bernardi et al. (2003) SDSS orthogonal Fundamental Plane parameters.
BERNARDI03_FP_PARAMS: FundamentalPlaneParams = FundamentalPlaneParams()


@dataclass(frozen=True)
class EarlyTypeDynamicalSummary:
    """Combined dynamical mass, dark-matter fraction, and M/L summary for an ETG.

    Attributes
    ----------
    virial_beta : float
        Dimensionless virial structural coefficient :math:`\\beta` used to
        compute :math:`M_{\\mathrm{dyn}}`.
    m_dyn_msun : float
        Virial dynamical mass :math:`M_{\\mathrm{dyn}}` in :math:`M_\\odot`.
    dark_matter_fraction : float
        Dark-matter fraction within :math:`R_e`,
        :math:`f_{\\mathrm{DM}} = 1 - M_\\star / M_{\\mathrm{dyn}}`. May be
        negative observationally if stellar mass is overestimated (e.g., due to
        IMF mismatch).
    ml_dyn_msun_per_lsun : float
        Dynamical mass-to-light ratio :math:`(M/L)_{\\mathrm{dyn}}` in
        :math:`M_\\odot / L_\\odot`.
    ml_star_msun_per_lsun : float
        Stellar mass-to-light ratio :math:`(M/L)_\\star = M_\\star / L` in
        :math:`M_\\odot / L_\\odot`.
    sersic_n : float or None
        Sersic index :math:`n` if :math:`\\beta = K(n)` was computed from
        Cappellari et al. (2006, Eq. 20), otherwise ``None``.
    """

    virial_beta: float
    m_dyn_msun: float
    dark_matter_fraction: float
    ml_dyn_msun_per_lsun: float
    ml_star_msun_per_lsun: float
    sersic_n: float | None = None


def cappellari06_sersic_virial_beta(sersic_n: float) -> float:
    """Compute the Sersic-dependent virial coefficient :math:`K(n)` from Cappellari+06.

    Evaluates the analytic approximation to the isotropic spherical Sersic
    virial structural factor (Cappellari et al. 2006, MNRAS, 366, 1126, Eq. 20;
    see also Bertin, Ciotti & Del Principe 2002):

    .. math::
        K(n) = 8.87 - 0.831\\,n + 0.0241\\,n^2

    Valid for :math:`0.5 \\le n \\le 10.0`, where :math:`K(n)` decreases
    monotonically from :math:`K(0.5) \\approx 8.46` through
    :math:`K(1) \\approx 8.06` (exponential disk) and
    :math:`K(4) \\approx 5.93` (de Vaucouleurs profile) to
    :math:`K(10) = 2.97`.

    Parameters
    ----------
    sersic_n : float
        Sersic profile index :math:`n` in :math:`[0.5, 10.0]`.

    Returns
    -------
    float
        Dimensionless virial structural coefficient :math:`K(n)`.

    Raises
    ------
    ValueError
        If ``sersic_n`` is not a finite real number in ``[0.5, 10.0]``.
    """
    n = _validate_sersic_n(sersic_n, "sersic_n")
    return 8.87 - 0.831 * n + 0.0241 * n * n


def dynamical_mass_msun(
    sigma_e_kms: float,
    r_eff_kpc: float,
    *,
    virial_beta: float = DEFAULT_VIRIAL_BETA,
) -> float:
    """Compute the virial dynamical mass :math:`M_{\\mathrm{dyn}}` in :math:`M_\\odot`.

    Evaluates the Cappellari et al. (2006, MNRAS, 366, 1126) virial estimator:

    .. math::
        M_{\\mathrm{dyn}} = \\beta \\frac{\\sigma_e^2 R_e}{G}

    using the exact IAU 2015 nominal solar mass parameter
    :math:`(GM)_\\odot^{\\mathrm{N}}` so that
    :math:`G = 4.30091727 \\times 10^{-6}\\,\\mathrm{kpc\\,(km\\,s^{-1})^2\\,M_\\odot^{-1}}`.
    The default :math:`\\beta = 5.0` corresponds to the SAURON two-integral
    Jeans calibration of Cappellari et al. (2006). For a fiducial early-type
    galaxy with :math:`\\sigma_e = 200\\,\\mathrm{km\\,s^{-1}}`,
    :math:`R_e = 2.5\\,\\mathrm{kpc}`, and :math:`\\beta = 5.0`, this yields
    :math:`M_{\\mathrm{dyn}} \\approx 1.16 \\times 10^{11}\\,M_\\odot`.

    Parameters
    ----------
    sigma_e_kms : float
        Luminosity-weighted stellar velocity dispersion within :math:`R_e` in
        :math:`\\mathrm{km\\,s^{-1}}` (:math:`> 0`).
    r_eff_kpc : float
        Projected half-light (effective) radius :math:`R_e` in
        :math:`\\mathrm{kpc}` (:math:`> 0`).
    virial_beta : float, optional
        Dimensionless virial structural factor :math:`\\beta` (:math:`> 0`,
        default ``5.0``; may also be supplied via
        :func:`cappellari06_sersic_virial_beta`).

    Returns
    -------
    float
        Dynamical mass :math:`M_{\\mathrm{dyn}}` in :math:`M_\\odot`.

    Raises
    ------
    ValueError
        If any input is non-finite, boolean, or non-positive, or if the
        resulting mass overflows floating-point precision.
    """
    sigma = _validate_positive(sigma_e_kms, "sigma_e_kms")
    r_eff = _validate_positive(r_eff_kpc, "r_eff_kpc")
    beta = _validate_positive(virial_beta, "virial_beta")

    m_dyn = beta * (sigma * sigma) * r_eff / G_KPC_KMS2_PER_MSUN
    if not math.isfinite(m_dyn) or m_dyn <= 0.0:
        raise ValueError("dynamical mass calculation overflowed or underflowed")
    return m_dyn


def dark_matter_fraction_re(m_star_msun: float, m_dyn_msun: float) -> float:
    """Compute the dark-matter fraction within :math:`R_e`, :math:`f_{\\mathrm{DM}}`.

    Evaluates

    .. math::
        f_{\\mathrm{DM}} = 1 - \\frac{M_\\star}{M_{\\mathrm{dyn}}}

    Note
    ----
    The returned value is **not** clamped to :math:`[0, 1]`. Observationally,
    negative values (:math:`f_{\\mathrm{DM}} < 0`, i.e.
    :math:`M_\\star > M_{\\mathrm{dyn}}`) routinely occur when the assumed
    stellar initial mass function (IMF) overestimates :math:`M_\\star` (for
    example, applying a heavy Salpeter IMF to a galaxy whose true stellar
    population follows a lighter Chabrier/Kroupa IMF), or due to inclination,
    aperture, or structural non-homology systematics (Cappellari et al. 2006).

    Parameters
    ----------
    m_star_msun : float
        Stellar mass :math:`M_\\star` in :math:`M_\\odot` (:math:`> 0`).
    m_dyn_msun : float
        Dynamical mass :math:`M_{\\mathrm{dyn}}` in :math:`M_\\odot` (:math:`> 0`).

    Returns
    -------
    float
        Dark-matter fraction :math:`f_{\\mathrm{DM}} = 1 - M_\\star / M_{\\mathrm{dyn}}`
        (strictly :math:`< 1`; may be negative if :math:`M_\\star > M_{\\mathrm{dyn}}`).

    Raises
    ------
    ValueError
        If ``m_star_msun`` or ``m_dyn_msun`` is non-finite, boolean, or
        non-positive, or if the ratio overflows floating-point precision.
    """
    m_star = _validate_positive(m_star_msun, "m_star_msun")
    m_dyn = _validate_positive(m_dyn_msun, "m_dyn_msun")

    ratio = m_star / m_dyn
    if not math.isfinite(ratio):
        raise ValueError("stellar-to-dynamical mass ratio overflowed")
    return 1.0 - ratio


def bernardi03_fundamental_plane_re_kpc(
    sigma_kms: float,
    mean_sb_i_mag_arcsec2: float,
    *,
    a_fp: float = DEFAULT_FP_A,
    b_fp: float = DEFAULT_FP_B,
    c_fp: float = DEFAULT_FP_C,
) -> float:
    """Compute effective radius :math:`R_e` from the Bernardi+03 Fundamental Plane.

    Evaluates the SDSS :math:`r/i`-band orthogonal Fundamental Plane relation
    (Bernardi et al. 2003, AJ, 125, 1866; see also Djorgovski & Davis 1987 and
    Kormendy 1977):

    .. math::
        \\log_{10}(R_e / \\mathrm{kpc})
        = a_{\\mathrm{FP}} \\log_{10}(\\sigma / \\mathrm{km\\,s^{-1}})
        + b_{\\mathrm{FP}} \\langle\\mu_e\\rangle
        + c_{\\mathrm{FP}}

    With the default positive slopes (:math:`a_{\\mathrm{FP}} = 1.49`,
    :math:`b_{\\mathrm{FP}} = 0.30`), both higher velocity dispersion
    :math:`\\sigma` and fainter (numerically larger) mean effective surface
    brightness :math:`\\langle\\mu_e\\rangle` predict a larger effective radius
    :math:`R_e`.

    Parameters
    ----------
    sigma_kms : float
        Central/effective velocity dispersion :math:`\\sigma` in
        :math:`\\mathrm{km\\,s^{-1}}` (:math:`> 0`).
    mean_sb_i_mag_arcsec2 : float
        Mean surface brightness within :math:`R_e`, :math:`\\langle\\mu_e\\rangle`,
        in :math:`\\mathrm{mag\\,arcsec^{-2}}` (finite real).
    a_fp : float, optional
        Velocity dispersion slope :math:`a_{\\mathrm{FP}}` (default ``1.49``).
    b_fp : float, optional
        Surface brightness slope :math:`b_{\\mathrm{FP}}` (default ``0.30``).
    c_fp : float, optional
        Zero-point :math:`c_{\\mathrm{FP}}` (default ``-8.78``).

    Returns
    -------
    float
        Predicted effective radius :math:`R_e` in :math:`\\mathrm{kpc}`.

    Raises
    ------
    ValueError
        If ``sigma_kms`` is non-positive, any input is non-finite or boolean,
        or :math:`|\\log_{10}(R_e / \\mathrm{kpc})| > 300`.
    """
    sigma = _validate_positive(sigma_kms, "sigma_kms")
    mu_e = _require_finite_float(mean_sb_i_mag_arcsec2, "mean_sb_i_mag_arcsec2")
    a = _require_finite_float(a_fp, "a_fp")
    b = _require_finite_float(b_fp, "b_fp")
    c = _require_finite_float(c_fp, "c_fp")

    log10_re = a * math.log10(sigma) + b * mu_e + c
    if not math.isfinite(log10_re) or abs(log10_re) > MAX_ABS_LOG10_RE:
        raise ValueError(
            f"Fundamental Plane log10(R_e/kpc) = {log10_re!r} exceeds safe bounds "
            f"[{-MAX_ABS_LOG10_RE}, {MAX_ABS_LOG10_RE}]"
        )
    return math.pow(10.0, log10_re)


def faber_jackson_luminosity_lsun(
    sigma_kms: float,
    *,
    l_ref_lsun: float = DEFAULT_FJ_L_REF_LSUN,
    sigma_ref_kms: float = DEFAULT_FJ_SIGMA_REF_KMS,
    slope: float = DEFAULT_FJ_SLOPE,
) -> float:
    """Compute galaxy luminosity from the Faber-Jackson (1976) relation.

    Evaluates the power-law luminosity-velocity dispersion scaling relation
    (Faber & Jackson 1976, ApJ, 204, 668):

    .. math::
        L = L_{\\mathrm{ref}} \\left(\\frac{\\sigma}{\\sigma_{\\mathrm{ref}}}\\right)^{\\gamma_{\\mathrm{FJ}}}

    Returns ``l_ref_lsun`` identically when ``sigma_kms == sigma_ref_kms``.

    Parameters
    ----------
    sigma_kms : float
        Velocity dispersion :math:`\\sigma` in :math:`\\mathrm{km\\,s^{-1}}` (:math:`> 0`).
    l_ref_lsun : float, optional
        Reference luminosity :math:`L_{\\mathrm{ref}}` in :math:`L_\\odot` at
        ``sigma_ref_kms`` (:math:`> 0`, default ``2.0e10``).
    sigma_ref_kms : float, optional
        Reference velocity dispersion :math:`\\sigma_{\\mathrm{ref}}` in
        :math:`\\mathrm{km\\,s^{-1}}` (:math:`> 0`, default ``200.0``).
    slope : float, optional
        Faber-Jackson power-law exponent :math:`\\gamma_{\\mathrm{FJ}}`
        (:math:`> 0`, default ``4.0``).

    Returns
    -------
    float
        Luminosity :math:`L` in :math:`L_\\odot`.

    Raises
    ------
    ValueError
        If any input is non-finite, boolean, or non-positive, or if the
        resulting luminosity overflows or underflows floating-point precision.
    """
    sigma = _validate_positive(sigma_kms, "sigma_kms")
    l_ref = _validate_positive(l_ref_lsun, "l_ref_lsun")
    sigma_ref = _validate_positive(sigma_ref_kms, "sigma_ref_kms")
    gamma = _validate_positive(slope, "slope")

    if sigma == sigma_ref:
        return l_ref

    try:
        lum = l_ref * math.pow(sigma / sigma_ref, gamma)
    except OverflowError as exc:
        raise ValueError("Faber-Jackson luminosity calculation overflowed") from exc

    if not math.isfinite(lum) or lum <= 0.0:
        raise ValueError("Faber-Jackson luminosity calculation overflowed or underflowed")
    return lum


def virial_mass_to_light_ratio(m_dyn_msun: float, luminosity_lsun: float) -> float:
    """Compute the dynamical mass-to-light ratio :math:`(M/L)_{\\mathrm{dyn}}`.

    Evaluates

    .. math::
        \\left(\\frac{M}{L}\\right)_{\\mathrm{dyn}} = \\frac{M_{\\mathrm{dyn}}}{L}

    in solar units :math:`M_\\odot / L_\\odot` (Faber & Jackson 1976;
    Cappellari et al. 2006).

    Parameters
    ----------
    m_dyn_msun : float
        Dynamical mass :math:`M_{\\mathrm{dyn}}` in :math:`M_\\odot` (:math:`> 0`).
    luminosity_lsun : float
        Total luminosity :math:`L` in :math:`L_\\odot` (:math:`> 0`).

    Returns
    -------
    float
        Dynamical mass-to-light ratio :math:`(M/L)_{\\mathrm{dyn}}` in
        :math:`M_\\odot / L_\\odot`.

    Raises
    ------
    ValueError
        If either input is non-finite, boolean, or non-positive, or if the
        ratio overflows or underflows floating-point precision.
    """
    m_dyn = _validate_positive(m_dyn_msun, "m_dyn_msun")
    lum = _validate_positive(luminosity_lsun, "luminosity_lsun")

    ml = m_dyn / lum
    if not math.isfinite(ml) or ml <= 0.0:
        raise ValueError("mass-to-light ratio overflowed or underflowed")
    return ml


def mean_effective_sb_mag_arcsec2(m_app: float, r_eff_arcsec: float) -> float:
    """Compute the mean surface brightness within :math:`R_e`, :math:`\\langle\\mu_e\\rangle`.

    Evaluates (Kormendy 1977; Djorgovski & Davis 1987; Bernardi et al. 2003):

    .. math::
        \\langle\\mu_e\\rangle = m_{\\mathrm{app}} + 2.5 \\log_{10}(2 \\pi R_e^2)

    The factor of ``2`` inside the logarithm is exact by definition of the
    effective radius :math:`R_e`, which encloses half of the total integrated
    flux (:math:`F(<R_e) = F_{\\mathrm{tot}} / 2`, adding
    :math:`2.5 \\log_{10} 2 \\approx 0.7526\\,\\mathrm{mag}` to :math:`m_{\\mathrm{app}}`
    before dividing by the aperture area :math:`\\pi R_e^2`).

    Parameters
    ----------
    m_app : float
        Total apparent magnitude :math:`m_{\\mathrm{app}}` (finite real).
    r_eff_arcsec : float
        Effective (half-light) radius :math:`R_e` in arcseconds (:math:`> 0`).

    Returns
    -------
    float
        Mean effective surface brightness :math:`\\langle\\mu_e\\rangle` in
        :math:`\\mathrm{mag\\,arcsec^{-2}}`.

    Raises
    ------
    ValueError
        If ``m_app`` is non-finite or boolean, or ``r_eff_arcsec`` is
        non-finite, boolean, or non-positive.
    """
    m = _require_finite_float(m_app, "m_app")
    r_eff = _validate_positive(r_eff_arcsec, "r_eff_arcsec")

    return m + 2.5 * (math.log10(2.0 * math.pi) + 2.0 * math.log10(r_eff))


def early_type_dynamical_summary(
    sigma_e_kms: float,
    r_eff_kpc: float,
    m_star_msun: float,
    luminosity_lsun: float,
    *,
    sersic_n: float | None = None,
    virial_beta: float | None = None,
) -> EarlyTypeDynamicalSummary:
    """Compute a complete virial dynamical summary for an early-type galaxy.

    Combines :func:`cappellari06_sersic_virial_beta` (when ``sersic_n`` is
    provided), :func:`dynamical_mass_msun`, :func:`dark_matter_fraction_re`,
    and :func:`virial_mass_to_light_ratio` into an immutable
    :class:`EarlyTypeDynamicalSummary`.

    Parameters
    ----------
    sigma_e_kms : float
        Stellar velocity dispersion within :math:`R_e` in
        :math:`\\mathrm{km\\,s^{-1}}` (:math:`> 0`).
    r_eff_kpc : float
        Effective radius :math:`R_e` in :math:`\\mathrm{kpc}` (:math:`> 0`).
    m_star_msun : float
        Stellar mass :math:`M_\\star` in :math:`M_\\odot` (:math:`> 0`).
    luminosity_lsun : float
        Total luminosity :math:`L` in :math:`L_\\odot` (:math:`> 0`).
    sersic_n : float or None, optional
        Sersic index :math:`n \\in [0.5, 10.0]` used to compute
        :math:`\\beta = K(n)`. Mutually exclusive with ``virial_beta``.
    virial_beta : float or None, optional
        Explicit virial coefficient :math:`\\beta > 0`. Defaults to ``5.0``
        when both ``sersic_n`` and ``virial_beta`` are ``None``. Mutually
        exclusive with ``sersic_n``.

    Returns
    -------
    EarlyTypeDynamicalSummary
        Frozen summary containing ``virial_beta``, ``m_dyn_msun``,
        ``dark_matter_fraction``, ``ml_dyn_msun_per_lsun``,
        ``ml_star_msun_per_lsun``, and ``sersic_n``.

    Raises
    ------
    ValueError
        If both ``sersic_n`` and ``virial_beta`` are provided, or if any
        parameter fails physical validation.
    """
    if sersic_n is not None and virial_beta is not None:
        raise ValueError("Specify at most one of sersic_n or virial_beta, not both")

    validated_n: float | None
    if sersic_n is not None:
        validated_n = _validate_sersic_n(sersic_n, "sersic_n")
        beta = cappellari06_sersic_virial_beta(validated_n)
    elif virial_beta is not None:
        validated_n = None
        beta = _validate_positive(virial_beta, "virial_beta")
    else:
        validated_n = None
        beta = DEFAULT_VIRIAL_BETA

    m_star = _validate_positive(m_star_msun, "m_star_msun")
    lum = _validate_positive(luminosity_lsun, "luminosity_lsun")

    m_dyn = dynamical_mass_msun(sigma_e_kms, r_eff_kpc, virial_beta=beta)
    f_dm = dark_matter_fraction_re(m_star, m_dyn)
    ml_dyn = virial_mass_to_light_ratio(m_dyn, lum)
    ml_star = virial_mass_to_light_ratio(m_star, lum)

    return EarlyTypeDynamicalSummary(
        virial_beta=beta,
        m_dyn_msun=m_dyn,
        dark_matter_fraction=f_dm,
        ml_dyn_msun_per_lsun=ml_dyn,
        ml_star_msun_per_lsun=ml_star,
        sersic_n=validated_n,
    )
