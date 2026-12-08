"""Pure-Python galaxy clustering, projected correlation, pair-count estimator, and Kaiser RSD utilities.

Zero-dependency, offline utilities for two-point spatial and projected galaxy
clustering analyses without requiring ``astropy`` or ``scipy``:

- **Power-law 3D two-point correlation function** (Peebles 1980; Davis &
  Peebles 1983; Zehavi et al. 2011):
  :math:`\\xi(r) = (r / r_0)^{-\\gamma}`.
- **Exact analytical Abel projection** :math:`w_p(r_p)` (Davis & Peebles 1983,
  Eq. 10; Zehavi et al. 2011):
  :math:`w_p(r_p) = 2 \\int_{r_p}^{\\infty} \\frac{r\\,\\xi(r)}{\\sqrt{r^2 - r_p^2}}\\,dr
  = r_p \\left(\\frac{r_0}{r_p}\\right)^{\\gamma}
  \\frac{\\sqrt{\\pi}\\,\\Gamma((\\gamma - 1)/2)}{\\Gamma(\\gamma / 2)}`
  for :math:`\\gamma > 1`, evaluated stably in log-space via ``math.lgamma``,
  together with its exact analytical inversion :math:`r_0(r_p, w_p, \\gamma)`.
- **Landy & Szalay (1993, ApJ, 412, 64)** minimum-variance normalized
  pair-count correlation estimator:
  :math:`\\hat{\\xi} = \\frac{DD - 2\\,DR + RR}{RR}`.
- **Kaiser (1987, MNRAS, 227, 1)** linear redshift-space distortion (RSD)
  monopole boost factor :math:`1 + \\frac{2}{3}\\beta + \\frac{1}{5}\\beta^2`
  and linear quadrupole-to-monopole ratio
  :math:`\\frac{\\frac{4}{3}\\beta + \\frac{4}{7}\\beta^2}{1 + \\frac{2}{3}\\beta + \\frac{1}{5}\\beta^2}`
  for :math:`\\beta = f(\\Omega_m) / b \\ge 0`.
- **Relative linear galaxy bias** from power-law correlation lengths:
  :math:`b = (r_{0,\\mathrm{tracer}} / r_{0,\\mathrm{DM}})^{\\gamma / 2}`.

References
----------
- Peebles, P. J. E. (1980), *The Large-Scale Structure of the Universe*,
  Princeton University Press.
- Davis, M., & Peebles, P. J. E. (1983), ApJ, 267, 465.
- Kaiser, N. (1987), MNRAS, 227, 1.
- Landy, S. D., & Szalay, A. S. (1993), ApJ, 412, 64.
- Zehavi, I., Zheng, Z., Weinberg, D. H., et al. (2011), ApJ, 736, 59.
"""

from __future__ import annotations

from dataclasses import dataclass
import math
from typing import Any

__all__ = [
    "DEFAULT_CLUSTERING_GAMMA",
    "KAISER_MONOPOLE_LINEAR_COEFF",
    "KAISER_MONOPOLE_QUAD_COEFF",
    "KAISER_QUADRUPOLE_LINEAR_COEFF",
    "KAISER_QUADRUPOLE_QUAD_COEFF",
    "Z11_LSTAR_R0_MPC_H",
    "KaiserRSDSummary",
    "PowerLawClusteringSummary",
    "correlation_bias_ratio",
    "kaiser87_quadrupole_to_monopole",
    "kaiser87_rsd_boost",
    "landy_szalay_estimator",
    "powerlaw_xi_r",
    "projected_wp_powerlaw_mpc",
    "r0_from_projected_wp_mpc",
]

# ---------------------------------------------------------------------------
# Literature constants
# ---------------------------------------------------------------------------

#: Canonical galaxy two-point correlation power-law slope gamma (Peebles 1980;
#: Davis & Peebles 1983; Zehavi et al. 2011).
DEFAULT_CLUSTERING_GAMMA: float = 1.8

#: Typical L_* galaxy correlation length r_0 [h^-1 Mpc] at z ~ 0.1 (Zehavi et al. 2011).
Z11_LSTAR_R0_MPC_H: float = 5.5

#: Kaiser (1987) monopole RSD linear coefficient (2/3).
KAISER_MONOPOLE_LINEAR_COEFF: float = 2.0 / 3.0

#: Kaiser (1987) monopole RSD quadratic coefficient (1/5).
KAISER_MONOPOLE_QUAD_COEFF: float = 1.0 / 5.0

#: Kaiser (1987) quadrupole RSD linear coefficient (4/3).
KAISER_QUADRUPOLE_LINEAR_COEFF: float = 4.0 / 3.0

#: Kaiser (1987) quadrupole RSD quadratic coefficient (4/7).
KAISER_QUADRUPOLE_QUAD_COEFF: float = 4.0 / 7.0

#: Precomputed 0.5 * ln(pi) for Abel projection factor computation.
_HALF_LOG_PI: float = 0.5 * math.log(math.pi)


# ---------------------------------------------------------------------------
# Internal input validation helpers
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


def _validate_projection_gamma(gamma: float) -> float:
    out = _require_finite_float(gamma, "gamma")
    if out <= 1.0:
        raise ValueError(f"gamma must be strictly greater than 1.0 for Abel projection, got {gamma!r}")
    return out


def _log_abel_projection_factor(gamma: float) -> float:
    """Return ln(sqrt(pi) * Gamma((gamma - 1) / 2) / Gamma(gamma / 2)) for gamma > 1."""
    return _HALF_LOG_PI + math.lgamma(0.5 * (gamma - 1.0)) - math.lgamma(0.5 * gamma)


# ---------------------------------------------------------------------------
# Two-point correlation & projected correlation functions
# ---------------------------------------------------------------------------


def powerlaw_xi_r(
    r_mpc: float,
    r0_mpc: float,
    *,
    gamma: float = DEFAULT_CLUSTERING_GAMMA,
) -> float:
    """Power-law 3D two-point galaxy correlation function :math:`\\xi(r)`.

    Evaluates the canonical power-law parameterization (Peebles 1980;
    Davis & Peebles 1983; Zehavi et al. 2011):

    .. math::
        \\xi(r) = \\left(\\frac{r}{r_0}\\right)^{-\\gamma}

    Returns exact ``1.0`` when ``r_mpc == r0_mpc``.

    Parameters
    ----------
    r_mpc:
        3D comoving separation :math:`r > 0` [Mpc] (or :math:`h^{-1}\\,\\mathrm{Mpc}`
        provided ``r0_mpc`` uses the same units).
    r0_mpc:
        Correlation length :math:`r_0 > 0` [Mpc] at which :math:`\\xi(r_0) = 1`.
    gamma:
        Power-law slope :math:`\\gamma > 0` (default ``1.8``).

    Returns
    -------
    float
        Dimensionless two-point correlation amplitude :math:`\\xi(r) > 0`.
    """
    r = _validate_positive(r_mpc, "r_mpc")
    r0 = _validate_positive(r0_mpc, "r0_mpc")
    g = _validate_positive(gamma, "gamma")
    if r == r0:
        return 1.0
    return math.pow(r / r0, -g)


def projected_wp_powerlaw_mpc(
    r_p_mpc: float,
    r0_mpc: float,
    *,
    gamma: float = DEFAULT_CLUSTERING_GAMMA,
) -> float:
    """Exact analytical Abel-projected correlation function :math:`w_p(r_p)`.

    Projects the 3D power-law correlation function
    :math:`\\xi(r) = (r / r_0)^{-\\gamma}` along the line of sight to eliminate
    redshift-space distortions (Davis & Peebles 1983, Eq. 10; Zehavi et al. 2011):

    .. math::
        w_p(r_p) = 2 \\int_{r_p}^{\\infty}
                   \\frac{r\\,\\xi(r)}{\\sqrt{r^2 - r_p^2}}\\,dr
                 = r_p \\left(\\frac{r_0}{r_p}\\right)^{\\gamma}
                   \\frac{\\sqrt{\\pi}\\,\\Gamma((\\gamma - 1)/2)}{\\Gamma(\\gamma / 2)}

    Valid for :math:`\\gamma > 1`; computed stably in log-space via
    ``math.lgamma`` so that large :math:`\\gamma` values do not suffer from
    intermediate Gamma-function overflow.

    Parameters
    ----------
    r_p_mpc:
        Projected transverse separation :math:`r_p > 0` [Mpc].
    r0_mpc:
        3D correlation length :math:`r_0 > 0` [Mpc].
    gamma:
        Power-law slope :math:`\\gamma > 1.0` (default ``1.8``).

    Returns
    -------
    float
        Projected correlation function :math:`w_p(r_p)` [Mpc].
    """
    r_p = _validate_positive(r_p_mpc, "r_p_mpc")
    r0 = _validate_positive(r0_mpc, "r0_mpc")
    g = _validate_projection_gamma(gamma)
    log_wp = math.log(r_p) + g * (math.log(r0) - math.log(r_p)) + _log_abel_projection_factor(g)
    return math.exp(log_wp)


def r0_from_projected_wp_mpc(
    r_p_mpc: float,
    wp_mpc: float,
    *,
    gamma: float = DEFAULT_CLUSTERING_GAMMA,
) -> float:
    """Recover the 3D correlation length :math:`r_0` from :math:`w_p(r_p)`.

    Exact analytical inverse of :func:`projected_wp_powerlaw_mpc`:

    .. math::
        r_0 = r_p \\left[
              \\frac{w_p(r_p)}{r_p}
              \\frac{\\Gamma(\\gamma / 2)}{\\sqrt{\\pi}\\,\\Gamma((\\gamma - 1)/2)}
              \\right]^{1/\\gamma}

    Parameters
    ----------
    r_p_mpc:
        Projected transverse separation :math:`r_p > 0` [Mpc].
    wp_mpc:
        Measured projected correlation function :math:`w_p(r_p) > 0` [Mpc].
    gamma:
        Power-law slope :math:`\\gamma > 1.0` (default ``1.8``).

    Returns
    -------
    float
        Inferred 3D correlation length :math:`r_0` [Mpc].
    """
    r_p = _validate_positive(r_p_mpc, "r_p_mpc")
    wp = _validate_positive(wp_mpc, "wp_mpc")
    g = _validate_projection_gamma(gamma)
    log_r_p = math.log(r_p)
    log_r0 = log_r_p + (math.log(wp) - log_r_p - _log_abel_projection_factor(g)) / g
    return math.exp(log_r0)


# ---------------------------------------------------------------------------
# Pair-count estimator, Kaiser RSD, and linear galaxy bias
# ---------------------------------------------------------------------------


def landy_szalay_estimator(dd: float, dr: float, rr: float) -> float:
    """Landy & Szalay (1993) minimum-variance normalized pair-count estimator.

    Computes the standard Landy & Szalay (1993, ApJ, 412, 64) estimator from
    normalized data-data (:math:`DD`), data-random (:math:`DR`), and
    random-random (:math:`RR`) pair counts:

    .. math::
        \\hat{\\xi} = \\frac{DD - 2\\,DR + RR}{RR}

    Returns exact ``0.0`` for an unclustered distribution with ``dd == dr == rr``.

    Parameters
    ----------
    dd:
        Normalized data-data pair count :math:`DD \\ge 0`.
    dr:
        Normalized data-random pair count :math:`DR \\ge 0`.
    rr:
        Normalized random-random pair count :math:`RR > 0`.

    Returns
    -------
    float
        Estimated two-point correlation value :math:`\\hat{\\xi}`.
    """
    dd_val = _validate_non_negative(dd, "dd")
    dr_val = _validate_non_negative(dr, "dr")
    rr_val = _validate_positive(rr, "rr")
    return ((dd_val - dr_val) + (rr_val - dr_val)) / rr_val


def kaiser87_rsd_boost(beta_rsd: float) -> float:
    """Kaiser (1987) linear redshift-space distortion monopole boost factor.

    Evaluates the angle-averaged linear redshift-space enhancement of the
    monopole power spectrum / two-point correlation function on large scales
    (Kaiser 1987, MNRAS, 227, 1):

    .. math::
        \\frac{P_0^s(k)}{P^r(k)} = \\frac{\\xi_0^s(s)}{\\xi^r(s)}
        = 1 + \\frac{2}{3}\\beta + \\frac{1}{5}\\beta^2

    where :math:`\\beta = f(\\Omega_m) / b` is the linear redshift-space
    distortion parameter. Returns exact ``1.0`` at ``beta_rsd == 0.0`` and is
    strictly increasing for :math:`\\beta \\ge 0`.

    Parameters
    ----------
    beta_rsd:
        Redshift-space distortion parameter :math:`\\beta = f(\\Omega_m)/b \\ge 0`.

    Returns
    -------
    float
        Dimensionless monopole boost factor :math:`\\ge 1.0`.
    """
    beta = _validate_non_negative(beta_rsd, "beta_rsd")
    if beta == 0.0:
        return 1.0
    return 1.0 + KAISER_MONOPOLE_LINEAR_COEFF * beta + KAISER_MONOPOLE_QUAD_COEFF * beta * beta


def kaiser87_quadrupole_to_monopole(beta_rsd: float) -> float:
    """Kaiser (1987) linear quadrupole-to-monopole ratio.

    Evaluates the linear-theory Kaiser (1987, MNRAS, 227, 1) quadrupole-to-
    monopole ratio as a function of :math:`\\beta = f(\\Omega_m) / b`:

    .. math::
        \\frac{\\xi_2}{\\xi_0}
        = \\frac{\\frac{4}{3}\\beta + \\frac{4}{7}\\beta^2}
               {1 + \\frac{2}{3}\\beta + \\frac{1}{5}\\beta^2}

    Returns exact ``0.0`` at ``beta_rsd == 0.0`` and asymptotically approaches
    :math:`20 / 7 \\approx 2.8571` as :math:`\\beta \\to \\infty`.

    Parameters
    ----------
    beta_rsd:
        Redshift-space distortion parameter :math:`\\beta = f(\\Omega_m)/b \\ge 0`.

    Returns
    -------
    float
        Dimensionless linear quadrupole-to-monopole ratio :math:`\\ge 0.0`.
    """
    beta = _validate_non_negative(beta_rsd, "beta_rsd")
    if beta == 0.0:
        return 0.0
    if beta > 1.0:
        inv_b = 1.0 / beta
        num = KAISER_QUADRUPOLE_QUAD_COEFF + KAISER_QUADRUPOLE_LINEAR_COEFF * inv_b
        den = (
            KAISER_MONOPOLE_QUAD_COEFF
            + KAISER_MONOPOLE_LINEAR_COEFF * inv_b
            + inv_b * inv_b
        )
        return num / den
    num = KAISER_QUADRUPOLE_LINEAR_COEFF * beta + KAISER_QUADRUPOLE_QUAD_COEFF * beta * beta
    den = 1.0 + KAISER_MONOPOLE_LINEAR_COEFF * beta + KAISER_MONOPOLE_QUAD_COEFF * beta * beta
    return num / den


def correlation_bias_ratio(
    r0_tracer_mpc: float,
    r0_dm_mpc: float,
    *,
    gamma: float = DEFAULT_CLUSTERING_GAMMA,
) -> float:
    """Relative linear galaxy bias :math:`b` from power-law correlation lengths.

    Under linear biasing :math:`\\xi_{\\mathrm{tracer}}(r) = b^2 \\xi_{\\mathrm{DM}}(r)`
    for power-law correlation functions sharing slope :math:`\\gamma`:

    .. math::
        b = \\left(\\frac{r_{0,\\mathrm{tracer}}}{r_{0,\\mathrm{DM}}}\\right)^{\\gamma / 2}

    Returns exact ``1.0`` when ``r0_tracer_mpc == r0_dm_mpc``.

    Parameters
    ----------
    r0_tracer_mpc:
        Tracer (galaxy) correlation length :math:`r_{0,\\mathrm{tracer}} > 0` [Mpc].
    r0_dm_mpc:
        Dark-matter correlation length :math:`r_{0,\\mathrm{DM}} > 0` [Mpc].
    gamma:
        Shared power-law slope :math:`\\gamma > 0` (default ``1.8``).

    Returns
    -------
    float
        Relative linear bias :math:`b > 0`.
    """
    r0_tr = _validate_positive(r0_tracer_mpc, "r0_tracer_mpc")
    r0_dm = _validate_positive(r0_dm_mpc, "r0_dm_mpc")
    g = _validate_positive(gamma, "gamma")
    if r0_tr == r0_dm:
        return 1.0
    return math.pow(r0_tr / r0_dm, 0.5 * g)


# ---------------------------------------------------------------------------
# Frozen result containers
# ---------------------------------------------------------------------------


@dataclass(frozen=True)
class PowerLawClusteringSummary:
    """Immutable summary of 3D and Abel-projected power-law galaxy clustering.

    Attributes
    ----------
    r_p_mpc:
        Projected separation :math:`r_p > 0` [Mpc].
    r0_mpc:
        3D correlation length :math:`r_0 > 0` [Mpc].
    gamma:
        Power-law slope :math:`\\gamma > 1.0`.
    xi_at_rp:
        3D correlation amplitude evaluated at :math:`r = r_p`, :math:`\\xi(r_p)`.
    wp_mpc:
        Abel-projected correlation function :math:`w_p(r_p)` [Mpc].
    projection_factor:
        Dimensionless Abel projection prefactor
        :math:`\\sqrt{\\pi}\\,\\Gamma((\\gamma - 1)/2) / \\Gamma(\\gamma / 2)`.
    """

    r_p_mpc: float
    r0_mpc: float
    gamma: float
    xi_at_rp: float
    wp_mpc: float
    projection_factor: float

    def __post_init__(self) -> None:
        _validate_positive(self.r_p_mpc, "r_p_mpc")
        _validate_positive(self.r0_mpc, "r0_mpc")
        _validate_projection_gamma(self.gamma)
        _validate_positive(self.xi_at_rp, "xi_at_rp")
        _validate_positive(self.wp_mpc, "wp_mpc")
        _validate_positive(self.projection_factor, "projection_factor")

    @classmethod
    def from_powerlaw(
        cls,
        r_p_mpc: float,
        r0_mpc: float,
        *,
        gamma: float = DEFAULT_CLUSTERING_GAMMA,
    ) -> PowerLawClusteringSummary:
        """Construct a validated summary from ``(r_p_mpc, r0_mpc, gamma)``."""
        r_p = _validate_positive(r_p_mpc, "r_p_mpc")
        r0 = _validate_positive(r0_mpc, "r0_mpc")
        g = _validate_projection_gamma(gamma)
        xi_rp = powerlaw_xi_r(r_p, r0, gamma=g)
        wp = projected_wp_powerlaw_mpc(r_p, r0, gamma=g)
        proj = math.exp(_log_abel_projection_factor(g))
        return cls(
            r_p_mpc=r_p,
            r0_mpc=r0,
            gamma=g,
            xi_at_rp=xi_rp,
            wp_mpc=wp,
            projection_factor=proj,
        )

    @classmethod
    def from_projected_wp(
        cls,
        r_p_mpc: float,
        wp_mpc: float,
        *,
        gamma: float = DEFAULT_CLUSTERING_GAMMA,
    ) -> PowerLawClusteringSummary:
        """Invert ``wp_mpc`` at ``r_p_mpc`` to recover ``r0_mpc`` and build a summary."""
        r_p = _validate_positive(r_p_mpc, "r_p_mpc")
        wp = _validate_positive(wp_mpc, "wp_mpc")
        g = _validate_projection_gamma(gamma)
        r0 = r0_from_projected_wp_mpc(r_p, wp, gamma=g)
        xi_rp = powerlaw_xi_r(r_p, r0, gamma=g)
        proj = math.exp(_log_abel_projection_factor(g))
        return cls(
            r_p_mpc=r_p,
            r0_mpc=r0,
            gamma=g,
            xi_at_rp=xi_rp,
            wp_mpc=wp,
            projection_factor=proj,
        )


@dataclass(frozen=True)
class KaiserRSDSummary:
    """Immutable summary of Kaiser (1987) linear redshift-space distortions.

    Attributes
    ----------
    beta_rsd:
        Redshift-space distortion parameter :math:`\\beta = f(\\Omega_m) / b \\ge 0`.
    monopole_boost:
        Linear monopole enhancement :math:`1 + \\frac{2}{3}\\beta + \\frac{1}{5}\\beta^2`.
    quadrupole_to_monopole:
        Linear quadrupole-to-monopole ratio
        :math:`(\\frac{4}{3}\\beta + \\frac{4}{7}\\beta^2) / (1 + \\frac{2}{3}\\beta + \\frac{1}{5}\\beta^2)`.
    """

    beta_rsd: float
    monopole_boost: float
    quadrupole_to_monopole: float

    def __post_init__(self) -> None:
        _validate_non_negative(self.beta_rsd, "beta_rsd")
        boost = _require_finite_float(self.monopole_boost, "monopole_boost")
        if boost < 1.0:
            raise ValueError(f"monopole_boost must be >= 1.0, got {self.monopole_boost!r}")
        _validate_non_negative(self.quadrupole_to_monopole, "quadrupole_to_monopole")

    @classmethod
    def from_beta(cls, beta_rsd: float) -> KaiserRSDSummary:
        """Evaluate Kaiser (1987) RSD quantities directly from :math:`\\beta`."""
        beta = _validate_non_negative(beta_rsd, "beta_rsd")
        return cls(
            beta_rsd=beta,
            monopole_boost=kaiser87_rsd_boost(beta),
            quadrupole_to_monopole=kaiser87_quadrupole_to_monopole(beta),
        )

    @classmethod
    def from_growth_and_bias(
        cls,
        growth_rate_f: float,
        linear_bias: float,
    ) -> KaiserRSDSummary:
        """Evaluate Kaiser (1987) RSD quantities from :math:`f(\\Omega_m)` and :math:`b`."""
        f_val = _validate_non_negative(growth_rate_f, "growth_rate_f")
        b_val = _validate_positive(linear_bias, "linear_bias")
        return cls.from_beta(f_val / b_val)
