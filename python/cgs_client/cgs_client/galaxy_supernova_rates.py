"""Pure-Python supernova rates, Type Ia delay-time distribution, and iron yields.

Zero-dependency, offline utilities implementing canonical extragalactic supernova
rate scaling relations, the Type Ia delay-time distribution (DTD), core-collapse
supernova (CCSN) volumetric rates, classic luminosity/mass-normalized supernova
units, and combined iron nucleosynthesis injection rates:

- **Maoz, Mannucci & Nelemans (2014) power-law Type Ia DTD**:
  :math:`\\Psi(t) = \\Psi_1 (t / 1\\,\\mathrm{Gyr})^{-s}` in
  :math:`\\mathrm{yr}^{-1}\\,M_\\odot^{-1}` for :math:`t \\ge t_{\\min}`
  (zero for :math:`0 \\le t < t_{\\min}`), plus the exact analytical
  cumulative SN Ia yield :math:`N_{\\mathrm{Ia}}(< t_{\\max})` with a smooth,
  cancellation-free transition across the :math:`s = 1` logarithmic pole.
- **Scannapieco & Bildsten (2005) two-component** :math:`A + B` **SN Ia rate**:
  :math:`R_{\\mathrm{Ia}} = A M_\\star + B\\,\\mathrm{SFR}` separating the
  delayed (stellar-mass) and prompt (star-formation) channels.
- **Madau & Dickinson (2014) volumetric CCSN rate**:
  :math:`R_{\\mathrm{CCSN}} = k_{\\mathrm{CC}}\\,\\psi(z)` in
  :math:`\\mathrm{yr}^{-1}\\,\\mathrm{Mpc}^{-3}` with canonical Kroupa/Chabrier
  and Salpeter IMF conversion factors.
- **Classic supernova rate normalizations** (Cappellaro et al. 1999;
  Mannucci et al. 2005): :math:`\\mathrm{SNu}` (per century per
  :math:`10^{10}\\,L_{B,\\odot}`) and :math:`\\mathrm{SNuM}` (per century per
  :math:`10^{10}\\,M_\\odot`).
- **Combined SN iron production rate**:
  :math:`\\dot{M}_{\\mathrm{Fe}} = y_{\\mathrm{Fe,CC}} R_{\\mathrm{CC}} + y_{\\mathrm{Fe,Ia}} R_{\\mathrm{Ia}}`
  in :math:`M_\\odot\\,\\mathrm{yr}^{-1}`.

References
----------
- Cappellaro, E., Evans, R., & Turatto, M. (1999), A&A, 351, 459
  (B-band luminosity-normalized supernova unit :math:`\\mathrm{SNu}`).
- Mannucci, F., Della Valle, M., Panagia, N., et al. (2005), A&A, 433, 807
  (stellar-mass-normalized supernova rate :math:`\\mathrm{SNuM}` and bimodal
  SN Ia progenitor populations).
- Scannapieco, E., & Bildsten, L. (2005), ApJ, 629, L85, Eq. 1
  (two-component :math:`A + B` SN Ia rate model).
- Maoz, D., & Mannucci, F. (2012), PASA, 29, 447
  (review of Type Ia supernova delay-time distribution observations).
- Nomoto, K., Kobayashi, C., & Tominaga, N. (2013), ARA&A, 51, 457
  (core-collapse and Type Ia supernova iron nucleosynthesis yields).
- Madau, P., & Dickinson, M. (2014), ARA&A, 52, 415, Section 3.2
  (cosmic star-formation rate density and IMF-dependent :math:`k_{\\mathrm{CC}}`).
- Maoz, D., Mannucci, F., & Nelemans, G. (2014), ARA&A, 52, 107, Section 3.4
  (canonical :math:`t^{-1.1}` power-law SN Ia DTD and Hubble-time yield).
"""

from __future__ import annotations

from dataclasses import dataclass
import math
from typing import Any

__all__ = [
    "GYR_TO_YR",
    "K_CC_KROUPA_CHABRIER_PER_MSUN",
    "K_CC_SALPETER_PER_MSUN",
    "MAOZ14_DTD_NORM_1GYR",
    "MAOZ14_DTD_SLOPE_S",
    "MAOZ14_DTD_T_MIN_GYR",
    "SCANNAPIECO05_A_YR_INV_MSUN_INV",
    "SCANNAPIECO05_B_MSUN_INV",
    "SNU_CENTURY_YR",
    "SNU_NORM_UNITS",
    "YIELD_FE_CCSN_MSUN",
    "YIELD_FE_SNIA_MSUN",
    "GalaxySupernovaBudget",
    "SNIaDelayTimeModel",
    "galaxy_supernova_budget",
    "scannapieco05_snia_ab_rate_yr_inv",
    "sn_iron_production_rate_msun_yr",
    "snia_cumulative_yield_per_msun",
    "snia_dtd_rate_yr_inv_msun_inv",
    "snu_rate_from_yr_inv",
    "snum_rate_from_yr_inv",
    "volumetric_ccsn_rate_yr_mpc3",
]

#: Number of years per gigayear.
GYR_TO_YR: float = 1.0e9

#: Maoz, Mannucci & Nelemans (2014) canonical SN Ia DTD amplitude at 1 Gyr
#: in :math:`\mathrm{yr}^{-1}\,M_\odot^{-1}`.
MAOZ14_DTD_NORM_1GYR: float = 4.0e-13

#: Maoz, Mannucci & Nelemans (2014) canonical power-law DTD slope :math:`s`
#: in :math:`\Psi(t) \propto t^{-s}`.
MAOZ14_DTD_SLOPE_S: float = 1.1

#: Canonical minimum SN Ia delay time :math:`t_{\min}` in Gyr (~40 Myr,
#: main-sequence lifetime of an :math:`\sim 8\,M_\odot` star).
MAOZ14_DTD_T_MIN_GYR: float = 0.04

#: Scannapieco & Bildsten (2005) delayed-channel coefficient :math:`A`
#: in :math:`\mathrm{yr}^{-1}\,M_\odot^{-1}`.
SCANNAPIECO05_A_YR_INV_MSUN_INV: float = 4.4e-14

#: Scannapieco & Bildsten (2005) prompt-channel coefficient :math:`B`
#: in :math:`M_\odot^{-1}`.
SCANNAPIECO05_B_MSUN_INV: float = 2.6e-3

#: Core-collapse SN number per unit stellar mass formed for a Kroupa (2001) /
#: Chabrier (2003) IMF in :math:`M_\odot^{-1}` (Madau & Dickinson 2014).
K_CC_KROUPA_CHABRIER_PER_MSUN: float = 0.010

#: Core-collapse SN number per unit stellar mass formed for a Salpeter (1955)
#: IMF in :math:`M_\odot^{-1}` (Madau & Dickinson 2014).
K_CC_SALPETER_PER_MSUN: float = 0.0068

#: Reference time interval for SNu / SNuM definitions (100 yr = 1 century).
SNU_CENTURY_YR: float = 100.0

#: Reference luminosity or stellar-mass normalization for SNu / SNuM
#: (:math:`10^{10}\,L_{B,\odot}` or :math:`10^{10}\,M_\odot`).
SNU_NORM_UNITS: float = 1.0e10

#: Typical core-collapse SN iron yield :math:`y_{\mathrm{Fe,CC}}` in :math:`M_\odot`.
YIELD_FE_CCSN_MSUN: float = 0.07

#: Typical Type Ia SN iron yield :math:`y_{\mathrm{Fe,Ia}}` in :math:`M_\odot`.
YIELD_FE_SNIA_MSUN: float = 0.70

_SLOPE_POLE_TOL: float = 1.0e-7


def _is_bool_like(value: Any) -> bool:
    return isinstance(value, bool) or type(value).__name__ == "bool_"


def _require_finite_float(value: Any, name: str) -> float:
    if _is_bool_like(value) or not isinstance(value, (int, float)):
        raise ValueError(f"{name} must be a finite real number, got {type(value).__name__}")
    out = float(value)
    if not math.isfinite(out):
        raise ValueError(f"{name} must be finite, got {value!r}")
    return out


def _validate_positive(value: Any, name: str) -> float:
    out = _require_finite_float(value, name)
    if out <= 0.0:
        raise ValueError(f"{name} must be strictly positive, got {value!r}")
    return out


def _validate_non_negative(value: Any, name: str) -> float:
    out = _require_finite_float(value, name)
    if out < 0.0:
        raise ValueError(f"{name} must be non-negative, got {value!r}")
    return out


def _pow_checked(base: float, exponent: float, quantity: str) -> float:
    try:
        out = math.pow(base, exponent)
    except (OverflowError, ValueError) as exc:
        raise ValueError(f"{quantity} failed for base={base!r}, exponent={exponent!r}") from exc
    if not math.isfinite(out):
        raise ValueError(f"{quantity} is non-finite for base={base!r}, exponent={exponent!r}")
    return out


@dataclass(frozen=True)
class SNIaDelayTimeModel:
    """Parameterized Maoz, Mannucci & Nelemans (2014) power-law Type Ia SN DTD.

    Attributes
    ----------
    norm_1gyr : float
        DTD amplitude :math:`\\Psi_1` at :math:`t = 1\\,\\mathrm{Gyr}` in
        :math:`\\mathrm{yr}^{-1}\\,M_\\odot^{-1}`.
    slope_s : float
        Power-law decay slope :math:`s` in :math:`\\Psi(t) = \\Psi_1 (t / 1\\,\\mathrm{Gyr})^{-s}`.
    t_min_gyr : float
        Minimum delay time :math:`t_{\\min}` in Gyr below which the SN Ia rate
        is identically zero.
    """

    norm_1gyr: float = MAOZ14_DTD_NORM_1GYR
    slope_s: float = MAOZ14_DTD_SLOPE_S
    t_min_gyr: float = MAOZ14_DTD_T_MIN_GYR

    def __post_init__(self) -> None:
        _validate_positive(self.norm_1gyr, "norm_1gyr")
        _require_finite_float(self.slope_s, "slope_s")
        _validate_positive(self.t_min_gyr, "t_min_gyr")

    def rate_yr_inv_msun_inv(self, age_gyr: float) -> float:
        """Evaluate :math:`\\Psi(t)` at stellar population age ``age_gyr``."""
        return snia_dtd_rate_yr_inv_msun_inv(
            age_gyr,
            norm_1gyr=self.norm_1gyr,
            slope_s=self.slope_s,
            t_min_gyr=self.t_min_gyr,
        )

    def cumulative_yield_per_msun(self, t_max_gyr: float) -> float:
        """Evaluate cumulative SN Ia yield :math:`N_{\\mathrm{Ia}}(< t_{\\max})`."""
        return snia_cumulative_yield_per_msun(
            t_max_gyr,
            norm_1gyr=self.norm_1gyr,
            slope_s=self.slope_s,
            t_min_gyr=self.t_min_gyr,
        )


@dataclass(frozen=True)
class GalaxySupernovaBudget:
    """Decomposed galaxy supernova rate and iron injection budget.

    Attributes
    ----------
    m_star_msun : float
        Galaxy stellar mass in :math:`M_\\odot`.
    sfr_msun_yr : float
        Galaxy star-formation rate in :math:`M_\\odot\\,\\mathrm{yr}^{-1}`.
    rate_snia_delayed_yr_inv : float
        Delayed (stellar-mass) SN Ia rate :math:`A M_\\star` in :math:`\\mathrm{yr}^{-1}`.
    rate_snia_prompt_yr_inv : float
        Prompt (SFR) SN Ia rate :math:`B\\,\\mathrm{SFR}` in :math:`\\mathrm{yr}^{-1}`.
    rate_snia_total_yr_inv : float
        Total SN Ia rate :math:`A M_\\star + B\\,\\mathrm{SFR}` in :math:`\\mathrm{yr}^{-1}`.
    rate_ccsn_yr_inv : float
        Core-collapse SN rate :math:`k_{\\mathrm{CC}}\\,\\mathrm{SFR}` in :math:`\\mathrm{yr}^{-1}`.
    rate_total_yr_inv : float
        Combined SN Ia + CCSN rate in :math:`\\mathrm{yr}^{-1}`.
    snia_prompt_fraction : float
        Fractional prompt SN Ia contribution :math:`R_{\\mathrm{Ia,prompt}} / R_{\\mathrm{Ia}}`
        in :math:`[0, 1]` (0.0 when :math:`R_{\\mathrm{Ia}} = 0`).
    snia_to_ccsn_ratio : float | None
        Ratio :math:`R_{\\mathrm{Ia}} / R_{\\mathrm{CCSN}}`, or ``None`` when
        :math:`R_{\\mathrm{CCSN}} = 0`.
    snum_snia : float | None
        SN Ia rate in SNuM (per century per :math:`10^{10}\\,M_\\odot`), or
        ``None`` when :math:`M_\\star = 0`.
    snum_ccsn : float | None
        CCSN rate in SNuM (per century per :math:`10^{10}\\,M_\\odot`), or
        ``None`` when :math:`M_\\star = 0`.
    iron_rate_ccsn_msun_yr : float
        Iron mass injection rate from CCSNe in :math:`M_\\odot\\,\\mathrm{yr}^{-1}`.
    iron_rate_snia_msun_yr : float
        Iron mass injection rate from SNe Ia in :math:`M_\\odot\\,\\mathrm{yr}^{-1}`.
    iron_rate_total_msun_yr : float
        Combined CCSN + SN Ia iron injection rate in :math:`M_\\odot\\,\\mathrm{yr}^{-1}`.
    iron_snia_fraction : float
        Fractional iron contribution from SNe Ia in :math:`[0, 1]`
        (0.0 when total iron production rate is zero).
    """

    m_star_msun: float
    sfr_msun_yr: float
    rate_snia_delayed_yr_inv: float
    rate_snia_prompt_yr_inv: float
    rate_snia_total_yr_inv: float
    rate_ccsn_yr_inv: float
    rate_total_yr_inv: float
    snia_prompt_fraction: float
    snia_to_ccsn_ratio: float | None
    snum_snia: float | None
    snum_ccsn: float | None
    iron_rate_ccsn_msun_yr: float
    iron_rate_snia_msun_yr: float
    iron_rate_total_msun_yr: float
    iron_snia_fraction: float

    def __post_init__(self) -> None:
        _validate_non_negative(self.m_star_msun, "m_star_msun")
        _validate_non_negative(self.sfr_msun_yr, "sfr_msun_yr")
        _validate_non_negative(self.rate_snia_delayed_yr_inv, "rate_snia_delayed_yr_inv")
        _validate_non_negative(self.rate_snia_prompt_yr_inv, "rate_snia_prompt_yr_inv")
        _validate_non_negative(self.rate_snia_total_yr_inv, "rate_snia_total_yr_inv")
        _validate_non_negative(self.rate_ccsn_yr_inv, "rate_ccsn_yr_inv")
        _validate_non_negative(self.rate_total_yr_inv, "rate_total_yr_inv")
        prompt_frac = _require_finite_float(self.snia_prompt_fraction, "snia_prompt_fraction")
        if prompt_frac < 0.0 or prompt_frac > 1.0:
            raise ValueError(f"snia_prompt_fraction must lie in [0, 1], got {self.snia_prompt_fraction!r}")
        if self.snia_to_ccsn_ratio is not None:
            _validate_non_negative(self.snia_to_ccsn_ratio, "snia_to_ccsn_ratio")
        if self.snum_snia is not None:
            _validate_non_negative(self.snum_snia, "snum_snia")
        if self.snum_ccsn is not None:
            _validate_non_negative(self.snum_ccsn, "snum_ccsn")
        _validate_non_negative(self.iron_rate_ccsn_msun_yr, "iron_rate_ccsn_msun_yr")
        _validate_non_negative(self.iron_rate_snia_msun_yr, "iron_rate_snia_msun_yr")
        _validate_non_negative(self.iron_rate_total_msun_yr, "iron_rate_total_msun_yr")
        fe_frac = _require_finite_float(self.iron_snia_fraction, "iron_snia_fraction")
        if fe_frac < 0.0 or fe_frac > 1.0:
            raise ValueError(f"iron_snia_fraction must lie in [0, 1], got {self.iron_snia_fraction!r}")


def snia_dtd_rate_yr_inv_msun_inv(
    age_gyr: float,
    *,
    norm_1gyr: float = MAOZ14_DTD_NORM_1GYR,
    slope_s: float = MAOZ14_DTD_SLOPE_S,
    t_min_gyr: float = MAOZ14_DTD_T_MIN_GYR,
) -> float:
    """Maoz, Mannucci & Nelemans (2014) power-law SN Ia delay-time distribution.

    Evaluates the specific SN Ia rate per unit initial stellar mass formed for
    a simple stellar population of age :math:`t`:

    .. math::

        \\Psi(t) = \\begin{cases}
            0, & 0 \\le t < t_{\\min}, \\\\
            \\Psi_1 \\left(\\dfrac{t}{1\\,\\mathrm{Gyr}}\\right)^{-s}, & t \\ge t_{\\min}.
        \\end{cases}

    Parameters
    ----------
    age_gyr : float
        Stellar population age :math:`t` in Gyr (:math:`t \\ge 0`).
    norm_1gyr : float, optional
        DTD normalization :math:`\\Psi_1` at :math:`t = 1\\,\\mathrm{Gyr}` in
        :math:`\\mathrm{yr}^{-1}\\,M_\\odot^{-1}` (default ``4.0e-13``;
        Maoz & Mannucci 2012; Maoz, Mannucci & Nelemans 2014).
    slope_s : float, optional
        Power-law decay slope :math:`s` (default ``1.1``).
    t_min_gyr : float, optional
        Minimum delay time :math:`t_{\\min}` in Gyr (default ``0.04``, i.e. 40 Myr).

    Returns
    -------
    float
        SN Ia DTD rate :math:`\\Psi(t)` in :math:`\\mathrm{yr}^{-1}\\,M_\\odot^{-1}`.
    """
    age = _validate_non_negative(age_gyr, "age_gyr")
    norm = _validate_positive(norm_1gyr, "norm_1gyr")
    slope = _require_finite_float(slope_s, "slope_s")
    t_min = _validate_positive(t_min_gyr, "t_min_gyr")

    if age < t_min:
        return 0.0
    if age == 1.0:
        return norm
    out = norm * _pow_checked(age, -slope, "snia_dtd_rate_yr_inv_msun_inv")
    if not math.isfinite(out):
        raise ValueError("snia_dtd_rate_yr_inv_msun_inv overflowed to a non-finite value")
    return out


def snia_cumulative_yield_per_msun(
    t_max_gyr: float,
    *,
    norm_1gyr: float = MAOZ14_DTD_NORM_1GYR,
    slope_s: float = MAOZ14_DTD_SLOPE_S,
    t_min_gyr: float = MAOZ14_DTD_T_MIN_GYR,
) -> float:
    """Exact analytical cumulative Type Ia SN yield per unit stellar mass formed.

    Computes the time-integrated number of SNe Ia produced per solar mass of
    formed stars between :math:`t_{\\min}` and :math:`t_{\\max}`:

    .. math::

        N_{\\mathrm{Ia}}(< t_{\\max}) = 10^9 \\int_{t_{\\min}}^{t_{\\max}} \\Psi(t)\\,dt
        = 10^9\\,\\Psi_1 \\begin{cases}
            \\ln(t_{\\max} / t_{\\min}), & s = 1, \\\\
            \\dfrac{t_{\\max}^{1-s} - t_{\\min}^{1-s}}{1 - s}, & s \\neq 1.
        \\end{cases}

    Near the :math:`s = 1` logarithmic pole (:math:`|s - 1| < 10^{-7}`), the
    integral is evaluated via ``math.expm1`` as
    :math:`t_{\\min}^{1-s}\\,\\mathrm{expm1}((1-s)\\ln(t_{\\max}/t_{\\min})) / (1-s)`
    to preserve full floating-point accuracy without catastrophic cancellation.

    Parameters
    ----------
    t_max_gyr : float
        Upper integration age :math:`t_{\\max}` in Gyr (:math:`t_{\\max} \\ge 0`).
        Returns ``0.0`` when :math:`t_{\\max} \\le t_{\\min}`.
    norm_1gyr : float, optional
        DTD amplitude :math:`\\Psi_1` at :math:`t = 1\\,\\mathrm{Gyr}` in
        :math:`\\mathrm{yr}^{-1}\\,M_\\odot^{-1}` (default ``4.0e-13``).
    slope_s : float, optional
        Power-law decay slope :math:`s` (default ``1.1``).
    t_min_gyr : float, optional
        Minimum delay time :math:`t_{\\min}` in Gyr (default ``0.04``).

    Returns
    -------
    float
        Cumulative SN Ia number per solar mass formed (:math:`M_\\odot^{-1}`).
    """
    t_max = _validate_non_negative(t_max_gyr, "t_max_gyr")
    norm = _validate_positive(norm_1gyr, "norm_1gyr")
    slope = _require_finite_float(slope_s, "slope_s")
    t_min = _validate_positive(t_min_gyr, "t_min_gyr")

    if t_max <= t_min:
        return 0.0

    alpha = 1.0 - slope
    if alpha == 0.0:
        integral_gyr = math.log(t_max / t_min)
    elif abs(alpha) < _SLOPE_POLE_TOL:
        log_ratio = math.log(t_max / t_min)
        t_min_pow = _pow_checked(t_min, alpha, "snia_cumulative_yield_per_msun")
        integral_gyr = t_min_pow * (math.expm1(alpha * log_ratio) / alpha)
    else:
        t_max_pow = _pow_checked(t_max, alpha, "snia_cumulative_yield_per_msun")
        t_min_pow = _pow_checked(t_min, alpha, "snia_cumulative_yield_per_msun")
        integral_gyr = (t_max_pow - t_min_pow) / alpha

    out = GYR_TO_YR * norm * integral_gyr
    if not math.isfinite(out):
        raise ValueError("snia_cumulative_yield_per_msun overflowed to a non-finite value")
    return out


def scannapieco05_snia_ab_rate_yr_inv(
    m_star_msun: float,
    sfr_msun_yr: float,
    *,
    a_coeff_yr_inv_msun_inv: float = SCANNAPIECO05_A_YR_INV_MSUN_INV,
    b_coeff_msun_inv: float = SCANNAPIECO05_B_MSUN_INV,
) -> float:
    """Scannapieco & Bildsten (2005) two-component :math:`A + B` galaxy SN Ia rate.

    Computes the total Type Ia supernova rate as the sum of an old stellar-mass
    (delayed) component and a star-formation-rate (prompt) component:

    .. math::

        R_{\\mathrm{Ia}} = A M_\\star + B\\,\\mathrm{SFR}

    Parameters
    ----------
    m_star_msun : float
        Galaxy stellar mass :math:`M_\\star` in :math:`M_\\odot` (:math:`\\ge 0`).
    sfr_msun_yr : float
        Galaxy star-formation rate in :math:`M_\\odot\\,\\mathrm{yr}^{-1}` (:math:`\\ge 0`).
    a_coeff_yr_inv_msun_inv : float, optional
        Delayed-channel coefficient :math:`A` in :math:`\\mathrm{yr}^{-1}\\,M_\\odot^{-1}`
        (default ``4.4e-14``; Scannapieco & Bildsten 2005).
    b_coeff_msun_inv : float, optional
        Prompt-channel coefficient :math:`B` in :math:`M_\\odot^{-1}`
        (default ``2.6e-3``; Scannapieco & Bildsten 2005).

    Returns
    -------
    float
        Total galaxy SN Ia rate :math:`R_{\\mathrm{Ia}}` in :math:`\\mathrm{yr}^{-1}`.
    """
    m_star = _validate_non_negative(m_star_msun, "m_star_msun")
    sfr = _validate_non_negative(sfr_msun_yr, "sfr_msun_yr")
    a_coeff = _validate_non_negative(a_coeff_yr_inv_msun_inv, "a_coeff_yr_inv_msun_inv")
    b_coeff = _validate_non_negative(b_coeff_msun_inv, "b_coeff_msun_inv")

    out = a_coeff * m_star + b_coeff * sfr
    if not math.isfinite(out):
        raise ValueError("scannapieco05_snia_ab_rate_yr_inv overflowed to a non-finite value")
    return out


def volumetric_ccsn_rate_yr_mpc3(
    sfrd_msun_yr_mpc3: float,
    *,
    k_cc_per_msun: float = K_CC_KROUPA_CHABRIER_PER_MSUN,
) -> float:
    """Volumetric core-collapse supernova rate from cosmic SFRD (Madau & Dickinson 2014).

    .. math::

        R_{\\mathrm{CCSN}}(z) = k_{\\mathrm{CC}}\\,\\psi(z)

    Parameters
    ----------
    sfrd_msun_yr_mpc3 : float
        Comoving star-formation rate density :math:`\\psi(z)` in
        :math:`M_\\odot\\,\\mathrm{yr}^{-1}\\,\\mathrm{Mpc}^{-3}` (:math:`\\ge 0`).
    k_cc_per_msun : float, optional
        IMF-dependent number of core-collapse supernovae per unit stellar mass
        formed in :math:`M_\\odot^{-1}` (default ``0.010`` for Kroupa/Chabrier
        IMF; use ``0.0068`` for a Salpeter IMF; Madau & Dickinson 2014).

    Returns
    -------
    float
        Volumetric CCSN rate :math:`R_{\\mathrm{CCSN}}` in
        :math:`\\mathrm{yr}^{-1}\\,\\mathrm{Mpc}^{-3}`.
    """
    sfrd = _validate_non_negative(sfrd_msun_yr_mpc3, "sfrd_msun_yr_mpc3")
    k_cc = _validate_positive(k_cc_per_msun, "k_cc_per_msun")

    out = k_cc * sfrd
    if not math.isfinite(out):
        raise ValueError("volumetric_ccsn_rate_yr_mpc3 overflowed to a non-finite value")
    return out


def snu_rate_from_yr_inv(rate_yr_inv: float, l_b_lsun: float) -> float:
    """Convert an absolute SN rate into classic Supernova Units (SNu).

    One SNu corresponds to 1 supernova per 100 yr per :math:`10^{10}\\,L_{B,\\odot}`
    (Cappellaro et al. 1999):

    .. math::

        \\mathrm{SNu} = \\frac{R\\,(\\mathrm{yr}^{-1}) \\times 100\\,\\mathrm{yr}}
                              {L_B / (10^{10}\\,L_{B,\\odot})}

    Parameters
    ----------
    rate_yr_inv : float
        Supernova rate in :math:`\\mathrm{yr}^{-1}` (:math:`\\ge 0`).
    l_b_lsun : float
        Galaxy B-band luminosity :math:`L_B` in :math:`L_{B,\\odot}` (:math:`> 0`).

    Returns
    -------
    float
        Luminosity-normalized supernova rate in SNu.
    """
    rate = _validate_non_negative(rate_yr_inv, "rate_yr_inv")
    l_b = _validate_positive(l_b_lsun, "l_b_lsun")

    out = (rate * SNU_CENTURY_YR) * (SNU_NORM_UNITS / l_b)
    if not math.isfinite(out):
        raise ValueError("snu_rate_from_yr_inv overflowed to a non-finite value")
    return out


def snum_rate_from_yr_inv(rate_yr_inv: float, m_star_msun: float) -> float:
    """Convert an absolute SN rate into mass-normalized Supernova Units (SNuM).

    One SNuM corresponds to 1 supernova per 100 yr per :math:`10^{10}\\,M_\\odot`
    of stellar mass (Mannucci et al. 2005):

    .. math::

        \\mathrm{SNuM} = \\frac{R\\,(\\mathrm{yr}^{-1}) \\times 100\\,\\mathrm{yr}}
                               {M_\\star / (10^{10}\\,M_\\odot)}

    Parameters
    ----------
    rate_yr_inv : float
        Supernova rate in :math:`\\mathrm{yr}^{-1}` (:math:`\\ge 0`).
    m_star_msun : float
        Galaxy stellar mass :math:`M_\\star` in :math:`M_\\odot` (:math:`> 0`).

    Returns
    -------
    float
        Mass-normalized supernova rate in SNuM.
    """
    rate = _validate_non_negative(rate_yr_inv, "rate_yr_inv")
    m_star = _validate_positive(m_star_msun, "m_star_msun")

    out = (rate * SNU_CENTURY_YR) * (SNU_NORM_UNITS / m_star)
    if not math.isfinite(out):
        raise ValueError("snum_rate_from_yr_inv overflowed to a non-finite value")
    return out


def sn_iron_production_rate_msun_yr(
    rate_ccsn_yr_inv: float,
    rate_snia_yr_inv: float,
    *,
    y_fe_ccsn_msun: float = YIELD_FE_CCSN_MSUN,
    y_fe_snia_msun: float = YIELD_FE_SNIA_MSUN,
) -> float:
    """Combined iron mass injection rate from core-collapse and Type Ia supernovae.

    .. math::

        \\dot{M}_{\\mathrm{Fe}} = y_{\\mathrm{Fe,CC}} R_{\\mathrm{CC}}
                                + y_{\\mathrm{Fe,Ia}} R_{\\mathrm{Ia}}

    Parameters
    ----------
    rate_ccsn_yr_inv : float
        Core-collapse supernova rate :math:`R_{\\mathrm{CC}}` in
        :math:`\\mathrm{yr}^{-1}` (:math:`\\ge 0`).
    rate_snia_yr_inv : float
        Type Ia supernova rate :math:`R_{\\mathrm{Ia}}` in
        :math:`\\mathrm{yr}^{-1}` (:math:`\\ge 0`).
    y_fe_ccsn_msun : float, optional
        Mean iron yield per CCSN in :math:`M_\\odot` (default ``0.07``;
        Nomoto et al. 2013).
    y_fe_snia_msun : float, optional
        Mean iron yield per SN Ia in :math:`M_\\odot` (default ``0.70``;
        Nomoto et al. 2013).

    Returns
    -------
    float
        Combined iron mass injection rate :math:`\\dot{M}_{\\mathrm{Fe}}` in
        :math:`M_\\odot\\,\\mathrm{yr}^{-1}`.
    """
    r_cc = _validate_non_negative(rate_ccsn_yr_inv, "rate_ccsn_yr_inv")
    r_ia = _validate_non_negative(rate_snia_yr_inv, "rate_snia_yr_inv")
    y_cc = _validate_non_negative(y_fe_ccsn_msun, "y_fe_ccsn_msun")
    y_ia = _validate_non_negative(y_fe_snia_msun, "y_fe_snia_msun")

    out = y_cc * r_cc + y_ia * r_ia
    if not math.isfinite(out):
        raise ValueError("sn_iron_production_rate_msun_yr overflowed to a non-finite value")
    return out


def galaxy_supernova_budget(
    m_star_msun: float,
    sfr_msun_yr: float,
    *,
    a_coeff_yr_inv_msun_inv: float = SCANNAPIECO05_A_YR_INV_MSUN_INV,
    b_coeff_msun_inv: float = SCANNAPIECO05_B_MSUN_INV,
    k_cc_per_msun: float = K_CC_KROUPA_CHABRIER_PER_MSUN,
    y_fe_ccsn_msun: float = YIELD_FE_CCSN_MSUN,
    y_fe_snia_msun: float = YIELD_FE_SNIA_MSUN,
) -> GalaxySupernovaBudget:
    """Compute a complete galaxy SN Ia + CCSN rate and iron injection budget.

    Combines the Scannapieco & Bildsten (2005) :math:`A + B` SN Ia model, the
    IMF-scaled CCSN rate :math:`R_{\\mathrm{CC}} = k_{\\mathrm{CC}}\\,\\mathrm{SFR}`,
    Mannucci et al. (2005) SNuM normalizations, and combined iron yields into a
    single immutable :class:`GalaxySupernovaBudget` record.

    Parameters
    ----------
    m_star_msun : float
        Galaxy stellar mass in :math:`M_\\odot` (:math:`\\ge 0`).
    sfr_msun_yr : float
        Galaxy star-formation rate in :math:`M_\\odot\\,\\mathrm{yr}^{-1}` (:math:`\\ge 0`).
    a_coeff_yr_inv_msun_inv : float, optional
        Delayed SN Ia coefficient :math:`A` in :math:`\\mathrm{yr}^{-1}\\,M_\\odot^{-1}`.
    b_coeff_msun_inv : float, optional
        Prompt SN Ia coefficient :math:`B` in :math:`M_\\odot^{-1}`.
    k_cc_per_msun : float, optional
        CCSN efficiency :math:`k_{\\mathrm{CC}}` in :math:`M_\\odot^{-1}`.
    y_fe_ccsn_msun : float, optional
        Iron yield per CCSN in :math:`M_\\odot`.
    y_fe_snia_msun : float, optional
        Iron yield per SN Ia in :math:`M_\\odot`.

    Returns
    -------
    GalaxySupernovaBudget
        Decomposed SN rate and iron production summary.
    """
    m_star = _validate_non_negative(m_star_msun, "m_star_msun")
    sfr = _validate_non_negative(sfr_msun_yr, "sfr_msun_yr")
    a_coeff = _validate_non_negative(a_coeff_yr_inv_msun_inv, "a_coeff_yr_inv_msun_inv")
    b_coeff = _validate_non_negative(b_coeff_msun_inv, "b_coeff_msun_inv")
    k_cc = _validate_positive(k_cc_per_msun, "k_cc_per_msun")
    y_cc = _validate_non_negative(y_fe_ccsn_msun, "y_fe_ccsn_msun")
    y_ia = _validate_non_negative(y_fe_snia_msun, "y_fe_snia_msun")

    rate_delayed = scannapieco05_snia_ab_rate_yr_inv(
        m_star,
        0.0,
        a_coeff_yr_inv_msun_inv=a_coeff,
        b_coeff_msun_inv=b_coeff,
    )
    rate_prompt = scannapieco05_snia_ab_rate_yr_inv(
        0.0,
        sfr,
        a_coeff_yr_inv_msun_inv=a_coeff,
        b_coeff_msun_inv=b_coeff,
    )
    rate_snia = scannapieco05_snia_ab_rate_yr_inv(
        m_star,
        sfr,
        a_coeff_yr_inv_msun_inv=a_coeff,
        b_coeff_msun_inv=b_coeff,
    )
    rate_ccsn = volumetric_ccsn_rate_yr_mpc3(sfr, k_cc_per_msun=k_cc)
    rate_total = rate_snia + rate_ccsn

    prompt_fraction = (rate_prompt / rate_snia) if rate_snia > 0.0 else 0.0
    snia_to_ccsn = (rate_snia / rate_ccsn) if rate_ccsn > 0.0 else None

    snum_ia = snum_rate_from_yr_inv(rate_snia, m_star) if m_star > 0.0 else None
    snum_cc = snum_rate_from_yr_inv(rate_ccsn, m_star) if m_star > 0.0 else None

    fe_ccsn = sn_iron_production_rate_msun_yr(
        rate_ccsn,
        0.0,
        y_fe_ccsn_msun=y_cc,
        y_fe_snia_msun=y_ia,
    )
    fe_snia = sn_iron_production_rate_msun_yr(
        0.0,
        rate_snia,
        y_fe_ccsn_msun=y_cc,
        y_fe_snia_msun=y_ia,
    )
    fe_total = sn_iron_production_rate_msun_yr(
        rate_ccsn,
        rate_snia,
        y_fe_ccsn_msun=y_cc,
        y_fe_snia_msun=y_ia,
    )
    fe_snia_fraction = (fe_snia / fe_total) if fe_total > 0.0 else 0.0

    return GalaxySupernovaBudget(
        m_star_msun=m_star,
        sfr_msun_yr=sfr,
        rate_snia_delayed_yr_inv=rate_delayed,
        rate_snia_prompt_yr_inv=rate_prompt,
        rate_snia_total_yr_inv=rate_snia,
        rate_ccsn_yr_inv=rate_ccsn,
        rate_total_yr_inv=rate_total,
        snia_prompt_fraction=prompt_fraction,
        snia_to_ccsn_ratio=snia_to_ccsn,
        snum_snia=snum_ia,
        snum_ccsn=snum_cc,
        iron_rate_ccsn_msun_yr=fe_ccsn,
        iron_rate_snia_msun_yr=fe_snia,
        iron_rate_total_msun_yr=fe_total,
        iron_snia_fraction=fe_snia_fraction,
    )
