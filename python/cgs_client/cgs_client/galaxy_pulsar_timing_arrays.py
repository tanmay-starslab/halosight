"""Pure-Python Pulsar Timing Array (PTA) Hellings-Downs correlation, monopole/dipole
diagnostics, and stochastic gravitational-wave background timing-residual RMS.

Zero-dependency, offline utilities for nanohertz gravitational-wave astronomy
with Pulsar Timing Arrays without requiring ``astropy`` or ``scipy``:

- Exact Hellings & Downs (1983, ApJ, 265, L39, Eq. 5) isotropic, unpolarized
  stochastic gravitational-wave background (GWB) overlap reduction function
  :math:`\\Gamma_{\\mathrm{HD}}(\\theta)` evaluated with the cancellation-free
  half-angle variable :math:`x = \\sin^2(\\theta / 2) = (1 - \\cos\\theta) / 2`,
  with optional pulsar-term auto-correlation contribution at :math:`\\theta = 0^\\circ`.
- Spatially uniform clock-error monopole (:math:`\\Gamma_{\\mathrm{mono}} = 1`)
  and solar-system-ephemeris dipole (:math:`\\Gamma_{\\mathrm{dip}} = \\cos\\theta`)
  diagnostic correlation templates (Tiburzi et al. 2016; Agazie et al. 2023).
- Distinct pulsar pair count :math:`N_{\\mathrm{pairs}} = N_p (N_p - 1) / 2`.
- One-sided timing-residual power spectral density :math:`S_R(f)` in
  :math:`\\mathrm{s}^3` for a power-law GWB characteristic strain spectrum
  (Romano & Cornish 2017; Agazie et al. 2023).
- Analytical red-noise timing-residual RMS :math:`\\sigma_R` in nanoseconds
  integrated over :math:`[1 / T_{\\mathrm{obs}}, \\infty)` (Jenet et al. 2005;
  Anholm et al. 2009; Romano & Cornish 2017).
- Numerically stable great-circle angular separation between equatorial sky
  coordinates via the Vincenty (1975) ``atan2(hypot(...), dot)`` formulation,
  avoiding catastrophic cancellation at both sub-arcsecond and antipodal
  separations.

References
----------
- Hellings, R. W., & Downs, G. S. (1983), ApJ, 265, L39, Eq. 5 (upper limits
  on the isotropic gravitational radiation background from pulsar timing
  analysis; derivation of the quadrupolar spatial correlation curve).
- Jenet, F. A., Hobbs, G. B., Lee, K. J., & Manchester, R. N. (2005), ApJ,
  625, L123 (detecting the stochastic gravitational wave background using
  pulsar timing).
- Anholm, M., Ballmer, S., Creighton, J. D. E., Price, L. R., & Siemens, X.
  (2009), Phys. Rev. D, 79, 084030 (optimal strategies for gravitational wave
  stochastic background searches in pulsar timing data).
- Romano, J. D., & Cornish, N. J. (2017), Living Rev. Relativ., 20, 2
  (detection methods for stochastic gravitational-wave backgrounds: a unified
  treatment; timing-residual PSD and Hellings-Downs overlap reduction function).
- Agazie, G., et al. (NANOGrav Collaboration) (2023), ApJL, 951, L8 (The
  NANOGrav 15 yr Data Set: Evidence for a Gravitational-wave Background;
  fiducial :math:`A_{\\mathrm{yr}} \\approx 2.4 \\times 10^{-15}` at
  :math:`\\gamma = 13/3`).
- Vincenty, T. (1975), Survey Review, 23, 88 (numerically stable spherical
  great-circle angular separation formula).
"""

from __future__ import annotations

import math
from dataclasses import dataclass
from typing import Any

__all__ = [
    "DEFAULT_GWB_A_YR",
    "DEFAULT_GWB_ALPHA_STRAIN",
    "DEFAULT_GWB_GAMMA_PSD",
    "F_YR_HZ",
    "JULIAN_YEAR_S",
    "NS_PER_S",
    "PTAGWBForecast",
    "PTAPairCorrelation",
    "angular_separation_deg",
    "evaluate_pta_pair_correlation",
    "hellings_downs_correlation",
    "pta_dipole_correlation",
    "pta_gwb_psd_s3",
    "pta_monopole_correlation",
    "pta_number_of_pairs",
    "pta_timing_residual_rms_ns",
    "summarize_pta_gwb",
]

#: Exact Julian year in seconds (365.25 days * 86400 s/day).
JULIAN_YEAR_S: float = 365.25 * 86400.0

#: Reference frequency :math:`f_{\\mathrm{yr}} = 1\\,\\mathrm{yr}^{-1}` in Hz.
F_YR_HZ: float = 1.0 / JULIAN_YEAR_S

#: Fiducial NANOGrav 15-yr GWB characteristic strain amplitude at
#: :math:`f_{\\mathrm{yr}}` for :math:`\\gamma = 13/3` (Agazie et al. 2023).
DEFAULT_GWB_A_YR: float = 2.4e-15

#: Canonical circular GW-driven SMBHB inspiral strain spectral index
#: :math:`\\alpha = -2/3` (:math:`h_c(f) = A_{\\mathrm{yr}} (f/f_{\\mathrm{yr}})^{\\alpha}`).
DEFAULT_GWB_ALPHA_STRAIN: float = -2.0 / 3.0

#: Canonical timing-residual PSD power-law index :math:`\\gamma = 3 - 2\\alpha = 13/3`.
DEFAULT_GWB_GAMMA_PSD: float = 13.0 / 3.0

#: Nanoseconds per second conversion factor.
NS_PER_S: float = 1.0e9


@dataclass(frozen=True)
class PTAPairCorrelation:
    """Spatial correlation template values for a pulsar pair at angular separation.

    Attributes
    ----------
    sep_deg : float
        Angular separation :math:`\\theta` between the two pulsars in degrees
        (:math:`0 \\le \\theta \\le 180`).
    hellings_downs : float
        Hellings & Downs (1983) quadrupolar overlap reduction function
        :math:`\\Gamma_{\\mathrm{HD}}(\\theta)`.
    monopole : float
        Spatially uniform clock-error monopole correlation template (``1.0``).
    dipole : float
        Solar-system-ephemeris dipole correlation template (:math:`\\cos\\theta`).
    include_pulsar_term : bool
        Whether the pulsar-term auto-correlation contribution
        (:math:`+1/2` at :math:`\\theta = 0^\\circ`) was included.
    """

    sep_deg: float
    hellings_downs: float
    monopole: float
    dipole: float
    include_pulsar_term: bool = False


@dataclass(frozen=True)
class PTAGWBForecast:
    """Summary of PTA array pair count, GWB timing-residual PSD, and red-noise RMS.

    Attributes
    ----------
    n_pulsars : int
        Number of timed millisecond pulsars :math:`N_p \\ge 2`.
    n_pairs : int
        Number of distinct pulsar pairs :math:`N_p (N_p - 1) / 2`.
    t_obs_yr : float
        Total observing baseline :math:`T_{\\mathrm{obs}}` in Julian years.
    a_yr : float
        Characteristic strain amplitude :math:`A_{\\mathrm{yr}}` at
        :math:`f_{\\mathrm{yr}} = 1\\,\\mathrm{yr}^{-1}`.
    alpha_strain : float
        Characteristic strain spectral index :math:`\\alpha` (:math:`< 1`).
    gamma_psd : float
        Timing-residual PSD spectral index :math:`\\gamma = 3 - 2\\alpha` (:math:`> 1`).
    f_min_hz : float
        Lowest resolved gravitational-wave frequency :math:`f_{\\min} = 1 / T_{\\mathrm{obs}}`
        in Hz.
    psd_at_f_min_s3 : float
        One-sided timing-residual PSD :math:`S_R(f_{\\min})` in :math:`\\mathrm{s}^3`.
    psd_at_f_yr_s3 : float
        One-sided timing-residual PSD :math:`S_R(f_{\\mathrm{yr}})` in :math:`\\mathrm{s}^3`.
    timing_residual_rms_ns : float
        Expected red-noise timing-residual RMS :math:`\\sigma_R` in nanoseconds
        integrated from :math:`f_{\\min}` to :math:`\\infty`.
    """

    n_pulsars: int
    n_pairs: int
    t_obs_yr: float
    a_yr: float
    alpha_strain: float
    gamma_psd: float
    f_min_hz: float
    psd_at_f_min_s3: float
    psd_at_f_yr_s3: float
    timing_residual_rms_ns: float


def _is_bool_like(value: Any) -> bool:
    return isinstance(value, bool) or type(value).__name__ == "bool_"


def _require_bool(value: Any, name: str) -> bool:
    if not isinstance(value, bool):
        raise ValueError(f"{name} must be a bool, got {type(value).__name__}")
    return value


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


def _validate_sep_deg(sep_deg: Any, name: str = "sep_deg") -> float:
    out = _require_finite_float(sep_deg, name)
    if out < 0.0 or out > 180.0:
        raise ValueError(f"{name} must lie in [0, 180] degrees, got {sep_deg!r}")
    return out


def _validate_dec_deg(dec_deg: Any, name: str) -> float:
    out = _require_finite_float(dec_deg, name)
    if out < -90.0 or out > 90.0:
        raise ValueError(f"{name} must lie in [-90, 90] degrees, got {dec_deg!r}")
    return out


def _validate_int_at_least(value: Any, minimum: int, name: str) -> int:
    if _is_bool_like(value) or not isinstance(value, int):
        raise ValueError(f"{name} must be an integer >= {minimum}, got {type(value).__name__}")
    if value < minimum:
        raise ValueError(f"{name} must be >= {minimum}, got {value!r}")
    return value


def _ensure_finite_positive_result(value: float, label: str) -> float:
    if not math.isfinite(value) or value <= 0.0:
        raise ValueError(f"Computed {label} overflowed or underflowed to {value!r}")
    return value


def hellings_downs_correlation(
    sep_deg: float,
    *,
    include_pulsar_term: bool = False,
) -> float:
    """Compute the exact Hellings & Downs (1983) overlap reduction function.

    Evaluates the isotropic, unpolarized stochastic gravitational-wave
    background spatial correlation between two pulsars separated by angle
    :math:`\\theta \\in [0^\\circ, 180^\\circ]` (Hellings & Downs 1983, ApJ,
    265, L39, Eq. 5; Jenet et al. 2005; Romano & Cornish 2017):

    .. math::
        x = \\sin^2\\!\\left(\\frac{\\theta}{2}\\right)
          = \\frac{1 - \\cos\\theta}{2} \\in [0, 1]

    .. math::
        \\Gamma_{\\mathrm{HD}}(x)
        = \\frac{1}{2} - \\frac{x}{4} + \\frac{3}{2} x \\ln x
          + \\frac{1}{2} \\delta_{ab}

    Using :math:`x = \\sin^2(\\theta / 2)` avoids catastrophic cancellation near
    :math:`\\theta = 0^\\circ`. By convention:

    - :math:`\\Gamma_{\\mathrm{HD}}(0^\\circ) = 0.5` (Earth-term cross-correlation
      limit as :math:`x \\ln x \\to 0`), or ``1.0`` when
      ``include_pulsar_term=True`` (auto-correlation of a pulsar with itself).
    - Minimum :math:`\\Gamma_{\\mathrm{HD}} = \\frac{1}{2} - \\frac{3}{2}
      e^{-5/6} \\approx -0.1519` at :math:`\\theta \\approx 82.47^\\circ`.
    - Zero crossings near :math:`\\theta \\approx 49.3^\\circ` and
      :math:`\\theta \\approx 121.8^\\circ`.
    - Antipodal value :math:`\\Gamma_{\\mathrm{HD}}(180^\\circ) = 0.25` exact.

    Parameters
    ----------
    sep_deg : float
        Angular separation :math:`\\theta` between the two pulsars in degrees
        (:math:`0 \\le \\theta \\le 180`).
    include_pulsar_term : bool, optional
        If ``True`` and ``sep_deg == 0.0``, add the :math:`+0.5` pulsar-term
        auto-correlation contribution so the returned value is ``1.0``
        (default ``False``).

    Returns
    -------
    float
        Hellings & Downs correlation coefficient :math:`\\Gamma_{\\mathrm{HD}}`.
    """
    sep = _validate_sep_deg(sep_deg, "sep_deg")
    with_pulsar = _require_bool(include_pulsar_term, "include_pulsar_term")

    if sep == 0.0:
        return 1.0 if with_pulsar else 0.5
    if sep == 180.0:
        return 0.25

    half_rad = 0.5 * math.radians(sep)
    sin_half = math.sin(half_rad)
    x = sin_half * sin_half
    if x == 0.0:
        return 0.5
    return 0.5 - 0.25 * x + 1.5 * x * math.log(x)


def pta_monopole_correlation(sep_deg: float) -> float:
    """Return the PTA clock-error monopole spatial correlation template.

    Errors in terrestrial time standards (e.g., TT(BIPM)) induce identical
    timing residuals across all pulsars regardless of sky position, yielding a
    spatially uniform correlation :math:`\\Gamma_{\\mathrm{mono}}(\\theta) = 1`
    for all :math:`\\theta \\in [0^\\circ, 180^\\circ]` (Agazie et al. 2023).

    Parameters
    ----------
    sep_deg : float
        Angular separation :math:`\\theta` in degrees
        (:math:`0 \\le \\theta \\le 180`).

    Returns
    -------
    float
        Monopole correlation value (``1.0``).
    """
    _validate_sep_deg(sep_deg, "sep_deg")
    return 1.0


def pta_dipole_correlation(sep_deg: float) -> float:
    """Return the PTA solar-system-ephemeris dipole spatial correlation template.

    Errors in the solar-system barycenter position induce dipolar timing
    residuals across the sky with spatial correlation
    :math:`\\Gamma_{\\mathrm{dip}}(\\theta) = \\cos\\theta \\in [-1, 1]`
    (Agazie et al. 2023).

    Parameters
    ----------
    sep_deg : float
        Angular separation :math:`\\theta` in degrees
        (:math:`0 \\le \\theta \\le 180`).

    Returns
    -------
    float
        Dipole correlation value :math:`\\cos\\theta` in ``[-1.0, 1.0]``.
    """
    sep = _validate_sep_deg(sep_deg, "sep_deg")
    if sep == 0.0:
        return 1.0
    if sep == 90.0:
        return 0.0
    if sep == 180.0:
        return -1.0
    return math.cos(math.radians(sep))


def pta_number_of_pairs(n_pulsars: int) -> int:
    """Compute the number of distinct pulsar pairs in a PTA.

    .. math::
        N_{\\mathrm{pairs}} = \\frac{N_p (N_p - 1)}{2}

    Parameters
    ----------
    n_pulsars : int
        Number of millisecond pulsars in the array (:math:`N_p \\ge 2`).

    Returns
    -------
    int
        Number of unordered distinct pulsar pairs.
    """
    n_p = _validate_int_at_least(n_pulsars, 2, "n_pulsars")
    return (n_p * (n_p - 1)) // 2


def pta_gwb_psd_s3(
    freq_hz: float,
    *,
    a_yr: float = DEFAULT_GWB_A_YR,
    gamma_psd: float = DEFAULT_GWB_GAMMA_PSD,
) -> float:
    """Compute the one-sided GWB timing-residual power spectral density :math:`S_R(f)`.

    Evaluates the standard power-law stochastic gravitational-wave background
    one-sided timing-residual PSD in :math:`\\mathrm{s}^3` (Romano & Cornish
    2017; Agazie et al. 2023):

    .. math::
        S_R(f) = \\frac{A_{\\mathrm{yr}}^2}{12 \\pi^2}
                 \\left(\\frac{f}{f_{\\mathrm{yr}}}\\right)^{-\\gamma}
                 f_{\\mathrm{yr}}^{-3}

    where :math:`f_{\\mathrm{yr}} = 1\\,\\mathrm{yr}^{-1}` and
    :math:`\\gamma = 3 - 2\\alpha` (:math:`\\gamma = 13/3` for circular
    GW-driven supermassive black hole binaries with :math:`\\alpha = -2/3`).

    Parameters
    ----------
    freq_hz : float
        Gravitational-wave frequency :math:`f` in Hz (:math:`> 0`).
    a_yr : float, optional
        Characteristic strain amplitude :math:`A_{\\mathrm{yr}}` at
        :math:`f_{\\mathrm{yr}}` (:math:`> 0`, default ``2.4e-15``).
    gamma_psd : float, optional
        Timing-residual PSD spectral index :math:`\\gamma` (:math:`> 1`,
        default ``13.0 / 3.0``).

    Returns
    -------
    float
        One-sided timing-residual power spectral density :math:`S_R(f)` in
        :math:`\\mathrm{s}^3`.
    """
    freq = _validate_positive(freq_hz, "freq_hz")
    amp = _validate_positive(a_yr, "a_yr")
    gamma = _require_finite_float(gamma_psd, "gamma_psd")
    if gamma <= 1.0:
        raise ValueError(f"gamma_psd must be > 1.0 for red-noise convergence, got {gamma_psd!r}")

    try:
        freq_ratio = freq / F_YR_HZ
        log_psd = (
            2.0 * math.log(amp)
            - math.log(12.0 * math.pi * math.pi)
            - gamma * math.log(freq_ratio)
            + 3.0 * math.log(JULIAN_YEAR_S)
        )
        psd = math.exp(log_psd)
    except OverflowError as exc:
        raise ValueError("Computed pta_gwb_psd_s3 overflowed floating-point range") from exc
    return _ensure_finite_positive_result(psd, "pta_gwb_psd_s3")


def pta_timing_residual_rms_ns(
    t_obs_yr: float,
    *,
    a_yr: float = DEFAULT_GWB_A_YR,
    alpha_strain: float = DEFAULT_GWB_ALPHA_STRAIN,
) -> float:
    """Compute the expected GWB red-noise timing-residual RMS in nanoseconds.

    Integrates the one-sided timing-residual PSD :math:`S_R(f)` analytically
    from the lowest resolved frequency :math:`f_{\\min} = 1 / T_{\\mathrm{obs}}`
    to :math:`\\infty` (Jenet et al. 2005; Anholm et al. 2009; Romano &
    Cornish 2017):

    .. math::
        \\sigma_R = \\sqrt{\\int_{1 / T_{\\mathrm{obs}}}^{\\infty} S_R(f)\\,df}
                  = \\frac{A_{\\mathrm{yr}}}{\\sqrt{12 \\pi^2 (\\gamma - 1)}}
                    \\, f_{\\mathrm{yr}}^{-1}
                    \\left(\\frac{T_{\\mathrm{obs}}}{1\\,\\mathrm{yr}}\\right)^{(\\gamma - 1) / 2}

    with :math:`\\gamma = 3 - 2\\alpha > 1` (equivalently :math:`\\alpha < 1`),
    converted to nanoseconds via :math:`10^9\\,\\mathrm{ns\\,s^{-1}}`.

    Parameters
    ----------
    t_obs_yr : float
        Total PTA observing baseline :math:`T_{\\mathrm{obs}}` in Julian years
        (:math:`> 0`).
    a_yr : float, optional
        Characteristic strain amplitude :math:`A_{\\mathrm{yr}}` at
        :math:`f_{\\mathrm{yr}}` (:math:`> 0`, default ``2.4e-15``).
    alpha_strain : float, optional
        Characteristic strain spectral index :math:`\\alpha` (:math:`< 1`,
        default ``-2.0 / 3.0`` corresponding to :math:`\\gamma = 13/3`).

    Returns
    -------
    float
        Expected red-noise timing-residual RMS :math:`\\sigma_R` in nanoseconds.
    """
    t_obs = _validate_positive(t_obs_yr, "t_obs_yr")
    amp = _validate_positive(a_yr, "a_yr")
    alpha = _require_finite_float(alpha_strain, "alpha_strain")
    gamma = 3.0 - 2.0 * alpha
    if gamma <= 1.0:
        raise ValueError(
            f"alpha_strain must satisfy alpha_strain < 1.0 (gamma = 3 - 2*alpha > 1.0), got {alpha_strain!r}"
        )

    gamma_minus_one = gamma - 1.0
    try:
        log_rms_ns = (
            math.log(amp)
            - 0.5 * math.log(12.0 * math.pi * math.pi * gamma_minus_one)
            + math.log(JULIAN_YEAR_S)
            + 0.5 * gamma_minus_one * math.log(t_obs)
            + math.log(NS_PER_S)
        )
        rms_ns = math.exp(log_rms_ns)
    except OverflowError as exc:
        raise ValueError("Computed pta_timing_residual_rms_ns overflowed floating-point range") from exc
    return _ensure_finite_positive_result(rms_ns, "pta_timing_residual_rms_ns")


def angular_separation_deg(
    ra1_deg: float,
    dec1_deg: float,
    ra2_deg: float,
    dec2_deg: float,
) -> float:
    """Compute the great-circle angular separation between two sky positions.

    Uses the numerically stable spherical Vincenty (1975) formula:

    .. math::
        \\theta = \\operatorname{atan2}\\!\\left(
            \\sqrt{
                (\\cos\\delta_2 \\sin\\Delta\\alpha)^2
                + (\\cos\\delta_1 \\sin\\delta_2
                   - \\sin\\delta_1 \\cos\\delta_2 \\cos\\Delta\\alpha)^2
            },\\;
            \\sin\\delta_1 \\sin\\delta_2
            + \\cos\\delta_1 \\cos\\delta_2 \\cos\\Delta\\alpha
        \\right)

    which avoids catastrophic cancellation for both arbitrarily small
    separations (:math:`\\theta \\to 0^\\circ`) and antipodal points
    (:math:`\\theta \\to 180^\\circ`).

    Parameters
    ----------
    ra1_deg : float
        Right ascension of the first pulsar in degrees (any finite real angle).
    dec1_deg : float
        Declination of the first pulsar in degrees (:math:`[-90, 90]`).
    ra2_deg : float
        Right ascension of the second pulsar in degrees (any finite real angle).
    dec2_deg : float
        Declination of the second pulsar in degrees (:math:`[-90, 90]`).

    Returns
    -------
    float
        Great-circle angular separation in degrees within ``[0.0, 180.0]``.
    """
    ra1 = _require_finite_float(ra1_deg, "ra1_deg")
    dec1 = _validate_dec_deg(dec1_deg, "dec1_deg")
    ra2 = _require_finite_float(ra2_deg, "ra2_deg")
    dec2 = _validate_dec_deg(dec2_deg, "dec2_deg")

    delta_ra_deg = (ra2 - ra1) % 360.0
    if delta_ra_deg > 180.0:
        delta_ra_deg -= 360.0

    dra = math.radians(delta_ra_deg)
    d1 = math.radians(dec1)
    d2 = math.radians(dec2)

    sin_d1 = math.sin(d1)
    cos_d1 = math.cos(d1)
    sin_d2 = math.sin(d2)
    cos_d2 = math.cos(d2)
    sin_dra = math.sin(dra)
    cos_dra = math.cos(dra)

    y = math.hypot(cos_d2 * sin_dra, cos_d1 * sin_d2 - sin_d1 * cos_d2 * cos_dra)
    x = sin_d1 * sin_d2 + cos_d1 * cos_d2 * cos_dra
    sep = math.degrees(math.atan2(y, x))
    return min(180.0, max(0.0, sep))


def evaluate_pta_pair_correlation(
    sep_deg: float,
    *,
    include_pulsar_term: bool = False,
) -> PTAPairCorrelation:
    """Evaluate Hellings-Downs, monopole, and dipole templates for a pulsar pair.

    Parameters
    ----------
    sep_deg : float
        Angular separation :math:`\\theta` in degrees
        (:math:`0 \\le \\theta \\le 180`).
    include_pulsar_term : bool, optional
        Whether to include the pulsar-term auto-correlation contribution at
        :math:`\\theta = 0^\\circ` (default ``False``).

    Returns
    -------
    PTAPairCorrelation
        Frozen dataclass containing all three diagnostic spatial correlation
        templates at ``sep_deg``.
    """
    sep = _validate_sep_deg(sep_deg, "sep_deg")
    with_pulsar = _require_bool(include_pulsar_term, "include_pulsar_term")
    return PTAPairCorrelation(
        sep_deg=sep,
        hellings_downs=hellings_downs_correlation(sep, include_pulsar_term=with_pulsar),
        monopole=pta_monopole_correlation(sep),
        dipole=pta_dipole_correlation(sep),
        include_pulsar_term=with_pulsar,
    )


def summarize_pta_gwb(
    n_pulsars: int,
    t_obs_yr: float,
    *,
    a_yr: float = DEFAULT_GWB_A_YR,
    alpha_strain: float = DEFAULT_GWB_ALPHA_STRAIN,
) -> PTAGWBForecast:
    """Summarize PTA pair count, GWB timing-residual PSD, and red-noise RMS.

    Parameters
    ----------
    n_pulsars : int
        Number of timed millisecond pulsars (:math:`N_p \\ge 2`).
    t_obs_yr : float
        Observing baseline :math:`T_{\\mathrm{obs}}` in Julian years (:math:`> 0`).
    a_yr : float, optional
        Characteristic strain amplitude :math:`A_{\\mathrm{yr}}` at
        :math:`f_{\\mathrm{yr}}` (:math:`> 0`, default ``2.4e-15``).
    alpha_strain : float, optional
        Characteristic strain spectral index :math:`\\alpha` (:math:`< 1`,
        default ``-2.0 / 3.0``).

    Returns
    -------
    PTAGWBForecast
        Frozen summary dataclass for the PTA array and GWB model.
    """
    n_p = _validate_int_at_least(n_pulsars, 2, "n_pulsars")
    t_obs = _validate_positive(t_obs_yr, "t_obs_yr")
    amp = _validate_positive(a_yr, "a_yr")
    alpha = _require_finite_float(alpha_strain, "alpha_strain")
    gamma = 3.0 - 2.0 * alpha
    if gamma <= 1.0:
        raise ValueError(
            f"alpha_strain must satisfy alpha_strain < 1.0 (gamma = 3 - 2*alpha > 1.0), got {alpha_strain!r}"
        )

    f_min_hz = 1.0 / (t_obs * JULIAN_YEAR_S)
    return PTAGWBForecast(
        n_pulsars=n_p,
        n_pairs=pta_number_of_pairs(n_p),
        t_obs_yr=t_obs,
        a_yr=amp,
        alpha_strain=alpha,
        gamma_psd=gamma,
        f_min_hz=f_min_hz,
        psd_at_f_min_s3=pta_gwb_psd_s3(f_min_hz, a_yr=amp, gamma_psd=gamma),
        psd_at_f_yr_s3=pta_gwb_psd_s3(F_YR_HZ, a_yr=amp, gamma_psd=gamma),
        timing_residual_rms_ns=pta_timing_residual_rms_ns(t_obs, a_yr=amp, alpha_strain=alpha),
    )
