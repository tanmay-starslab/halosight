"""Pure-Python supernova radioactive heating and light-curve scaling utilities.

Zero-dependency, offline utilities implementing canonical analytical supernova
nucleosynthesis heating, photon diffusion, ejecta kinematics, and Type Ia
width-luminosity relations without requiring ``astropy`` or ``scipy``:

- **Radioactive** :math:`^{56}\\mathrm{Ni} \\to {}^{56}\\mathrm{Co} \\to {}^{56}\\mathrm{Fe}`
  **deposition luminosity** (Nadyozhin 1994; Arnett 1982):
  :math:`L_{\\mathrm{dep}}(t) = M_{\\mathrm{Ni}}\\,[(\\epsilon_{\\mathrm{Ni}} - \\epsilon_{\\mathrm{Co}})e^{-t/\\tau_{\\mathrm{Ni}}} + \\epsilon_{\\mathrm{Co}}e^{-t/\\tau_{\\mathrm{Co}}}]`.
- **Arnett (1982) photon diffusion timescale**:
  :math:`\\tau_m = \\left(\\frac{2\\kappa M_{\\mathrm{ej}}}{\\beta c v_{\\mathrm{ej}}}\\right)^{1/2}`
  in days.
- **Homologous ejecta kinetic energy**:
  :math:`E_K = f_{\\mathrm{prof}} M_{\\mathrm{ej}} v_{\\mathrm{ej}}^2`
  (default :math:`f_{\\mathrm{prof}} = 0.3` for uniform-density homologous
  expansion :math:`\\tfrac{3}{10} M v_{\\max}^2`, or :math:`0.5` for RMS
  velocity).
- **Homologous photosphere radius**:
  :math:`R_{\\mathrm{ph}}(t) = v_{\\mathrm{ph}} t` in AU.
- **Phillips (1993) / Phillips et al. (1999) SN Ia peak** :math:`M_B`
  **width-luminosity relation**:
  :math:`M_B = -19.3 + 0.786\\,(\\Delta m_{15}(B) - 1.1)` for
  :math:`\\Delta m_{15}(B) \\in [0.7, 2.0]`.

References
----------
- Arnett, W. D. (1982), ApJ, 253, 785 (Type I supernova light curves and
  analytic photon diffusion timescale :math:`\\tau_m`).
- Nadyozhin, D. K. (1994), ApJS, 92, 527 (properties of the
  :math:`^{56}\\mathrm{Ni} \\to {}^{56}\\mathrm{Co} \\to {}^{56}\\mathrm{Fe}`
  decay chain).
- Phillips, M. M. (1993), ApJ, 413, L105; Phillips, M. M., Lira, P., Suntzeff,
  N. B., et al. (1999), AJ, 118, 1766 (SN Ia width-luminosity relation).
"""

from __future__ import annotations

import math
import numbers
from typing import Any

__all__ = [
    "AU_CM",
    "C_CM_S",
    "DAY_S",
    "DEFAULT_BETA_ARNETT",
    "DEFAULT_EJECTA_PROFILE_FACTOR",
    "DEFAULT_KAPPA_CM2_G",
    "EPSILON_CO56_ERG_G_S",
    "EPSILON_NI56_ERG_G_S",
    "KM_CM",
    "MSUN_G",
    "PHILLIPS_DM15_MAX",
    "PHILLIPS_DM15_MIN",
    "PHILLIPS_DM15_REF",
    "PHILLIPS_MB_REF",
    "PHILLIPS_SLOPE",
    "TAU_CO56_DAYS",
    "TAU_NI56_DAYS",
    "arnett82_diffusion_time_days",
    "ejecta_kinetic_energy_erg",
    "homologous_photosphere_radius_au",
    "ni56_co56_heating_rate_erg_s",
    "phillips93_snia_peak_mb",
]

#: Exact speed of light in vacuum [cm s^-1] (SI 2019 / CODATA 2018).
C_CM_S: float = 2.997_924_58e10

#: Exact astronomical unit [cm] (IAU 2012 Resolution B2).
AU_CM: float = 1.495_978_707e13

#: Exact kilometer [cm].
KM_CM: float = 1.0e5

#: Exact solar day [s].
DAY_S: float = 86_400.0

#: Nominal solar mass [g] from (GM)_sun^N = 1.3271244e26 cm^3 s^-2 (IAU 2015 B3) / G (CODATA 2018).
MSUN_G: float = 1.327_124_4e26 / 6.674_30e-8

#: Mean e-folding lifetime of 56Ni [days] (Nadyozhin 1994).
TAU_NI56_DAYS: float = 8.77

#: Mean e-folding lifetime of 56Co [days] (Nadyozhin 1994).
TAU_CO56_DAYS: float = 111.3

#: Specific radioactive heating rate of 56Ni [erg g^-1 s^-1] (Nadyozhin 1994).
EPSILON_NI56_ERG_G_S: float = 3.90e10

#: Specific radioactive heating rate of 56Co [erg g^-1 s^-1] (Nadyozhin 1994).
EPSILON_CO56_ERG_G_S: float = 6.78e9

#: Default optical opacity kappa for SN Ia ejecta [cm^2 g^-1] (Arnett 1982).
DEFAULT_KAPPA_CM2_G: float = 0.1

#: Default Arnett (1982) density-profile integration constant beta.
DEFAULT_BETA_ARNETT: float = 13.8

#: Default kinetic-energy profile factor (3/10 for uniform-density homologous expansion).
DEFAULT_EJECTA_PROFILE_FACTOR: float = 0.3

#: Reference SN Ia peak B-band absolute magnitude at Delta m_15(B) = 1.1 [mag].
PHILLIPS_MB_REF: float = -19.3

#: Reference decline rate Delta m_15(B) for the Phillips (1993, 1999) relation [mag].
PHILLIPS_DM15_REF: float = 1.1

#: Linear slope dM_B / dDelta m_15(B) around Delta m_15(B) = 1.1 [mag / mag].
PHILLIPS_SLOPE: float = 0.786

#: Lower validity bound for Delta m_15(B) in the Phillips relation [mag].
PHILLIPS_DM15_MIN: float = 0.7

#: Upper validity bound for Delta m_15(B) in the Phillips relation [mag].
PHILLIPS_DM15_MAX: float = 2.0


def _is_bool_like(value: Any) -> bool:
    return isinstance(value, bool) or type(value).__name__ == "bool_"


def _require_finite_float(value: Any, name: str) -> float:
    if _is_bool_like(value) or not isinstance(value, numbers.Real):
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


# ---------------------------------------------------------------------------
# Radioactive decay heating (Nadyozhin 1994; Arnett 1982)
# ---------------------------------------------------------------------------


def ni56_co56_heating_rate_erg_s(m_ni56_msun: float, time_days: float) -> float:
    """Instantaneous :math:`^{56}\\mathrm{Ni} \\to {}^{56}\\mathrm{Co} \\to {}^{56}\\mathrm{Fe}` heating rate [erg s^-1].

    Evaluates the Nadyozhin (1994) / Arnett (1982) radioactive energy deposition
    luminosity assuming full gamma-ray and positron trapping:

    .. math::
        L_{\\mathrm{dep}}(t) = M_{\\mathrm{Ni}} \\left[
            (\\epsilon_{\\mathrm{Ni}} - \\epsilon_{\\mathrm{Co}}) e^{-t / \\tau_{\\mathrm{Ni}}}
            + \\epsilon_{\\mathrm{Co}} e^{-t / \\tau_{\\mathrm{Co}}}
        \\right]

    with :math:`\\tau_{\\mathrm{Ni}} = 8.77\\,\\mathrm{d}`,
    :math:`\\tau_{\\mathrm{Co}} = 111.3\\,\\mathrm{d}`,
    :math:`\\epsilon_{\\mathrm{Ni}} = 3.90 \\times 10^{10}\\,\\mathrm{erg\\,g^{-1}\\,s^{-1}}`,
    and :math:`\\epsilon_{\\mathrm{Co}} = 6.78 \\times 10^{9}\\,\\mathrm{erg\\,g^{-1}\\,s^{-1}}`.

    Parameters
    ----------
    m_ni56_msun:
        Synthesized :math:`^{56}\\mathrm{Ni}` mass :math:`M_{\\mathrm{Ni}} \\ge 0` [:math:`M_\\odot`].
    time_days:
        Time since explosion :math:`t \\ge 0` [days].

    Returns
    -------
    float
        Radioactive heating luminosity :math:`L_{\\mathrm{dep}}(t)` [erg s^-1].
    """
    m_ni = _validate_non_negative(m_ni56_msun, "m_ni56_msun")
    t_days = _validate_non_negative(time_days, "time_days")
    m_ni_g = m_ni * MSUN_G
    return m_ni_g * (
        (EPSILON_NI56_ERG_G_S - EPSILON_CO56_ERG_G_S) * math.exp(-t_days / TAU_NI56_DAYS)
        + EPSILON_CO56_ERG_G_S * math.exp(-t_days / TAU_CO56_DAYS)
    )


# ---------------------------------------------------------------------------
# Photon diffusion & homologous ejecta kinematics (Arnett 1982)
# ---------------------------------------------------------------------------


def arnett82_diffusion_time_days(
    m_ejecta_msun: float,
    v_ejecta_kms: float,
    *,
    kappa_cm2_g: float = DEFAULT_KAPPA_CM2_G,
    beta_arnett: float = DEFAULT_BETA_ARNETT,
) -> float:
    """Arnett (1982, ApJ, 253, 785) effective photon diffusion timescale :math:`\\tau_m` [days].

    .. math::
        \\tau_m = \\left(\\frac{2 \\kappa M_{\\mathrm{ej}}}{\\beta c v_{\\mathrm{ej}}}\\right)^{1/2}

    Parameters
    ----------
    m_ejecta_msun:
        Total ejecta mass :math:`M_{\\mathrm{ej}} > 0` [:math:`M_\\odot`].
    v_ejecta_kms:
        Characteristic ejecta expansion velocity :math:`v_{\\mathrm{ej}} > 0` [km s^-1].
    kappa_cm2_g:
        Effective optical opacity :math:`\\kappa > 0` [cm^2 g^-1] (default ``0.1``).
    beta_arnett:
        Dimensionless density-profile integration constant :math:`\\beta > 0`
        (default ``13.8``).

    Returns
    -------
    float
        Photon diffusion timescale :math:`\\tau_m` [days].
    """
    m_ej = _validate_positive(m_ejecta_msun, "m_ejecta_msun")
    v_ej = _validate_positive(v_ejecta_kms, "v_ejecta_kms")
    kappa = _validate_positive(kappa_cm2_g, "kappa_cm2_g")
    beta = _validate_positive(beta_arnett, "beta_arnett")

    m_ej_g = m_ej * MSUN_G
    v_ej_cm_s = v_ej * KM_CM
    tau_m_s = math.sqrt((2.0 * kappa * m_ej_g) / (beta * C_CM_S * v_ej_cm_s))
    return tau_m_s / DAY_S


def ejecta_kinetic_energy_erg(
    m_ejecta_msun: float,
    v_ejecta_kms: float,
    *,
    profile_factor: float = DEFAULT_EJECTA_PROFILE_FACTOR,
) -> float:
    """Supernova ejecta kinetic energy :math:`E_K = f_{\\mathrm{prof}} M_{\\mathrm{ej}} v_{\\mathrm{ej}}^2` [erg].

    The default ``profile_factor=0.3`` corresponds to uniform-density homologous
    expansion (:math:`E_K = \\tfrac{3}{10} M_{\\mathrm{ej}} v_{\\max}^2`); pass
    ``profile_factor=0.5`` when ``v_ejecta_kms`` is the RMS expansion velocity.

    Parameters
    ----------
    m_ejecta_msun:
        Total ejecta mass :math:`M_{\\mathrm{ej}} > 0` [:math:`M_\\odot`].
    v_ejecta_kms:
        Characteristic ejecta velocity :math:`v_{\\mathrm{ej}} > 0` [km s^-1].
    profile_factor:
        Dimensionless structural factor :math:`f_{\\mathrm{prof}} > 0` (default ``0.3``).

    Returns
    -------
    float
        Ejecta kinetic energy :math:`E_K` [erg].
    """
    m_ej = _validate_positive(m_ejecta_msun, "m_ejecta_msun")
    v_ej = _validate_positive(v_ejecta_kms, "v_ejecta_kms")
    f_prof = _validate_positive(profile_factor, "profile_factor")

    m_ej_g = m_ej * MSUN_G
    v_ej_cm_s = v_ej * KM_CM
    return f_prof * m_ej_g * v_ej_cm_s * v_ej_cm_s


def homologous_photosphere_radius_au(v_phot_kms: float, time_days: float) -> float:
    """Homologous photosphere radius :math:`R_{\\mathrm{ph}} = v_{\\mathrm{ph}} t` [AU].

    Parameters
    ----------
    v_phot_kms:
        Photospheric expansion velocity :math:`v_{\\mathrm{ph}} > 0` [km s^-1].
    time_days:
        Time since explosion :math:`t \\ge 0` [days].

    Returns
    -------
    float
        Photospheric radius :math:`R_{\\mathrm{ph}}` [AU].
    """
    v_phot = _validate_positive(v_phot_kms, "v_phot_kms")
    t_days = _validate_non_negative(time_days, "time_days")
    return (v_phot * KM_CM * t_days * DAY_S) / AU_CM


# ---------------------------------------------------------------------------
# SN Ia width-luminosity relation (Phillips 1993; Phillips et al. 1999)
# ---------------------------------------------------------------------------


def phillips93_snia_peak_mb(delta_m15_b: float) -> float:
    """SN Ia peak *B*-band absolute magnitude :math:`M_B` from :math:`\\Delta m_{15}(B)`.

    Evaluates the linear Phillips (1993) / Phillips et al. (1999)
    width-luminosity calibration anchored at :math:`\\Delta m_{15}(B) = 1.1`:

    .. math::
        M_B = -19.3 + 0.786\\,(\\Delta m_{15}(B) - 1.1)

    valid over :math:`\\Delta m_{15}(B) \\in [0.7, 2.0]`.

    Parameters
    ----------
    delta_m15_b:
        *B*-band decline in magnitudes during the first 15 days after peak,
        :math:`\\Delta m_{15}(B) \\in [0.7, 2.0]` [mag].

    Returns
    -------
    float
        Peak *B*-band absolute magnitude :math:`M_B` [mag].
    """
    dm15 = _require_finite_float(delta_m15_b, "delta_m15_b")
    if dm15 < PHILLIPS_DM15_MIN or dm15 > PHILLIPS_DM15_MAX:
        raise ValueError(
            f"delta_m15_b must be in [{PHILLIPS_DM15_MIN}, {PHILLIPS_DM15_MAX}], "
            f"got {delta_m15_b!r}"
        )
    return PHILLIPS_MB_REF + PHILLIPS_SLOPE * (dm15 - PHILLIPS_DM15_REF)
