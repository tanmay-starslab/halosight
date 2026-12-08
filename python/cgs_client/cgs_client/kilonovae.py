"""Pure-Python kilonova & r-process radioactive-heating scaling utilities.

Zero-dependency, offline utilities implementing canonical analytical kilonova
(macronova) r-process radioactive heating, photon-diffusion peak timescales,
Arnett-like bolometric peak luminosities, photospheric blackbody temperatures,
and lanthanide opacity component classification without requiring ``astropy``
or ``scipy``:

- **r-process radioactive heating rate** (Metzger 2019):
  :math:`\\dot{\\epsilon}(t) = f_{\\mathrm{th}} \\epsilon_0 (t / 1\\,\\mathrm{day})^{-\\alpha}`
  in :math:`\\mathrm{erg\\,g^{-1}\\,s^{-1}}` with defaults
  :math:`f_{\\mathrm{th}} = 0.5`, :math:`\\epsilon_0 = 10^{10}\\,\\mathrm{erg\\,g^{-1}\\,s^{-1}}`,
  and :math:`\\alpha = 1.3`.
- **Kilonova photon-diffusion peak time** (Metzger 2019, Eq. 20):
  :math:`t_{\\mathrm{peak}} \\approx 1.6\\,\\mathrm{days}\\,(M_{\\mathrm{ej}} / 0.01\\,M_\\odot)^{1/2} (v_{\\mathrm{ej}} / 0.1c)^{-1/2} (\\kappa / 1\\,\\mathrm{cm^2\\,g^{-1}})^{1/2}`.
- **Arnett-like bolometric peak luminosity**:
  :math:`L_{\\mathrm{peak}} = M_{\\mathrm{ej}}\\,\\dot{\\epsilon}(t_{\\mathrm{peak}})`
  in :math:`\\mathrm{erg\\,s^{-1}}`.
- **Peak photospheric blackbody temperature**:
  :math:`T_{\\mathrm{peak}} = \\left[L_{\\mathrm{peak}} / (4\\pi \\sigma_{\\mathrm{SB}} (v_{\\mathrm{ej}} t_{\\mathrm{peak}})^2)\\right]^{1/4}`
  in K.
- **Opacity-based kilonova component classification** (Kasen et al. 2017; Metzger 2019):
  ``"blue_lanthanide_poor"`` (:math:`\\kappa < 1.5`),
  ``"purple_intermediate"`` (:math:`1.5 \\le \\kappa < 5.0`), and
  ``"red_lanthanide_rich"`` (:math:`\\kappa \\ge 5.0`).

References
----------
- Metzger, B. D. (2019), Living Reviews in Relativity, 23, 1 (Kilonovae;
  r-process heating rate and Eq. 20 diffusion peak timescale).
- Kasen, D., Metzger, B., Barnes, J., Quataert, E., & Ramirez-Ruiz, E. (2017),
  Nature, 551, 80 (origin of the heavy elements in binary neutron-star mergers
  from a gravitational-wave event; blue/purple/red lanthanide opacity regimes).
"""

from __future__ import annotations

import math
import numbers
from typing import Any

__all__ = [
    "BLUE_KAPPA_MAX_CM2_G",
    "C_CM_S",
    "DAY_S",
    "DEFAULT_ALPHA_RPROCESS",
    "DEFAULT_EPS0_1DAY_ERG_G_S",
    "DEFAULT_THERMALIZATION_EFF",
    "KILONOVA_KAPPA_REF_CM2_G",
    "KILONOVA_MEJ_REF_MSUN",
    "KILONOVA_TPEAK_REF_DAYS",
    "KILONOVA_VEJ_REF_C",
    "MSUN_G",
    "PURPLE_KAPPA_MAX_CM2_G",
    "SIGMA_SB_CGS",
    "classify_kilonova_component",
    "kilonova_peak_luminosity_erg_s",
    "kilonova_peak_temp_k",
    "kilonova_peak_time_days",
    "r_process_heating_rate_erg_g_s",
]

#: Exact speed of light in vacuum [cm s^-1] (SI 2019 / CODATA 2018).
C_CM_S: float = 2.997_924_58e10

#: Exact solar day [s].
DAY_S: float = 86_400.0

#: Nominal solar mass [g] from (GM)_sun^N = 1.3271244e26 cm^3 s^-2 (IAU 2015 B3) / G (CODATA 2018).
MSUN_G: float = 1.327_124_4e26 / 6.674_30e-8

#: Stefan-Boltzmann constant [erg cm^-2 s^-1 K^-4] (SI 2019 / CODATA 2018).
SIGMA_SB_CGS: float = 5.670_374_419e-5

#: Default r-process radioactive thermalization efficiency f_th (Metzger 2019).
DEFAULT_THERMALIZATION_EFF: float = 0.5

#: Default specific r-process radioactive heating rate at t = 1 day [erg g^-1 s^-1] (Metzger 2019).
DEFAULT_EPS0_1DAY_ERG_G_S: float = 1.0e10

#: Default r-process radioactive heating power-law index alpha (Metzger 2019).
DEFAULT_ALPHA_RPROCESS: float = 1.3

#: Reference kilonova diffusion peak time [days] (Metzger 2019, Eq. 20).
KILONOVA_TPEAK_REF_DAYS: float = 1.6

#: Reference kilonova ejecta mass [Msun] for Metzger (2019, Eq. 20).
KILONOVA_MEJ_REF_MSUN: float = 0.01

#: Reference kilonova ejecta velocity [c] for Metzger (2019, Eq. 20).
KILONOVA_VEJ_REF_C: float = 0.1

#: Reference kilonova grey opacity [cm^2 g^-1] for Metzger (2019, Eq. 20).
KILONOVA_KAPPA_REF_CM2_G: float = 1.0

#: Upper opacity boundary for blue lanthanide-poor kilonova ejecta [cm^2 g^-1].
BLUE_KAPPA_MAX_CM2_G: float = 1.5

#: Upper opacity boundary for purple intermediate kilonova ejecta [cm^2 g^-1].
PURPLE_KAPPA_MAX_CM2_G: float = 5.0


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


def _validate_unit_open_interval(value: float, name: str) -> float:
    out = _require_finite_float(value, name)
    if out <= 0.0 or out >= 1.0:
        raise ValueError(f"{name} must be strictly between 0 and 1, got {value!r}")
    return out


def _validate_thermalization_eff(value: float) -> float:
    out = _require_finite_float(value, "thermalization_eff")
    if out <= 0.0 or out > 1.0:
        raise ValueError(f"thermalization_eff must be in (0, 1], got {value!r}")
    return out


# ---------------------------------------------------------------------------
# r-process radioactive heating (Metzger 2019)
# ---------------------------------------------------------------------------


def r_process_heating_rate_erg_g_s(
    time_days: float,
    *,
    thermalization_eff: float = DEFAULT_THERMALIZATION_EFF,
    eps0_1day: float = DEFAULT_EPS0_1DAY_ERG_G_S,
    alpha: float = DEFAULT_ALPHA_RPROCESS,
) -> float:
    """Metzger (2019) power-law r-process radioactive heating rate [erg g^-1 s^-1].

    Evaluates the specific thermalized r-process radioactive energy deposition
    rate:

    .. math::
        \\dot{\\epsilon}(t) = f_{\\mathrm{th}} \\, \\epsilon_0
        \\left(\\frac{t}{1\\,\\mathrm{day}}\\right)^{-\\alpha}

    which equals :math:`f_{\\mathrm{th}} \\epsilon_0` exactly at
    :math:`t = 1\\,\\mathrm{day}`.

    Parameters
    ----------
    time_days:
        Time since merger :math:`t > 0` [days].
    thermalization_eff:
        Fraction of radioactive decay energy thermalized in the ejecta,
        :math:`f_{\\mathrm{th}} \\in (0, 1]` (default ``0.5``).
    eps0_1day:
        Specific r-process heating rate normalization at :math:`t = 1\\,\\mathrm{day}`,
        :math:`\\epsilon_0 > 0` [erg g^-1 s^-1] (default ``1.0e10``).
    alpha:
        Power-law decay exponent :math:`\\alpha > 0` (default ``1.3``).

    Returns
    -------
    float
        Thermalized specific heating rate :math:`\\dot{\\epsilon}(t)` [erg g^-1 s^-1].
    """
    t_days = _validate_positive(time_days, "time_days")
    f_th = _validate_thermalization_eff(thermalization_eff)
    eps0 = _validate_positive(eps0_1day, "eps0_1day")
    a = _validate_positive(alpha, "alpha")

    return f_th * eps0 * math.pow(t_days, -a)


# ---------------------------------------------------------------------------
# Kilonova diffusion peak time, luminosity & photospheric temperature
# ---------------------------------------------------------------------------


def kilonova_peak_time_days(
    m_ejecta_msun: float,
    v_ejecta_c: float,
    kappa_cm2_g: float,
) -> float:
    """Metzger (2019, Eq. 20) kilonova photon-diffusion peak time [days].

    .. math::
        t_{\\mathrm{peak}} \\approx 1.6\\,\\mathrm{days}
        \\left(\\frac{M_{\\mathrm{ej}}}{0.01\\,M_\\odot}\\right)^{1/2}
        \\left(\\frac{v_{\\mathrm{ej}}}{0.1\\,c}\\right)^{-1/2}
        \\left(\\frac{\\kappa}{1\\,\\mathrm{cm^2\\,g^{-1}}}\\right)^{1/2}

    Parameters
    ----------
    m_ejecta_msun:
        Ejecta mass :math:`M_{\\mathrm{ej}} > 0` [:math:`M_\\odot`].
    v_ejecta_c:
        Characteristic ejecta expansion velocity :math:`0 < v_{\\mathrm{ej}}/c < 1`
        [units of :math:`c`].
    kappa_cm2_g:
        Effective grey opacity :math:`\\kappa > 0` [cm^2 g^-1].

    Returns
    -------
    float
        Diffusion peak time :math:`t_{\\mathrm{peak}}` [days].
    """
    m_ej = _validate_positive(m_ejecta_msun, "m_ejecta_msun")
    v_c = _validate_unit_open_interval(v_ejecta_c, "v_ejecta_c")
    kappa = _validate_positive(kappa_cm2_g, "kappa_cm2_g")

    return KILONOVA_TPEAK_REF_DAYS * math.sqrt(
        (m_ej / KILONOVA_MEJ_REF_MSUN)
        * (kappa / KILONOVA_KAPPA_REF_CM2_G)
        / (v_c / KILONOVA_VEJ_REF_C)
    )


def kilonova_peak_luminosity_erg_s(
    m_ejecta_msun: float,
    v_ejecta_c: float,
    kappa_cm2_g: float,
    *,
    thermalization_eff: float = DEFAULT_THERMALIZATION_EFF,
) -> float:
    """Arnett-like kilonova bolometric peak luminosity [erg s^-1].

    Evaluates the instantaneous thermalized r-process heating luminosity at the
    photon-diffusion peak time :math:`t_{\\mathrm{peak}}`:

    .. math::
        L_{\\mathrm{peak}} = M_{\\mathrm{ej}}\\,\\dot{\\epsilon}(t_{\\mathrm{peak}})

    Parameters
    ----------
    m_ejecta_msun:
        Ejecta mass :math:`M_{\\mathrm{ej}} > 0` [:math:`M_\\odot`].
    v_ejecta_c:
        Characteristic ejecta expansion velocity :math:`0 < v_{\\mathrm{ej}}/c < 1`
        [units of :math:`c`].
    kappa_cm2_g:
        Effective grey opacity :math:`\\kappa > 0` [cm^2 g^-1].
    thermalization_eff:
        Thermalization efficiency :math:`f_{\\mathrm{th}} \\in (0, 1]`
        (default ``0.5``).

    Returns
    -------
    float
        Peak bolometric luminosity :math:`L_{\\mathrm{peak}}` [erg s^-1].
    """
    m_ej = _validate_positive(m_ejecta_msun, "m_ejecta_msun")
    v_c = _validate_unit_open_interval(v_ejecta_c, "v_ejecta_c")
    kappa = _validate_positive(kappa_cm2_g, "kappa_cm2_g")
    f_th = _validate_thermalization_eff(thermalization_eff)

    t_peak_days = kilonova_peak_time_days(m_ej, v_c, kappa)
    eps_peak = r_process_heating_rate_erg_g_s(t_peak_days, thermalization_eff=f_th)
    return (m_ej * MSUN_G) * eps_peak


def kilonova_peak_temp_k(
    m_ejecta_msun: float,
    v_ejecta_c: float,
    kappa_cm2_g: float,
    *,
    thermalization_eff: float = DEFAULT_THERMALIZATION_EFF,
) -> float:
    """Photospheric blackbody effective temperature at kilonova peak [K].

    .. math::
        T_{\\mathrm{peak}} =
        \\left(\\frac{L_{\\mathrm{peak}}}
        {4\\pi \\sigma_{\\mathrm{SB}} (v_{\\mathrm{ej}} t_{\\mathrm{peak}})^2}\\right)^{1/4}

    Parameters
    ----------
    m_ejecta_msun:
        Ejecta mass :math:`M_{\\mathrm{ej}} > 0` [:math:`M_\\odot`].
    v_ejecta_c:
        Characteristic ejecta expansion velocity :math:`0 < v_{\\mathrm{ej}}/c < 1`
        [units of :math:`c`].
    kappa_cm2_g:
        Effective grey opacity :math:`\\kappa > 0` [cm^2 g^-1].
    thermalization_eff:
        Thermalization efficiency :math:`f_{\\mathrm{th}} \\in (0, 1]`
        (default ``0.5``).

    Returns
    -------
    float
        Peak photospheric blackbody temperature :math:`T_{\\mathrm{peak}}` [K].
    """
    m_ej = _validate_positive(m_ejecta_msun, "m_ejecta_msun")
    v_c = _validate_unit_open_interval(v_ejecta_c, "v_ejecta_c")
    kappa = _validate_positive(kappa_cm2_g, "kappa_cm2_g")
    f_th = _validate_thermalization_eff(thermalization_eff)

    t_peak_days = kilonova_peak_time_days(m_ej, v_c, kappa)
    l_peak = kilonova_peak_luminosity_erg_s(
        m_ej,
        v_c,
        kappa,
        thermalization_eff=f_th,
    )
    r_peak_cm = (v_c * C_CM_S) * (t_peak_days * DAY_S)
    return math.pow(l_peak / (4.0 * math.pi * SIGMA_SB_CGS * r_peak_cm * r_peak_cm), 0.25)


# ---------------------------------------------------------------------------
# Lanthanide opacity component classification (Kasen et al. 2017; Metzger 2019)
# ---------------------------------------------------------------------------


def classify_kilonova_component(kappa_cm2_g: float) -> str:
    """Classify kilonova ejecta component by effective grey opacity :math:`\\kappa`.

    Thresholds follow the lanthanide-enrichment opacity regimes of
    Kasen et al. (2017) and Metzger (2019):

    - ``"blue_lanthanide_poor"``: :math:`\\kappa < 1.5\\,\\mathrm{cm^2\\,g^{-1}}`
    - ``"purple_intermediate"``: :math:`1.5 \\le \\kappa < 5.0\\,\\mathrm{cm^2\\,g^{-1}}`
    - ``"red_lanthanide_rich"``: :math:`\\kappa \\ge 5.0\\,\\mathrm{cm^2\\,g^{-1}}`

    Parameters
    ----------
    kappa_cm2_g:
        Effective grey opacity :math:`\\kappa > 0` [cm^2 g^-1].

    Returns
    -------
    str
        Component classification label.
    """
    kappa = _validate_positive(kappa_cm2_g, "kappa_cm2_g")
    if kappa < BLUE_KAPPA_MAX_CM2_G:
        return "blue_lanthanide_poor"
    if kappa < PURPLE_KAPPA_MAX_CM2_G:
        return "purple_intermediate"
    return "red_lanthanide_rich"
