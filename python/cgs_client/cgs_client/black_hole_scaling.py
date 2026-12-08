"""Pure-Python SMBH scaling relations, sphere of influence, and BLR virial mass utilities.

Zero-dependency, offline utilities implementing standard supermassive black hole
(SMBH) host-galaxy scaling relations, dynamical radii, broad-line region (BLR)
reverberation-mapping virial mass estimators, and binary SMBH hardening scales
without requiring ``astropy`` or ``scipy``:

- **Kormendy & Ho (2013)** :math:`M_{\\mathrm{BH}}`--:math:`\\sigma` relation
  (Eq. 7) and :math:`M_{\\mathrm{BH}}`--:math:`M_{\\mathrm{bulge}}` relation
  (Eq. 10) for classical bulges and elliptical galaxies.
- **Reines & Volonteri (2015)** :math:`M_{\\mathrm{BH}}`--:math:`M_\\star`
  total stellar-mass scaling relations for local broad-line AGN (Eq. 4) and
  ellipticals/classical bulges (Eq. 5).
- **Gravitational sphere of influence** (Peebles 1972):
  :math:`r_{\\mathrm{infl}} = G M_{\\mathrm{BH}} / \\sigma^2`.
- **Bentz et al. (2013)** optical BLR radius--luminosity relation
  (Clean2+ExtCorr):
  :math:`\\log_{10}(R_{\\mathrm{BLR}} / \\mathrm{lt\\text{-}days}) = 1.527 + 0.533\\log_{10}(\\lambda L_{5100} / 10^{44}\\,\\mathrm{erg\\,s^{-1}})`.
- **BLR virial black-hole mass** (Peterson et al. 2004; Woo et al. 2015):
  :math:`M_{\\mathrm{BH}} = f_{\\mathrm{vir}} R_{\\mathrm{BLR}} \\mathrm{FWHM}^2 / G`.
- **Binary SMBH hardening radius** (Quinlan 1996; Merritt 2006):
  :math:`a_h = G \\mu / (4 \\sigma^2)`, marking the transition from dynamical
  friction to three-body stellar hardening prior to the Peters (1964)
  gravitational-wave inspiral regime.

References
----------
- Kormendy, J., & Ho, L. C. (2013), ARA&A, 51, 511 (Eqs. 7 and 10).
- Reines, A. E., & Volonteri, M. (2015), ApJ, 813, 82 (Eqs. 4 and 5).
- Bentz, M. C., et al. (2013), ApJ, 767, 149 (Table 14, Clean2+ExtCorr).
- Peebles, P. J. E. (1972), ApJ, 178, 371 (stellar cusp and sphere of influence).
- Peters, P. C. (1964), Phys. Rev., 136, B1224 (quadrupole GW inspiral).
- Quinlan, G. D. (1996), NewA, 1, 35 (hard SMBH binary evolution).
- Merritt, D. (2006), Rep. Prog. Phys., 69, 2513 (SMBH binary hardening).
- Peterson, B. M., et al. (2004), ApJ, 613, 682 (reverberation-mapping masses).
- Woo, J.-H., et al. (2015), ApJ, 801, 38 (FWHM virial factor :math:`f = 1.12`).
"""

from __future__ import annotations

import math
from dataclasses import dataclass
from typing import Any, Literal

__all__ = [
    "AU_CM",
    "BENTZ13_INTERCEPT_K",
    "BENTZ13_L5100_REF_ERG_S",
    "BENTZ13_SLOPE_ALPHA",
    "BLRVirialMassResult",
    "C_CM_S",
    "DAY_S",
    "DEFAULT_BLR_VIRIAL_FACTOR_F",
    "GM_SUN_CGS",
    "G_CGS",
    "KH13_M_BULGE_NORM_MSUN",
    "KH13_M_BULGE_REF_MSUN",
    "KH13_M_BULGE_SCATTER_DEX",
    "KH13_M_BULGE_SLOPE",
    "KH13_M_SIGMA_NORM_MSUN",
    "KH13_M_SIGMA_REF_KMS",
    "KH13_M_SIGMA_SCATTER_DEX",
    "KH13_M_SIGMA_SLOPE",
    "KM_CM",
    "LIGHT_DAY_CM",
    "PC_CM",
    "RV15_AGN_PARAMS",
    "RV15_ELLIPTICAL_PARAMS",
    "RV15_M_STAR_REF_MSUN",
    "ReinesVolonteri15Params",
    "ReinesVolonteriSample",
    "SMBHBinaryHardeningSummary",
    "bentz13_blr_radius_ld",
    "blr_virial_mass_msun",
    "kormendy_ho13_m_bulge_msun",
    "kormendy_ho13_m_sigma_msun",
    "reines_volonteri15_m_star_msun",
    "single_epoch_blr_mass",
    "smbh_binary_hardening_summary",
    "smbh_hardening_radius_pc",
    "sphere_of_influence_pc",
]

#: Valid host-galaxy sample identifiers for Reines & Volonteri (2015).
ReinesVolonteriSample = Literal["agn", "elliptical"]

#: Exact speed of light in vacuum [cm s^-1] (SI 2019 / CODATA 2018),
#: matching ``cgs_client.units.C_CM_S``.
C_CM_S: float = 2.997_924_58e10

#: Newtonian gravitational constant [cm^3 g^-1 s^-2] (CODATA 2018),
#: matching ``cgs_client.units.G_CGS``.
G_CGS: float = 6.674_30e-8

#: Nominal solar mass parameter (GM)_sun^N [cm^3 s^-2] (IAU 2015 Resolution B3),
#: matching ``cgs_client.units.G_CGS * cgs_client.units.MSUN_G``.
GM_SUN_CGS: float = 1.327_124_4e26

#: Exact astronomical unit [cm] (IAU 2012 Resolution B2),
#: matching ``cgs_client.units.AU_CM``.
AU_CM: float = 1.495_978_707e13

#: Parsec [cm] defined as (648000 / pi) au (IAU 2015 Resolution B2),
#: matching ``cgs_client.units.PC_CM``.
PC_CM: float = (648_000.0 / math.pi) * AU_CM

#: Exact kilometer in centimeters [cm km^-1], matching ``cgs_client.units.KM_CM``.
KM_CM: float = 1.0e5

#: Exact Julian day in seconds [s].
DAY_S: float = 86_400.0

#: Exact light-day in centimeters (c * 86400 s) [cm].
LIGHT_DAY_CM: float = C_CM_S * DAY_S

#: Kormendy & Ho (2013, Eq. 7) M_BH--sigma normalization at 200 km s^-1 [M_sun].
KH13_M_SIGMA_NORM_MSUN: float = 3.09e8

#: Kormendy & Ho (2013, Eq. 7) reference stellar velocity dispersion [km s^-1].
KH13_M_SIGMA_REF_KMS: float = 200.0

#: Kormendy & Ho (2013, Eq. 7) M_BH--sigma power-law slope.
KH13_M_SIGMA_SLOPE: float = 4.38

#: Kormendy & Ho (2013, Eq. 7) M_BH--sigma intrinsic scatter [dex].
KH13_M_SIGMA_SCATTER_DEX: float = 0.29

#: Kormendy & Ho (2013, Eq. 10) M_BH--M_bulge normalization at 10^11 M_sun [M_sun].
KH13_M_BULGE_NORM_MSUN: float = 4.9e8

#: Kormendy & Ho (2013, Eq. 10) reference bulge stellar mass [M_sun].
KH13_M_BULGE_REF_MSUN: float = 1.0e11

#: Kormendy & Ho (2013, Eq. 10) M_BH--M_bulge power-law slope.
KH13_M_BULGE_SLOPE: float = 1.16

#: Kormendy & Ho (2013, Eq. 10) M_BH--M_bulge intrinsic scatter [dex].
KH13_M_BULGE_SCATTER_DEX: float = 0.28

#: Reines & Volonteri (2015, Eqs. 4 & 5) reference total stellar mass [M_sun].
RV15_M_STAR_REF_MSUN: float = 1.0e11

#: Bentz et al. (2013, Clean2+ExtCorr) reference 5100 A luminosity [erg s^-1].
BENTZ13_L5100_REF_ERG_S: float = 1.0e44

#: Bentz et al. (2013, Clean2+ExtCorr) R_BLR--L_5100 log10 intercept K.
BENTZ13_INTERCEPT_K: float = 1.527

#: Bentz et al. (2013, Clean2+ExtCorr) R_BLR--L_5100 power-law slope alpha.
BENTZ13_SLOPE_ALPHA: float = 0.533

#: Default FWHM-based BLR virial factor f_vir (Woo et al. 2015, ApJ 801, 38).
DEFAULT_BLR_VIRIAL_FACTOR_F: float = 1.12


def _is_bool_like(value: Any) -> bool:
    return isinstance(value, bool) or type(value).__name__ == "bool_"


def _validate_finite_float(value: Any, name: str) -> float:
    if _is_bool_like(value) or not isinstance(value, (int, float)):
        raise ValueError(f"{name} must be a finite real number, got {type(value).__name__}")
    out = float(value)
    if not math.isfinite(out):
        raise ValueError(f"{name} must be finite, got {value!r}")
    return out


def _validate_positive(value: Any, name: str) -> float:
    out = _validate_finite_float(value, name)
    if out <= 0.0:
        raise ValueError(f"{name} must be strictly positive, got {value!r}")
    return out


def _validate_rv15_sample(sample: Any) -> ReinesVolonteriSample:
    if not isinstance(sample, str):
        raise ValueError(f"sample must be 'agn' or 'elliptical', got {type(sample).__name__}")
    if sample == "agn":
        return "agn"
    if sample == "elliptical":
        return "elliptical"
    raise ValueError(f"sample must be 'agn' or 'elliptical', got {sample!r}")


# ---------------------------------------------------------------------------
# Frozen dataclasses
# ---------------------------------------------------------------------------


@dataclass(frozen=True)
class ReinesVolonteri15Params:
    """Calibration parameters for the Reines & Volonteri (2015) :math:`M_{\\mathrm{BH}}`--:math:`M_\\star` relation.

    Represents the log-linear relation

    .. math::
        \\log_{10}\\left(\\frac{M_{\\mathrm{BH}}}{M_\\odot}\\right)
        = \\alpha + \\beta \\log_{10}\\left(\\frac{M_\\star}{M_{\\star,\\mathrm{ref}}}\\right),

    from Reines & Volonteri (2015, ApJ, 813, 82, Eqs. 4 & 5).
    """

    sample: ReinesVolonteriSample
    alpha: float
    beta: float
    m_star_ref_msun: float = RV15_M_STAR_REF_MSUN

    def __post_init__(self) -> None:
        _validate_rv15_sample(self.sample)
        _validate_finite_float(self.alpha, "alpha")
        _validate_finite_float(self.beta, "beta")
        _validate_positive(self.m_star_ref_msun, "m_star_ref_msun")


#: Reines & Volonteri (2015, Eq. 4) broad-line AGN sample parameters.
RV15_AGN_PARAMS: ReinesVolonteri15Params = ReinesVolonteri15Params(
    sample="agn",
    alpha=7.45,
    beta=1.05,
    m_star_ref_msun=RV15_M_STAR_REF_MSUN,
)

#: Reines & Volonteri (2015, Eq. 5) elliptical & classical bulge parameters.
RV15_ELLIPTICAL_PARAMS: ReinesVolonteri15Params = ReinesVolonteri15Params(
    sample="elliptical",
    alpha=8.95,
    beta=1.40,
    m_star_ref_msun=RV15_M_STAR_REF_MSUN,
)


@dataclass(frozen=True)
class BLRVirialMassResult:
    """Immutable result of a single-epoch BLR virial black-hole mass estimate.

    Combines the Bentz et al. (2013) :math:`R_{\\mathrm{BLR}}`--:math:`\\lambda L_{5100}`
    radius--luminosity calibration with the virial estimator
    :math:`M_{\\mathrm{BH}} = f_{\\mathrm{vir}} R_{\\mathrm{BLR}} \\mathrm{FWHM}^2 / G`.
    """

    lambda_l5100_erg_s: float
    r_blr_ld: float
    fwhm_kms: float
    virial_factor_f: float
    m_bh_msun: float

    def __post_init__(self) -> None:
        _validate_positive(self.lambda_l5100_erg_s, "lambda_l5100_erg_s")
        _validate_positive(self.r_blr_ld, "r_blr_ld")
        _validate_positive(self.fwhm_kms, "fwhm_kms")
        _validate_positive(self.virial_factor_f, "virial_factor_f")
        _validate_positive(self.m_bh_msun, "m_bh_msun")


@dataclass(frozen=True)
class SMBHBinaryHardeningSummary:
    """Immutable dynamical summary of a supermassive black hole binary in a stellar cusp.

    Bundles the component masses, total mass :math:`M_{\\mathrm{tot}} = m_1 + m_2`,
    reduced mass :math:`\\mu = m_1 m_2 / (m_1 + m_2)`, mass ratio
    :math:`q = \\min(m_1, m_2) / \\max(m_1, m_2) \\le 1`, total gravitational
    sphere of influence :math:`r_{\\mathrm{infl}}(M_{\\mathrm{tot}}, \\sigma)`
    (Peebles 1972), and hard-binary separation :math:`a_h = G\\mu / (4\\sigma^2)`
    (Quinlan 1996; Merritt 2006) below which three-body stellar slingshots
    harden the binary toward the Peters (1964) gravitational-wave inspiral regime.
    """

    m1_msun: float
    m2_msun: float
    total_mass_msun: float
    reduced_mass_msun: float
    mass_ratio: float
    sigma_kms: float
    influence_radius_pc: float
    hardening_radius_pc: float

    def __post_init__(self) -> None:
        _validate_positive(self.m1_msun, "m1_msun")
        _validate_positive(self.m2_msun, "m2_msun")
        _validate_positive(self.total_mass_msun, "total_mass_msun")
        _validate_positive(self.reduced_mass_msun, "reduced_mass_msun")
        q = _validate_positive(self.mass_ratio, "mass_ratio")
        if q > 1.0:
            raise ValueError(f"mass_ratio must be in (0, 1], got {self.mass_ratio!r}")
        _validate_positive(self.sigma_kms, "sigma_kms")
        _validate_positive(self.influence_radius_pc, "influence_radius_pc")
        _validate_positive(self.hardening_radius_pc, "hardening_radius_pc")


# ---------------------------------------------------------------------------
# Host-galaxy SMBH scaling relations
# ---------------------------------------------------------------------------


def kormendy_ho13_m_sigma_msun(sigma_kms: float) -> float:
    """SMBH mass from stellar velocity dispersion via Kormendy & Ho (2013, Eq. 7).

    Computes

    .. math::
        M_{\\mathrm{BH}} = 3.09 \\times 10^8\\,M_\\odot
        \\left(\\frac{\\sigma}{200\\,\\mathrm{km\\,s^{-1}}}\\right)^{4.38},

    calibrated on classical bulges and elliptical galaxies with an intrinsic
    log-normal scatter of 0.29 dex (Kormendy & Ho 2013, ARA&A, 51, 511, Eq. 7).

    Parameters
    ----------
    sigma_kms:
        Host-galaxy bulge stellar velocity dispersion :math:`\\sigma > 0`
        [:math:`\\mathrm{km\\,s^{-1}}`].

    Returns
    -------
    float
        Estimated black-hole mass :math:`M_{\\mathrm{BH}}` [:math:`M_\\odot`].
    """
    sigma = _validate_positive(sigma_kms, "sigma_kms")
    return KH13_M_SIGMA_NORM_MSUN * math.pow(sigma / KH13_M_SIGMA_REF_KMS, KH13_M_SIGMA_SLOPE)


def kormendy_ho13_m_bulge_msun(m_bulge_msun: float) -> float:
    """SMBH mass from bulge stellar mass via Kormendy & Ho (2013, Eq. 10).

    Computes

    .. math::
        M_{\\mathrm{BH}} = 4.9 \\times 10^8\\,M_\\odot
        \\left(\\frac{M_{\\mathrm{bulge}}}{10^{11}\\,M_\\odot}\\right)^{1.16},

    calibrated on classical bulges and elliptical galaxies with an intrinsic
    scatter of 0.28 dex (Kormendy & Ho 2013, ARA&A, 51, 511, Eq. 10).

    Parameters
    ----------
    m_bulge_msun:
        Host-galaxy bulge stellar mass :math:`M_{\\mathrm{bulge}} > 0`
        [:math:`M_\\odot`].

    Returns
    -------
    float
        Estimated black-hole mass :math:`M_{\\mathrm{BH}}` [:math:`M_\\odot`].
    """
    m_bulge = _validate_positive(m_bulge_msun, "m_bulge_msun")
    return KH13_M_BULGE_NORM_MSUN * math.pow(m_bulge / KH13_M_BULGE_REF_MSUN, KH13_M_BULGE_SLOPE)


def reines_volonteri15_m_star_msun(
    m_star_msun: float,
    *,
    sample: ReinesVolonteriSample = "agn",
) -> float:
    """SMBH mass from total galaxy stellar mass via Reines & Volonteri (2015).

    Computes

    .. math::
        \\log_{10}\\left(\\frac{M_{\\mathrm{BH}}}{M_\\odot}\\right)
        = \\alpha + \\beta \\log_{10}\\left(\\frac{M_\\star}{10^{11}\\,M_\\odot}\\right),

    where the calibration parameters are (Reines & Volonteri 2015, ApJ, 813, 82):

    - ``sample="agn"`` (Eq. 4, local broad-line AGN):
      :math:`\\alpha = 7.45`, :math:`\\beta = 1.05`.
    - ``sample="elliptical"`` (Eq. 5, ellipticals & classical bulges):
      :math:`\\alpha = 8.95`, :math:`\\beta = 1.40`.

    Parameters
    ----------
    m_star_msun:
        Total host-galaxy stellar mass :math:`M_\\star > 0` [:math:`M_\\odot`].
    sample:
        Calibration sample selector: ``"agn"`` (default) or ``"elliptical"``.

    Returns
    -------
    float
        Estimated black-hole mass :math:`M_{\\mathrm{BH}}` [:math:`M_\\odot`].
    """
    m_star = _validate_positive(m_star_msun, "m_star_msun")
    validated_sample = _validate_rv15_sample(sample)
    params = RV15_AGN_PARAMS if validated_sample == "agn" else RV15_ELLIPTICAL_PARAMS
    log_m_bh = params.alpha + params.beta * math.log10(m_star / params.m_star_ref_msun)
    return math.pow(10.0, log_m_bh)


# ---------------------------------------------------------------------------
# Dynamical radii: sphere of influence & SMBH binary hardening
# ---------------------------------------------------------------------------


def sphere_of_influence_pc(m_bh_msun: float, sigma_kms: float) -> float:
    """Gravitational sphere of influence radius :math:`r_{\\mathrm{infl}}` in parsecs.

    Computes the Peebles (1972, ApJ, 178, 371) dynamical radius within which
    the SMBH gravitational potential dominates over the host stellar bulge:

    .. math::
        r_{\\mathrm{infl}} = \\frac{G M_{\\mathrm{BH}}}{\\sigma^2}.

    For :math:`M_{\\mathrm{BH}} = 10^8\\,M_\\odot` and
    :math:`\\sigma = 200\\,\\mathrm{km\\,s^{-1}}`,
    :math:`r_{\\mathrm{infl}} \\approx 10.75\\,\\mathrm{pc}`.

    Parameters
    ----------
    m_bh_msun:
        Black-hole mass :math:`M_{\\mathrm{BH}} > 0` [:math:`M_\\odot`].
    sigma_kms:
        Host-galaxy stellar velocity dispersion :math:`\\sigma > 0`
        [:math:`\\mathrm{km\\,s^{-1}}`].

    Returns
    -------
    float
        Gravitational sphere of influence radius :math:`r_{\\mathrm{infl}}` [pc].
    """
    m_bh = _validate_positive(m_bh_msun, "m_bh_msun")
    sigma = _validate_positive(sigma_kms, "sigma_kms")
    sigma_cm_s = sigma * KM_CM
    return (GM_SUN_CGS * m_bh) / (sigma_cm_s * sigma_cm_s * PC_CM)


def smbh_hardening_radius_pc(
    m1_msun: float,
    m2_msun: float,
    sigma_kms: float,
) -> float:
    """Hard-binary separation :math:`a_h` for a supermassive black hole binary in parsecs.

    Computes the Quinlan (1996, NewA, 1, 35) / Merritt (2006, Rep. Prog. Phys.,
    69, 2513) hard-binary semi-major axis:

    .. math::
        a_h = \\frac{G \\mu}{4 \\sigma^2},
        \\qquad \\mu = \\frac{m_1 m_2}{m_1 + m_2},

    where :math:`\\mu` is the binary reduced mass. Below :math:`a_h`, the binary's
    specific binding energy exceeds the specific kinetic energy of ambient bulge
    stars, driving hardening via three-body scattering until the separation
    shrinks into the Peters (1964) gravitational-wave inspiral regime.

    Parameters
    ----------
    m1_msun:
        Primary SMBH mass :math:`m_1 > 0` [:math:`M_\\odot`].
    m2_msun:
        Secondary SMBH mass :math:`m_2 > 0` [:math:`M_\\odot`].
    sigma_kms:
        Host-galaxy stellar velocity dispersion :math:`\\sigma > 0`
        [:math:`\\mathrm{km\\,s^{-1}}`].

    Returns
    -------
    float
        Hard-binary separation :math:`a_h` [pc].
    """
    m1 = _validate_positive(m1_msun, "m1_msun")
    m2 = _validate_positive(m2_msun, "m2_msun")
    sigma = _validate_positive(sigma_kms, "sigma_kms")
    mu_msun = m1 * (m2 / (m1 + m2))
    sigma_cm_s = sigma * KM_CM
    return (GM_SUN_CGS * mu_msun) / (4.0 * sigma_cm_s * sigma_cm_s * PC_CM)


def smbh_binary_hardening_summary(
    m1_msun: float,
    m2_msun: float,
    sigma_kms: float,
) -> SMBHBinaryHardeningSummary:
    """Compute a complete dynamical summary for a binary SMBH in a stellar bulge.

    Evaluates total mass, reduced mass, mass ratio :math:`q \\le 1`, total
    sphere of influence :math:`r_{\\mathrm{infl}}(m_1 + m_2, \\sigma)`, and
    hard-binary separation :math:`a_h = G\\mu / (4\\sigma^2)`.

    Parameters
    ----------
    m1_msun:
        Primary SMBH mass :math:`m_1 > 0` [:math:`M_\\odot`].
    m2_msun:
        Secondary SMBH mass :math:`m_2 > 0` [:math:`M_\\odot`].
    sigma_kms:
        Host-galaxy stellar velocity dispersion :math:`\\sigma > 0`
        [:math:`\\mathrm{km\\,s^{-1}}`].

    Returns
    -------
    SMBHBinaryHardeningSummary
        Frozen dataclass containing the binary mass and radial scales.
    """
    m1 = _validate_positive(m1_msun, "m1_msun")
    m2 = _validate_positive(m2_msun, "m2_msun")
    sigma = _validate_positive(sigma_kms, "sigma_kms")
    total_mass = m1 + m2
    reduced_mass = m1 * (m2 / total_mass)
    mass_ratio = min(m1, m2) / max(m1, m2)
    r_infl = sphere_of_influence_pc(total_mass, sigma)
    a_h = smbh_hardening_radius_pc(m1, m2, sigma)
    return SMBHBinaryHardeningSummary(
        m1_msun=m1,
        m2_msun=m2,
        total_mass_msun=total_mass,
        reduced_mass_msun=reduced_mass,
        mass_ratio=mass_ratio,
        sigma_kms=sigma,
        influence_radius_pc=r_infl,
        hardening_radius_pc=a_h,
    )


# ---------------------------------------------------------------------------
# Broad-line region (BLR) reverberation-mapping & virial mass estimators
# ---------------------------------------------------------------------------


def bentz13_blr_radius_ld(lambda_l5100_erg_s: float) -> float:
    """BLR radius from 5100 A AGN continuum luminosity via Bentz et al. (2013).

    Computes the Clean2+ExtCorr :math:`R_{\\mathrm{BLR}}`--:math:`L_{5100}`
    relation (Bentz et al. 2013, ApJ, 767, 149, Table 14):

    .. math::
        \\log_{10}\\left(\\frac{R_{\\mathrm{BLR}}}{\\mathrm{lt\\text{-}days}}\\right)
        = 1.527 + 0.533 \\log_{10}\\left(\\frac{\\lambda L_{5100}}{10^{44}\\,\\mathrm{erg\\,s^{-1}}}\\right).

    Parameters
    ----------
    lambda_l5100_erg_s:
        Monochromatic AGN optical continuum luminosity
        :math:`\\lambda L_{5100} > 0` [:math:`\\mathrm{erg\\,s^{-1}}`].

    Returns
    -------
    float
        Broad-line region radius :math:`R_{\\mathrm{BLR}}` [light-days].
    """
    lum = _validate_positive(lambda_l5100_erg_s, "lambda_l5100_erg_s")
    log_r_ld = BENTZ13_INTERCEPT_K + BENTZ13_SLOPE_ALPHA * math.log10(lum / BENTZ13_L5100_REF_ERG_S)
    return math.pow(10.0, log_r_ld)


def blr_virial_mass_msun(
    r_blr_ld: float,
    fwhm_kms: float,
    *,
    virial_factor_f: float = DEFAULT_BLR_VIRIAL_FACTOR_F,
) -> float:
    """Virial SMBH mass from BLR radius and broad emission-line FWHM.

    Computes

    .. math::
        M_{\\mathrm{BH}} = f_{\\mathrm{vir}} \\frac{R_{\\mathrm{BLR}}\\,\\mathrm{FWHM}^2}{G},

    using exact CGS unit conversions (:math:`1\\,\\mathrm{lt\\text{-}day} = c \\cdot 86400\\,\\mathrm{s}`
    and the IAU 2015 nominal solar mass parameter :math:`(GM)_\\odot^{\\mathrm{N}}`).
    The default virial factor :math:`f_{\\mathrm{vir}} = 1.12` corresponds to the
    FWHM-based calibration of Woo et al. (2015, ApJ, 801, 38).

    Parameters
    ----------
    r_blr_ld:
        Broad-line region radius :math:`R_{\\mathrm{BLR}} > 0` [light-days].
    fwhm_kms:
        Broad emission-line full width at half maximum :math:`\\mathrm{FWHM} > 0`
        [:math:`\\mathrm{km\\,s^{-1}}`].
    virial_factor_f:
        Dimensionless geometric/kinematic virial factor
        :math:`f_{\\mathrm{vir}} > 0` (default ``1.12``).

    Returns
    -------
    float
        Virial black-hole mass :math:`M_{\\mathrm{BH}}` [:math:`M_\\odot`].
    """
    r_ld = _validate_positive(r_blr_ld, "r_blr_ld")
    fwhm = _validate_positive(fwhm_kms, "fwhm_kms")
    f_vir = _validate_positive(virial_factor_f, "virial_factor_f")
    r_cm = r_ld * LIGHT_DAY_CM
    fwhm_cm_s = fwhm * KM_CM
    return f_vir * (r_cm * fwhm_cm_s * fwhm_cm_s) / GM_SUN_CGS


def single_epoch_blr_mass(
    lambda_l5100_erg_s: float,
    fwhm_kms: float,
    *,
    virial_factor_f: float = DEFAULT_BLR_VIRIAL_FACTOR_F,
) -> BLRVirialMassResult:
    """Compute a single-epoch virial SMBH mass from :math:`\\lambda L_{5100}` and FWHM.

    Combines :func:`bentz13_blr_radius_ld` and :func:`blr_virial_mass_msun` into
    an immutable :class:`BLRVirialMassResult` summary.

    Parameters
    ----------
    lambda_l5100_erg_s:
        Monochromatic AGN optical continuum luminosity
        :math:`\\lambda L_{5100} > 0` [:math:`\\mathrm{erg\\,s^{-1}}`].
    fwhm_kms:
        Broad emission-line FWHM :math:`> 0` [:math:`\\mathrm{km\\,s^{-1}}`].
    virial_factor_f:
        Dimensionless virial factor :math:`f_{\\mathrm{vir}} > 0` (default ``1.12``).

    Returns
    -------
    BLRVirialMassResult
        Frozen dataclass with luminosity, BLR radius, FWHM, virial factor, and
        virial black-hole mass.
    """
    lum = _validate_positive(lambda_l5100_erg_s, "lambda_l5100_erg_s")
    fwhm = _validate_positive(fwhm_kms, "fwhm_kms")
    f_vir = _validate_positive(virial_factor_f, "virial_factor_f")
    r_ld = bentz13_blr_radius_ld(lum)
    m_bh = blr_virial_mass_msun(r_ld, fwhm, virial_factor_f=f_vir)
    return BLRVirialMassResult(
        lambda_l5100_erg_s=lum,
        r_blr_ld=r_ld,
        fwhm_kms=fwhm,
        virial_factor_f=f_vir,
        m_bh_msun=m_bh,
    )
