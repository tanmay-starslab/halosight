"""Pure-Python stellar Initial Mass Function (IMF) and Simple Stellar Population (SSP) utilities.

Zero-dependency, offline utilities for evaluating canonical stellar initial
mass functions (Salpeter 1955; Kroupa 2001; Chabrier 2003), computing mass
fractions, mean stellar masses, and core-collapse supernova (CCSN) yields via
high-order Gauss-Legendre quadrature in :math:`\\ln m`, evaluating piecewise-smooth
stellar main-sequence lifetimes and turnoff masses, and converting stellar
masses and star formation rates between IMFs following Madau & Dickinson (2014).

References
----------
- Salpeter, E. E. (1955), ApJ, 121, 161 (single power-law IMF
  :math:`\\xi(m) \\propto m^{-2.35}`).
- Kroupa, P. (2001), MNRAS, 322, 231, Eq. 2 (three-segment broken power-law
  Galactic-field IMF with slopes :math:`\\alpha = 0.3, 1.3, 2.3`).
- Chabrier, G. (2003), PASP, 115, 763, Table 1 (Galactic disk single-star
  log-normal IMF below :math:`1\\,M_\\odot` with :math:`m_c = 0.079\\,M_\\odot`,
  :math:`\\sigma = 0.69`, matched continuously to :math:`m^{-2.3}` above
  :math:`1\\,M_\\odot`).
- Madau, P., & Dickinson, M. (2014), ARA&A, 52, 415 (cosmic star formation
  history and standard IMF conversion factors for stellar mass and SFR).
- Kippenhahn, R., Weigert, A., & Weiss, A. (2012), *Stellar Structure and
  Evolution*, 2nd ed., Springer (mass-luminosity scaling and main-sequence
  stellar lifetimes).
"""

from __future__ import annotations

from dataclasses import dataclass
import math
from typing import Callable

__all__ = [
    "CHABRIER03_BREAK_MSUN",
    "CHABRIER03_HIGH_MASS_ALPHA",
    "CHABRIER03_MC_MSUN",
    "CHABRIER03_SIGMA",
    "KROUPA01_ALPHA0",
    "KROUPA01_ALPHA1",
    "KROUPA01_ALPHA2",
    "KROUPA01_BREAK1_MSUN",
    "KROUPA01_BREAK2_MSUN",
    "MS_LIFETIME_SOLAR_GYR",
    "SALPETER_ALPHA",
    "SUPPORTED_CONVERSION_QUANTITIES",
    "SUPPORTED_IMFS",
    "IMFParameters",
    "SSPSummary",
    "ccsn_yield_per_msun",
    "imf_conversion_factor",
    "imf_dn_dm",
    "imf_mass_fraction",
    "imf_mean_mass_msun",
    "imf_parameters",
    "main_sequence_lifetime_gyr",
    "ssp_summary",
    "turnoff_mass_msun",
]

#: Supported IMF model identifiers.
SUPPORTED_IMFS: tuple[str, ...] = ("kroupa", "salpeter", "chabrier")

#: Supported physical quantities for IMF conversion factors.
SUPPORTED_CONVERSION_QUANTITIES: tuple[str, ...] = ("mass", "sfr")

#: Salpeter (1955) IMF power-law slope alpha in xi(m) ~ m^(-alpha).
SALPETER_ALPHA: float = 2.35

#: Kroupa (2001, Eq. 2) low-mass slope alpha_0 for m < 0.08 Msun.
KROUPA01_ALPHA0: float = 0.3

#: Kroupa (2001, Eq. 2) intermediate-mass slope alpha_1 for 0.08 <= m < 0.5 Msun.
KROUPA01_ALPHA1: float = 1.3

#: Kroupa (2001, Eq. 2) high-mass slope alpha_2 for m >= 0.5 Msun.
KROUPA01_ALPHA2: float = 2.3

#: Kroupa (2001, Eq. 2) first break mass [Msun].
KROUPA01_BREAK1_MSUN: float = 0.08

#: Kroupa (2001, Eq. 2) second break mass [Msun].
KROUPA01_BREAK2_MSUN: float = 0.5

#: Continuity normalization for Kroupa (2001) at m = 0.5 Msun with xi(1 Msun) = 1.0.
_KROUPA01_AT_BREAK2: float = math.pow(KROUPA01_BREAK2_MSUN, -KROUPA01_ALPHA2)

#: Continuity normalization for Kroupa (2001) at m = 0.08 Msun with xi(1 Msun) = 1.0.
_KROUPA01_AT_BREAK1: float = _KROUPA01_AT_BREAK2 * math.pow(
    KROUPA01_BREAK1_MSUN / KROUPA01_BREAK2_MSUN,
    -KROUPA01_ALPHA1,
)

#: Chabrier (2003, Table 1) characteristic log-normal mass m_c [Msun].
CHABRIER03_MC_MSUN: float = 0.079

#: Chabrier (2003, Table 1) log10(m) dispersion sigma [dex].
CHABRIER03_SIGMA: float = 0.69

#: Chabrier (2003) high-mass power-law slope above 1 Msun.
CHABRIER03_HIGH_MASS_ALPHA: float = 2.3

#: Chabrier (2003) transition mass between log-normal and power-law regimes [Msun].
CHABRIER03_BREAK_MSUN: float = 1.0

_CHABRIER03_LOG10_MC: float = math.log10(CHABRIER03_MC_MSUN)
_CHABRIER03_TWO_SIGMA2: float = 2.0 * CHABRIER03_SIGMA * CHABRIER03_SIGMA
_CHABRIER03_LOG10_MC_SQ: float = _CHABRIER03_LOG10_MC * _CHABRIER03_LOG10_MC

#: Segment break masses for piecewise quadrature splitting [Msun].
_IMF_BREAKS_MSUN: dict[str, tuple[float, ...]] = {
    "salpeter": (),
    "kroupa": (KROUPA01_BREAK1_MSUN, KROUPA01_BREAK2_MSUN),
    "chabrier": (CHABRIER03_BREAK_MSUN,),
}

#: Solar main-sequence lifetime calibration [Gyr] at M = 1.0 Msun.
MS_LIFETIME_SOLAR_GYR: float = 10.0

# Piecewise power-law main-sequence lifetime regimes calibrated to tau(1 Msun) = 10 Gyr:
#   - M < 0.43 Msun:        tau ~ M^(-1.5)  (fully convective low-mass M dwarfs)
#   - 0.43 <= M < 2.0 Msun: tau = 10.0 * M^(-2.5) Gyr (solar-type stars)
#   - 2.0 <= M < 20.0 Msun: tau ~ M^(-2.3)  (intermediate-mass and B/early-O stars)
#   - M >= 20.0 Msun:       tau ~ M^(-0.7)  (very massive stars near Eddington limit)
_MS_BREAK1_MSUN: float = 0.43
_MS_BREAK2_MSUN: float = 2.0
_MS_BREAK3_MSUN: float = 20.0

_MS_GAMMA0: float = 1.5
_MS_GAMMA1: float = 2.5
_MS_GAMMA2: float = 2.3
_MS_GAMMA3: float = 0.7

_MS_TAU_AT_BREAK1_GYR: float = MS_LIFETIME_SOLAR_GYR * math.pow(_MS_BREAK1_MSUN, -_MS_GAMMA1)
_MS_TAU_AT_BREAK2_GYR: float = MS_LIFETIME_SOLAR_GYR * math.pow(_MS_BREAK2_MSUN, -_MS_GAMMA1)
_MS_TAU_AT_BREAK3_GYR: float = _MS_TAU_AT_BREAK2_GYR * math.pow(
    _MS_BREAK3_MSUN / _MS_BREAK2_MSUN,
    -_MS_GAMMA2,
)

#: Madau & Dickinson (2014, ARA&A, 52, 415) IMF scaling relative to Salpeter (1955).
#: Multiplying a Salpeter value by ``scale[to_imf]`` converts to ``to_imf``.
_IMF_SCALES_FROM_SALPETER: dict[str, dict[str, float]] = {
    "mass": {
        "salpeter": 1.0,
        "kroupa": 0.66,
        "chabrier": 0.61,
    },
    "sfr": {
        "salpeter": 1.0,
        "kroupa": 0.67,
        "chabrier": 0.63,
    },
}


def _build_gauss_legendre_half_table(order: int) -> tuple[tuple[float, float], ...]:
    """Compute positive-half Gauss-Legendre quadrature (node, weight) pairs."""
    half = order // 2
    pairs: list[tuple[float, float]] = []
    for idx in range(1, half + 1):
        z = math.cos(math.pi * (idx - 0.25) / (order + 0.5))
        pp = 1.0
        for _ in range(64):
            p1 = 1.0
            p2 = 0.0
            for j in range(1, order + 1):
                p3 = p2
                p2 = p1
                p1 = ((2.0 * j - 1.0) * z * p2 - (j - 1.0) * p3) / j
            pp = order * (z * p1 - p2) / (z * z - 1.0)
            z_next = z - p1 / pp
            if abs(z_next - z) <= 1.0e-16:
                z = z_next
                break
            z = z_next
        weight = 2.0 / ((1.0 - z * z) * pp * pp)
        pairs.append((z, weight))
    return tuple(pairs)


#: 32-point Gauss-Legendre positive-half (node, weight) table (exact to float64).
_GL32_HALF_TABLE: tuple[tuple[float, float], ...] = _build_gauss_legendre_half_table(32)


@dataclass(frozen=True)
class IMFParameters:
    """Immutable summary of an Initial Mass Function over ``[m_min_msun, m_max_msun]``.

    Attributes
    ----------
    name : str
        Normalized IMF name (``"kroupa"``, ``"salpeter"``, or ``"chabrier"``).
    m_min_msun : float
        Lower stellar mass limit [Msun].
    m_max_msun : float
        Upper stellar mass limit [Msun].
    mean_mass_msun : float
        Mean initial stellar mass :math:`\\langle m \\rangle` [Msun].
    ccsn_yield_per_msun : float
        Core-collapse supernova number yield per :math:`M_\\odot` of stars
        formed [:math:`M_\\odot^{-1}`].
    massive_star_mass_fraction : float
        Fraction of total formed stellar mass residing in massive stars
        (:math:`m \\in [m_{\\rm sn,min}, m_{\\rm sn,max}]`).
    """

    name: str
    m_min_msun: float
    m_max_msun: float
    mean_mass_msun: float
    ccsn_yield_per_msun: float
    massive_star_mass_fraction: float


@dataclass(frozen=True)
class SSPSummary:
    """Immutable Simple Stellar Population (SSP) diagnostic summary at a given age.

    Attributes
    ----------
    imf : str
        Normalized IMF name (``"kroupa"``, ``"salpeter"``, or ``"chabrier"``).
    age_gyr : float
        Population age [Gyr].
    turnoff_mass_msun : float
        Main-sequence turnoff mass at ``age_gyr`` [Msun].
    living_mass_fraction : float
        Fraction of initial stellar mass in stars with
        :math:`m \\le m_{\\rm TO}` (still on the main sequence) within
        ``[m_min, m_max]``.
    mean_mass_msun : float
        Mean initial stellar mass of the population [Msun].
    ccsn_yield_per_msun : float
        Cumulative core-collapse supernova yield per :math:`M_\\odot` of
        stars formed [:math:`M_\\odot^{-1}`].
    """

    imf: str
    age_gyr: float
    turnoff_mass_msun: float
    living_mass_fraction: float
    mean_mass_msun: float
    ccsn_yield_per_msun: float


def _validate_positive_float(value: object, name: str) -> float:
    """Validate that ``value`` is a finite, strictly positive real number (no bools)."""
    if (
        isinstance(value, bool)
        or type(value).__name__ == "bool_"
        or not isinstance(value, (int, float))
    ):
        raise ValueError(f"{name} must be a finite positive real number, got {type(value).__name__}")
    out = float(value)
    if not math.isfinite(out) or out <= 0.0:
        raise ValueError(f"{name} must be finite and strictly positive, got {value!r}")
    return out


def _normalize_imf(imf: object, name: str = "imf") -> str:
    """Validate and normalize an IMF identifier string."""
    if not isinstance(imf, str):
        raise ValueError(f"{name} must be a string, got {type(imf).__name__}")
    key = imf.strip().lower()
    if key not in SUPPORTED_IMFS:
        allowed = ", ".join(repr(item) for item in SUPPORTED_IMFS)
        raise ValueError(f"{name} must be one of {allowed}, got {imf!r}")
    return key


def _normalize_quantity(quantity: object) -> str:
    """Validate and normalize an IMF conversion quantity identifier."""
    if not isinstance(quantity, str):
        raise ValueError(f"quantity must be a string, got {type(quantity).__name__}")
    key = quantity.strip().lower()
    if key not in SUPPORTED_CONVERSION_QUANTITIES:
        allowed = ", ".join(repr(item) for item in SUPPORTED_CONVERSION_QUANTITIES)
        raise ValueError(f"quantity must be one of {allowed}, got {quantity!r}")
    return key


def _imf_dn_dm_unchecked(mass_msun: float, imf_key: str) -> float:
    """Evaluate unnormalized differential IMF xi(m) = dN/dm for validated inputs."""
    if imf_key == "salpeter":
        return math.pow(mass_msun, -SALPETER_ALPHA)

    if imf_key == "kroupa":
        if mass_msun >= KROUPA01_BREAK2_MSUN:
            return math.pow(mass_msun, -KROUPA01_ALPHA2)
        if mass_msun >= KROUPA01_BREAK1_MSUN:
            return _KROUPA01_AT_BREAK2 * math.pow(
                mass_msun / KROUPA01_BREAK2_MSUN,
                -KROUPA01_ALPHA1,
            )
        return _KROUPA01_AT_BREAK1 * math.pow(
            mass_msun / KROUPA01_BREAK1_MSUN,
            -KROUPA01_ALPHA0,
        )

    # Chabrier (2003): log-normal for m <= 1 Msun matched continuously to m^-2.3 above 1 Msun.
    if mass_msun > CHABRIER03_BREAK_MSUN:
        return math.pow(mass_msun, -CHABRIER03_HIGH_MASS_ALPHA)
    log10_m = math.log10(mass_msun)
    delta = log10_m - _CHABRIER03_LOG10_MC
    exponent = (_CHABRIER03_LOG10_MC_SQ - delta * delta) / _CHABRIER03_TWO_SIGMA2
    return math.exp(exponent) / mass_msun


def _integrate_imf_moment(
    m_low: float,
    m_high: float,
    imf_key: str,
    power: int,
) -> float:
    """Integrate :math:`\\int_{m_{\\rm low}}^{m_{\\rm high}} m^p \\xi(m)\\,dm` in :math:`\\ln m`.

    Splits the domain at any IMF break masses strictly inside ``(m_low, m_high)``
    and applies 32-point Gauss-Legendre quadrature on each smooth sub-interval
    in :math:`u = \\ln m`, yielding machine-precision accuracy across wide mass
    ranges.
    """
    if m_low == m_high:
        return 0.0

    breaks = _IMF_BREAKS_MSUN[imf_key]
    points: list[float] = [m_low]
    for brk in breaks:
        if m_low < brk < m_high:
            points.append(brk)
    points.append(m_high)

    integrand: Callable[[float], float]
    if power == 0:
        integrand = lambda m: _imf_dn_dm_unchecked(m, imf_key) * m  # noqa: E731
    elif power == 1:
        integrand = lambda m: _imf_dn_dm_unchecked(m, imf_key) * m * m  # noqa: E731
    else:
        integrand = lambda m: _imf_dn_dm_unchecked(m, imf_key) * math.pow(m, power + 1)  # noqa: E731

    total = 0.0
    for idx in range(len(points) - 1):
        u_lo = math.log(points[idx])
        u_hi = math.log(points[idx + 1])
        mid = 0.5 * (u_lo + u_hi)
        half = 0.5 * (u_hi - u_lo)
        sub_sum = 0.0
        for node, weight in _GL32_HALF_TABLE:
            m_pos = math.exp(mid + half * node)
            m_neg = math.exp(mid - half * node)
            sub_sum += weight * (integrand(m_pos) + integrand(m_neg))
        total += half * sub_sum
    return total


def imf_dn_dm(mass_msun: float, imf: str = "kroupa") -> float:
    """Unnormalized differential Initial Mass Function :math:`\\xi(m) = dN/dm`.

    All supported IMFs are anchored continuously to :math:`\\xi(1\\,M_\\odot) = 1.0`:

    - ``"kroupa"`` (Kroupa 2001, MNRAS, 322, 231, Eq. 2):
      :math:`\\alpha = 0.3` for :math:`m < 0.08\\,M_\\odot`,
      :math:`\\alpha = 1.3` for :math:`0.08 \\le m < 0.5\\,M_\\odot`, and
      :math:`\\alpha = 2.3` for :math:`m \\ge 0.5\\,M_\\odot`.
    - ``"salpeter"`` (Salpeter 1955, ApJ, 121, 161):
      single power law :math:`\\xi(m) = m^{-2.35}`.
    - ``"chabrier"`` (Chabrier 2003, PASP, 115, 763, Table 1):
      log-normal below :math:`1\\,M_\\odot` with :math:`m_c = 0.079\\,M_\\odot`
      and :math:`\\sigma = 0.69` dex, matched continuously to
      :math:`m^{-2.3}` for :math:`m > 1\\,M_\\odot`.

    Parameters
    ----------
    mass_msun : float
        Stellar mass :math:`m` in :math:`M_\\odot` (finite and ``> 0``).
    imf : str, default="kroupa"
        IMF model name: ``"kroupa"``, ``"salpeter"``, or ``"chabrier"``
        (case-insensitive).

    Returns
    -------
    float
        Unnormalized differential number density :math:`\\xi(m) = dN/dm`
        [:math:`M_\\odot^{-1}`].
    """
    m = _validate_positive_float(mass_msun, "mass_msun")
    imf_key = _normalize_imf(imf)
    return _imf_dn_dm_unchecked(m, imf_key)


def imf_mass_fraction(
    m_low: float,
    m_high: float,
    *,
    imf: str = "kroupa",
    m_min: float = 0.1,
    m_max: float = 100.0,
) -> float:
    """Fraction of total formed stellar mass in ``[m_low, m_high]``.

    Evaluates:

    .. math::

        f_M(m_{\\rm low}, m_{\\rm high}) =
        \\frac{\\int_{m_{\\rm low}}^{m_{\\rm high}} m\\,\\xi(m)\\,dm}
             {\\int_{m_{\\rm min}}^{m_{\\rm max}} m\\,\\xi(m)\\,dm}

    using piecewise 32-point Gauss-Legendre quadrature in :math:`\\ln m`.

    Parameters
    ----------
    m_low : float
        Lower mass of the target interval [Msun].
    m_high : float
        Upper mass of the target interval [Msun].
    imf : str, default="kroupa"
        IMF model name (``"kroupa"``, ``"salpeter"``, or ``"chabrier"``).
    m_min : float, default=0.1
        Lower integration bound of the full IMF [Msun].
    m_max : float, default=100.0
        Upper integration bound of the full IMF [Msun].

    Returns
    -------
    float
        Dimensionless mass fraction in ``[0.0, 1.0]``. Returns exact ``1.0``
        when ``m_low == m_min`` and ``m_high == m_max``, and ``0.0`` when
        ``m_low == m_high``.
    """
    lo = _validate_positive_float(m_low, "m_low")
    hi = _validate_positive_float(m_high, "m_high")
    mn = _validate_positive_float(m_min, "m_min")
    mx = _validate_positive_float(m_max, "m_max")
    imf_key = _normalize_imf(imf)

    if mn >= mx:
        raise ValueError(f"m_min must be strictly less than m_max, got m_min={mn}, m_max={mx}")
    if lo > hi:
        raise ValueError(f"m_low must be <= m_high, got m_low={lo}, m_high={hi}")
    if lo < mn or hi > mx:
        raise ValueError(
            f"[m_low, m_high]=[{lo}, {hi}] must lie within [m_min, m_max]=[{mn}, {mx}]"
        )

    if lo == mn and hi == mx:
        return 1.0
    if lo == hi:
        return 0.0

    numerator = _integrate_imf_moment(lo, hi, imf_key, power=1)
    denominator = _integrate_imf_moment(mn, mx, imf_key, power=1)
    return min(1.0, max(0.0, numerator / denominator))


def imf_mean_mass_msun(
    *,
    imf: str = "kroupa",
    m_min: float = 0.1,
    m_max: float = 100.0,
) -> float:
    """Mean initial stellar mass :math:`\\langle m \\rangle` of an IMF.

    Evaluates:

    .. math::

        \\langle m \\rangle =
        \\frac{\\int_{m_{\\rm min}}^{m_{\\rm max}} m\\,\\xi(m)\\,dm}
             {\\int_{m_{\\rm min}}^{m_{\\rm max}} \\xi(m)\\,dm}

    Parameters
    ----------
    imf : str, default="kroupa"
        IMF model name (``"kroupa"``, ``"salpeter"``, or ``"chabrier"``).
    m_min : float, default=0.1
        Lower stellar mass bound [Msun].
    m_max : float, default=100.0
        Upper stellar mass bound [Msun].

    Returns
    -------
    float
        Mean stellar mass :math:`\\langle m \\rangle` [Msun].
    """
    mn = _validate_positive_float(m_min, "m_min")
    mx = _validate_positive_float(m_max, "m_max")
    imf_key = _normalize_imf(imf)
    if mn >= mx:
        raise ValueError(f"m_min must be strictly less than m_max, got m_min={mn}, m_max={mx}")

    total_mass = _integrate_imf_moment(mn, mx, imf_key, power=1)
    total_number = _integrate_imf_moment(mn, mx, imf_key, power=0)
    return total_mass / total_number


def ccsn_yield_per_msun(
    *,
    imf: str = "kroupa",
    m_sn_min: float = 8.0,
    m_sn_max: float = 50.0,
    m_min: float = 0.1,
    m_max: float = 100.0,
) -> float:
    """Number of core-collapse supernovae per :math:`M_\\odot` of stars formed.

    Evaluates:

    .. math::

        \\eta_{\\rm CCSN} =
        \\frac{\\int_{m_{\\rm sn,min}}^{m_{\\rm sn,max}} \\xi(m)\\,dm}
             {\\int_{m_{\\rm min}}^{m_{\\rm max}} m\\,\\xi(m)\\,dm}

    For canonical defaults (``m_sn_min=8.0``, ``m_sn_max=50.0``, ``m_min=0.1``,
    ``m_max=100.0``), this yields :math:`\\approx 0.0105\\,M_\\odot^{-1}` for
    Kroupa (2001), :math:`\\approx 0.0111\\,M_\\odot^{-1}` for Chabrier (2003),
    and :math:`\\approx 0.0070\\,M_\\odot^{-1}` for Salpeter (1955).

    Parameters
    ----------
    imf : str, default="kroupa"
        IMF model name (``"kroupa"``, ``"salpeter"``, or ``"chabrier"``).
    m_sn_min : float, default=8.0
        Minimum CCSN progenitor mass [Msun].
    m_sn_max : float, default=50.0
        Maximum CCSN progenitor mass [Msun].
    m_min : float, default=0.1
        Lower stellar mass bound of the IMF [Msun].
    m_max : float, default=100.0
        Upper stellar mass bound of the IMF [Msun].

    Returns
    -------
    float
        Core-collapse supernova number yield per unit stellar mass formed
        [:math:`M_\\odot^{-1}`].
    """
    sn_lo = _validate_positive_float(m_sn_min, "m_sn_min")
    sn_hi = _validate_positive_float(m_sn_max, "m_sn_max")
    mn = _validate_positive_float(m_min, "m_min")
    mx = _validate_positive_float(m_max, "m_max")
    imf_key = _normalize_imf(imf)

    if mn >= mx:
        raise ValueError(f"m_min must be strictly less than m_max, got m_min={mn}, m_max={mx}")
    if sn_lo >= sn_hi:
        raise ValueError(
            f"m_sn_min must be strictly less than m_sn_max, got m_sn_min={sn_lo}, m_sn_max={sn_hi}"
        )
    if sn_lo < mn or sn_hi > mx:
        raise ValueError(
            f"[m_sn_min, m_sn_max]=[{sn_lo}, {sn_hi}] must lie within [m_min, m_max]=[{mn}, {mx}]"
        )

    n_sn = _integrate_imf_moment(sn_lo, sn_hi, imf_key, power=0)
    total_mass = _integrate_imf_moment(mn, mx, imf_key, power=1)
    return n_sn / total_mass


def main_sequence_lifetime_gyr(mass_msun: float) -> float:
    """Piecewise-smooth stellar main-sequence lifetime calibrated to the Sun.

    Anchored to :math:`\\tau_{\\rm MS}(1\\,M_\\odot) = 10.0\\,\\mathrm{Gyr}` and
    continuous across four astrophysical mass regimes (Kippenhahn, Weigert &
    Weiss 2012):

    - :math:`M < 0.43\\,M_\\odot`: :math:`\\tau_{\\rm MS} \\propto M^{-1.5}`
      (convective M dwarfs).
    - :math:`0.43 \\le M < 2.0\\,M_\\odot`:
      :math:`\\tau_{\\rm MS} = 10.0\\,(M/M_\\odot)^{-2.5}\\,\\mathrm{Gyr}`
      (solar-type stars).
    - :math:`2.0 \\le M < 20.0\\,M_\\odot`:
      :math:`\\tau_{\\rm MS} \\propto M^{-2.3}` (intermediate and massive stars).
    - :math:`M \\ge 20.0\\,M_\\odot`: :math:`\\tau_{\\rm MS} \\propto M^{-0.7}`
      (very massive stars approaching the Eddington limit).

    Strictly monotonically decreasing in ``mass_msun`` and exactly invertible
    by :func:`turnoff_mass_msun`.

    Parameters
    ----------
    mass_msun : float
        Initial stellar mass :math:`M` in :math:`M_\\odot` (finite and ``> 0``).

    Returns
    -------
    float
        Main-sequence lifetime :math:`\\tau_{\\rm MS}` [Gyr].
    """
    m = _validate_positive_float(mass_msun, "mass_msun")
    if m < _MS_BREAK1_MSUN:
        return _MS_TAU_AT_BREAK1_GYR * math.pow(m / _MS_BREAK1_MSUN, -_MS_GAMMA0)
    if m < _MS_BREAK2_MSUN:
        return MS_LIFETIME_SOLAR_GYR * math.pow(m, -_MS_GAMMA1)
    if m < _MS_BREAK3_MSUN:
        return _MS_TAU_AT_BREAK2_GYR * math.pow(m / _MS_BREAK2_MSUN, -_MS_GAMMA2)
    return _MS_TAU_AT_BREAK3_GYR * math.pow(m / _MS_BREAK3_MSUN, -_MS_GAMMA3)


def turnoff_mass_msun(age_gyr: float) -> float:
    """Main-sequence turnoff mass for a Simple Stellar Population of age ``age_gyr``.

    Exact analytical inverse of :func:`main_sequence_lifetime_gyr`, satisfying
    ``turnoff_mass_msun(main_sequence_lifetime_gyr(m)) == m`` and
    ``main_sequence_lifetime_gyr(turnoff_mass_msun(t)) == t`` to machine
    precision across all positive masses and ages.

    Parameters
    ----------
    age_gyr : float
        Stellar population age in Gyr (finite and ``> 0``).

    Returns
    -------
    float
        Main-sequence turnoff mass :math:`M_{\\rm TO}` [Msun].
    """
    age = _validate_positive_float(age_gyr, "age_gyr")
    if age > _MS_TAU_AT_BREAK1_GYR:
        return _MS_BREAK1_MSUN * math.pow(age / _MS_TAU_AT_BREAK1_GYR, -1.0 / _MS_GAMMA0)
    if age > _MS_TAU_AT_BREAK2_GYR:
        return math.pow(age / MS_LIFETIME_SOLAR_GYR, -1.0 / _MS_GAMMA1)
    if age > _MS_TAU_AT_BREAK3_GYR:
        return _MS_BREAK2_MSUN * math.pow(age / _MS_TAU_AT_BREAK2_GYR, -1.0 / _MS_GAMMA2)
    return _MS_BREAK3_MSUN * math.pow(age / _MS_TAU_AT_BREAK3_GYR, -1.0 / _MS_GAMMA3)


def imf_conversion_factor(
    from_imf: str,
    to_imf: str,
    quantity: str = "mass",
) -> float:
    """Standard Madau & Dickinson (2014) conversion factor between IMFs.

    Returns the multiplicative factor :math:`C(a \\to b)` such that
    ``value(to_imf) = value(from_imf) * imf_conversion_factor(from_imf, to_imf, quantity)``.

    Calibration relative to Salpeter (1955) from Madau & Dickinson (2014,
    ARA&A, 52, 415, Fig. 4 & Sections 3.1.1 / 3.2):

    - ``quantity="mass"``: Salpeter :math:`\\to` Kroupa = ``0.66``,
      Salpeter :math:`\\to` Chabrier = ``0.61``.
    - ``quantity="sfr"``: Salpeter :math:`\\to` Kroupa = ``0.67``,
      Salpeter :math:`\\to` Chabrier = ``0.63``.

    Parameters
    ----------
    from_imf : str
        Source IMF (``"kroupa"``, ``"salpeter"``, or ``"chabrier"``).
    to_imf : str
        Target IMF (``"kroupa"``, ``"salpeter"``, or ``"chabrier"``).
    quantity : str, default="mass"
        Physical quantity to convert: ``"mass"`` (stellar mass) or ``"sfr"``
        (star formation rate).

    Returns
    -------
    float
        Multiplicative conversion factor. Exact ``1.0`` when
        ``from_imf == to_imf``.
    """
    src = _normalize_imf(from_imf, name="from_imf")
    dst = _normalize_imf(to_imf, name="to_imf")
    qty = _normalize_quantity(quantity)

    if src == dst:
        return 1.0
    scales = _IMF_SCALES_FROM_SALPETER[qty]
    return scales[dst] / scales[src]


def imf_parameters(
    *,
    imf: str = "kroupa",
    m_min: float = 0.1,
    m_max: float = 100.0,
    m_sn_min: float = 8.0,
    m_sn_max: float = 50.0,
) -> IMFParameters:
    """Build an immutable :class:`IMFParameters` summary for the given IMF and mass bounds.

    Parameters
    ----------
    imf : str, default="kroupa"
        IMF model name (``"kroupa"``, ``"salpeter"``, or ``"chabrier"``).
    m_min : float, default=0.1
        Lower stellar mass bound [Msun].
    m_max : float, default=100.0
        Upper stellar mass bound [Msun].
    m_sn_min : float, default=8.0
        Minimum CCSN progenitor mass [Msun].
    m_sn_max : float, default=50.0
        Maximum CCSN progenitor mass [Msun].

    Returns
    -------
    IMFParameters
        Frozen dataclass containing the mean mass, CCSN yield, and massive-star
        mass fraction.
    """
    imf_key = _normalize_imf(imf)
    mn = _validate_positive_float(m_min, "m_min")
    mx = _validate_positive_float(m_max, "m_max")
    sn_lo = _validate_positive_float(m_sn_min, "m_sn_min")
    sn_hi = _validate_positive_float(m_sn_max, "m_sn_max")

    mean_m = imf_mean_mass_msun(imf=imf_key, m_min=mn, m_max=mx)
    ccsn = ccsn_yield_per_msun(
        imf=imf_key,
        m_sn_min=sn_lo,
        m_sn_max=sn_hi,
        m_min=mn,
        m_max=mx,
    )
    massive_frac = imf_mass_fraction(sn_lo, sn_hi, imf=imf_key, m_min=mn, m_max=mx)
    return IMFParameters(
        name=imf_key,
        m_min_msun=mn,
        m_max_msun=mx,
        mean_mass_msun=mean_m,
        ccsn_yield_per_msun=ccsn,
        massive_star_mass_fraction=massive_frac,
    )


def ssp_summary(
    age_gyr: float,
    *,
    imf: str = "kroupa",
    m_min: float = 0.1,
    m_max: float = 100.0,
    m_sn_min: float = 8.0,
    m_sn_max: float = 50.0,
) -> SSPSummary:
    """Build an immutable :class:`SSPSummary` for a Simple Stellar Population at ``age_gyr``.

    Parameters
    ----------
    age_gyr : float
        Population age [Gyr] (finite and ``> 0``).
    imf : str, default="kroupa"
        IMF model name (``"kroupa"``, ``"salpeter"``, or ``"chabrier"``).
    m_min : float, default=0.1
        Lower stellar mass bound [Msun].
    m_max : float, default=100.0
        Upper stellar mass bound [Msun].
    m_sn_min : float, default=8.0
        Minimum CCSN progenitor mass [Msun].
    m_sn_max : float, default=50.0
        Maximum CCSN progenitor mass [Msun].

    Returns
    -------
    SSPSummary
        Frozen dataclass summarizing turnoff mass, living main-sequence mass
        fraction, mean initial mass, and CCSN yield.
    """
    age = _validate_positive_float(age_gyr, "age_gyr")
    sn_lo = _validate_positive_float(m_sn_min, "m_sn_min")
    sn_hi = _validate_positive_float(m_sn_max, "m_sn_max")
    params = imf_parameters(
        imf=imf,
        m_min=m_min,
        m_max=m_max,
        m_sn_min=sn_lo,
        m_sn_max=sn_hi,
    )
    m_to = turnoff_mass_msun(age)
    if m_to <= params.m_min_msun:
        living_frac = 0.0
    elif m_to >= params.m_max_msun:
        living_frac = 1.0
    else:
        living_frac = imf_mass_fraction(
            params.m_min_msun,
            m_to,
            imf=params.name,
            m_min=params.m_min_msun,
            m_max=params.m_max_msun,
        )

    if m_to >= sn_hi:
        cumulative_ccsn = 0.0
    elif m_to <= sn_lo:
        cumulative_ccsn = params.ccsn_yield_per_msun
    else:
        cumulative_ccsn = ccsn_yield_per_msun(
            imf=params.name,
            m_sn_min=m_to,
            m_sn_max=sn_hi,
            m_min=params.m_min_msun,
            m_max=params.m_max_msun,
        )

    return SSPSummary(
        imf=params.name,
        age_gyr=age,
        turnoff_mass_msun=m_to,
        living_mass_fraction=living_frac,
        mean_mass_msun=params.mean_mass_msun,
        ccsn_yield_per_msun=cumulative_ccsn,
    )
