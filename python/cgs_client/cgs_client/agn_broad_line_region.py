"""Pure-Python quasar broad-line region (BLR) single-epoch BH mass estimators & kinematics.

Zero-dependency, offline utilities for single-epoch virial supermassive black hole
(SMBH) mass estimation from broad optical/UV emission lines, BLR gravitational
redshifts, Keplerian orbital kinematics, dynamical timescales, C IV wind blueshift
corrections, and the dust-sublimation outer BLR boundary:

- Single-epoch :math:`\\mathrm{H}\\beta` virial black hole mass estimator
  (Vestergaard & Peterson 2006, ApJ 641, 689, Eq. 5).
- Single-epoch :math:`\\mathrm{Mg\\,II}\\,\\lambda 2798` virial black hole mass
  estimator (Vestergaard & Osmer 2009, ApJ 699, 800, Eq. 1).
- Single-epoch :math:`\\mathrm{C\\,IV}\\,\\lambda 1549` virial black hole mass
  estimator (Vestergaard & Peterson 2006, ApJ 641, 689, Eq. 7) and non-virial
  outflow blueshift FWHM correction (Coatman et al. 2017, MNRAS 465, 2120, Eq. 4).
- Weak-field gravitational redshift :math:`\\Delta v_{\\mathrm{grav}} = G M_{\\mathrm{BH}} / (R_{\\mathrm{BLR}} c)`
  and circular Keplerian velocity :math:`v_K = \\sqrt{G M_{\\mathrm{BH}} / R_{\\mathrm{BLR}}}`
  satisfying the exact identity :math:`\\Delta v_{\\mathrm{grav}} = v_K^2 / c`.
- BLR dynamical (crossing) timescale :math:`t_{\\mathrm{dyn}} = R_{\\mathrm{BLR}} / v_{\\mathrm{FWHM}}`
  in Julian years.
- Optical :math:`\\mathrm{H}\\beta` radius-luminosity relation (Bentz et al. 2013)
  and graphite dust sublimation outer BLR radius (Netzer 2013).

All physical constants follow IAU 2015 Resolution B3 and CODATA 2018 / SI 2019
CGS conventions.

References
----------
- Vestergaard, M., & Peterson, B. M. (2006), ApJ, 641, 689 (single-epoch
  :math:`\\mathrm{H}\\beta` and :math:`\\mathrm{C\\,IV}` black hole mass calibrations).
- Vestergaard, M., & Osmer, P. S. (2009), ApJ, 699, 800 (single-epoch
  :math:`\\mathrm{Mg\\,II}` black hole mass calibration).
- Shen, Y., et al. (2011), ApJS, 194, 45 (SDSS DR7 quasar catalog single-epoch
  virial mass compilation and systematics).
- Bentz, M. C., et al. (2013), ApJ, 767, 149 (low-luminosity end of the
  :math:`R_{\\mathrm{BLR}}`--:math:`L_{5100}` relation for reverberation-mapped AGN).
- Netzer, H. (2013), *The Physics and Evolution of Active Galactic Nuclei*,
  Cambridge University Press, Ch. 7 (BLR structure, virial motion, and dust
  sublimation outer boundary).
- Coatman, L., Hewett, P. C., Banerji, M., Richards, G. T., Hennawi, J. F., &
  Prochaska, J. X. (2017), MNRAS, 465, 2120 (correcting :math:`\\mathrm{C\\,IV}`-based
  virial black hole masses for non-virial outflow blueshifts).
"""

from __future__ import annotations

from dataclasses import dataclass
import math
from typing import Literal

__all__ = [
    "C_CM_S",
    "C_KM_S",
    "COATMAN17_MIN_BLUESHIFT_KMS",
    "DEFAULT_GRAPHITE_T_SUB_K",
    "GM_SUN_CGS",
    "JULIAN_YEAR_S",
    "KM_TO_CM",
    "L_EDD_PER_MSUN_ERG_S",
    "LIGHT_DAY_CM",
    "M_PROTON_G",
    "PC_CM",
    "PC_TO_LIGHT_DAYS",
    "SECONDS_PER_DAY",
    "SIGMA_THOMSON_CM2",
    "BLRKinematicsSummary",
    "SingleEpochBHMassEstimate",
    "bentz13_hbeta_blr_radius_ld",
    "blr_dynamical_time_yr",
    "blr_gravitational_redshift_kms",
    "blr_keplerian_velocity_kms",
    "coatman17_civ_bh_mass_msun",
    "coatman17_civ_blueshift_corrected_fwhm_kms",
    "dust_sublimation_radius_ld",
    "eddington_luminosity_erg_s",
    "estimate_single_epoch_bh_mass",
    "summarize_blr_kinematics",
    "vo09_mgii_bh_mass_msun",
    "vp06_civ_bh_mass_msun",
    "vp06_hbeta_bh_mass_msun",
]

#: Exact speed of light in vacuum [cm s^-1] (SI 2019 / CODATA 2018).
C_CM_S: float = 2.997_924_58e10

#: Centimeters per kilometer [cm km^-1].
KM_TO_CM: float = 1.0e5

#: Exact speed of light in vacuum [km s^-1].
C_KM_S: float = C_CM_S / KM_TO_CM

#: Exact seconds per Julian day [s day^-1].
SECONDS_PER_DAY: float = 86_400.0

#: Exact seconds per IAU Julian year (365.25 days) [s yr^-1].
JULIAN_YEAR_S: float = 365.25 * SECONDS_PER_DAY

#: Exact length of one light-day [cm].
LIGHT_DAY_CM: float = C_CM_S * SECONDS_PER_DAY

#: Parsec in centimeters [cm] (IAU 2012 Resolution B2).
PC_CM: float = 3.085_677_581_491_367_3e18

#: Light-days per parsec [ld pc^-1].
PC_TO_LIGHT_DAYS: float = PC_CM / LIGHT_DAY_CM

#: Nominal solar mass parameter (GM)_sun [cm^3 s^-2] (IAU 2015 Resolution B3 exact).
GM_SUN_CGS: float = 1.327_124_4e26

#: Proton mass [g] (CODATA 2018).
M_PROTON_G: float = 1.672_621_923_69e-24

#: Thomson scattering cross-section [cm^2] (CODATA 2018).
SIGMA_THOMSON_CM2: float = 6.652_458_732_1e-25

#: Pure-hydrogen Eddington luminosity per solar mass [erg s^-1 M_sun^-1].
L_EDD_PER_MSUN_ERG_S: float = 4.0 * math.pi * GM_SUN_CGS * M_PROTON_G * C_CM_S / SIGMA_THOMSON_CM2

#: Strict lower bound on C IV blueshift for Coatman et al. (2017) Eq. 4 [km s^-1].
COATMAN17_MIN_BLUESHIFT_KMS: float = -1000.0

#: Canonical graphite dust sublimation temperature [K] (Netzer 2013, Ch. 7).
DEFAULT_GRAPHITE_T_SUB_K: float = 1800.0

_FWHM_REF_KMS: float = 1000.0
_LUM_REF_ERG_S: float = 1.0e44
_MAX_SAFE_LOG10_MASS: float = 300.0


def _require_finite_float(value: object, name: str) -> float:
    """Validate that ``value`` is a finite real number (rejecting booleans)."""
    if isinstance(value, bool) or not isinstance(value, (int, float)):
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


def _pow10_checked(log10_val: float, label: str) -> float:
    if not math.isfinite(log10_val) or log10_val > _MAX_SAFE_LOG10_MASS:
        raise ValueError(f"{label} overflowed representable floating-point range: 10^{log10_val!r}")
    return math.pow(10.0, log10_val)


def vp06_hbeta_bh_mass_msun(fwhm_hbeta_kms: float, lambda_l5100_erg_s: float) -> float:
    """Compute single-epoch Hbeta virial black hole mass (Vestergaard & Peterson 2006).

    Implements Equation 5 of Vestergaard & Peterson (2006, ApJ, 641, 689):

    .. math::
        \\log_{10}\\left(\\frac{M_{\\mathrm{BH}}}{M_\\odot}\\right)
        = 6.91
        + 2.0\\,\\log_{10}\\!\\left(\\frac{\\mathrm{FWHM}(\\mathrm{H}\\beta)}{1000\\,\\mathrm{km\\,s^{-1}}}\\right)
        + 0.50\\,\\log_{10}\\!\\left(\\frac{\\lambda L_{5100}}{10^{44}\\,\\mathrm{erg\\,s^{-1}}}\\right)

    Parameters
    ----------
    fwhm_hbeta_kms:
        Broad :math:`\\mathrm{H}\\beta` line FWHM [:math:`\\mathrm{km\\,s^{-1}}`], strictly positive.
    lambda_l5100_erg_s:
        Monochromatic continuum luminosity :math:`\\lambda L_\\lambda` at
        5100 Å [:math:`\\mathrm{erg\\,s^{-1}}`], strictly positive.

    Returns
    -------
    float
        Estimated black hole mass :math:`M_{\\mathrm{BH}}` [:math:`M_\\odot`].
    """
    fwhm = _validate_positive(fwhm_hbeta_kms, "fwhm_hbeta_kms")
    lum = _validate_positive(lambda_l5100_erg_s, "lambda_l5100_erg_s")
    log10_m = 6.91 + 2.0 * math.log10(fwhm / _FWHM_REF_KMS) + 0.50 * math.log10(lum / _LUM_REF_ERG_S)
    return _pow10_checked(log10_m, "vp06_hbeta_bh_mass_msun")


def vo09_mgii_bh_mass_msun(fwhm_mgii_kms: float, lambda_l3000_erg_s: float) -> float:
    """Compute single-epoch Mg II virial black hole mass (Vestergaard & Osmer 2009).

    Implements Equation 1 of Vestergaard & Osmer (2009, ApJ, 699, 800) with the
    :math:`\\lambda L_{3000}` zero-point :math:`zp(\\lambda 3000) = 6.86`:

    .. math::
        \\log_{10}\\left(\\frac{M_{\\mathrm{BH}}}{M_\\odot}\\right)
        = 6.86
        + 2.0\\,\\log_{10}\\!\\left(\\frac{\\mathrm{FWHM}(\\mathrm{Mg\\,II})}{1000\\,\\mathrm{km\\,s^{-1}}}\\right)
        + 0.50\\,\\log_{10}\\!\\left(\\frac{\\lambda L_{3000}}{10^{44}\\,\\mathrm{erg\\,s^{-1}}}\\right)

    Parameters
    ----------
    fwhm_mgii_kms:
        Broad :math:`\\mathrm{Mg\\,II}\\,\\lambda 2798` line FWHM
        [:math:`\\mathrm{km\\,s^{-1}}`], strictly positive.
    lambda_l3000_erg_s:
        Monochromatic continuum luminosity :math:`\\lambda L_\\lambda` at
        3000 Å [:math:`\\mathrm{erg\\,s^{-1}}`], strictly positive.

    Returns
    -------
    float
        Estimated black hole mass :math:`M_{\\mathrm{BH}}` [:math:`M_\\odot`].
    """
    fwhm = _validate_positive(fwhm_mgii_kms, "fwhm_mgii_kms")
    lum = _validate_positive(lambda_l3000_erg_s, "lambda_l3000_erg_s")
    log10_m = 6.86 + 2.0 * math.log10(fwhm / _FWHM_REF_KMS) + 0.50 * math.log10(lum / _LUM_REF_ERG_S)
    return _pow10_checked(log10_m, "vo09_mgii_bh_mass_msun")


def vp06_civ_bh_mass_msun(fwhm_civ_kms: float, lambda_l1350_erg_s: float) -> float:
    """Compute single-epoch C IV virial black hole mass (Vestergaard & Peterson 2006).

    Implements Equation 7 of Vestergaard & Peterson (2006, ApJ, 641, 689):

    .. math::
        \\log_{10}\\left(\\frac{M_{\\mathrm{BH}}}{M_\\odot}\\right)
        = 6.66
        + 2.0\\,\\log_{10}\\!\\left(\\frac{\\mathrm{FWHM}(\\mathrm{C\\,IV})}{1000\\,\\mathrm{km\\,s^{-1}}}\\right)
        + 0.53\\,\\log_{10}\\!\\left(\\frac{\\lambda L_{1350}}{10^{44}\\,\\mathrm{erg\\,s^{-1}}}\\right)

    Parameters
    ----------
    fwhm_civ_kms:
        Broad :math:`\\mathrm{C\\,IV}\\,\\lambda 1549` line FWHM
        [:math:`\\mathrm{km\\,s^{-1}}`], strictly positive.
    lambda_l1350_erg_s:
        Monochromatic continuum luminosity :math:`\\lambda L_\\lambda` at
        1350 Å [:math:`\\mathrm{erg\\,s^{-1}}`], strictly positive.

    Returns
    -------
    float
        Estimated black hole mass :math:`M_{\\mathrm{BH}}` [:math:`M_\\odot`].
    """
    fwhm = _validate_positive(fwhm_civ_kms, "fwhm_civ_kms")
    lum = _validate_positive(lambda_l1350_erg_s, "lambda_l1350_erg_s")
    log10_m = 6.66 + 2.0 * math.log10(fwhm / _FWHM_REF_KMS) + 0.53 * math.log10(lum / _LUM_REF_ERG_S)
    return _pow10_checked(log10_m, "vp06_civ_bh_mass_msun")


def coatman17_civ_blueshift_corrected_fwhm_kms(
    fwhm_civ_kms: float,
    civ_blueshift_kms: float,
) -> float:
    """Correct observed C IV FWHM for non-virial outflow blueshift (Coatman et al. 2017).

    Implements Equation 4 of Coatman et al. (2017, MNRAS, 465, 2120):

    .. math::
        \\mathrm{FWHM}_{\\mathrm{corr}}
        = \\frac{\\mathrm{FWHM}_{\\mathrm{obs}}}
                {0.41\\,(\\Delta v_{\\mathrm{blue}} / 1000\\,\\mathrm{km\\,s^{-1}}) + 0.62}

    Strong blueshifted outflows (:math:`\\Delta v_{\\mathrm{blue}} > 926.83\\,\\mathrm{km\\,s^{-1}}`)
    have denominator :math:`> 1`, reducing the wind-inflated :math:`\\mathrm{C\\,IV}` FWHM
    towards the virialized :math:`\\mathrm{H}\\alpha`/Balmer equivalent.

    Parameters
    ----------
    fwhm_civ_kms:
        Observed broad :math:`\\mathrm{C\\,IV}` FWHM [:math:`\\mathrm{km\\,s^{-1}}`],
        strictly positive.
    civ_blueshift_kms:
        :math:`\\mathrm{C\\,IV}` blueshift relative to systemic redshift
        [:math:`\\mathrm{km\\,s^{-1}}`]; positive values denote blueshift (outflow).
        Must satisfy :math:`\\Delta v_{\\mathrm{blue}} > -1000\\,\\mathrm{km\\,s^{-1}}`
        so that the empirical correction denominator remains strictly above 0.21.

    Returns
    -------
    float
        Blueshift-corrected :math:`\\mathrm{C\\,IV}` FWHM [:math:`\\mathrm{km\\,s^{-1}}`].
    """
    fwhm = _validate_positive(fwhm_civ_kms, "fwhm_civ_kms")
    blueshift = _require_finite_float(civ_blueshift_kms, "civ_blueshift_kms")
    if blueshift <= COATMAN17_MIN_BLUESHIFT_KMS:
        raise ValueError(
            "civ_blueshift_kms must be strictly greater than "
            f"{COATMAN17_MIN_BLUESHIFT_KMS:.1f} km/s (denominator > 0.21), "
            f"got {civ_blueshift_kms!r}"
        )
    denom = 0.41 * (blueshift / _FWHM_REF_KMS) + 0.62
    return fwhm / denom


def coatman17_civ_bh_mass_msun(
    fwhm_civ_kms: float,
    lambda_l1350_erg_s: float,
    civ_blueshift_kms: float,
) -> float:
    """Compute blueshift-corrected C IV virial BH mass (Coatman et al. 2017 + VP06).

    Applies :func:`coatman17_civ_blueshift_corrected_fwhm_kms` before evaluating
    :func:`vp06_civ_bh_mass_msun` (Coatman et al. 2017, MNRAS, 465, 2120;
    Vestergaard & Peterson 2006, ApJ, 641, 689).

    Parameters
    ----------
    fwhm_civ_kms:
        Observed broad :math:`\\mathrm{C\\,IV}` FWHM [:math:`\\mathrm{km\\,s^{-1}}`].
    lambda_l1350_erg_s:
        Monochromatic continuum luminosity :math:`\\lambda L_{1350}` [:math:`\\mathrm{erg\\,s^{-1}}`].
    civ_blueshift_kms:
        :math:`\\mathrm{C\\,IV}` blueshift [:math:`\\mathrm{km\\,s^{-1}}`], strictly
        greater than :math:`-1000\\,\\mathrm{km\\,s^{-1}}`.

    Returns
    -------
    float
        Blueshift-corrected black hole mass :math:`M_{\\mathrm{BH}}` [:math:`M_\\odot`].
    """
    fwhm_corr = coatman17_civ_blueshift_corrected_fwhm_kms(fwhm_civ_kms, civ_blueshift_kms)
    return vp06_civ_bh_mass_msun(fwhm_corr, lambda_l1350_erg_s)


def blr_gravitational_redshift_kms(m_bh_msun: float, r_blr_ld: float) -> float:
    """Compute weak-field gravitational redshift of BLR emission lines.

    Evaluates the first-order general-relativistic gravitational redshift velocity:

    .. math::
        \\Delta v_{\\mathrm{grav}} = \\frac{G M_{\\mathrm{BH}}}{R_{\\mathrm{BLR}} c}

    which satisfies the exact kinematic identity
    :math:`\\Delta v_{\\mathrm{grav}} = v_K^2 / c` with the circular Keplerian
    velocity :func:`blr_keplerian_velocity_kms`.

    Parameters
    ----------
    m_bh_msun:
        Black hole mass :math:`M_{\\mathrm{BH}}` [:math:`M_\\odot`], strictly positive.
    r_blr_ld:
        Broad-line region radius :math:`R_{\\mathrm{BLR}}` [light-days], strictly positive.

    Returns
    -------
    float
        Gravitational redshift velocity shift :math:`\\Delta v_{\\mathrm{grav}}`
        [:math:`\\mathrm{km\\,s^{-1}}`], strictly positive.
    """
    m_bh = _validate_positive(m_bh_msun, "m_bh_msun")
    r_ld = _validate_positive(r_blr_ld, "r_blr_ld")
    r_cm = r_ld * LIGHT_DAY_CM
    dv_cm_s = (GM_SUN_CGS * m_bh) / (r_cm * C_CM_S)
    return dv_cm_s / KM_TO_CM


def blr_keplerian_velocity_kms(m_bh_msun: float, r_blr_ld: float) -> float:
    """Compute circular Keplerian orbital velocity at the BLR radius.

    .. math::
        v_K = \\sqrt{\\frac{G M_{\\mathrm{BH}}}{R_{\\mathrm{BLR}}}}

    Parameters
    ----------
    m_bh_msun:
        Black hole mass :math:`M_{\\mathrm{BH}}` [:math:`M_\\odot`], strictly positive.
    r_blr_ld:
        Broad-line region radius :math:`R_{\\mathrm{BLR}}` [light-days], strictly positive.

    Returns
    -------
    float
        Circular Keplerian velocity :math:`v_K` [:math:`\\mathrm{km\\,s^{-1}}`].
    """
    m_bh = _validate_positive(m_bh_msun, "m_bh_msun")
    r_ld = _validate_positive(r_blr_ld, "r_blr_ld")
    r_cm = r_ld * LIGHT_DAY_CM
    v_cm_s = math.sqrt((GM_SUN_CGS * m_bh) / r_cm)
    return v_cm_s / KM_TO_CM


def blr_dynamical_time_yr(r_blr_ld: float, v_fwhm_kms: float) -> float:
    """Compute BLR dynamical (crossing) timescale in Julian years.

    .. math::
        t_{\\mathrm{dyn}} = \\frac{R_{\\mathrm{BLR}}}{v_{\\mathrm{FWHM}}}

    Parameters
    ----------
    r_blr_ld:
        Broad-line region radius :math:`R_{\\mathrm{BLR}}` [light-days], strictly positive.
    v_fwhm_kms:
        Characteristic BLR velocity dispersion or FWHM [:math:`\\mathrm{km\\,s^{-1}}`],
        strictly positive.

    Returns
    -------
    float
        Dynamical crossing timescale :math:`t_{\\mathrm{dyn}}` [Julian years].
    """
    r_ld = _validate_positive(r_blr_ld, "r_blr_ld")
    v_kms = _validate_positive(v_fwhm_kms, "v_fwhm_kms")
    r_cm = r_ld * LIGHT_DAY_CM
    v_cm_s = v_kms * KM_TO_CM
    return (r_cm / v_cm_s) / JULIAN_YEAR_S


def bentz13_hbeta_blr_radius_ld(lambda_l5100_erg_s: float) -> float:
    """Compute empirical Hbeta BLR radius from 5100 A continuum luminosity (Bentz et al. 2013).

    Implements the Clean fit of Bentz et al. (2013, ApJ, 767, 149, Table 14):

    .. math::
        \\log_{10}\\left(\\frac{R_{\\mathrm{BLR}}}{1\\,\\mathrm{ld}}\\right)
        = 1.527 + 0.533\\,\\log_{10}\\!\\left(\\frac{\\lambda L_{5100}}{10^{44}\\,\\mathrm{erg\\,s^{-1}}}\\right)

    Parameters
    ----------
    lambda_l5100_erg_s:
        Monochromatic continuum luminosity :math:`\\lambda L_{5100}` [:math:`\\mathrm{erg\\,s^{-1}}`].

    Returns
    -------
    float
        Broad-line region radius :math:`R_{\\mathrm{BLR}}` [light-days].
    """
    lum = _validate_positive(lambda_l5100_erg_s, "lambda_l5100_erg_s")
    log10_r = 1.527 + 0.533 * math.log10(lum / _LUM_REF_ERG_S)
    return _pow10_checked(log10_r, "bentz13_hbeta_blr_radius_ld")


def dust_sublimation_radius_ld(
    l_bol_erg_s: float,
    t_sub_k: float = DEFAULT_GRAPHITE_T_SUB_K,
) -> float:
    """Compute graphite dust sublimation radius setting the outer BLR boundary (Netzer 2013).

    Implements the graphite grain sublimation radius of Netzer (2013, *The Physics
    and Evolution of Active Galactic Nuclei*, Ch. 7):

    .. math::
        R_{\\mathrm{sub}}
        = 0.5\\,\\left(\\frac{L_{\\mathrm{bol}}}{10^{46}\\,\\mathrm{erg\\,s^{-1}}}\\right)^{1/2}
          \\left(\\frac{1800\\,\\mathrm{K}}{T_{\\mathrm{sub}}}\\right)^{2.6}\\,\\mathrm{pc}

    converted to light-days via :data:`PC_TO_LIGHT_DAYS`.

    Parameters
    ----------
    l_bol_erg_s:
        Bolometric AGN luminosity :math:`L_{\\mathrm{bol}}` [:math:`\\mathrm{erg\\,s^{-1}}`],
        strictly positive.
    t_sub_k:
        Dust sublimation temperature :math:`T_{\\mathrm{sub}}` [K], strictly positive.
        Defaults to :data:`DEFAULT_GRAPHITE_T_SUB_K` (1800 K for graphite grains).

    Returns
    -------
    float
        Dust sublimation radius :math:`R_{\\mathrm{sub}}` [light-days].
    """
    l_bol = _validate_positive(l_bol_erg_s, "l_bol_erg_s")
    t_sub = _validate_positive(t_sub_k, "t_sub_k")
    r_pc = 0.5 * math.sqrt(l_bol / 1.0e46) * math.pow(1800.0 / t_sub, 2.6)
    return r_pc * PC_TO_LIGHT_DAYS


def eddington_luminosity_erg_s(m_bh_msun: float) -> float:
    """Compute pure-hydrogen Eddington luminosity for a black hole of mass ``m_bh_msun``.

    .. math::
        L_{\\mathrm{Edd}} = \\frac{4\\pi G M_{\\mathrm{BH}} m_p c}{\\sigma_T}

    Parameters
    ----------
    m_bh_msun:
        Black hole mass :math:`M_{\\mathrm{BH}}` [:math:`M_\\odot`], strictly positive.

    Returns
    -------
    float
        Eddington luminosity :math:`L_{\\mathrm{Edd}}` [:math:`\\mathrm{erg\\,s^{-1}}`].
    """
    m_bh = _validate_positive(m_bh_msun, "m_bh_msun")
    return m_bh * L_EDD_PER_MSUN_ERG_S


@dataclass(frozen=True)
class SingleEpochBHMassEstimate:
    """Frozen summary of a single-epoch virial black hole mass estimate.

    Attributes
    ----------
    line:
        Broad emission line estimator identifier (``"Hbeta"``, ``"MgII"``,
        ``"CIV"``, or ``"CIV_corrected"``).
    fwhm_kms:
        Line FWHM used in the virial mass formula [:math:`\\mathrm{km\\,s^{-1}}`].
    continuum_luminosity_erg_s:
        Monochromatic continuum luminosity :math:`\\lambda L_\\lambda`
        [:math:`\\mathrm{erg\\,s^{-1}}`].
    m_bh_msun:
        Estimated black hole mass [:math:`M_\\odot`].
    log10_m_bh_msun:
        Base-10 logarithm of black hole mass :math:`\\log_{10}(M_{\\mathrm{BH}}/M_\\odot)`.
    l_edd_erg_s:
        Corresponding pure-hydrogen Eddington luminosity [:math:`\\mathrm{erg\\,s^{-1}}`].
    r_blr_ld:
        Optional empirical BLR radius [light-days] (populated for ``"Hbeta"`` via
        Bentz et al. 2013 when not explicitly supplied).
    gravitational_redshift_kms:
        Optional weak-field gravitational redshift [:math:`\\mathrm{km\\,s^{-1}}`]
        at ``r_blr_ld``.
    """

    line: Literal["Hbeta", "MgII", "CIV", "CIV_corrected"]
    fwhm_kms: float
    continuum_luminosity_erg_s: float
    m_bh_msun: float
    log10_m_bh_msun: float
    l_edd_erg_s: float
    r_blr_ld: float | None = None
    gravitational_redshift_kms: float | None = None


@dataclass(frozen=True)
class BLRKinematicsSummary:
    """Frozen summary of broad-line region kinematics, redshift, and dust boundary.

    Attributes
    ----------
    m_bh_msun:
        Black hole mass [:math:`M_\\odot`].
    r_blr_ld:
        Broad-line region radius [light-days].
    v_fwhm_kms:
        Observed broad-line FWHM [:math:`\\mathrm{km\\,s^{-1}}`].
    keplerian_velocity_kms:
        Circular Keplerian velocity :math:`v_K` [:math:`\\mathrm{km\\,s^{-1}}`].
    gravitational_redshift_kms:
        Weak-field gravitational redshift :math:`\\Delta v_{\\mathrm{grav}}`
        [:math:`\\mathrm{km\\,s^{-1}}`].
    gravitational_redshift_z:
        Dimensionless gravitational redshift :math:`z_{\\mathrm{grav}} = \\Delta v_{\\mathrm{grav}} / c`.
    dynamical_time_yr:
        BLR dynamical crossing time :math:`t_{\\mathrm{dyn}}` [Julian years].
    dust_sublimation_radius_ld:
        Optional graphite dust sublimation radius [light-days] when ``l_bol_erg_s``
        is supplied.
    within_dust_sublimation:
        Optional boolean indicating whether ``r_blr_ld <= dust_sublimation_radius_ld``.
    """

    m_bh_msun: float
    r_blr_ld: float
    v_fwhm_kms: float
    keplerian_velocity_kms: float
    gravitational_redshift_kms: float
    gravitational_redshift_z: float
    dynamical_time_yr: float
    dust_sublimation_radius_ld: float | None = None
    within_dust_sublimation: bool | None = None


def estimate_single_epoch_bh_mass(
    line: Literal["Hbeta", "MgII", "CIV", "CIV_corrected"],
    fwhm_kms: float,
    continuum_luminosity_erg_s: float,
    *,
    civ_blueshift_kms: float | None = None,
) -> SingleEpochBHMassEstimate:
    """Build a :class:`SingleEpochBHMassEstimate` for the requested broad emission line.

    Parameters
    ----------
    line:
        One of ``"Hbeta"``, ``"MgII"``, ``"CIV"``, or ``"CIV_corrected"``.
    fwhm_kms:
        Observed broad emission line FWHM [:math:`\\mathrm{km\\,s^{-1}}`].
    continuum_luminosity_erg_s:
        Monochromatic continuum luminosity :math:`\\lambda L_\\lambda` at the
        line's reference wavelength (5100 Å, 3000 Å, or 1350 Å)
        [:math:`\\mathrm{erg\\,s^{-1}}`].
    civ_blueshift_kms:
        Required when ``line == "CIV_corrected"``; ignored otherwise (raises
        ``ValueError`` if supplied for non-``"CIV_corrected"`` lines).

    Returns
    -------
    SingleEpochBHMassEstimate
        Frozen dataclass containing the estimated mass, Eddington luminosity,
        and (for ``"Hbeta"``) Bentz et al. (2013) BLR radius and gravitational redshift.
    """
    r_blr_ld: float | None = None
    dv_grav_kms: float | None = None
    used_fwhm = _validate_positive(fwhm_kms, "fwhm_kms")
    lum = _validate_positive(continuum_luminosity_erg_s, "continuum_luminosity_erg_s")

    if line == "Hbeta":
        if civ_blueshift_kms is not None:
            raise ValueError("civ_blueshift_kms is only valid when line == 'CIV_corrected'")
        m_bh = vp06_hbeta_bh_mass_msun(used_fwhm, lum)
        r_blr_ld = bentz13_hbeta_blr_radius_ld(lum)
        dv_grav_kms = blr_gravitational_redshift_kms(m_bh, r_blr_ld)
    elif line == "MgII":
        if civ_blueshift_kms is not None:
            raise ValueError("civ_blueshift_kms is only valid when line == 'CIV_corrected'")
        m_bh = vo09_mgii_bh_mass_msun(used_fwhm, lum)
    elif line == "CIV":
        if civ_blueshift_kms is not None:
            raise ValueError("civ_blueshift_kms is only valid when line == 'CIV_corrected'")
        m_bh = vp06_civ_bh_mass_msun(used_fwhm, lum)
    elif line == "CIV_corrected":
        if civ_blueshift_kms is None:
            raise ValueError("civ_blueshift_kms is required when line == 'CIV_corrected'")
        used_fwhm = coatman17_civ_blueshift_corrected_fwhm_kms(used_fwhm, civ_blueshift_kms)
        m_bh = vp06_civ_bh_mass_msun(used_fwhm, lum)
    else:
        raise ValueError(f"Unsupported line {line!r}; expected one of 'Hbeta', 'MgII', 'CIV', 'CIV_corrected'")

    return SingleEpochBHMassEstimate(
        line=line,
        fwhm_kms=used_fwhm,
        continuum_luminosity_erg_s=lum,
        m_bh_msun=m_bh,
        log10_m_bh_msun=math.log10(m_bh),
        l_edd_erg_s=eddington_luminosity_erg_s(m_bh),
        r_blr_ld=r_blr_ld,
        gravitational_redshift_kms=dv_grav_kms,
    )


def summarize_blr_kinematics(
    m_bh_msun: float,
    r_blr_ld: float,
    v_fwhm_kms: float,
    *,
    l_bol_erg_s: float | None = None,
    t_sub_k: float = DEFAULT_GRAPHITE_T_SUB_K,
) -> BLRKinematicsSummary:
    """Compute a complete :class:`BLRKinematicsSummary` for a quasar broad-line region.

    Parameters
    ----------
    m_bh_msun:
        Black hole mass [:math:`M_\\odot`].
    r_blr_ld:
        Broad-line region radius [light-days].
    v_fwhm_kms:
        Broad emission line FWHM [:math:`\\mathrm{km\\,s^{-1}}`].
    l_bol_erg_s:
        Optional bolometric luminosity [:math:`\\mathrm{erg\\,s^{-1}}`] used to
        compute the Netzer (2013) graphite dust sublimation outer BLR radius.
    t_sub_k:
        Dust sublimation temperature [K] (default 1800 K).

    Returns
    -------
    BLRKinematicsSummary
        Frozen dataclass of Keplerian velocity, gravitational redshift,
        dynamical timescale, and optional dust sublimation comparison.
    """
    m_bh = _validate_positive(m_bh_msun, "m_bh_msun")
    r_ld = _validate_positive(r_blr_ld, "r_blr_ld")
    v_fwhm = _validate_positive(v_fwhm_kms, "v_fwhm_kms")

    v_k = blr_keplerian_velocity_kms(m_bh, r_ld)
    dv_grav = blr_gravitational_redshift_kms(m_bh, r_ld)
    t_dyn = blr_dynamical_time_yr(r_ld, v_fwhm)

    r_sub_ld: float | None = None
    within_sub: bool | None = None
    if l_bol_erg_s is not None:
        r_sub_ld = dust_sublimation_radius_ld(l_bol_erg_s, t_sub_k=t_sub_k)
        within_sub = r_ld <= r_sub_ld

    return BLRKinematicsSummary(
        m_bh_msun=m_bh,
        r_blr_ld=r_ld,
        v_fwhm_kms=v_fwhm,
        keplerian_velocity_kms=v_k,
        gravitational_redshift_kms=dv_grav,
        gravitational_redshift_z=dv_grav / C_KM_S,
        dynamical_time_yr=t_dyn,
        dust_sublimation_radius_ld=r_sub_ld,
        within_dust_sublimation=within_sub,
    )
