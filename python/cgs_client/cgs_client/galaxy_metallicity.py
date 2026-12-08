"""Pure-Python galaxy Mass-Metallicity Relation (MZR) & Fundamental Metallicity Relation (FMR).

Zero-dependency, offline utilities implementing canonical extragalactic gas-phase
oxygen abundance scaling relations and solar-metallicity conversions without
requiring ``astropy``, ``numpy``, or ``scipy``:

- **Asplund et al. (2009)**, ARA&A, 47, 481, Table 1: solar photospheric oxygen
  abundance :math:`12 + \\log_{10}(\\mathrm{O/H})_\\odot = 8.69` for exact
  round-trip conversions between :math:`12 + \\log_{10}(\\mathrm{O/H})` and
  :math:`Z / Z_\\odot`.
- **Tremonti et al. (2004)**, ApJ, 613, 898, Eq. 3: SDSS local-universe
  mass-metallicity quadratic polynomial over
  :math:`\\log_{10}(M_\\star / M_\\odot) \\in [8.5, 11.5]`.
- **Andrews & Martini (2013)**, ApJ, 765, 140, Eq. 5 & Table 4: direct-method
  (:math:`T_e`) stacked SDSS asymptotic mass-metallicity relation.
- **Zahid et al. (2014)**, ApJ, 791, 130, Eqs. 5 & 7: universal
  redshift-evolving mass-metallicity relation with evolving turnover mass
  :math:`M_0(z)` and saturation metallicity :math:`Z_0`.
- **Mannucci et al. (2010)**, MNRAS, 408, 2115, Eqs. 4 & 5: Fundamental
  Metallicity Relation (FMR) relating gas-phase metallicity to stellar mass
  and star-formation rate, plus the :math:`\\mu_\\alpha` projection parameter.
"""

from __future__ import annotations

import math
from dataclasses import dataclass
from typing import Any

__all__ = [
    "ANDREWS_MARTINI13_GAMMA",
    "ANDREWS_MARTINI13_LOG_M_TO_MSUN",
    "ANDREWS_MARTINI13_M_TO_MSUN",
    "ANDREWS_MARTINI13_Z_ASM",
    "ASPLUND09_SOLAR_OH12",
    "MANNUCCI10_ALPHA_DEFAULT",
    "MANNUCCI10_C0",
    "MANNUCCI10_C_M",
    "MANNUCCI10_C_M2",
    "MANNUCCI10_C_MS",
    "MANNUCCI10_C_S",
    "MANNUCCI10_C_S2",
    "SUPPORTED_METALLICITY_RELATIONS",
    "TREMONTI04_C0",
    "TREMONTI04_C1",
    "TREMONTI04_C2",
    "TREMONTI04_LOG_MSTAR_MAX",
    "TREMONTI04_LOG_MSTAR_MIN",
    "TREMONTI04_MSTAR_MAX_MSUN",
    "TREMONTI04_MSTAR_MIN_MSUN",
    "ZAHID14_GAMMA",
    "ZAHID14_LOG_M0_Z0",
    "ZAHID14_M0_Z_SLOPE",
    "ZAHID14_Z0",
    "FMRProjection",
    "GalaxyMetallicityResult",
    "andrews_martini13_mzr_oh12",
    "evaluate_galaxy_metallicity",
    "evaluate_mannucci10_fmr",
    "mannucci10_fmr_mu",
    "mannucci10_fmr_oh12",
    "oh12_to_z_solar",
    "tremonti04_mzr_oh12",
    "z_solar_to_oh12",
    "zahid14_mzr_oh12",
    "zahid14_turnover_mass_msun",
]

#: Natural logarithm of 10.
_LN10: float = math.log(10.0)

#: Threshold on ln((M_star / M_0)^gamma) above which exp(-ratio) underflows to 0.
_ZAHID_SATURATION_LN_RATIO: float = 50.0

#: Threshold on ln((M_star / M_0)^gamma) below which 1 - exp(-ratio) == ratio in float64.
_ZAHID_ASYMPTOTIC_LN_RATIO: float = -40.0

#: Asplund et al. (2009, ARA&A, 47, 481, Table 1) solar oxygen abundance 12 + log10(O/H)_sun.
ASPLUND09_SOLAR_OH12: float = 8.69

#: Tremonti et al. (2004, ApJ, 613, 898, Eq. 3) polynomial coefficients.
TREMONTI04_C0: float = -1.492
TREMONTI04_C1: float = 1.847
TREMONTI04_C2: float = -0.08026

#: Valid stellar-mass domain for Tremonti et al. (2004, Eq. 3): log10(M_star / M_sun) in [8.5, 11.5].
TREMONTI04_LOG_MSTAR_MIN: float = 8.5
TREMONTI04_LOG_MSTAR_MAX: float = 11.5
TREMONTI04_MSTAR_MIN_MSUN: float = 10.0**TREMONTI04_LOG_MSTAR_MIN
TREMONTI04_MSTAR_MAX_MSUN: float = 10.0**TREMONTI04_LOG_MSTAR_MAX

#: Andrews & Martini (2013, ApJ, 765, 140, Table 4) direct-T_e MZR parameters.
ANDREWS_MARTINI13_Z_ASM: float = 8.798
ANDREWS_MARTINI13_LOG_M_TO_MSUN: float = 8.901
ANDREWS_MARTINI13_M_TO_MSUN: float = 10.0**ANDREWS_MARTINI13_LOG_M_TO_MSUN
ANDREWS_MARTINI13_GAMMA: float = 0.640

#: Zahid et al. (2014, ApJ, 791, 130, Eqs. 5 & 7) universal MZR parameters.
ZAHID14_Z0: float = 9.102
ZAHID14_GAMMA: float = 0.513
ZAHID14_LOG_M0_Z0: float = 9.138
ZAHID14_M0_Z_SLOPE: float = 2.64

#: Mannucci et al. (2010, MNRAS, 408, 2115, Eqs. 4 & 5) FMR parameters.
MANNUCCI10_ALPHA_DEFAULT: float = 0.32
MANNUCCI10_C0: float = 8.90
MANNUCCI10_C_M: float = 0.37
MANNUCCI10_C_S: float = -0.14
MANNUCCI10_C_M2: float = -0.19
MANNUCCI10_C_MS: float = 0.12
MANNUCCI10_C_S2: float = -0.054

#: Supported relation identifiers for :func:`evaluate_galaxy_metallicity`.
SUPPORTED_METALLICITY_RELATIONS: tuple[str, ...] = (
    "tremonti04",
    "andrews_martini13",
    "zahid14",
    "mannucci10",
)


# ---------------------------------------------------------------------------
# Strict numeric validation helpers
# ---------------------------------------------------------------------------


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


def _pow10_checked(log10_value: float, quantity: str) -> float:
    try:
        out = math.pow(10.0, log10_value)
    except OverflowError as exc:
        raise ValueError(f"{quantity} overflows IEEE-754 float64 (log10={log10_value!r})") from exc
    if not math.isfinite(out):
        raise ValueError(f"{quantity} is non-finite (log10={log10_value!r})")
    return out


# ---------------------------------------------------------------------------
# Frozen result dataclasses
# ---------------------------------------------------------------------------


@dataclass(frozen=True)
class GalaxyMetallicityResult:
    """Immutable summary of a galaxy gas-phase metallicity evaluation.

    Attributes
    ----------
    relation:
        Calibration identifier (e.g. ``"tremonti04"``, ``"andrews_martini13"``,
        ``"zahid14"``, or ``"mannucci10"``).
    m_star_msun:
        Galaxy stellar mass :math:`M_\\star` in solar masses (:math:`M_\\odot`).
    oh12:
        Gas-phase oxygen abundance :math:`12 + \\log_{10}(\\mathrm{O/H})`.
    z_solar:
        Linear oxygen abundance relative to solar,
        :math:`Z / Z_\\odot = 10^{\\mathrm{OH12} - \\mathrm{solar\\_oh12}}`.
    solar_oh12:
        Reference solar oxygen abundance :math:`12 + \\log_{10}(\\mathrm{O/H})_\\odot`
        (default ``8.69``, Asplund et al. 2009).
    redshift:
        Cosmological redshift :math:`z \\ge 0`.
    sfr_msun_yr:
        Star-formation rate in :math:`M_\\odot\\,\\mathrm{yr}^{-1}`, if supplied.
    mu_alpha:
        Mannucci et al. (2010) projection parameter
        :math:`\\mu_\\alpha = \\log_{10}(M_\\star/M_\\odot) - \\alpha\\log_{10}(\\mathrm{SFR})`,
        populated whenever ``sfr_msun_yr`` is provided.
    """

    relation: str
    m_star_msun: float
    oh12: float
    z_solar: float
    solar_oh12: float = ASPLUND09_SOLAR_OH12
    redshift: float = 0.0
    sfr_msun_yr: float | None = None
    mu_alpha: float | None = None

    def __post_init__(self) -> None:
        if not isinstance(self.relation, str) or not self.relation.strip():
            raise ValueError("relation must be a non-empty string")
        _validate_positive(self.m_star_msun, "m_star_msun")
        _require_finite_float(self.oh12, "oh12")
        _validate_positive(self.z_solar, "z_solar")
        _require_finite_float(self.solar_oh12, "solar_oh12")
        _validate_non_negative(self.redshift, "redshift")
        if self.sfr_msun_yr is not None:
            _validate_positive(self.sfr_msun_yr, "sfr_msun_yr")
        if self.mu_alpha is not None:
            _require_finite_float(self.mu_alpha, "mu_alpha")


@dataclass(frozen=True)
class FMRProjection:
    """Immutable Mannucci et al. (2010) Fundamental Metallicity Relation evaluation.

    Attributes
    ----------
    m_star_msun:
        Galaxy stellar mass :math:`M_\\star` in :math:`M_\\odot`.
    sfr_msun_yr:
        Star-formation rate in :math:`M_\\odot\\,\\mathrm{yr}^{-1}`.
    alpha:
        SFR projection exponent :math:`\\alpha` (default ``0.32``).
    mu_alpha:
        Projected mass-SFR variable :math:`\\mu_\\alpha`.
    oh12:
        Gas-phase oxygen abundance :math:`12 + \\log_{10}(\\mathrm{O/H})` from
        Mannucci et al. (2010, Eq. 4).
    z_solar:
        Linear metallicity :math:`Z / Z_\\odot` relative to ``solar_oh12``.
    solar_oh12:
        Reference solar oxygen abundance :math:`12 + \\log_{10}(\\mathrm{O/H})_\\odot`
        (default ``8.69``, Asplund et al. 2009).
    """

    m_star_msun: float
    sfr_msun_yr: float
    alpha: float
    mu_alpha: float
    oh12: float
    z_solar: float
    solar_oh12: float = ASPLUND09_SOLAR_OH12

    def __post_init__(self) -> None:
        _validate_positive(self.m_star_msun, "m_star_msun")
        _validate_positive(self.sfr_msun_yr, "sfr_msun_yr")
        _require_finite_float(self.alpha, "alpha")
        _require_finite_float(self.mu_alpha, "mu_alpha")
        _require_finite_float(self.oh12, "oh12")
        _validate_positive(self.z_solar, "z_solar")
        _require_finite_float(self.solar_oh12, "solar_oh12")


# ---------------------------------------------------------------------------
# Solar abundance conversions (Asplund et al. 2009)
# ---------------------------------------------------------------------------


def oh12_to_z_solar(oh12: float, *, solar_oh12: float = ASPLUND09_SOLAR_OH12) -> float:
    """Convert :math:`12 + \\log_{10}(\\mathrm{O/H})` to solar-scaled metallicity :math:`Z / Z_\\odot`.

    .. math::
        \\frac{Z}{Z_\\odot} = 10^{(\\mathrm{OH12} - \\mathrm{OH12}_\\odot)},

    using :math:`\\mathrm{OH12}_\\odot = 8.69` from Asplund et al. (2009,
    ARA&A, 47, 481, Table 1) by default.

    Parameters
    ----------
    oh12:
        Gas-phase oxygen abundance :math:`12 + \\log_{10}(\\mathrm{O/H})`.
    solar_oh12:
        Reference solar oxygen abundance (default ``8.69``).

    Returns
    -------
    float
        Linear metallicity ratio :math:`Z / Z_\\odot > 0`.
    """
    oh12_val = _require_finite_float(oh12, "oh12")
    solar_val = _require_finite_float(solar_oh12, "solar_oh12")
    return _pow10_checked(oh12_val - solar_val, "z_solar")


def z_solar_to_oh12(z_solar: float, *, solar_oh12: float = ASPLUND09_SOLAR_OH12) -> float:
    """Convert solar-scaled metallicity :math:`Z / Z_\\odot` to :math:`12 + \\log_{10}(\\mathrm{O/H})`.

    Exact inverse of :func:`oh12_to_z_solar`:

    .. math::
        12 + \\log_{10}(\\mathrm{O/H}) = \\mathrm{OH12}_\\odot + \\log_{10}(Z / Z_\\odot),

    using :math:`\\mathrm{OH12}_\\odot = 8.69` from Asplund et al. (2009,
    ARA&A, 47, 481, Table 1) by default.

    Parameters
    ----------
    z_solar:
        Linear metallicity ratio :math:`Z / Z_\\odot > 0`.
    solar_oh12:
        Reference solar oxygen abundance (default ``8.69``).

    Returns
    -------
    float
        Gas-phase oxygen abundance :math:`12 + \\log_{10}(\\mathrm{O/H})`.
    """
    z_val = _validate_positive(z_solar, "z_solar")
    solar_val = _require_finite_float(solar_oh12, "solar_oh12")
    return solar_val + math.log10(z_val)


# ---------------------------------------------------------------------------
# Mass-Metallicity Relations (Tremonti+04, Andrews & Martini 2013, Zahid+14)
# ---------------------------------------------------------------------------


def tremonti04_mzr_oh12(m_star_msun: float) -> float:
    """Tremonti et al. (2004) SDSS mass-metallicity relation.

    Implements Tremonti et al. (2004, ApJ, 613, 898, Eq. 3):

    .. math::
        12 + \\log_{10}(\\mathrm{O/H}) = -1.492 + 1.847 x - 0.08026 x^2,

    where :math:`x = \\log_{10}(M_\\star / M_\\odot)` over the calibrated SDSS
    domain :math:`x \\in [8.5, 11.5]` (:math:`M_\\star \\in [10^{8.5}, 10^{11.5}]\\,M_\\odot`).

    Parameters
    ----------
    m_star_msun:
        Galaxy stellar mass :math:`M_\\star` in :math:`M_\\odot`, restricted to
        ``[10**8.5, 10**11.5]``.

    Returns
    -------
    float
        Gas-phase oxygen abundance :math:`12 + \\log_{10}(\\mathrm{O/H})`.
    """
    m_val = _validate_positive(m_star_msun, "m_star_msun")
    if m_val < TREMONTI04_MSTAR_MIN_MSUN or m_val > TREMONTI04_MSTAR_MAX_MSUN:
        raise ValueError(
            "m_star_msun must be within Tremonti+04 valid domain "
            f"[10**{TREMONTI04_LOG_MSTAR_MIN}, 10**{TREMONTI04_LOG_MSTAR_MAX}] M_sun, "
            f"got {m_star_msun!r}"
        )
    x = math.log10(m_val)
    return TREMONTI04_C0 + x * (TREMONTI04_C1 + x * TREMONTI04_C2)


def andrews_martini13_mzr_oh12(
    m_star_msun: float,
    *,
    z_asm: float = ANDREWS_MARTINI13_Z_ASM,
    m_to_msun: float = ANDREWS_MARTINI13_M_TO_MSUN,
    gamma: float = ANDREWS_MARTINI13_GAMMA,
) -> float:
    """Andrews & Martini (2013) direct-:math:`T_e` asymptotic mass-metallicity relation.

    Implements Andrews & Martini (2013, ApJ, 765, 140, Eq. 5 & Table 4):

    .. math::
        12 + \\log_{10}(\\mathrm{O/H}) = Z_{\\mathrm{asm}}
        - \\log_{10}\\!\\left[1 + \\left(\\frac{M_{\\mathrm{TO}}}{M_\\star}\\right)^\\gamma\\right].

    Evaluated in log space with :func:`math.log1p` so that arbitrarily small or
    large stellar masses never overflow intermediate powers and strictly increase
    toward :math:`Z_{\\mathrm{asm}}` for all :math:`M_\\star > 0`.

    Parameters
    ----------
    m_star_msun:
        Galaxy stellar mass :math:`M_\\star > 0` in :math:`M_\\odot`.
    z_asm:
        Asymptotic high-mass metallicity :math:`Z_{\\mathrm{asm}}`
        (default ``8.798``).
    m_to_msun:
        Turnover stellar mass :math:`M_{\\mathrm{TO}} > 0` in :math:`M_\\odot`
        (default ``10**8.901``).
    gamma:
        Low-mass power-law slope :math:`\\gamma > 0` (default ``0.640``).

    Returns
    -------
    float
        Direct-:math:`T_e` gas-phase oxygen abundance
        :math:`12 + \\log_{10}(\\mathrm{O/H})`.
    """
    m_val = _validate_positive(m_star_msun, "m_star_msun")
    z_asm_val = _require_finite_float(z_asm, "z_asm")
    m_to_val = _validate_positive(m_to_msun, "m_to_msun")
    gamma_val = _validate_positive(gamma, "gamma")

    u = gamma_val * (math.log(m_to_val) - math.log(m_val))
    if u <= 0.0:
        ln_one_plus_exp_u = math.log1p(math.exp(u))
    else:
        ln_one_plus_exp_u = u + math.log1p(math.exp(-u))
    return z_asm_val - ln_one_plus_exp_u / _LN10


def zahid14_turnover_mass_msun(redshift: float = 0.0) -> float:
    """Characteristic turnover mass :math:`M_0(z)` of the Zahid et al. (2014) universal MZR.

    Implements Zahid et al. (2014, ApJ, 791, 130, Eq. 7):

    .. math::
        \\log_{10}\\!\\left(\\frac{M_0(z)}{M_\\odot}\\right)
        = 9.138 + 2.64\\,\\log_{10}(1 + z).

    Parameters
    ----------
    redshift:
        Cosmological redshift :math:`z \\ge 0` (default ``0.0``).

    Returns
    -------
    float
        Turnover stellar mass :math:`M_0(z)` in :math:`M_\\odot`.
    """
    z_val = _validate_non_negative(redshift, "redshift")
    log10_m0 = ZAHID14_LOG_M0_Z0 + ZAHID14_M0_Z_SLOPE * (math.log1p(z_val) / _LN10)
    return _pow10_checked(log10_m0, "zahid14_turnover_mass_msun")


def zahid14_mzr_oh12(
    m_star_msun: float,
    redshift: float = 0.0,
    *,
    z0: float = ZAHID14_Z0,
    gamma: float = ZAHID14_GAMMA,
) -> float:
    """Zahid et al. (2014) universal redshift-evolving mass-metallicity relation.

    Implements Zahid et al. (2014, ApJ, 791, 130, Eqs. 5 & 7):

    .. math::
        12 + \\log_{10}(\\mathrm{O/H}) = Z_0 + \\log_{10}\\!\\left[
            1 - \\exp\\!\\left(-\\left(\\frac{M_\\star}{M_0(z)}\\right)^\\gamma\\right)
        \\right],

    with evolving turnover mass

    .. math::
        \\log_{10}\\!\\left(\\frac{M_0(z)}{M_\\odot}\\right)
        = 9.138 + 2.64\\,\\log_{10}(1 + z).

    Uses cancellation-free ``-math.expm1(-ratio)`` for small
    :math:`M_\\star / M_0(z)` and exact asymptotic limits so extreme mass or
    redshift inputs never suffer catastrophic cancellation or overflow.

    Parameters
    ----------
    m_star_msun:
        Galaxy stellar mass :math:`M_\\star > 0` in :math:`M_\\odot`.
    redshift:
        Cosmological redshift :math:`z \\ge 0` (default ``0.0``).
    z0:
        Asymptotic saturation metallicity :math:`Z_0` (default ``9.102``).
    gamma:
        Low-mass power-law slope :math:`\\gamma > 0` (default ``0.513``).

    Returns
    -------
    float
        Gas-phase oxygen abundance :math:`12 + \\log_{10}(\\mathrm{O/H})`.
    """
    m_val = _validate_positive(m_star_msun, "m_star_msun")
    z_val = _validate_non_negative(redshift, "redshift")
    z0_val = _require_finite_float(z0, "z0")
    gamma_val = _validate_positive(gamma, "gamma")

    log10_m0 = ZAHID14_LOG_M0_Z0 + ZAHID14_M0_Z_SLOPE * (math.log1p(z_val) / _LN10)
    ln_ratio = gamma_val * _LN10 * (math.log10(m_val) - log10_m0)

    if ln_ratio > _ZAHID_SATURATION_LN_RATIO:
        return z0_val
    if ln_ratio < _ZAHID_ASYMPTOTIC_LN_RATIO:
        return z0_val + ln_ratio / _LN10

    ratio = math.exp(ln_ratio)
    return z0_val + math.log10(-math.expm1(-ratio))


# ---------------------------------------------------------------------------
# Fundamental Metallicity Relation (Mannucci et al. 2010)
# ---------------------------------------------------------------------------


def mannucci10_fmr_mu(
    m_star_msun: float,
    sfr_msun_yr: float,
    *,
    alpha: float = MANNUCCI10_ALPHA_DEFAULT,
) -> float:
    """Mannucci et al. (2010) FMR projection parameter :math:`\\mu_\\alpha`.

    Implements Mannucci et al. (2010, MNRAS, 408, 2115, Eq. 5):

    .. math::
        \\mu_\\alpha = \\log_{10}\\!\\left(\\frac{M_\\star}{M_\\odot}\\right)
        - \\alpha\\,\\log_{10}\\!\\left(\\frac{\\mathrm{SFR}}{M_\\odot\\,\\mathrm{yr}^{-1}}\\right),

    where :math:`\\alpha = 0.32` minimizes the metallicity dispersion of SDSS
    star-forming galaxies around the projected FMR.

    Parameters
    ----------
    m_star_msun:
        Galaxy stellar mass :math:`M_\\star > 0` in :math:`M_\\odot`.
    sfr_msun_yr:
        Star-formation rate :math:`\\mathrm{SFR} > 0` in :math:`M_\\odot\\,\\mathrm{yr}^{-1}`.
    alpha:
        SFR projection exponent :math:`\\alpha` (default ``0.32``).

    Returns
    -------
    float
        Projection parameter :math:`\\mu_\\alpha`.
    """
    m_val = _validate_positive(m_star_msun, "m_star_msun")
    sfr_val = _validate_positive(sfr_msun_yr, "sfr_msun_yr")
    alpha_val = _require_finite_float(alpha, "alpha")
    return math.log10(m_val) - alpha_val * math.log10(sfr_val)


def mannucci10_fmr_oh12(m_star_msun: float, sfr_msun_yr: float) -> float:
    """Mannucci et al. (2010) Fundamental Metallicity Relation (FMR) oxygen abundance.

    Implements Mannucci et al. (2010, MNRAS, 408, 2115, Eq. 4):

    .. math::
        12 + \\log_{10}(\\mathrm{O/H})
        = 8.90 + 0.37 m - 0.14 s - 0.19 m^2 + 0.12 m s - 0.054 s^2,

    where :math:`m = \\log_{10}(M_\\star / M_\\odot) - 10` and
    :math:`s = \\log_{10}(\\mathrm{SFR} / (M_\\odot\\,\\mathrm{yr}^{-1}))`.

    Parameters
    ----------
    m_star_msun:
        Galaxy stellar mass :math:`M_\\star > 0` in :math:`M_\\odot`.
    sfr_msun_yr:
        Star-formation rate :math:`\\mathrm{SFR} > 0` in :math:`M_\\odot\\,\\mathrm{yr}^{-1}`.

    Returns
    -------
    float
        Gas-phase oxygen abundance :math:`12 + \\log_{10}(\\mathrm{O/H})`.
    """
    m_val = _validate_positive(m_star_msun, "m_star_msun")
    sfr_val = _validate_positive(sfr_msun_yr, "sfr_msun_yr")
    m = math.log10(m_val) - 10.0
    s = math.log10(sfr_val)
    return (
        MANNUCCI10_C0
        + MANNUCCI10_C_M * m
        + MANNUCCI10_C_S * s
        + MANNUCCI10_C_M2 * m * m
        + MANNUCCI10_C_MS * m * s
        + MANNUCCI10_C_S2 * s * s
    )


# ---------------------------------------------------------------------------
# High-level frozen-dataclass evaluators
# ---------------------------------------------------------------------------


def evaluate_mannucci10_fmr(
    m_star_msun: float,
    sfr_msun_yr: float,
    *,
    alpha: float = MANNUCCI10_ALPHA_DEFAULT,
    solar_oh12: float = ASPLUND09_SOLAR_OH12,
) -> FMRProjection:
    """Evaluate the Mannucci et al. (2010) FMR and return a frozen :class:`FMRProjection`.

    Parameters
    ----------
    m_star_msun:
        Galaxy stellar mass :math:`M_\\star > 0` in :math:`M_\\odot`.
    sfr_msun_yr:
        Star-formation rate :math:`\\mathrm{SFR} > 0` in :math:`M_\\odot\\,\\mathrm{yr}^{-1}`.
    alpha:
        SFR projection exponent :math:`\\alpha` for :math:`\\mu_\\alpha` (default ``0.32``).
    solar_oh12:
        Reference solar oxygen abundance (default ``8.69``, Asplund et al. 2009).

    Returns
    -------
    FMRProjection
        Frozen dataclass containing :math:`\\mu_\\alpha`, :math:`12 + \\log_{10}(\\mathrm{O/H})`,
        and :math:`Z / Z_\\odot`.
    """
    m_val = _validate_positive(m_star_msun, "m_star_msun")
    sfr_val = _validate_positive(sfr_msun_yr, "sfr_msun_yr")
    alpha_val = _require_finite_float(alpha, "alpha")
    solar_val = _require_finite_float(solar_oh12, "solar_oh12")

    mu = mannucci10_fmr_mu(m_val, sfr_val, alpha=alpha_val)
    oh12 = mannucci10_fmr_oh12(m_val, sfr_val)
    z_sol = oh12_to_z_solar(oh12, solar_oh12=solar_val)
    return FMRProjection(
        m_star_msun=m_val,
        sfr_msun_yr=sfr_val,
        alpha=alpha_val,
        mu_alpha=mu,
        oh12=oh12,
        z_solar=z_sol,
        solar_oh12=solar_val,
    )


def evaluate_galaxy_metallicity(
    m_star_msun: float,
    *,
    relation: str = "zahid14",
    redshift: float = 0.0,
    sfr_msun_yr: float | None = None,
    alpha: float = MANNUCCI10_ALPHA_DEFAULT,
    solar_oh12: float = ASPLUND09_SOLAR_OH12,
) -> GalaxyMetallicityResult:
    """Evaluate a named MZR/FMR calibration and return a frozen :class:`GalaxyMetallicityResult`.

    Parameters
    ----------
    m_star_msun:
        Galaxy stellar mass :math:`M_\\star > 0` in :math:`M_\\odot`.
    relation:
        Calibration name: one of ``"tremonti04"``, ``"andrews_martini13"``,
        ``"zahid14"``, or ``"mannucci10"`` (default ``"zahid14"``).
    redshift:
        Cosmological redshift :math:`z \\ge 0` (default ``0.0``). Used directly
        by ``"zahid14"`` and recorded on the result.
    sfr_msun_yr:
        Star-formation rate in :math:`M_\\odot\\,\\mathrm{yr}^{-1}`. Required
        when ``relation == "mannucci10"``; optional otherwise (populates
        ``mu_alpha`` when provided).
    alpha:
        SFR projection exponent :math:`\\alpha` for :math:`\\mu_\\alpha` (default ``0.32``).
    solar_oh12:
        Reference solar oxygen abundance (default ``8.69``, Asplund et al. 2009).

    Returns
    -------
    GalaxyMetallicityResult
        Frozen dataclass summarizing :math:`12 + \\log_{10}(\\mathrm{O/H})` and
        :math:`Z / Z_\\odot`.
    """
    if not isinstance(relation, str) or relation not in SUPPORTED_METALLICITY_RELATIONS:
        raise ValueError(f"relation must be one of {SUPPORTED_METALLICITY_RELATIONS}, got {relation!r}")

    m_val = _validate_positive(m_star_msun, "m_star_msun")
    z_val = _validate_non_negative(redshift, "redshift")
    solar_val = _require_finite_float(solar_oh12, "solar_oh12")

    sfr_val: float | None = None
    mu_val: float | None = None
    if sfr_msun_yr is not None:
        sfr_val = _validate_positive(sfr_msun_yr, "sfr_msun_yr")
        mu_val = mannucci10_fmr_mu(m_val, sfr_val, alpha=alpha)

    if relation == "tremonti04":
        oh12 = tremonti04_mzr_oh12(m_val)
    elif relation == "andrews_martini13":
        oh12 = andrews_martini13_mzr_oh12(m_val)
    elif relation == "zahid14":
        oh12 = zahid14_mzr_oh12(m_val, redshift=z_val)
    else:
        if sfr_val is None:
            raise ValueError("sfr_msun_yr is required when relation='mannucci10'")
        oh12 = mannucci10_fmr_oh12(m_val, sfr_val)

    z_sol = oh12_to_z_solar(oh12, solar_oh12=solar_val)
    return GalaxyMetallicityResult(
        relation=relation,
        m_star_msun=m_val,
        oh12=oh12,
        z_solar=z_sol,
        solar_oh12=solar_val,
        redshift=z_val,
        sfr_msun_yr=sfr_val,
        mu_alpha=mu_val,
    )
