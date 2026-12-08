"""Pure-Python galactic disk bar instability, Lindblad resonances, and pattern speed physics.

Zero-dependency, offline utilities for evaluating the Efstathiou, Lake &
Negroponte (1982) global disk bar-instability parameter, classifying fast vs.
slow bars via the Debattista & Sellwood (2000) corotation-to-bar-radius ratio,
computing analytical Inner Lindblad, Corotation, and Outer Lindblad Resonance
radii in a flat rotation curve (Binney & Tremaine 2008), inferring model-
independent bar pattern speeds via the Tremaine & Weinberg (1984) continuity
method, and converting angular pattern speeds to rotation periods in Myr.

All physical constants follow CODATA 2018 / SI 2019 exact CGS values and
IAU 2012/2015 astronomical definitions.

References
----------
- Efstathiou, G., Lake, G., & Negroponte, J. (1982), MNRAS, 199, 1069
  (global bar-instability criterion :math:`\\epsilon_m = v_{\\max} / \\sqrt{G M_d / R_d}`).
- Tremaine, S., & Weinberg, M. D. (1984), ApJ, 282, L5
  (model-independent kinematic determination of bar pattern speed
  :math:`\\Omega_p = \\langle V_{\\mathrm{los}} \\rangle / (\\langle X \\rangle \\sin i)`).
- Christodoulou, D. M., Shlosman, I., & Tohline, J. E. (1995), ApJ, 443, 551
  (comparison of stellar and gaseous disk bar-stability thresholds).
- Debattista, V. P., & Sellwood, J. A. (2000), ApJ, 543, 704
  (dynamical friction on bars and the dimensionless ratio
  :math:`\\mathcal{R} = R_{\\mathrm{CR}} / R_{\\mathrm{bar}}` separating fast
  and slow bars).
- Binney, J., & Tremaine, S. (2008), *Galactic Dynamics*, 2nd ed., Princeton
  University Press, §3.3.3 & §6.3 (epicyclic frequencies and Lindblad
  resonances in flat rotation curves).
"""

from __future__ import annotations

import math
from dataclasses import dataclass
from typing import Any

__all__ = [
    "AU_CM",
    "EFSTATHIOU82_GAS_THRESHOLD",
    "EFSTATHIOU82_STELLAR_THRESHOLD",
    "FAST_BAR_MAX_RATIO",
    "FAST_BAR_MIN_RATIO",
    "G_CGS",
    "G_KPC_KMS2_MSUN",
    "GM_SUN_CGS",
    "JULIAN_YEAR_S",
    "KM_CM",
    "KPC_CM",
    "MYR_S",
    "PC_CM",
    "BarPatternSummary",
    "BarResonances",
    "BarStabilityAssessment",
    "angular_pattern_period_myr",
    "assess_bar_stability",
    "bar_pattern_speed_ratio",
    "classify_bar_stability",
    "efstathiou82_bar_stability_param",
    "flat_curve_resonance_radii_kpc",
    "summarize_flat_curve_bar_pattern",
    "tremaine_weinberg84_pattern_speed_kms_kpc",
]

#: Newtonian gravitational constant [cm^3 g^-1 s^-2] (CODATA 2018).
G_CGS: float = 6.674_30e-8

#: Nominal solar mass parameter (GM)_sun^N [cm^3 s^-2] (IAU 2015 Resolution B3).
GM_SUN_CGS: float = 1.327_124_4e26

#: Exact astronomical unit [cm] (IAU 2012 Resolution B2).
AU_CM: float = 1.495_978_707e13

#: Parsec [cm] defined as (648000 / pi) au (IAU 2015 Resolution B2).
PC_CM: float = (648_000.0 / math.pi) * AU_CM

#: Kiloparsec [cm] (10^3 pc).
KPC_CM: float = 1.0e3 * PC_CM

#: Exact kilometer [cm].
KM_CM: float = 1.0e5

#: Exact Julian year [s] (365.25 * 86400 s, IAU).
JULIAN_YEAR_S: float = 31_557_600.0

#: Megayear [s] (10^6 Julian years).
MYR_S: float = 1.0e6 * JULIAN_YEAR_S

#: Gravitational constant in galactic dynamical units [kpc (km s^-1)^2 Msun^-1],
#: computed directly from (GM)_sun^N / (kpc * (km s^-1)^2).
G_KPC_KMS2_MSUN: float = GM_SUN_CGS / (KPC_CM * KM_CM * KM_CM)

#: Efstathiou, Lake & Negroponte (1982) bar-stability threshold for stellar disks.
EFSTATHIOU82_STELLAR_THRESHOLD: float = 1.1

#: Bar-stability threshold for cold gaseous disks (Efstathiou et al. 1982;
#: Christodoulou, Shlosman & Tohline 1995).
EFSTATHIOU82_GAS_THRESHOLD: float = 0.9

#: Lower bound of physical fast-bar regime R_CR / R_bar >= 1.0 (Debattista & Sellwood 2000).
FAST_BAR_MIN_RATIO: float = 1.0

#: Upper bound of fast-bar regime R_CR / R_bar <= 1.4 (Debattista & Sellwood 2000).
FAST_BAR_MAX_RATIO: float = 1.4

_INV_SQRT2: float = 1.0 / math.sqrt(2.0)


@dataclass(frozen=True)
class BarStabilityAssessment:
    """Summary of the Efstathiou, Lake & Negroponte (1982) bar-stability criterion.

    Attributes
    ----------
    epsilon_m : float
        Dimensionless stability parameter
        :math:`\\epsilon_m = v_{\\max} / \\sqrt{G M_d / R_d}`.
    threshold : float
        Stability threshold against which ``epsilon_m`` was classified
        (1.1 for stellar disks, 0.9 for gas disks).
    stability_class : str
        ``"bar_unstable"`` if ``epsilon_m <= threshold``, else ``"bar_stable"``.
    v_disk_char_kms : float
        Characteristic self-gravitating disk velocity scale
        :math:`\\sqrt{G M_d / R_d}` in :math:`\\mathrm{km\\,s^{-1}}`.
    """

    epsilon_m: float
    threshold: float
    stability_class: str
    v_disk_char_kms: float


@dataclass(frozen=True)
class BarResonances:
    """Analytical resonance radii and rotation period for a flat rotation curve.

    Attributes
    ----------
    r_ilr_kpc : float
        Inner Lindblad Resonance radius :math:`R_{\\mathrm{ILR}}` in kpc.
    r_cr_kpc : float
        Corotation radius :math:`R_{\\mathrm{CR}}` in kpc.
    r_olr_kpc : float
        Outer Lindblad Resonance radius :math:`R_{\\mathrm{OLR}}` in kpc.
    omega_pattern_kms_kpc : float
        Bar pattern speed :math:`\\Omega_p` in :math:`\\mathrm{km\\,s^{-1}\\,kpc^{-1}}`.
    pattern_period_myr : float
        Full bar rotation period :math:`T_p = 2\\pi / \\Omega_p` in Myr.
    """

    r_ilr_kpc: float
    r_cr_kpc: float
    r_olr_kpc: float
    omega_pattern_kms_kpc: float
    pattern_period_myr: float


@dataclass(frozen=True)
class BarPatternSummary:
    """Combined flat-curve resonance structure and optional fast/slow bar classification.

    Attributes
    ----------
    omega_pattern_kms_kpc : float
        Bar pattern speed :math:`\\Omega_p` in :math:`\\mathrm{km\\,s^{-1}\\,kpc^{-1}}`.
    pattern_period_myr : float
        Full bar rotation period :math:`T_p` in Myr.
    resonances : BarResonances
        Inner Lindblad, Corotation, and Outer Lindblad resonance radii.
    r_bar_kpc : float | None
        Optional bar semi-major axis length in kpc.
    pattern_speed_ratio : float | None
        Debattista & Sellwood (2000) ratio :math:`\\mathcal{R} = R_{\\mathrm{CR}} / R_{\\mathrm{bar}}`
        when ``r_bar_kpc`` is supplied, else ``None``.
    bar_speed_class : str | None
        ``"ultrafast_unphysical"``, ``"fast"``, or ``"slow"`` when ``r_bar_kpc``
        is supplied, else ``None``.
    """

    omega_pattern_kms_kpc: float
    pattern_period_myr: float
    resonances: BarResonances
    r_bar_kpc: float | None
    pattern_speed_ratio: float | None
    bar_speed_class: str | None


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


def _validate_nonzero(value: float, name: str) -> float:
    out = _require_finite_float(value, name)
    if out == 0.0:
        raise ValueError(f"{name} must be non-zero, got {value!r}")
    return out


def _validate_inclination_deg(value: float, name: str = "inclination_deg") -> float:
    out = _require_finite_float(value, name)
    if out <= 0.0 or out >= 180.0:
        raise ValueError(f"{name} must lie strictly in (0, 180) degrees, got {value!r}")
    return out


def efstathiou82_bar_stability_param(
    v_max_kms: float,
    m_disk_msun: float,
    r_disk_kpc: float,
) -> float:
    """Compute the Efstathiou, Lake & Negroponte (1982) disk bar-stability parameter.

    Evaluates the dimensionless global bar-stability criterion for an
    exponential disk embedded in a dark-matter halo
    (Efstathiou, Lake & Negroponte 1982, MNRAS, 199, 1069):

    .. math::
        \\epsilon_m = \\frac{v_{\\max}}{\\sqrt{G M_d / R_d}}

    Values :math:`\\epsilon_m \\lesssim 1.1` for stellar disks (or
    :math:`\\epsilon_m \\lesssim 0.9` for gaseous disks) indicate susceptibility
    to global bar instability, whereas higher values indicate stabilization by a
    dominant dark-matter halo or central bulge.

    Parameters
    ----------
    v_max_kms : float
        Maximum circular velocity of the rotation curve :math:`v_{\\max}` in
        :math:`\\mathrm{km\\,s^{-1}}` (:math:`> 0`).
    m_disk_msun : float
        Total disk mass :math:`M_d` in :math:`M_\\odot` (:math:`> 0`).
    r_disk_kpc : float
        Exponential disk scale length :math:`R_d` in kpc (:math:`> 0`).

    Returns
    -------
    float
        Dimensionless stability parameter :math:`\\epsilon_m`.
    """
    v_max = _validate_positive(v_max_kms, "v_max_kms")
    m_disk = _validate_positive(m_disk_msun, "m_disk_msun")
    r_disk = _validate_positive(r_disk_kpc, "r_disk_kpc")

    v_disk_sq = G_KPC_KMS2_MSUN * (m_disk / r_disk)
    if not math.isfinite(v_disk_sq) or v_disk_sq <= 0.0:
        raise ValueError("Computed disk characteristic velocity squared is not finite and positive")
    v_disk_char = math.sqrt(v_disk_sq)
    epsilon_m = v_max / v_disk_char
    if not math.isfinite(epsilon_m):
        raise ValueError("Computed epsilon_m is not finite; check input magnitudes")
    return epsilon_m


def classify_bar_stability(
    epsilon_m: float,
    *,
    threshold: float = EFSTATHIOU82_STELLAR_THRESHOLD,
) -> str:
    """Classify a galactic disk as bar-unstable or bar-stable.

    Applies the Efstathiou, Lake & Negroponte (1982) threshold criterion:
    ``"bar_unstable"`` when :math:`\\epsilon_m \\le \\mathrm{threshold}` and
    ``"bar_stable"`` when :math:`\\epsilon_m > \\mathrm{threshold}`.

    Parameters
    ----------
    epsilon_m : float
        Dimensionless stability parameter :math:`\\epsilon_m` (:math:`> 0`).
    threshold : float, optional
        Critical stability threshold (:math:`> 0`). Defaults to ``1.1`` for
        stellar disks (use ``0.9`` for cold gas disks).

    Returns
    -------
    str
        Either ``"bar_unstable"`` or ``"bar_stable"``.
    """
    eps = _validate_positive(epsilon_m, "epsilon_m")
    thresh = _validate_positive(threshold, "threshold")
    return "bar_unstable" if eps <= thresh else "bar_stable"


def assess_bar_stability(
    v_max_kms: float,
    m_disk_msun: float,
    r_disk_kpc: float,
    *,
    threshold: float = EFSTATHIOU82_STELLAR_THRESHOLD,
) -> BarStabilityAssessment:
    """Compute and classify the Efstathiou+82 bar-stability parameter.

    Parameters
    ----------
    v_max_kms : float
        Maximum circular velocity :math:`v_{\\max}` in :math:`\\mathrm{km\\,s^{-1}}` (:math:`> 0`).
    m_disk_msun : float
        Total disk mass :math:`M_d` in :math:`M_\\odot` (:math:`> 0`).
    r_disk_kpc : float
        Exponential disk scale length :math:`R_d` in kpc (:math:`> 0`).
    threshold : float, optional
        Critical stability threshold (:math:`> 0`). Defaults to ``1.1``.

    Returns
    -------
    BarStabilityAssessment
        Frozen summary containing ``epsilon_m``, ``threshold``,
        ``stability_class``, and ``v_disk_char_kms``.
    """
    v_max = _validate_positive(v_max_kms, "v_max_kms")
    m_disk = _validate_positive(m_disk_msun, "m_disk_msun")
    r_disk = _validate_positive(r_disk_kpc, "r_disk_kpc")
    thresh = _validate_positive(threshold, "threshold")

    v_disk_sq = G_KPC_KMS2_MSUN * (m_disk / r_disk)
    if not math.isfinite(v_disk_sq) or v_disk_sq <= 0.0:
        raise ValueError("Computed disk characteristic velocity squared is not finite and positive")
    v_disk_char = math.sqrt(v_disk_sq)
    epsilon_m = v_max / v_disk_char
    if not math.isfinite(epsilon_m):
        raise ValueError("Computed epsilon_m is not finite; check input magnitudes")
    stability_class = classify_bar_stability(epsilon_m, threshold=thresh)
    return BarStabilityAssessment(
        epsilon_m=epsilon_m,
        threshold=thresh,
        stability_class=stability_class,
        v_disk_char_kms=v_disk_char,
    )


def bar_pattern_speed_ratio(
    r_corotation_kpc: float,
    r_bar_kpc: float,
) -> tuple[float, str]:
    """Compute and classify the Debattista & Sellwood (2000) bar pattern speed ratio.

    Evaluates the dimensionless ratio :math:`\\mathcal{R} = R_{\\mathrm{CR}} / R_{\\mathrm{bar}}`
    and classifies the bar regime (Debattista & Sellwood 2000, ApJ, 543, 704):

    - ``"ultrafast_unphysical"`` if :math:`\\mathcal{R} < 1.0` (bar extends
      beyond corotation, where bar-supporting :math:`x_1` orbits cannot exist),
    - ``"fast"`` if :math:`1.0 \\le \\mathcal{R} \\le 1.4`,
    - ``"slow"`` if :math:`\\mathcal{R} > 1.4`.

    Parameters
    ----------
    r_corotation_kpc : float
        Corotation radius :math:`R_{\\mathrm{CR}}` in kpc (:math:`> 0`).
    r_bar_kpc : float
        Bar semi-major axis length :math:`R_{\\mathrm{bar}}` in kpc (:math:`> 0`).

    Returns
    -------
    tuple[float, str]
        ``(ratio, classification)`` where ``ratio`` is
        :math:`R_{\\mathrm{CR}} / R_{\\mathrm{bar}}` and ``classification`` is
        one of ``"ultrafast_unphysical"``, ``"fast"``, or ``"slow"``.
    """
    r_cr = _validate_positive(r_corotation_kpc, "r_corotation_kpc")
    r_bar = _validate_positive(r_bar_kpc, "r_bar_kpc")
    ratio = r_cr / r_bar
    if not math.isfinite(ratio):
        raise ValueError("Computed pattern speed ratio is not finite; check input magnitudes")

    if ratio < FAST_BAR_MIN_RATIO:
        classification = "ultrafast_unphysical"
    elif ratio <= FAST_BAR_MAX_RATIO:
        classification = "fast"
    else:
        classification = "slow"
    return ratio, classification


def flat_curve_resonance_radii_kpc(
    v_flat_kms: float,
    omega_pattern_kms_kpc: float,
) -> tuple[float, float, float]:
    """Compute analytical ILR, CR, and OLR radii for a flat rotation curve.

    For a flat rotation curve with circular speed :math:`v_{\\mathrm{flat}}`,
    the angular frequency is :math:`\\Omega(r) = v_{\\mathrm{flat}} / r` and
    the epicyclic frequency is :math:`\\kappa(r) = \\sqrt{2}\\,\\Omega(r)`
    (Binney & Tremaine 2008, §3.3.3). Solving the :math:`m = 2` resonance
    conditions :math:`\\Omega(R) = \\Omega_p` and
    :math:`\\Omega(R) \\pm \\kappa(R)/2 = \\Omega_p` yields:

    .. math::
        R_{\\mathrm{ILR}} = \\left(1 - \\frac{1}{\\sqrt{2}}\\right)
            \\frac{v_{\\mathrm{flat}}}{\\Omega_p}, \\quad
        R_{\\mathrm{CR}} = \\frac{v_{\\mathrm{flat}}}{\\Omega_p}, \\quad
        R_{\\mathrm{OLR}} = \\left(1 + \\frac{1}{\\sqrt{2}}\\right)
            \\frac{v_{\\mathrm{flat}}}{\\Omega_p}

    Parameters
    ----------
    v_flat_kms : float
        Flat circular velocity :math:`v_{\\mathrm{flat}}` in
        :math:`\\mathrm{km\\,s^{-1}}` (:math:`> 0`).
    omega_pattern_kms_kpc : float
        Bar pattern speed :math:`\\Omega_p` in
        :math:`\\mathrm{km\\,s^{-1}\\,kpc^{-1}}` (:math:`> 0`).

    Returns
    -------
    tuple[float, float, float]
        ``(r_ilr_kpc, r_cr_kpc, r_olr_kpc)`` in kpc.
    """
    v_flat = _validate_positive(v_flat_kms, "v_flat_kms")
    omega_p = _validate_positive(omega_pattern_kms_kpc, "omega_pattern_kms_kpc")

    r_cr = v_flat / omega_p
    r_ilr = (1.0 - _INV_SQRT2) * r_cr
    r_olr = (1.0 + _INV_SQRT2) * r_cr
    if not (math.isfinite(r_ilr) and math.isfinite(r_cr) and math.isfinite(r_olr)):
        raise ValueError("Computed resonance radii are not finite; check input magnitudes")
    return r_ilr, r_cr, r_olr


def tremaine_weinberg84_pattern_speed_kms_kpc(
    mean_v_los_kms: float,
    mean_x_kpc: float,
    inclination_deg: float,
) -> float:
    """Compute the Tremaine & Weinberg (1984) model-independent bar pattern speed.

    Applies the continuity-equation integral estimator of Tremaine & Weinberg
    (1984, ApJ, 282, L5) along a slit parallel to the disk line of nodes:

    .. math::
        \\Omega_p = \\frac{\\langle V_{\\mathrm{los}} \\rangle}
                         {\\langle X \\rangle \\sin i}

    where :math:`\\langle V_{\\mathrm{los}} \\rangle` is the luminosity-weighted
    mean line-of-sight velocity (relative to systemic), :math:`\\langle X \\rangle`
    is the luminosity-weighted mean position along the major axis, and :math:`i`
    is the disk inclination angle.

    Parameters
    ----------
    mean_v_los_kms : float
        Luminosity-weighted mean line-of-sight velocity
        :math:`\\langle V_{\\mathrm{los}} \\rangle` in :math:`\\mathrm{km\\,s^{-1}}`.
    mean_x_kpc : float
        Luminosity-weighted mean position :math:`\\langle X \\rangle` in kpc
        (must be non-zero).
    inclination_deg : float
        Disk inclination angle :math:`i` in degrees, strictly in ``(0, 180)``.

    Returns
    -------
    float
        Bar pattern speed :math:`\\Omega_p` in :math:`\\mathrm{km\\,s^{-1}\\,kpc^{-1}}`.
    """
    v_los = _require_finite_float(mean_v_los_kms, "mean_v_los_kms")
    x_mean = _validate_nonzero(mean_x_kpc, "mean_x_kpc")
    inc_deg = _validate_inclination_deg(inclination_deg, "inclination_deg")

    sin_i = math.sin(math.radians(inc_deg))
    denom = x_mean * sin_i
    if denom == 0.0 or not math.isfinite(denom):
        raise ValueError("mean_x_kpc * sin(inclination_deg) underflowed or is not finite")
    omega_p = v_los / denom
    if not math.isfinite(omega_p):
        raise ValueError("Computed pattern speed is not finite; check input magnitudes")
    return omega_p


def angular_pattern_period_myr(omega_pattern_kms_kpc: float) -> float:
    """Convert a bar angular pattern speed to its full rotation period in Myr.

    Computes

    .. math::
        T_p = \\frac{2\\pi}{\\Omega_p}

    converting :math:`\\Omega_p` from :math:`\\mathrm{km\\,s^{-1}\\,kpc^{-1}}`
    to :math:`\\mathrm{rad\\,Myr^{-1}}` using exact IAU parsec and Julian-year
    definitions.

    Parameters
    ----------
    omega_pattern_kms_kpc : float
        Bar pattern speed :math:`\\Omega_p` in
        :math:`\\mathrm{km\\,s^{-1}\\,kpc^{-1}}` (:math:`> 0`).

    Returns
    -------
    float
        Full bar rotation period :math:`T_p` in Myr.
    """
    omega_p = _validate_positive(omega_pattern_kms_kpc, "omega_pattern_kms_kpc")
    # 1 kpc / (km/s) = (KPC_CM / KM_CM) seconds
    period_s = (2.0 * math.pi * (KPC_CM / KM_CM)) / omega_p
    period_myr = period_s / MYR_S
    if not math.isfinite(period_myr):
        raise ValueError("Computed pattern period is not finite; check input magnitude")
    return period_myr


def summarize_flat_curve_bar_pattern(
    v_flat_kms: float,
    omega_pattern_kms_kpc: float,
    *,
    r_bar_kpc: float | None = None,
) -> BarPatternSummary:
    """Summarize flat-curve Lindblad resonances, rotation period, and bar speed class.

    Parameters
    ----------
    v_flat_kms : float
        Flat circular velocity :math:`v_{\\mathrm{flat}}` in
        :math:`\\mathrm{km\\,s^{-1}}` (:math:`> 0`).
    omega_pattern_kms_kpc : float
        Bar pattern speed :math:`\\Omega_p` in
        :math:`\\mathrm{km\\,s^{-1}\\,kpc^{-1}}` (:math:`> 0`).
    r_bar_kpc : float | None, optional
        Optional bar semi-major axis length in kpc (:math:`> 0`). If provided,
        also evaluates the Debattista & Sellwood (2000) ratio
        :math:`\\mathcal{R} = R_{\\mathrm{CR}} / R_{\\mathrm{bar}}`.

    Returns
    -------
    BarPatternSummary
        Frozen summary of the bar pattern speed, period, resonances, and
        optional fast/slow classification.
    """
    r_ilr, r_cr, r_olr = flat_curve_resonance_radii_kpc(v_flat_kms, omega_pattern_kms_kpc)
    period_myr = angular_pattern_period_myr(omega_pattern_kms_kpc)
    resonances = BarResonances(
        r_ilr_kpc=r_ilr,
        r_cr_kpc=r_cr,
        r_olr_kpc=r_olr,
        omega_pattern_kms_kpc=float(omega_pattern_kms_kpc),
        pattern_period_myr=period_myr,
    )

    if r_bar_kpc is None:
        return BarPatternSummary(
            omega_pattern_kms_kpc=float(omega_pattern_kms_kpc),
            pattern_period_myr=period_myr,
            resonances=resonances,
            r_bar_kpc=None,
            pattern_speed_ratio=None,
            bar_speed_class=None,
        )

    ratio, speed_class = bar_pattern_speed_ratio(r_cr, r_bar_kpc)
    return BarPatternSummary(
        omega_pattern_kms_kpc=float(omega_pattern_kms_kpc),
        pattern_period_myr=period_myr,
        resonances=resonances,
        r_bar_kpc=float(r_bar_kpc),
        pattern_speed_ratio=ratio,
        bar_speed_class=speed_class,
    )
