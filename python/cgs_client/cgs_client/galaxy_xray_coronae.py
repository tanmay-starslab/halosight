"""Pure-Python hot X-ray galactic coronae utilities for HaloSight.

Zero-dependency, offline utilities for hot circumgalactic medium (CGM) X-ray
corona scaling relations, radiative cooling and free-fall timescales,
precipitation-regulated thermal instability diagnostics, beta-model X-ray
surface brightness profiles, and hot-gas thermodynamic quantities without
requiring ``astropy`` or ``scipy``.

Physical Models
---------------
- **Anderson et al. (2015) stacked ROSAT** :math:`L_X`--:math:`M_\\star`
  **relation**:

  .. math::

      \\log_{10}\\!\\left(\\frac{L_X}{\\mathrm{erg\\,s^{-1}}}\\right)
      = \\log_{10} L_{X,0} + \\alpha \\left(\\log_{10} M_\\star - \\log_{10} M_{\\star,0}\\right)

- **Radiative cooling time** :math:`t_{\\rm cool}`:

  .. math::

      t_{\\rm cool} = \\frac{3}{2} \\frac{n_{\\rm tot} k_B T}{n_e n_H \\Lambda(T)}
      = \\frac{3}{2} \\frac{(n_{\\rm tot}/n_e) k_B T}{(n_H/n_e) n_e \\Lambda(T)}

- **Isothermal free-fall time** :math:`t_{\\rm ff}` (Voit et al. 2015, Eq. 1):

  .. math::

      t_{\\rm ff} = \\sqrt{\\frac{2 r}{g}} = \\sqrt{2}\\,\\frac{r}{v_c}

- **Voit et al. (2015) precipitation ratio** :math:`t_{\\rm cool} / t_{\\rm ff}`:
  classifies hot coronae into ``"precipitating_multiphase"`` (:math:`\\le 10`),
  ``"marginally_unstable"`` (:math:`10 < t_{\\rm cool}/t_{\\rm ff} \\le 20`),
  and ``"thermally_stable"`` (:math:`> 20`).

- **Cavaliere & Fusco-Femiano (1976)** :math:`\\beta`-**model X-ray surface
  brightness**:

  .. math::

      S_X(b) = S_0 \\left[1 + \\left(\\frac{b}{r_c}\\right)^2\\right]^{0.5 - 3\\beta}

- **Astrophysical entropy and thermal pressure** (Babyk et al. 2018;
  Bregman et al. 2018):

  .. math::

      K = k_B T \\, n_e^{-2/3} \\quad [\\mathrm{keV\\,cm^2}], \\qquad
      P = n_{\\rm tot} k_B T \\quad [\\mathrm{keV\\,cm^{-3}}]

References
----------
- Cavaliere, A., & Fusco-Femiano, R. (1976), A&A, 49, 137 (isothermal
  :math:`\\beta`-model for X-ray surface brightness profiles).
- Anderson, M. E., Gaspari, M., White, S. D. M., Wang, W., & Dai, X. (2015),
  MNRAS, 449, 3806 (stacked ROSAT hot-CGM :math:`L_X`--:math:`M_\\star`
  scaling relation).
- Voit, G. M., Donahue, M., Bryan, G. L., & McDonald, M. (2015), Nature, 519,
  203 (precipitation-regulated thermal instability and :math:`t_{\\rm cool}/t_{\\rm ff}`
  threshold in hot galactic coronae and clusters).
- Babyk, I. V., McNamara, B. R., Nulsen, P. E. J., Russell, H. R., Vantyghem,
  A. N., Hogan, M. T., & Pulido, F. A. (2018), ApJ, 857, 32 (scaling relations
  and universal entropy profiles of hot X-ray coronae in early-type galaxies).
- Bregman, J. N., Anderson, M. E., Miller, M. J., Hodges-Kluck, E., Dai, X.,
  Li, J.-T., Li, Y., & Qu, Z. (2018), ApJ, 862, 3 (extended hot gaseous
  coronae around massive spiral galaxies and baryon budget constraints).
"""

from __future__ import annotations

import math
from dataclasses import dataclass
from typing import Any

__all__ = [
    "BETA_MODEL_MIN_BETA",
    "DEFAULT_ANDERSON15_LOG10_LX_PIVOT",
    "DEFAULT_ANDERSON15_LOG10_MSTAR_PIVOT",
    "DEFAULT_ANDERSON15_SLOPE",
    "DEFAULT_BETA_MODEL_BETA",
    "DEFAULT_N_H_OVER_NE",
    "DEFAULT_N_TOTAL_OVER_NE",
    "GYR_TO_S",
    "KEV_TO_ERG",
    "KEV_TO_K",
    "KPC_TO_KM",
    "K_B_ERG_PER_K",
    "PRECIPITATION_REGIMES",
    "VOIT15_MARGINAL_MAX_RATIO",
    "VOIT15_PRECIPITATION_MAX_RATIO",
    "BetaModelCoronaProfile",
    "CoronaThermodynamicState",
    "anderson15_corona_lx_erg_s",
    "beta_model_xray_sb",
    "corona_cooling_time_gyr",
    "corona_freefall_time_gyr",
    "corona_gas_entropy_kev_cm2",
    "corona_thermal_pressure_kev_cm3",
    "evaluate_corona_state",
    "voit15_precipitation_ratio",
]

#: Boltzmann constant in CGS units [erg K^-1] (CODATA 2018 exact).
K_B_ERG_PER_K: float = 1.380649e-16

#: Energy conversion factor from keV to erg [erg keV^-1] (CODATA 2018 exact).
KEV_TO_ERG: float = 1.602176634e-9

#: Temperature equivalent of 1 keV [K keV^-1] (k_B T = 1 keV).
KEV_TO_K: float = KEV_TO_ERG / K_B_ERG_PER_K

#: Kiloparsec to kilometer conversion factor [km kpc^-1] (IAU 2012 exact).
KPC_TO_KM: float = 3.0856775814913673e16

#: Julian gigayear in seconds [s Gyr^-1] (365.25 * 86400 * 1e9 s).
GYR_TO_S: float = 3.15576e16

#: Fiducial total-particle-to-electron number ratio for a fully ionized solar plasma.
DEFAULT_N_TOTAL_OVER_NE: float = 1.92

#: Fiducial hydrogen-to-electron number ratio for a fully ionized solar plasma.
DEFAULT_N_H_OVER_NE: float = 0.83

#: Anderson et al. (2015) fiducial pivot log10(L_X / [erg s^-1]) at 10^11 M_sun.
DEFAULT_ANDERSON15_LOG10_LX_PIVOT: float = 40.0

#: Anderson et al. (2015) fiducial power-law slope alpha for L_X vs M_star.
DEFAULT_ANDERSON15_SLOPE: float = 2.0

#: Anderson et al. (2015) fiducial stellar-mass pivot log10(M_star / M_sun).
DEFAULT_ANDERSON15_LOG10_MSTAR_PIVOT: float = 11.0

#: Upper t_cool / t_ff threshold for multiphase precipitation (Voit et al. 2015).
VOIT15_PRECIPITATION_MAX_RATIO: float = 10.0

#: Upper t_cool / t_ff threshold for marginally unstable coronae (Voit et al. 2015).
VOIT15_MARGINAL_MAX_RATIO: float = 20.0

#: Minimum beta parameter (> 1/6) for a declining projected beta-model X-ray profile.
BETA_MODEL_MIN_BETA: float = 1.0 / 6.0

#: Fiducial beta slope for galactic X-ray coronae (e.g. Bregman et al. 2018).
DEFAULT_BETA_MODEL_BETA: float = 0.5

#: Valid Voit et al. (2015) precipitation regime labels.
PRECIPITATION_REGIMES: tuple[str, str, str] = (
    "precipitating_multiphase",
    "marginally_unstable",
    "thermally_stable",
)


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


def _validate_non_negative(value: float, name: str) -> float:
    out = _require_finite_float(value, name)
    if out < 0.0:
        raise ValueError(f"{name} must be non-negative, got {value!r}")
    return out


def anderson15_corona_lx_erg_s(
    m_star_msun: float,
    *,
    log10_lx_pivot: float = DEFAULT_ANDERSON15_LOG10_LX_PIVOT,
    slope: float = DEFAULT_ANDERSON15_SLOPE,
    log10_mstar_pivot: float = DEFAULT_ANDERSON15_LOG10_MSTAR_PIVOT,
) -> float:
    """Return hot-CGM X-ray luminosity from the Anderson et al. (2015) scaling.

    Evaluates the stacked ROSAT hot-corona X-ray luminosity--stellar mass
    relation of Anderson et al. (2015, MNRAS, 449, 3806):

    .. math::

        \\log_{10}\\!\\left(\\frac{L_X}{\\mathrm{erg\\,s^{-1}}}\\right)
        = \\log_{10} L_{X,0}
        + \\alpha \\left(\\log_{10} M_\\star - \\log_{10} M_{\\star,0}\\right)

    Parameters
    ----------
    m_star_msun : float
        Galaxy stellar mass :math:`M_\\star` in solar masses (:math:`> 0`).
    log10_lx_pivot : float, optional
        Log10 X-ray luminosity pivot :math:`\\log_{10}(L_{X,0}/\\mathrm{erg\\,s^{-1}})`
        at ``log10_mstar_pivot``. Default is ``40.0``.
    slope : float, optional
        Power-law slope :math:`\\alpha = d\\log_{10} L_X / d\\log_{10} M_\\star`.
        Default is ``2.0``.
    log10_mstar_pivot : float, optional
        Log10 stellar mass pivot :math:`\\log_{10}(M_{\\star,0}/M_\\odot)`.
        Default is ``11.0``.

    Returns
    -------
    float
        Hot-CGM X-ray luminosity :math:`L_X` in :math:`\\mathrm{erg\\,s^{-1}}`.

    Raises
    ------
    ValueError
        If ``m_star_msun`` is not strictly positive, any argument is boolean or
        non-finite, or the resulting luminosity overflows IEEE-754 float64.

    References
    ----------
    Anderson, M. E., Gaspari, M., White, S. D. M., Wang, W., & Dai, X. (2015),
    MNRAS, 449, 3806.
    """
    m_star = _validate_positive(m_star_msun, "m_star_msun")
    lx_pivot = _require_finite_float(log10_lx_pivot, "log10_lx_pivot")
    alpha = _require_finite_float(slope, "slope")
    mstar_pivot = _require_finite_float(log10_mstar_pivot, "log10_mstar_pivot")

    log10_lx = lx_pivot + alpha * (math.log10(m_star) - mstar_pivot)
    try:
        lx = math.pow(10.0, log10_lx)
    except OverflowError as exc:
        raise ValueError(f"anderson15_corona_lx_erg_s overflowed for log10(L_X)={log10_lx!r}") from exc
    if not math.isfinite(lx):
        raise ValueError(f"anderson15_corona_lx_erg_s produced non-finite L_X for log10(L_X)={log10_lx!r}")
    return lx


def corona_cooling_time_gyr(
    temp_k: float,
    n_e_cm3: float,
    cooling_lambda_cgs: float,
    *,
    n_total_over_ne: float = DEFAULT_N_TOTAL_OVER_NE,
    n_h_over_ne: float = DEFAULT_N_H_OVER_NE,
) -> float:
    """Return the radiative cooling time :math:`t_{\\rm cool}` in Gyr.

    Computes the standard isochoric radiative cooling timescale of an optically
    thin hot coronal plasma:

    .. math::

        t_{\\rm cool}
        = \\frac{3}{2} \\frac{n_{\\rm tot} k_B T}{n_e n_H \\Lambda(T)}
        = \\frac{3}{2} \\frac{(n_{\\rm tot}/n_e) k_B T}{(n_H/n_e) n_e \\Lambda(T)}

    and converts from seconds to Julian gigayears.

    Parameters
    ----------
    temp_k : float
        Gas temperature :math:`T` in Kelvin (:math:`> 0`).
    n_e_cm3 : float
        Electron number density :math:`n_e` in :math:`\\mathrm{cm^{-3}}` (:math:`> 0`).
    cooling_lambda_cgs : float
        Radiative cooling function :math:`\\Lambda(T)` in
        :math:`\\mathrm{erg\\,cm^3\\,s^{-1}}` (:math:`> 0`).
    n_total_over_ne : float, optional
        Ratio of total particle density to electron density
        :math:`n_{\\rm tot} / n_e` (:math:`> 0`). Default is ``1.92``.
    n_h_over_ne : float, optional
        Ratio of hydrogen nuclei density to electron density
        :math:`n_H / n_e` (:math:`> 0`). Default is ``0.83``.

    Returns
    -------
    float
        Radiative cooling time :math:`t_{\\rm cool}` in Gyr.

    Raises
    ------
    ValueError
        If any argument is boolean, non-finite, or non-positive.

    References
    ----------
    Voit, G. M., Donahue, M., Bryan, G. L., & McDonald, M. (2015), Nature,
    519, 203; Babyk, I. V., et al. (2018), ApJ, 857, 32.
    """
    temp = _validate_positive(temp_k, "temp_k")
    n_e = _validate_positive(n_e_cm3, "n_e_cm3")
    lam = _validate_positive(cooling_lambda_cgs, "cooling_lambda_cgs")
    n_tot_ratio = _validate_positive(n_total_over_ne, "n_total_over_ne")
    n_h_ratio = _validate_positive(n_h_over_ne, "n_h_over_ne")

    t_cool_s = 1.5 * n_tot_ratio * K_B_ERG_PER_K * temp / (n_h_ratio * n_e * lam)
    return t_cool_s / GYR_TO_S


def corona_freefall_time_gyr(radius_kpc: float, v_circ_kms: float) -> float:
    """Return the isothermal gravitational free-fall time :math:`t_{\\rm ff}` in Gyr.

    Evaluates Eq. (1) of Voit et al. (2015, Nature, 519, 203) in an isothermal
    gravitational potential with circular velocity :math:`v_c` and gravitational
    acceleration :math:`g = v_c^2 / r`:

    .. math::

        t_{\\rm ff} = \\sqrt{\\frac{2 r}{g}} = \\sqrt{2}\\,\\frac{r}{v_c}

    Parameters
    ----------
    radius_kpc : float
        Galactocentric radius :math:`r` in kpc (:math:`> 0`).
    v_circ_kms : float
        Circular velocity :math:`v_c` in :math:`\\mathrm{km\\,s^{-1}}` (:math:`> 0`).

    Returns
    -------
    float
        Gravitational free-fall time :math:`t_{\\rm ff}` in Gyr.

    Raises
    ------
    ValueError
        If ``radius_kpc`` or ``v_circ_kms`` is boolean, non-finite, or non-positive.

    References
    ----------
    Voit, G. M., Donahue, M., Bryan, G. L., & McDonald, M. (2015), Nature,
    519, 203 (Eq. 1).
    """
    r_kpc = _validate_positive(radius_kpc, "radius_kpc")
    v_c = _validate_positive(v_circ_kms, "v_circ_kms")

    t_ff_s = math.sqrt(2.0) * (r_kpc * KPC_TO_KM) / v_c
    return t_ff_s / GYR_TO_S


def voit15_precipitation_ratio(
    t_cool_gyr: float,
    t_ff_gyr: float,
) -> tuple[float, str]:
    """Return the Voit et al. (2015) :math:`t_{\\rm cool}/t_{\\rm ff}` ratio and regime.

    Classifies the susceptibility of a hot galactic corona to local thermal
    instability and multiphase condensation following Voit et al. (2015,
    Nature, 519, 203):

    - ``"precipitating_multiphase"``: :math:`t_{\\rm cool} / t_{\\rm ff} \\le 10.0`
    - ``"marginally_unstable"``: :math:`10.0 < t_{\\rm cool} / t_{\\rm ff} \\le 20.0`
    - ``"thermally_stable"``: :math:`t_{\\rm cool} / t_{\\rm ff} > 20.0`

    Parameters
    ----------
    t_cool_gyr : float
        Radiative cooling time :math:`t_{\\rm cool}` in Gyr (:math:`> 0`).
    t_ff_gyr : float
        Gravitational free-fall time :math:`t_{\\rm ff}` in Gyr (:math:`> 0`).

    Returns
    -------
    tuple[float, str]
        ``(ratio, regime)`` where ``ratio = t_cool_gyr / t_ff_gyr`` and
        ``regime`` is one of :data:`PRECIPITATION_REGIMES`.

    Raises
    ------
    ValueError
        If ``t_cool_gyr`` or ``t_ff_gyr`` is boolean, non-finite, or non-positive.

    References
    ----------
    Voit, G. M., Donahue, M., Bryan, G. L., & McDonald, M. (2015), Nature,
    519, 203.
    """
    t_cool = _validate_positive(t_cool_gyr, "t_cool_gyr")
    t_ff = _validate_positive(t_ff_gyr, "t_ff_gyr")

    ratio = t_cool / t_ff
    if ratio <= VOIT15_PRECIPITATION_MAX_RATIO:
        regime = "precipitating_multiphase"
    elif ratio <= VOIT15_MARGINAL_MAX_RATIO:
        regime = "marginally_unstable"
    else:
        regime = "thermally_stable"
    return ratio, regime


def beta_model_xray_sb(
    impact_param_kpc: float,
    s0: float,
    r_core_kpc: float,
    beta: float = DEFAULT_BETA_MODEL_BETA,
) -> float:
    """Return the Cavaliere & Fusco-Femiano (1976) :math:`\\beta`-model X-ray surface brightness.

    Evaluates the projected X-ray surface brightness profile of an isothermal
    spherical :math:`\\beta`-model gas corona:

    .. math::

        S_X(b) = S_0 \\left[1 + \\left(\\frac{b}{r_c}\\right)^2\\right]^{0.5 - 3\\beta}

    Returns ``s0`` identically at ``impact_param_kpc == 0.0`` and is strictly
    decreasing with impact parameter for all :math:`\\beta > 1/6`.

    Parameters
    ----------
    impact_param_kpc : float
        Projected impact parameter :math:`b` in kpc (:math:`\\ge 0`).
    s0 : float
        Central X-ray surface brightness :math:`S_0 = S_X(0)` in arbitrary
        positive surface-brightness units (:math:`> 0`).
    r_core_kpc : float
        Core radius :math:`r_c` in kpc (:math:`> 0`).
    beta : float, optional
        Slope parameter :math:`\\beta` (:math:`> 1/6`). Default is ``0.5``.

    Returns
    -------
    float
        Projected X-ray surface brightness :math:`S_X(b)` in the same units as ``s0``.

    Raises
    ------
    ValueError
        If ``impact_param_kpc < 0``, ``s0 <= 0``, ``r_core_kpc <= 0``,
        ``beta <= 1/6``, or any argument is boolean or non-finite.

    References
    ----------
    Cavaliere, A., & Fusco-Femiano, R. (1976), A&A, 49, 137;
    Bregman, J. N., et al. (2018), ApJ, 862, 3.
    """
    b = _validate_non_negative(impact_param_kpc, "impact_param_kpc")
    s0_val = _validate_positive(s0, "s0")
    r_c = _validate_positive(r_core_kpc, "r_core_kpc")
    beta_val = _require_finite_float(beta, "beta")
    if beta_val <= BETA_MODEL_MIN_BETA:
        raise ValueError(f"beta must be strictly greater than 1/6 ({BETA_MODEL_MIN_BETA:.6f}), got {beta!r}")

    if b == 0.0:
        return s0_val

    ratio = b / r_c
    exponent = 0.5 - 3.0 * beta_val
    return s0_val * math.pow(1.0 + ratio * ratio, exponent)


def corona_gas_entropy_kev_cm2(temp_kev: float, n_e_cm3: float) -> float:
    """Return the astrophysical hot-gas entropy :math:`K = k_B T \\, n_e^{-2/3}`.

    Parameters
    ----------
    temp_kev : float
        Gas temperature :math:`k_B T` in keV (:math:`> 0`).
    n_e_cm3 : float
        Electron number density :math:`n_e` in :math:`\\mathrm{cm^{-3}}` (:math:`> 0`).

    Returns
    -------
    float
        Astrophysical entropy index :math:`K` in :math:`\\mathrm{keV\\,cm^2}`.

    Raises
    ------
    ValueError
        If ``temp_kev`` or ``n_e_cm3`` is boolean, non-finite, or non-positive.

    References
    ----------
    Babyk, I. V., et al. (2018), ApJ, 857, 32;
    Voit, G. M., et al. (2015), Nature, 519, 203.
    """
    k_t = _validate_positive(temp_kev, "temp_kev")
    n_e = _validate_positive(n_e_cm3, "n_e_cm3")
    return k_t * math.pow(n_e, -2.0 / 3.0)


def corona_thermal_pressure_kev_cm3(
    temp_kev: float,
    n_e_cm3: float,
    *,
    n_total_over_ne: float = DEFAULT_N_TOTAL_OVER_NE,
) -> float:
    """Return the total coronal thermal gas pressure :math:`P = n_{\\rm tot} k_B T`.

    Parameters
    ----------
    temp_kev : float
        Gas temperature :math:`k_B T` in keV (:math:`> 0`).
    n_e_cm3 : float
        Electron number density :math:`n_e` in :math:`\\mathrm{cm^{-3}}` (:math:`> 0`).
    n_total_over_ne : float, optional
        Ratio of total particle density to electron density
        :math:`n_{\\rm tot} / n_e` (:math:`> 0`). Default is ``1.92``.

    Returns
    -------
    float
        Total thermal pressure :math:`P` in :math:`\\mathrm{keV\\,cm^{-3}}`.

    Raises
    ------
    ValueError
        If any argument is boolean, non-finite, or non-positive.

    References
    ----------
    Babyk, I. V., et al. (2018), ApJ, 857, 32;
    Bregman, J. N., et al. (2018), ApJ, 862, 3.
    """
    k_t = _validate_positive(temp_kev, "temp_kev")
    n_e = _validate_positive(n_e_cm3, "n_e_cm3")
    n_tot_ratio = _validate_positive(n_total_over_ne, "n_total_over_ne")
    return n_tot_ratio * n_e * k_t


@dataclass(frozen=True)
class BetaModelCoronaProfile:
    """Immutable Cavaliere & Fusco-Femiano (1976) :math:`\\beta`-model X-ray corona profile.

    Attributes
    ----------
    s0 : float
        Central X-ray surface brightness :math:`S_0 = S_X(0)` (:math:`> 0`).
    r_core_kpc : float
        Core radius :math:`r_c` in kpc (:math:`> 0`).
    beta : float
        Profile slope parameter :math:`\\beta` (:math:`> 1/6`). Default is ``0.5``.
    """

    s0: float
    r_core_kpc: float
    beta: float = DEFAULT_BETA_MODEL_BETA

    def __post_init__(self) -> None:
        s0_val = _validate_positive(self.s0, "s0")
        r_c = _validate_positive(self.r_core_kpc, "r_core_kpc")
        beta_val = _require_finite_float(self.beta, "beta")
        if beta_val <= BETA_MODEL_MIN_BETA:
            raise ValueError(f"beta must be strictly greater than 1/6 ({BETA_MODEL_MIN_BETA:.6f}), got {self.beta!r}")
        object.__setattr__(self, "s0", s0_val)
        object.__setattr__(self, "r_core_kpc", r_c)
        object.__setattr__(self, "beta", beta_val)

    def surface_brightness(self, impact_param_kpc: float) -> float:
        """Evaluate :math:`S_X(b)` at projected impact parameter ``impact_param_kpc``."""
        return beta_model_xray_sb(
            impact_param_kpc,
            self.s0,
            self.r_core_kpc,
            beta=self.beta,
        )

    def half_brightness_radius_kpc(self) -> float:
        """Return the impact parameter :math:`b_{1/2}` where :math:`S_X(b_{1/2}) = S_0 / 2`."""
        inv_exp = 1.0 / (3.0 * self.beta - 0.5)
        return self.r_core_kpc * math.sqrt(math.pow(2.0, inv_exp) - 1.0)


@dataclass(frozen=True)
class CoronaThermodynamicState:
    """Immutable local thermodynamic and precipitation state of a hot galactic corona.

    Attributes
    ----------
    radius_kpc : float
        Galactocentric radius :math:`r` in kpc.
    temp_k : float
        Gas temperature :math:`T` in Kelvin.
    temp_kev : float
        Gas temperature :math:`k_B T` in keV.
    n_e_cm3 : float
        Electron number density :math:`n_e` in :math:`\\mathrm{cm^{-3}}`.
    entropy_kev_cm2 : float
        Astrophysical entropy :math:`K = k_B T \\, n_e^{-2/3}` in :math:`\\mathrm{keV\\,cm^2}`.
    pressure_kev_cm3 : float
        Total thermal gas pressure :math:`P = n_{\\rm tot} k_B T` in :math:`\\mathrm{keV\\,cm^{-3}}`.
    t_cool_gyr : float
        Radiative cooling time :math:`t_{\\rm cool}` in Gyr.
    t_ff_gyr : float
        Isothermal gravitational free-fall time :math:`t_{\\rm ff}` in Gyr.
    t_cool_over_t_ff : float
        Dimensionless Voit et al. (2015) precipitation ratio :math:`t_{\\rm cool}/t_{\\rm ff}`.
    precipitation_regime : str
        Voit et al. (2015) regime classification (one of :data:`PRECIPITATION_REGIMES`).
    """

    radius_kpc: float
    temp_k: float
    temp_kev: float
    n_e_cm3: float
    entropy_kev_cm2: float
    pressure_kev_cm3: float
    t_cool_gyr: float
    t_ff_gyr: float
    t_cool_over_t_ff: float
    precipitation_regime: str

    def __post_init__(self) -> None:
        object.__setattr__(self, "radius_kpc", _validate_positive(self.radius_kpc, "radius_kpc"))
        object.__setattr__(self, "temp_k", _validate_positive(self.temp_k, "temp_k"))
        object.__setattr__(self, "temp_kev", _validate_positive(self.temp_kev, "temp_kev"))
        object.__setattr__(self, "n_e_cm3", _validate_positive(self.n_e_cm3, "n_e_cm3"))
        object.__setattr__(
            self,
            "entropy_kev_cm2",
            _validate_positive(self.entropy_kev_cm2, "entropy_kev_cm2"),
        )
        object.__setattr__(
            self,
            "pressure_kev_cm3",
            _validate_positive(self.pressure_kev_cm3, "pressure_kev_cm3"),
        )
        object.__setattr__(self, "t_cool_gyr", _validate_positive(self.t_cool_gyr, "t_cool_gyr"))
        object.__setattr__(self, "t_ff_gyr", _validate_positive(self.t_ff_gyr, "t_ff_gyr"))
        object.__setattr__(
            self,
            "t_cool_over_t_ff",
            _validate_positive(self.t_cool_over_t_ff, "t_cool_over_t_ff"),
        )
        if self.precipitation_regime not in PRECIPITATION_REGIMES:
            raise ValueError(
                f"precipitation_regime must be one of {PRECIPITATION_REGIMES}, got {self.precipitation_regime!r}"
            )


def evaluate_corona_state(
    radius_kpc: float,
    temp_k: float,
    n_e_cm3: float,
    cooling_lambda_cgs: float,
    v_circ_kms: float,
    *,
    n_total_over_ne: float = DEFAULT_N_TOTAL_OVER_NE,
    n_h_over_ne: float = DEFAULT_N_H_OVER_NE,
) -> CoronaThermodynamicState:
    """Evaluate a complete local :class:`CoronaThermodynamicState`.

    Combines :func:`corona_gas_entropy_kev_cm2`,
    :func:`corona_thermal_pressure_kev_cm3`, :func:`corona_cooling_time_gyr`,
    :func:`corona_freefall_time_gyr`, and :func:`voit15_precipitation_ratio`
    into a single validated snapshot.

    Parameters
    ----------
    radius_kpc : float
        Galactocentric radius :math:`r` in kpc (:math:`> 0`).
    temp_k : float
        Gas temperature :math:`T` in Kelvin (:math:`> 0`).
    n_e_cm3 : float
        Electron number density :math:`n_e` in :math:`\\mathrm{cm^{-3}}` (:math:`> 0`).
    cooling_lambda_cgs : float
        Radiative cooling function :math:`\\Lambda(T)` in
        :math:`\\mathrm{erg\\,cm^3\\,s^{-1}}` (:math:`> 0`).
    v_circ_kms : float
        Circular velocity :math:`v_c` in :math:`\\mathrm{km\\,s^{-1}}` (:math:`> 0`).
    n_total_over_ne : float, optional
        Ratio :math:`n_{\\rm tot}/n_e` (:math:`> 0`). Default is ``1.92``.
    n_h_over_ne : float, optional
        Ratio :math:`n_H/n_e` (:math:`> 0`). Default is ``0.83``.

    Returns
    -------
    CoronaThermodynamicState
        Validated thermodynamic and precipitation state at ``radius_kpc``.
    """
    r_kpc = _validate_positive(radius_kpc, "radius_kpc")
    t_k = _validate_positive(temp_k, "temp_k")
    n_e = _validate_positive(n_e_cm3, "n_e_cm3")
    t_kev = t_k / KEV_TO_K

    entropy = corona_gas_entropy_kev_cm2(t_kev, n_e)
    pressure = corona_thermal_pressure_kev_cm3(
        t_kev,
        n_e,
        n_total_over_ne=n_total_over_ne,
    )
    t_cool = corona_cooling_time_gyr(
        t_k,
        n_e,
        cooling_lambda_cgs,
        n_total_over_ne=n_total_over_ne,
        n_h_over_ne=n_h_over_ne,
    )
    t_ff = corona_freefall_time_gyr(r_kpc, v_circ_kms)
    ratio, regime = voit15_precipitation_ratio(t_cool, t_ff)

    return CoronaThermodynamicState(
        radius_kpc=r_kpc,
        temp_k=t_k,
        temp_kev=t_kev,
        n_e_cm3=n_e,
        entropy_kev_cm2=entropy,
        pressure_kev_cm3=pressure,
        t_cool_gyr=t_cool,
        t_ff_gyr=t_ff,
        t_cool_over_t_ff=ratio,
        precipitation_regime=regime,
    )
