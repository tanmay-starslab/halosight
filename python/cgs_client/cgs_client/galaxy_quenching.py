"""Pure-Python galaxy quenching physics utilities for HaloSight.

Zero-dependency, offline utilities implementing canonical analytical models of
galaxy star-formation quenching across mass, halo-accretion, and satellite
environment regimes, without requiring ``astropy`` or ``scipy``:

- **Peng et al. (2010) separable mass and environment quenching**:
  Mass-quenching efficiency
  :math:`\\epsilon_m(M_\\star) = 1 - \\exp\\![-(M_\\star / M^*)^p]`,
  excess environmental quenching efficiency
  :math:`\\epsilon_\\rho = [f_Q(\\delta) - f_Q(\\delta_0)] / [1 - f_Q(\\delta_0)]`,
  and separable combined quenched fraction
  :math:`f_Q = \\epsilon_m + \\epsilon_\\rho - \\epsilon_m \\epsilon_\\rho = 1 - (1 - \\epsilon_m)(1 - \\epsilon_\\rho)`.
- **Dekel & Birnboim (2006) virial shock heating and cold-stream accretion**:
  Critical shock-heating halo mass :math:`M_{\\mathrm{shock}} \\approx 10^{12}\\,M_\\odot`
  and high-redshift cold-stream penetration threshold
  :math:`M_{\\mathrm{stream}}(z) \\approx M_{\\mathrm{shock}} f_{\\mathrm{stream}} [(1 + z) / 3]^{3.8}`
  classifying halos into ``"cold_mode"``, ``"cold_streams_in_hot_halo"``, and
  ``"hot_mode_quenched"`` regimes. In the low-redshift universe, halo shock
  heating provides the hot circumgalactic atmosphere that enables preventive
  radio-mode AGN feedback tied to central black hole mass and velocity
  dispersion (Bluck et al. 2020).
- **Wetzel et al. (2013) delayed-then-rapid satellite quenching**:
  Two-stage satellite star-formation rate evolution with a constant delay phase
  for :math:`0 \\le t \\le t_{\\mathrm{delay}}` followed by exponential fading
  :math:`\\mathrm{SFR}(t) = \\mathrm{SFR}_0 \\exp[-(t - t_{\\mathrm{delay}}) / \\tau_{\\mathrm{fade}}]`
  for :math:`t > t_{\\mathrm{delay}}`, plus exact inversion for the exponential
  e-folding quenching timescale :math:`\\tau_Q = \\Delta t / \\ln(\\mathrm{SFR}_i / \\mathrm{SFR}_f)`.

References
----------
- Dekel, A. & Birnboim, Y. (2006), MNRAS, 368, 2 (virial shocks, bimodal
  cold/hot accretion, and high-redshift cold streams; Fig. 7 / Eq. 39).
- van den Bosch, F. C., Aquino, D., Yang, X., et al. (2008), MNRAS, 387, 79
  (satellite excess quenching efficiency).
- Peng, Y.-j., Lilly, S. J., Kovač, K., et al. (2010), ApJ, 721, 193
  (separable mass and environment quenching; Eq. 5, Eq. 12, Table 1).
- Wetzel, A. R., Tinker, J. L., Conroy, C., & van den Bosch, F. C. (2013),
  MNRAS, 432, 336 (delayed-then-rapid satellite quenching; Eq. 2).
- Bluck, A. F. L., Maiolino, R., Sánchez, S. F., et al. (2020), MNRAS, 492, 96
  (physical drivers of central vs. satellite quenching across stellar mass,
  central velocity dispersion, and halo mass).
"""

from __future__ import annotations

from dataclasses import dataclass
import math
from typing import Any, Literal

__all__ = [
    "AccretionRegime",
    "DEFAULT_F_STREAM",
    "DEFAULT_MASS_QUENCH_SLOPE",
    "DEFAULT_M_SHOCK_MSUN",
    "DEFAULT_M_STAR_CHAR_MSUN",
    "DEFAULT_TAU_FADE_GYR",
    "DEFAULT_T_DELAY_GYR",
    "DEFAULT_Z_STREAM_MIN",
    "DEKEL_BIRNBOIM_STREAM_EXPONENT",
    "HaloAccretionClassification",
    "QuenchingBudget",
    "SatelliteQuenchingState",
    "classify_halo_accretion_regime",
    "dekel_birnboim06_stream_mass_msun",
    "evaluate_halo_accretion",
    "evaluate_peng10_quenching_budget",
    "evaluate_satellite_quenching",
    "exponential_quenching_timescale_gyr",
    "peng10_combined_quenched_fraction",
    "peng10_environment_quenching_efficiency",
    "peng10_mass_quenching_efficiency",
    "wetzel13_satellite_sfr_evolution",
]

#: Characteristic Schechter / mass-quenching stellar mass M* [Msun]
#: (Peng et al. 2010, ApJ 721, 193: log10(M*/Msun) = 10.67).
DEFAULT_M_STAR_CHAR_MSUN: float = 10.0**10.67

#: Default power-law slope p in Peng et al. (2010) mass-quenching efficiency.
DEFAULT_MASS_QUENCH_SLOPE: float = 1.0

#: Critical virial shock-heating halo mass M_shock [Msun] (Dekel & Birnboim 2006).
DEFAULT_M_SHOCK_MSUN: float = 1.0e12

#: Default dimensionless cold-stream penetration prefactor f_stream.
DEFAULT_F_STREAM: float = 1.0

#: Minimum redshift for cold streams penetrating hot virialized halos
#: (Dekel & Birnboim 2006, Fig. 7).
DEFAULT_Z_STREAM_MIN: float = 2.0

#: Power-law redshift exponent in M_stream(z) = M_shock * f_stream * ((1 + z) / 3)^3.8
#: (Dekel & Birnboim 2006, Fig. 7 / Eq. 39).
DEKEL_BIRNBOIM_STREAM_EXPONENT: float = 3.8

#: Fiducial Wetzel et al. (2013) satellite quenching delay time t_delay [Gyr].
DEFAULT_T_DELAY_GYR: float = 2.5

#: Fiducial Wetzel et al. (2013) rapid satellite fading e-folding timescale tau_fade [Gyr].
DEFAULT_TAU_FADE_GYR: float = 0.5

#: Classification labels for Dekel & Birnboim (2006) halo gas accretion regimes.
AccretionRegime = Literal["cold_mode", "cold_streams_in_hot_halo", "hot_mode_quenched"]


@dataclass(frozen=True)
class QuenchingBudget:
    """Separable Peng et al. (2010) mass and environment quenching budget.

    Attributes
    ----------
    m_star_msun:
        Galaxy stellar mass :math:`M_\\star` [Msun].
    eps_mass:
        Mass-quenching efficiency :math:`\\epsilon_m(M_\\star) \\in [0, 1]`.
    eps_env:
        Environment-quenching efficiency :math:`\\epsilon_\\rho \\in [0, 1]`.
    f_quenched:
        Combined quenched fraction
        :math:`f_Q = \\epsilon_m + \\epsilon_\\rho - \\epsilon_m \\epsilon_\\rho \\in [0, 1]`.
    f_star_forming:
        Surviving star-forming fraction
        :math:`f_{\\mathrm{SF}} = (1 - \\epsilon_m)(1 - \\epsilon_\\rho) = 1 - f_Q \\in [0, 1]`.
    """

    m_star_msun: float
    eps_mass: float
    eps_env: float
    f_quenched: float
    f_star_forming: float


@dataclass(frozen=True)
class HaloAccretionClassification:
    """Dekel & Birnboim (2006) virial shock and cold-stream regime summary.

    Attributes
    ----------
    m_halo_msun:
        Dark-matter halo mass :math:`M_h` [Msun].
    redshift:
        Cosmological redshift :math:`z \\ge 0`.
    m_shock_msun:
        Critical virial shock mass :math:`M_{\\mathrm{shock}}` [Msun].
    m_stream_msun:
        Upper cold-stream penetration threshold :math:`M_{\\mathrm{stream}}(z)` [Msun].
    regime:
        Accretion regime: ``"cold_mode"``, ``"cold_streams_in_hot_halo"``, or
        ``"hot_mode_quenched"``.
    """

    m_halo_msun: float
    redshift: float
    m_shock_msun: float
    m_stream_msun: float
    regime: AccretionRegime


@dataclass(frozen=True)
class SatelliteQuenchingState:
    """Wetzel et al. (2013) delayed-then-rapid satellite quenching snapshot.

    Attributes
    ----------
    t_since_infall_gyr:
        Elapsed time since first infall into the host halo :math:`t \\ge 0` [Gyr].
    sfr_infall_msun_yr:
        Initial star-formation rate at infall :math:`\\mathrm{SFR}_0 > 0` [Msun yr^-1].
    sfr_msun_yr:
        Current star-formation rate :math:`\\mathrm{SFR}(t)` [Msun yr^-1].
    sfr_fraction:
        Retained SFR fraction :math:`\\mathrm{SFR}(t) / \\mathrm{SFR}_0 \\in [0, 1]`.
    t_delay_gyr:
        Unperturbed delay duration :math:`t_{\\mathrm{delay}} \\ge 0` [Gyr].
    tau_fade_gyr:
        Post-delay exponential fading timescale :math:`\\tau_{\\mathrm{fade}} > 0` [Gyr].
    in_delay_phase:
        ``True`` if :math:`t \\le t_{\\mathrm{delay}}`, ``False`` during exponential fading.
    """

    t_since_infall_gyr: float
    sfr_infall_msun_yr: float
    sfr_msun_yr: float
    sfr_fraction: float
    t_delay_gyr: float
    tau_fade_gyr: float
    in_delay_phase: bool


# ---------------------------------------------------------------------------
# Input validation helpers
# ---------------------------------------------------------------------------


def _is_bool_like(value: Any) -> bool:
    return isinstance(value, bool) or type(value).__name__ == "bool_"


def _validate_finite_real(value: Any, name: str) -> float:
    if _is_bool_like(value) or not isinstance(value, (int, float)):
        raise ValueError(f"{name} must be a finite real number, got {type(value).__name__}")
    out = float(value)
    if not math.isfinite(out):
        raise ValueError(f"{name} must be finite, got {value!r}")
    return out


def _validate_positive(value: Any, name: str) -> float:
    out = _validate_finite_real(value, name)
    if out <= 0.0:
        raise ValueError(f"{name} must be strictly positive, got {value!r}")
    return out


def _validate_nonnegative(value: Any, name: str) -> float:
    out = _validate_finite_real(value, name)
    if out < 0.0:
        raise ValueError(f"{name} must be non-negative, got {value!r}")
    return out


def _validate_unit_interval(value: Any, name: str, *, allow_one: bool = True) -> float:
    out = _validate_finite_real(value, name)
    if out < 0.0 or (out > 1.0 if allow_one else out >= 1.0):
        bound = "[0, 1]" if allow_one else "[0, 1)"
        raise ValueError(f"{name} must lie in {bound}, got {value!r}")
    return out


# ---------------------------------------------------------------------------
# Peng et al. (2010) mass & environment quenching
# ---------------------------------------------------------------------------


def peng10_mass_quenching_efficiency(
    m_star_msun: float,
    *,
    m_star_char_msun: float = DEFAULT_M_STAR_CHAR_MSUN,
    slope_p: float = DEFAULT_MASS_QUENCH_SLOPE,
) -> float:
    """Peng et al. (2010) mass-quenching efficiency :math:`\\epsilon_m(M_\\star)`.

    Computes

    .. math::

        \\epsilon_m(M_\\star) = 1 - \\exp\\!\\left[-\\left(\\frac{M_\\star}{M^*}\\right)^p\\right]

    using the cancellation-free identity ``-math.expm1(-x)`` so that small
    mass ratios :math:`M_\\star \\ll M^*` retain full floating-point precision.

    Parameters
    ----------
    m_star_msun:
        Galaxy stellar mass :math:`M_\\star > 0` [Msun].
    m_star_char_msun:
        Characteristic Schechter / quenching stellar mass :math:`M^* > 0` [Msun].
        Defaults to :math:`10^{10.67}\\,M_\\odot` (Peng et al. 2010).
    slope_p:
        Power-law exponent :math:`p > 0`. Defaults to ``1.0``.

    Returns
    -------
    float
        Mass-quenching efficiency :math:`\\epsilon_m \\in (0, 1]` (approaching
        ``0`` as :math:`M_\\star \\to 0` and ``1`` as :math:`M_\\star \\to \\infty`).

    References
    ----------
    Peng, Y.-j., Lilly, S. J., Kovač, K., et al. (2010), ApJ, 721, 193, Eq. 12.
    Bluck, A. F. L., et al. (2020), MNRAS, 492, 96.
    """
    m_star = _validate_positive(m_star_msun, "m_star_msun")
    m_char = _validate_positive(m_star_char_msun, "m_star_char_msun")
    p = _validate_positive(slope_p, "slope_p")

    log_x = p * (math.log(m_star) - math.log(m_char))
    if log_x > 700.0:
        return 1.0
    x = (m_star / m_char) if p == 1.0 else math.exp(log_x)
    return -math.expm1(-x)


def peng10_combined_quenched_fraction(eps_mass: float, eps_env: float) -> float:
    """Separable mass + environment quenched fraction (Peng et al. 2010).

    Computes the combined probability of being quenched by at least one of two
    independent channels (mass quenching and environmental quenching):

    .. math::

        f_Q = \\epsilon_m + \\epsilon_\\rho - \\epsilon_m \\epsilon_\\rho
            = 1 - (1 - \\epsilon_m)(1 - \\epsilon_\\rho)

    The expression is strictly symmetric in ``(eps_mass, eps_env)``, avoids
    catastrophic cancellation near ``0``, and attains exact boundary values
    ``0.0`` and ``1.0``.

    Parameters
    ----------
    eps_mass:
        Mass-quenching efficiency :math:`\\epsilon_m \\in [0, 1]`.
    eps_env:
        Environment-quenching efficiency :math:`\\epsilon_\\rho \\in [0, 1]`.

    Returns
    -------
    float
        Combined quenched fraction :math:`f_Q \\in [0, 1]`.

    References
    ----------
    Peng, Y.-j., Lilly, S. J., Kovač, K., et al. (2010), ApJ, 721, 193, §3.
    """
    em = _validate_unit_interval(eps_mass, "eps_mass", allow_one=True)
    ee = _validate_unit_interval(eps_env, "eps_env", allow_one=True)
    f_q = em + ee - em * ee
    return max(0.0, min(1.0, f_q))


def peng10_environment_quenching_efficiency(f_q_env: float, f_q_field: float) -> float:
    """Excess environmental quenching efficiency (van den Bosch+08; Peng+10, Eq. 5).

    Computes the fraction of galaxies that would have remained star-forming in
    the field (reference density :math:`\\delta_0`) but are quenched in the
    target environment (:math:`\\delta`):

    .. math::

        \\epsilon_\\rho(\\delta, \\delta_0) =
        \\frac{f_Q(\\delta) - f_Q(\\delta_0)}{1 - f_Q(\\delta_0)}

    Parameters
    ----------
    f_q_env:
        Quenched fraction in the target environment :math:`f_Q(\\delta) \\in [0, 1]`.
    f_q_field:
        Reference field quenched fraction :math:`f_Q(\\delta_0) \\in [0, 1)`.

    Returns
    -------
    float
        Excess environmental quenching efficiency :math:`\\epsilon_\\rho`.
        Equals ``0.0`` when :math:`f_Q(\\delta) = f_Q(\\delta_0)`, ``1.0`` when
        :math:`f_Q(\\delta) = 1`, and is negative if the target environment is
        less quenched than the reference field.

    References
    ----------
    van den Bosch, F. C., et al. (2008), MNRAS, 387, 79.
    Peng, Y.-j., Lilly, S. J., Kovač, K., et al. (2010), ApJ, 721, 193, Eq. 5.
    """
    fq_env = _validate_unit_interval(f_q_env, "f_q_env", allow_one=True)
    fq_field = _validate_unit_interval(f_q_field, "f_q_field", allow_one=False)
    return (fq_env - fq_field) / (1.0 - fq_field)


def evaluate_peng10_quenching_budget(
    m_star_msun: float,
    eps_env: float,
    *,
    m_star_char_msun: float = DEFAULT_M_STAR_CHAR_MSUN,
    slope_p: float = DEFAULT_MASS_QUENCH_SLOPE,
) -> QuenchingBudget:
    """Evaluate the full Peng et al. (2010) separable quenching budget.

    Parameters
    ----------
    m_star_msun:
        Galaxy stellar mass :math:`M_\\star > 0` [Msun].
    eps_env:
        Environment-quenching efficiency :math:`\\epsilon_\\rho \\in [0, 1]`.
    m_star_char_msun:
        Characteristic quenching stellar mass :math:`M^* > 0` [Msun].
    slope_p:
        Power-law exponent :math:`p > 0`.

    Returns
    -------
    QuenchingBudget
        Frozen summary of mass, environment, combined quenched, and surviving
        star-forming fractions.
    """
    m_star = _validate_positive(m_star_msun, "m_star_msun")
    ee = _validate_unit_interval(eps_env, "eps_env", allow_one=True)
    em = peng10_mass_quenching_efficiency(
        m_star,
        m_star_char_msun=m_star_char_msun,
        slope_p=slope_p,
    )
    f_q = peng10_combined_quenched_fraction(em, ee)
    f_sf = max(0.0, min(1.0, (1.0 - em) * (1.0 - ee)))
    return QuenchingBudget(
        m_star_msun=m_star,
        eps_mass=em,
        eps_env=ee,
        f_quenched=f_q,
        f_star_forming=f_sf,
    )


# ---------------------------------------------------------------------------
# Dekel & Birnboim (2006) virial shocks & cold streams
# ---------------------------------------------------------------------------


def dekel_birnboim06_stream_mass_msun(
    redshift: float,
    *,
    m_shock_msun: float = DEFAULT_M_SHOCK_MSUN,
    f_stream: float = DEFAULT_F_STREAM,
) -> float:
    """Upper halo mass for cold streams penetrating hot halos (Dekel & Birnboim 2006).

    Computes the high-redshift cold-stream penetration threshold

    .. math::

        M_{\\mathrm{stream}}(z) = M_{\\mathrm{shock}} \\, f_{\\mathrm{stream}}
        \\left(\\frac{1 + z}{3}\\right)^{3.8}

    At :math:`z = 2`, :math:`(1 + z) / 3 = 1` so
    :math:`M_{\\mathrm{stream}}(2) = M_{\\mathrm{shock}} f_{\\mathrm{stream}}`;
    for :math:`z > 2`, narrow cold filaments can penetrate virialized hot halos
    well above :math:`M_{\\mathrm{shock}}`.

    Parameters
    ----------
    redshift:
        Cosmological redshift :math:`z \\ge 0`.
    m_shock_msun:
        Critical virial shock-heating halo mass :math:`M_{\\mathrm{shock}} > 0`
        [Msun]. Defaults to :math:`10^{12}\\,M_\\odot`.
    f_stream:
        Dimensionless stream-penetration prefactor :math:`f_{\\mathrm{stream}} > 0`.
        Defaults to ``1.0``.

    Returns
    -------
    float
        Cold-stream penetration mass threshold :math:`M_{\\mathrm{stream}}(z)` [Msun].

    References
    ----------
    Dekel, A. & Birnboim, Y. (2006), MNRAS, 368, 2, Fig. 7 / Eq. 39.
    """
    z = _validate_nonnegative(redshift, "redshift")
    m_shock = _validate_positive(m_shock_msun, "m_shock_msun")
    f_s = _validate_positive(f_stream, "f_stream")
    return m_shock * f_s * math.pow((1.0 + z) / 3.0, DEKEL_BIRNBOIM_STREAM_EXPONENT)


def classify_halo_accretion_regime(
    m_halo_msun: float,
    redshift: float,
    *,
    m_shock_msun: float = DEFAULT_M_SHOCK_MSUN,
    f_stream: float = DEFAULT_F_STREAM,
    z_stream_min: float = DEFAULT_Z_STREAM_MIN,
) -> AccretionRegime:
    """Classify dark-matter halo gas accretion regime (Dekel & Birnboim 2006).

    Regime boundaries:

    - ``"cold_mode"`` if :math:`M_h < M_{\\mathrm{shock}}` (no stable virial shock).
    - ``"cold_streams_in_hot_halo"`` if
      :math:`M_{\\mathrm{shock}} \\le M_h \\le M_{\\mathrm{stream}}(z)` and
      :math:`z \\ge z_{\\mathrm{stream,min}}` (narrow cold filaments penetrate
      the hot virialized atmosphere).
    - ``"hot_mode_quenched"`` otherwise (stable hot virialized halo suppressing
      cold gas supply, enabling preventive AGN maintenance quenching; see also
      Bluck et al. 2020).

    Parameters
    ----------
    m_halo_msun:
        Dark-matter halo mass :math:`M_h > 0` [Msun].
    redshift:
        Cosmological redshift :math:`z \\ge 0`.
    m_shock_msun:
        Critical virial shock mass :math:`M_{\\mathrm{shock}} > 0` [Msun].
        Defaults to :math:`10^{12}\\,M_\\odot`.
    f_stream:
        Dimensionless cold-stream prefactor :math:`f_{\\mathrm{stream}} > 0`.
        Defaults to ``1.0``.
    z_stream_min:
        Minimum redshift for cold-stream penetration :math:`z_{\\mathrm{stream,min}} \\ge 0`.
        Defaults to ``2.0``.

    Returns
    -------
    AccretionRegime
        One of ``"cold_mode"``, ``"cold_streams_in_hot_halo"``, or
        ``"hot_mode_quenched"``.

    References
    ----------
    Dekel, A. & Birnboim, Y. (2006), MNRAS, 368, 2, Fig. 7.
    Bluck, A. F. L., et al. (2020), MNRAS, 492, 96.
    """
    m_halo = _validate_positive(m_halo_msun, "m_halo_msun")
    z = _validate_nonnegative(redshift, "redshift")
    m_shock = _validate_positive(m_shock_msun, "m_shock_msun")
    f_s = _validate_positive(f_stream, "f_stream")
    z_min = _validate_nonnegative(z_stream_min, "z_stream_min")

    if m_halo < m_shock:
        return "cold_mode"
    m_stream = dekel_birnboim06_stream_mass_msun(z, m_shock_msun=m_shock, f_stream=f_s)
    if z >= z_min and m_halo <= m_stream:
        return "cold_streams_in_hot_halo"
    return "hot_mode_quenched"


def evaluate_halo_accretion(
    m_halo_msun: float,
    redshift: float,
    *,
    m_shock_msun: float = DEFAULT_M_SHOCK_MSUN,
    f_stream: float = DEFAULT_F_STREAM,
    z_stream_min: float = DEFAULT_Z_STREAM_MIN,
) -> HaloAccretionClassification:
    """Evaluate Dekel & Birnboim (2006) halo accretion thresholds and regime.

    Parameters
    ----------
    m_halo_msun:
        Dark-matter halo mass :math:`M_h > 0` [Msun].
    redshift:
        Cosmological redshift :math:`z \\ge 0`.
    m_shock_msun:
        Critical virial shock mass :math:`M_{\\mathrm{shock}} > 0` [Msun].
    f_stream:
        Dimensionless cold-stream prefactor :math:`f_{\\mathrm{stream}} > 0`.
    z_stream_min:
        Minimum redshift for cold-stream penetration :math:`z_{\\mathrm{stream,min}} \\ge 0`.

    Returns
    -------
    HaloAccretionClassification
        Frozen summary containing :math:`M_{\\mathrm{shock}}`,
        :math:`M_{\\mathrm{stream}}(z)`, and the accretion regime label.
    """
    m_halo = _validate_positive(m_halo_msun, "m_halo_msun")
    z = _validate_nonnegative(redshift, "redshift")
    m_shock = _validate_positive(m_shock_msun, "m_shock_msun")
    f_s = _validate_positive(f_stream, "f_stream")
    z_min = _validate_nonnegative(z_stream_min, "z_stream_min")

    m_stream = dekel_birnboim06_stream_mass_msun(z, m_shock_msun=m_shock, f_stream=f_s)
    regime = classify_halo_accretion_regime(
        m_halo,
        z,
        m_shock_msun=m_shock,
        f_stream=f_s,
        z_stream_min=z_min,
    )
    return HaloAccretionClassification(
        m_halo_msun=m_halo,
        redshift=z,
        m_shock_msun=m_shock,
        m_stream_msun=m_stream,
        regime=regime,
    )


# ---------------------------------------------------------------------------
# Wetzel et al. (2013) delayed-then-rapid satellite quenching
# ---------------------------------------------------------------------------


def wetzel13_satellite_sfr_evolution(
    t_since_infall_gyr: float,
    sfr_infall_msun_yr: float,
    *,
    t_delay_gyr: float = DEFAULT_T_DELAY_GYR,
    tau_fade_gyr: float = DEFAULT_TAU_FADE_GYR,
) -> float:
    """Delayed-then-rapid satellite SFR evolution (Wetzel et al. 2013, Eq. 2).

    Computes

    .. math::

        \\mathrm{SFR}(t) =
        \\begin{cases}
            \\mathrm{SFR}_0, & 0 \\le t \\le t_{\\mathrm{delay}}, \\\\
            \\mathrm{SFR}_0 \\exp\\!\\left(-\\dfrac{t - t_{\\mathrm{delay}}}{\\tau_{\\mathrm{fade}}}\\right),
                & t > t_{\\mathrm{delay}}.
        \\end{cases}

    The profile is continuous at :math:`t = t_{\\mathrm{delay}}`.

    Parameters
    ----------
    t_since_infall_gyr:
        Time elapsed since satellite infall :math:`t \\ge 0` [Gyr].
    sfr_infall_msun_yr:
        Initial star-formation rate at infall :math:`\\mathrm{SFR}_0 > 0`
        [Msun yr^-1].
    t_delay_gyr:
        Unperturbed delay time :math:`t_{\\mathrm{delay}} \\ge 0` [Gyr].
        Defaults to ``2.5`` Gyr.
    tau_fade_gyr:
        Post-delay exponential fading e-folding timescale
        :math:`\\tau_{\\mathrm{fade}} > 0` [Gyr]. Defaults to ``0.5`` Gyr.

    Returns
    -------
    float
        Satellite star-formation rate :math:`\\mathrm{SFR}(t)` [Msun yr^-1].

    References
    ----------
    Wetzel, A. R., Tinker, J. L., Conroy, C., & van den Bosch, F. C. (2013),
    MNRAS, 432, 336, Eq. 2.
    """
    t = _validate_nonnegative(t_since_infall_gyr, "t_since_infall_gyr")
    sfr0 = _validate_positive(sfr_infall_msun_yr, "sfr_infall_msun_yr")
    t_delay = _validate_nonnegative(t_delay_gyr, "t_delay_gyr")
    tau_fade = _validate_positive(tau_fade_gyr, "tau_fade_gyr")

    if t <= t_delay:
        return sfr0
    return sfr0 * math.exp(-(t - t_delay) / tau_fade)


def evaluate_satellite_quenching(
    t_since_infall_gyr: float,
    sfr_infall_msun_yr: float,
    *,
    t_delay_gyr: float = DEFAULT_T_DELAY_GYR,
    tau_fade_gyr: float = DEFAULT_TAU_FADE_GYR,
) -> SatelliteQuenchingState:
    """Evaluate a Wetzel et al. (2013) satellite quenching state snapshot.

    Parameters
    ----------
    t_since_infall_gyr:
        Time elapsed since satellite infall :math:`t \\ge 0` [Gyr].
    sfr_infall_msun_yr:
        Initial star-formation rate at infall :math:`\\mathrm{SFR}_0 > 0`
        [Msun yr^-1].
    t_delay_gyr:
        Unperturbed delay time :math:`t_{\\mathrm{delay}} \\ge 0` [Gyr].
    tau_fade_gyr:
        Post-delay exponential fading timescale :math:`\\tau_{\\mathrm{fade}} > 0`
        [Gyr].

    Returns
    -------
    SatelliteQuenchingState
        Frozen snapshot of the satellite's SFR, retained fraction, and phase.
    """
    t = _validate_nonnegative(t_since_infall_gyr, "t_since_infall_gyr")
    sfr0 = _validate_positive(sfr_infall_msun_yr, "sfr_infall_msun_yr")
    t_delay = _validate_nonnegative(t_delay_gyr, "t_delay_gyr")
    tau_fade = _validate_positive(tau_fade_gyr, "tau_fade_gyr")

    in_delay = t <= t_delay
    sfr_frac = 1.0 if in_delay else math.exp(-(t - t_delay) / tau_fade)
    sfr_now = sfr0 * sfr_frac
    return SatelliteQuenchingState(
        t_since_infall_gyr=t,
        sfr_infall_msun_yr=sfr0,
        sfr_msun_yr=sfr_now,
        sfr_fraction=sfr_frac,
        t_delay_gyr=t_delay,
        tau_fade_gyr=tau_fade,
        in_delay_phase=in_delay,
    )


def exponential_quenching_timescale_gyr(
    sfr_initial: float,
    sfr_final: float,
    delta_t_gyr: float,
) -> float:
    """Exact exponential e-folding quenching timescale :math:`\\tau_Q`.

    Inverts :math:`\\mathrm{SFR}_f = \\mathrm{SFR}_i \\exp(-\\Delta t / \\tau_Q)`
    to obtain

    .. math::

        \\tau_Q = \\frac{\\Delta t}{\\ln(\\mathrm{SFR}_i / \\mathrm{SFR}_f)}

    Parameters
    ----------
    sfr_initial:
        Initial star-formation rate :math:`\\mathrm{SFR}_i > \\mathrm{SFR}_f > 0`
        [Msun yr^-1].
    sfr_final:
        Final star-formation rate :math:`0 < \\mathrm{SFR}_f < \\mathrm{SFR}_i`
        [Msun yr^-1].
    delta_t_gyr:
        Elapsed quenching duration :math:`\\Delta t > 0` [Gyr].

    Returns
    -------
    float
        Exponential e-folding quenching timescale :math:`\\tau_Q > 0` [Gyr].

    References
    ----------
    Wetzel, A. R., Tinker, J. L., Conroy, C., & van den Bosch, F. C. (2013),
    MNRAS, 432, 336, Eq. 2.
    """
    sfr_i = _validate_positive(sfr_initial, "sfr_initial")
    sfr_f = _validate_positive(sfr_final, "sfr_final")
    dt = _validate_positive(delta_t_gyr, "delta_t_gyr")
    if sfr_i <= sfr_f:
        raise ValueError(
            f"sfr_initial must be strictly greater than sfr_final, got "
            f"sfr_initial={sfr_initial!r}, sfr_final={sfr_final!r}"
        )

    ratio = sfr_i / sfr_f
    if ratio < 2.0:
        ln_ratio = math.log1p((sfr_i - sfr_f) / sfr_f)
    else:
        ln_ratio = math.log(sfr_i) - math.log(sfr_f)
    return dt / ln_ratio
