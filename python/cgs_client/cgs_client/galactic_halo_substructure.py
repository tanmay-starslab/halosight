"""Pure-Python dark-matter halo substructure physics.

Zero-dependency, offline utilities for computing the unevolved subhalo mass
function (SHMF), cumulative subhalo counts, subhalo mass fractions,
orbit-averaged tidal mass-loss timescales, analytical evolved subhalo bound
mass fractions, and dark-matter annihilation luminosity boost factors without
requiring ``astropy``, ``numpy``, or ``scipy``.

The unevolved subhalo mass function follows the Schechter-like parameterization
of Giocoli, Tormen & van den Bosch (2008) and Jiang & van den Bosch (2016):

.. math::
    \\frac{dN}{d\\ln\\psi} = A \\, \\psi^{-\\alpha} \\exp\\!\\left(-\\beta \\psi^{\\gamma}\\right)

where :math:`\\psi = m_{\\mathrm{sub}} / M_{\\mathrm{host}} \\in (0, 1]` is the
subhalo-to-host mass ratio.  Tidal stripping follows the orbit-averaged
mass-loss law of van den Bosch, Tormen & Giocoli (2005) and Jiang & van den
Bosch (2016, Eq. 5), admitting an exact closed-form bound-fraction evolution
:math:`m(t) / m_0`.

References
----------
- van den Bosch, F. C., Tormen, G., & Giocoli, C. (2005), MNRAS, 359, 1029
  (orbit-averaged subhalo tidal mass-loss timescale and stripping ODE).
- Giocoli, C., Tormen, G., & van den Bosch, F. C. (2008), MNRAS, 386, 2135
  (unevolved subhalo mass function universality and exponential cutoff).
- Springel, V., Wang, J., Vogelsberger, M., Ludlow, A., Jenkins, A., Helmi, A.,
  Navarro, J. F., Frenk, C. S., & White, S. D. M. (2008), MNRAS, 391, 1685
  (Aquarius Project: subhalo mass function, mass fraction, and annihilation
  boost factors in Milky Way-sized dark-matter haloes).
- Jiang, F., & van den Bosch, F. C. (2016), MNRAS, 458, 2848 (calibrated
  unevolved SHMF and orbit-averaged tidal stripping parameters).
- van den Bosch, F. C., & Ogiya, G. (2018), MNRAS, 475, 4066 (numerical
  disruption, tidal stripping physics, and subhalo survival).
"""

from __future__ import annotations

import math
from dataclasses import dataclass
from typing import Any, Callable

__all__ = [
    "DEFAULT_BOOST_COEFF",
    "DEFAULT_BOOST_GAMMA",
    "DEFAULT_SHMF_CUTOFF_BETA",
    "DEFAULT_SHMF_CUTOFF_GAMMA",
    "DEFAULT_SHMF_NORM_A",
    "DEFAULT_SHMF_SLOPE_ALPHA",
    "DEFAULT_TIDAL_A_STRIP",
    "DEFAULT_TIDAL_ZETA",
    "SHMFParameters",
    "SubhaloPopulationSummary",
    "TidalEvolutionSummary",
    "evolved_subhalo_bound_fraction",
    "subhalo_boost_factor_annihilation",
    "subhalo_cumulative_count",
    "subhalo_mass_fraction",
    "subhalo_population_summary",
    "tidal_evolution_summary",
    "tidal_mass_loss_timescale_gyr",
    "unevolved_shmf_dn_dlnpsi",
]

#: Default unevolved SHMF normalization A (Jiang & van den Bosch 2016).
DEFAULT_SHMF_NORM_A: float = 0.22

#: Default unevolved SHMF logarithmic slope alpha (Jiang & van den Bosch 2016).
DEFAULT_SHMF_SLOPE_ALPHA: float = 0.91

#: Default unevolved SHMF exponential cutoff scale beta (Jiang & van den Bosch 2016).
DEFAULT_SHMF_CUTOFF_BETA: float = 6.0

#: Default unevolved SHMF exponential cutoff power gamma (Jiang & van den Bosch 2016).
DEFAULT_SHMF_CUTOFF_GAMMA: float = 3.0

#: Default orbit-averaged tidal stripping efficiency A_strip (Jiang & van den Bosch 2016).
DEFAULT_TIDAL_A_STRIP: float = 1.18

#: Default tidal stripping mass-ratio exponent zeta (van den Bosch et al. 2005; Jiang & van den Bosch 2016).
DEFAULT_TIDAL_ZETA: float = 0.07

#: Default annihilation boost amplitude c_boost.
DEFAULT_BOOST_COEFF: float = 1.0

#: Default annihilation boost mass-fraction power-law index gamma_b.
DEFAULT_BOOST_GAMMA: float = 0.7

#: Maximum panel width in ln(psi) for composite Gauss-Legendre integration.
_MAX_GL_PANEL_WIDTH: float = 1.0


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


def _composite_gauss_legendre(
    func: Callable[[float], float],
    a: float,
    b: float,
    max_panel_width: float = _MAX_GL_PANEL_WIDTH,
) -> float:
    """Integrate ``func`` over ``[a, b]`` via composite 32-point Gauss-Legendre quadrature."""
    span = b - a
    n_panels = max(4, math.ceil(span / max_panel_width))
    panel_width = span / n_panels
    total = 0.0
    for idx in range(n_panels):
        lo = a + idx * panel_width
        hi = b if idx == n_panels - 1 else lo + panel_width
        half = 0.5 * (hi - lo)
        mid = 0.5 * (hi + lo)
        panel_sum = 0.0
        for node, weight in _GL32_HALF_TABLE:
            dx = half * node
            panel_sum += weight * (func(mid - dx) + func(mid + dx))
        total += half * panel_sum
    return total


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


def _validate_unit_interval_open_left(value: Any, name: str) -> float:
    out = _require_finite_float(value, name)
    if out <= 0.0 or out > 1.0:
        raise ValueError(f"{name} must lie in (0, 1], got {value!r}")
    return out


def _validate_unit_interval_closed(value: Any, name: str) -> float:
    out = _require_finite_float(value, name)
    if out < 0.0 or out > 1.0:
        raise ValueError(f"{name} must lie in [0, 1], got {value!r}")
    return out


def _validate_shmf_params(
    norm_a: float,
    slope_alpha: float,
    cutoff_beta: float,
    cutoff_gamma: float,
) -> tuple[float, float, float, float]:
    a_val = _validate_positive(norm_a, "norm_a")
    alpha_val = _validate_positive(slope_alpha, "slope_alpha")
    beta_val = _validate_non_negative(cutoff_beta, "cutoff_beta")
    gamma_val = _validate_positive(cutoff_gamma, "cutoff_gamma")
    return a_val, alpha_val, beta_val, gamma_val


def _validate_psi_bounds(psi_min: float, psi_max: float) -> tuple[float, float]:
    lo = _validate_unit_interval_open_left(psi_min, "psi_min")
    hi = _validate_unit_interval_open_left(psi_max, "psi_max")
    if lo >= hi:
        raise ValueError(f"psi_min must be strictly less than psi_max, got psi_min={psi_min!r}, psi_max={psi_max!r}")
    return lo, hi


@dataclass(frozen=True)
class SHMFParameters:
    """Parameters of the unevolved subhalo mass function (Giocoli et al. 2008; Jiang & van den Bosch 2016).

    Attributes
    ----------
    norm_a : float
        Dimensionless normalization amplitude :math:`A > 0`.
    slope_alpha : float
        Low-mass power-law slope :math:`\\alpha > 0` in
        :math:`dN/d\\ln\\psi \\propto \\psi^{-\\alpha}`.
    cutoff_beta : float
        Exponential high-mass cutoff scale :math:`\\beta \\ge 0`.
    cutoff_gamma : float
        Exponential cutoff steepness exponent :math:`\\gamma > 0`.
    """

    norm_a: float = DEFAULT_SHMF_NORM_A
    slope_alpha: float = DEFAULT_SHMF_SLOPE_ALPHA
    cutoff_beta: float = DEFAULT_SHMF_CUTOFF_BETA
    cutoff_gamma: float = DEFAULT_SHMF_CUTOFF_GAMMA

    def __post_init__(self) -> None:
        a_val, alpha_val, beta_val, gamma_val = _validate_shmf_params(
            self.norm_a,
            self.slope_alpha,
            self.cutoff_beta,
            self.cutoff_gamma,
        )
        object.__setattr__(self, "norm_a", a_val)
        object.__setattr__(self, "slope_alpha", alpha_val)
        object.__setattr__(self, "cutoff_beta", beta_val)
        object.__setattr__(self, "cutoff_gamma", gamma_val)


@dataclass(frozen=True)
class SubhaloPopulationSummary:
    """Integrated unevolved subhalo population statistics over ``[psi_min, psi_max]``.

    Attributes
    ----------
    psi_min : float
        Lower subhalo-to-host mass ratio bound :math:`\\psi_{\\min} \\in (0, 1)`.
    psi_max : float
        Upper subhalo-to-host mass ratio bound :math:`\\psi_{\\max} \\in (\\psi_{\\min}, 1]`.
    cumulative_count : float
        Expected number of subhalos :math:`N(\\psi_{\\min} < \\psi \\le \\psi_{\\max})`.
    mass_fraction : float
        Unevolved mass fraction in subhalos :math:`f_{\\mathrm{sub}}`.
    mean_mass_ratio : float
        Number-weighted mean mass ratio :math:`\\langle \\psi \\rangle = f_{\\mathrm{sub}} / N`.
    """

    psi_min: float
    psi_max: float
    cumulative_count: float
    mass_fraction: float
    mean_mass_ratio: float


@dataclass(frozen=True)
class TidalEvolutionSummary:
    """Orbit-averaged tidal mass-loss state of an infalling dark-matter subhalo.

    Attributes
    ----------
    m_sub_init_msun : float
        Initial (infall) subhalo mass :math:`m_0` [:math:`M_\\odot`].
    m_host_msun : float
        Host halo mass :math:`M_{\\mathrm{host}}` [:math:`M_\\odot`].
    t_dyn_gyr : float
        Host halo dynamical time :math:`\\tau_{\\mathrm{dyn}}` [Gyr].
    t_elapsed_gyr : float
        Elapsed time since infall :math:`t` [Gyr].
    stripping_timescale_gyr : float
        Initial orbit-averaged tidal stripping timescale :math:`\\tau_{\\mathrm{strip}}(m_0)` [Gyr].
    bound_fraction : float
        Remaining bound mass fraction :math:`m(t) / m_0 \\in (0, 1]`.
    m_sub_evolved_msun : float
        Remaining bound subhalo mass :math:`m(t)` [:math:`M_\\odot`].
    """

    m_sub_init_msun: float
    m_host_msun: float
    t_dyn_gyr: float
    t_elapsed_gyr: float
    stripping_timescale_gyr: float
    bound_fraction: float
    m_sub_evolved_msun: float


def unevolved_shmf_dn_dlnpsi(
    mass_ratio_psi: float,
    *,
    norm_a: float = DEFAULT_SHMF_NORM_A,
    slope_alpha: float = DEFAULT_SHMF_SLOPE_ALPHA,
    cutoff_beta: float = DEFAULT_SHMF_CUTOFF_BETA,
    cutoff_gamma: float = DEFAULT_SHMF_CUTOFF_GAMMA,
) -> float:
    """Evaluate the unevolved subhalo mass function :math:`dN / d\\ln\\psi`.

    Computes the Giocoli, Tormen & van den Bosch (2008) and Jiang & van den
    Bosch (2016) unevolved subhalo mass function per logarithmic mass-ratio
    interval:

    .. math::
        \\frac{dN}{d\\ln\\psi} = A \\, \\psi^{-\\alpha} \\exp\\!\\left(-\\beta \\psi^{\\gamma}\\right)

    where :math:`\\psi = m_{\\mathrm{sub}} / M_{\\mathrm{host}} \\in (0, 1]`.

    Parameters
    ----------
    mass_ratio_psi : float
        Subhalo-to-host mass ratio :math:`\\psi = m_{\\mathrm{sub}} / M_{\\mathrm{host}}`,
        required to lie in :math:`(0, 1]`.
    norm_a : float, optional
        SHMF normalization :math:`A > 0` (default: ``0.22``).
    slope_alpha : float, optional
        Power-law slope :math:`\\alpha > 0` (default: ``0.91``).
    cutoff_beta : float, optional
        Exponential cutoff scale :math:`\\beta \\ge 0` (default: ``6.0``).
    cutoff_gamma : float, optional
        Exponential cutoff exponent :math:`\\gamma > 0` (default: ``3.0``).

    Returns
    -------
    float
        Differential number of subhalos per unit :math:`\\ln\\psi`.
    """
    psi = _validate_unit_interval_open_left(mass_ratio_psi, "mass_ratio_psi")
    a_val, alpha_val, beta_val, gamma_val = _validate_shmf_params(norm_a, slope_alpha, cutoff_beta, cutoff_gamma)
    log_val = math.log(a_val) - alpha_val * math.log(psi) - beta_val * (psi**gamma_val)
    if log_val > 709.0:
        raise OverflowError(f"unevolved_shmf_dn_dlnpsi overflows float64 for psi={psi!r}, slope_alpha={alpha_val!r}")
    return math.exp(log_val)


def subhalo_cumulative_count(
    psi_min: float,
    *,
    psi_max: float = 1.0,
    norm_a: float = DEFAULT_SHMF_NORM_A,
    slope_alpha: float = DEFAULT_SHMF_SLOPE_ALPHA,
    cutoff_beta: float = DEFAULT_SHMF_CUTOFF_BETA,
    cutoff_gamma: float = DEFAULT_SHMF_CUTOFF_GAMMA,
) -> float:
    """Compute the cumulative number of subhalos :math:`N(> \\psi_{\\min})`.

    Evaluates the integral of the unevolved subhalo mass function over
    :math:`[\\psi_{\\min}, \\psi_{\\max}]` using composite 32-point
    Gauss-Legendre quadrature in :math:`u = \\ln\\psi`:

    .. math::
        N(\\psi_{\\min} < \\psi \\le \\psi_{\\max})
        = \\int_{\\ln\\psi_{\\min}}^{\\ln\\psi_{\\max}}
          A \\, e^{-\\alpha u} \\exp\\!\\left(-\\beta e^{\\gamma u}\\right) du

    Parameters
    ----------
    psi_min : float
        Lower mass-ratio bound :math:`\\psi_{\\min} \\in (0, \\psi_{\\max})`.
    psi_max : float, optional
        Upper mass-ratio bound :math:`\\psi_{\\max} \\in (\\psi_{\\min}, 1]`
        (default: ``1.0``).
    norm_a : float, optional
        SHMF normalization :math:`A > 0` (default: ``0.22``).
    slope_alpha : float, optional
        Power-law slope :math:`\\alpha > 0` (default: ``0.91``).
    cutoff_beta : float, optional
        Exponential cutoff scale :math:`\\beta \\ge 0` (default: ``6.0``).
    cutoff_gamma : float, optional
        Exponential cutoff exponent :math:`\\gamma > 0` (default: ``3.0``).

    Returns
    -------
    float
        Cumulative expected number of subhalos in :math:`[\\psi_{\\min}, \\psi_{\\max}]`.
    """
    lo, hi = _validate_psi_bounds(psi_min, psi_max)
    a_val, alpha_val, beta_val, gamma_val = _validate_shmf_params(norm_a, slope_alpha, cutoff_beta, cutoff_gamma)
    log_a = math.log(a_val)

    def _integrand(u: float) -> float:
        return math.exp(log_a - alpha_val * u - beta_val * math.exp(gamma_val * u))

    return _composite_gauss_legendre(_integrand, math.log(lo), math.log(hi))


def subhalo_mass_fraction(
    psi_min: float,
    *,
    psi_max: float = 1.0,
    norm_a: float = DEFAULT_SHMF_NORM_A,
    slope_alpha: float = DEFAULT_SHMF_SLOPE_ALPHA,
    cutoff_beta: float = DEFAULT_SHMF_CUTOFF_BETA,
    cutoff_gamma: float = DEFAULT_SHMF_CUTOFF_GAMMA,
) -> float:
    """Compute the total host mass fraction locked in subhalos :math:`f_{\\mathrm{sub}}`.

    Evaluates the mass-weighted integral of the unevolved subhalo mass function
    over :math:`[\\psi_{\\min}, \\psi_{\\max}]` using composite 32-point
    Gauss-Legendre quadrature in :math:`u = \\ln\\psi` (Springel et al. 2008;
    Jiang & van den Bosch 2016):

    .. math::
        f_{\\mathrm{sub}}
        = \\int_{\\ln\\psi_{\\min}}^{\\ln\\psi_{\\max}}
          \\psi \\frac{dN}{d\\ln\\psi} \\, d\\ln\\psi
        = \\int_{\\ln\\psi_{\\min}}^{\\ln\\psi_{\\max}}
          A \\, e^{(1 - \\alpha) u} \\exp\\!\\left(-\\beta e^{\\gamma u}\\right) du

    When :math:`\\alpha < 1`, the integral converges to a finite limit as
    :math:`\\psi_{\\min} \\to 0`.

    Parameters
    ----------
    psi_min : float
        Lower mass-ratio bound :math:`\\psi_{\\min} \\in (0, \\psi_{\\max})`.
    psi_max : float, optional
        Upper mass-ratio bound :math:`\\psi_{\\max} \\in (\\psi_{\\min}, 1]`
        (default: ``1.0``).
    norm_a : float, optional
        SHMF normalization :math:`A > 0` (default: ``0.22``).
    slope_alpha : float, optional
        Power-law slope :math:`\\alpha > 0` (default: ``0.91``).
    cutoff_beta : float, optional
        Exponential cutoff scale :math:`\\beta \\ge 0` (default: ``6.0``).
    cutoff_gamma : float, optional
        Exponential cutoff exponent :math:`\\gamma > 0` (default: ``3.0``).

    Returns
    -------
    float
        Total mass fraction :math:`f_{\\mathrm{sub}}` in subhalos over
        :math:`[\\psi_{\\min}, \\psi_{\\max}]`.
    """
    lo, hi = _validate_psi_bounds(psi_min, psi_max)
    a_val, alpha_val, beta_val, gamma_val = _validate_shmf_params(norm_a, slope_alpha, cutoff_beta, cutoff_gamma)
    log_a = math.log(a_val)
    one_minus_alpha = 1.0 - alpha_val

    def _integrand(u: float) -> float:
        return math.exp(log_a + one_minus_alpha * u - beta_val * math.exp(gamma_val * u))

    return _composite_gauss_legendre(_integrand, math.log(lo), math.log(hi))


def tidal_mass_loss_timescale_gyr(
    m_sub_msun: float,
    m_host_msun: float,
    t_dyn_gyr: float,
    *,
    a_strip: float = DEFAULT_TIDAL_A_STRIP,
    zeta: float = DEFAULT_TIDAL_ZETA,
) -> float:
    """Compute the orbit-averaged subhalo tidal mass-loss timescale :math:`\\tau_{\\mathrm{strip}}`.

    Follows van den Bosch, Tormen & Giocoli (2005) and Jiang & van den Bosch
    (2016, Eq. 5):

    .. math::
        \\tau_{\\mathrm{strip}}
        = \\frac{\\tau_{\\mathrm{dyn}}}{A_{\\mathrm{strip}}}
          \\left(\\frac{m_{\\mathrm{sub}}}{M_{\\mathrm{host}}}\\right)^{-\\zeta}

    Because :math:`\\zeta > 0` (canonically :math:`\\zeta \\approx 0.07`), more
    massive subhalos experience a shorter stripping timescale owing to stronger
    dynamical friction and tidal forces.

    Parameters
    ----------
    m_sub_msun : float
        Subhalo mass :math:`m_{\\mathrm{sub}}` in :math:`M_\\odot`
        (:math:`0 < m_{\\mathrm{sub}} \\le M_{\\mathrm{host}}`).
    m_host_msun : float
        Host halo mass :math:`M_{\\mathrm{host}}` in :math:`M_\\odot` (:math:`> 0`).
    t_dyn_gyr : float
        Host halo dynamical time :math:`\\tau_{\\mathrm{dyn}}` in Gyr (:math:`> 0`).
    a_strip : float, optional
        Dimensionless orbit-averaged stripping efficiency :math:`A_{\\mathrm{strip}} > 0`
        (default: ``1.18``).
    zeta : float, optional
        Mass-ratio scaling exponent :math:`\\zeta \\ge 0` (default: ``0.07``).

    Returns
    -------
    float
        Orbit-averaged tidal mass-loss timescale :math:`\\tau_{\\mathrm{strip}}` [Gyr].
    """
    m_sub = _validate_positive(m_sub_msun, "m_sub_msun")
    m_host = _validate_positive(m_host_msun, "m_host_msun")
    if m_sub > m_host:
        raise ValueError(
            f"m_sub_msun must not exceed m_host_msun, got m_sub_msun={m_sub_msun!r}, m_host_msun={m_host_msun!r}"
        )
    t_dyn = _validate_positive(t_dyn_gyr, "t_dyn_gyr")
    a_val = _validate_positive(a_strip, "a_strip")
    zeta_val = _validate_non_negative(zeta, "zeta")

    if zeta_val == 0.0:
        return t_dyn / a_val
    return (t_dyn / a_val) * math.pow(m_sub / m_host, -zeta_val)


def evolved_subhalo_bound_fraction(
    t_elapsed_gyr: float,
    m_sub_init_msun: float,
    m_host_msun: float,
    t_dyn_gyr: float,
    *,
    a_strip: float = DEFAULT_TIDAL_A_STRIP,
    zeta: float = DEFAULT_TIDAL_ZETA,
) -> float:
    """Compute the analytical evolved subhalo bound mass fraction :math:`m(t) / m_0`.

    Solves the orbit-averaged tidal mass-loss ODE of van den Bosch, Tormen &
    Giocoli (2005) and Jiang & van den Bosch (2016):

    .. math::
        \\frac{dm}{dt}
        = -\\frac{m}{\\tau_{\\mathrm{strip}}(m)}
        = -\\frac{A_{\\mathrm{strip}}}{\\tau_{\\mathrm{dyn}}}
          \\frac{m^{1 + \\zeta}}{M_{\\mathrm{host}}^{\\zeta}}

    yielding the exact closed-form bound fraction:

    .. math::
        \\frac{m(t)}{m_0} =
        \\begin{cases}
            \\left[1 + \\zeta \\dfrac{t}{\\tau_{\\mathrm{strip}}(m_0)}\\right]^{-1/\\zeta},
                & \\zeta > 0, \\\\[6pt]
            \\exp\\!\\left(-\\dfrac{t}{\\tau_{\\mathrm{strip}}(m_0)}\\right),
                & \\zeta = 0,
        \\end{cases}

    evaluated via ``math.log1p`` for :math:`\\zeta > 0` so that the expression
    is numerically continuous as :math:`\\zeta \\to 0^+`.

    Parameters
    ----------
    t_elapsed_gyr : float
        Elapsed time since infall :math:`t \\ge 0` in Gyr.
    m_sub_init_msun : float
        Initial subhalo mass :math:`m_0` in :math:`M_\\odot`
        (:math:`0 < m_0 \\le M_{\\mathrm{host}}`).
    m_host_msun : float
        Host halo mass :math:`M_{\\mathrm{host}}` in :math:`M_\\odot` (:math:`> 0`).
    t_dyn_gyr : float
        Host halo dynamical time :math:`\\tau_{\\mathrm{dyn}}` in Gyr (:math:`> 0`).
    a_strip : float, optional
        Dimensionless orbit-averaged stripping efficiency :math:`A_{\\mathrm{strip}} > 0`
        (default: ``1.18``).
    zeta : float, optional
        Mass-ratio scaling exponent :math:`\\zeta \\ge 0` (default: ``0.07``).

    Returns
    -------
    float
        Remaining bound mass fraction :math:`m(t) / m_0 \\in (0, 1]`.
    """
    t_elapsed = _validate_non_negative(t_elapsed_gyr, "t_elapsed_gyr")
    tau_strip = tidal_mass_loss_timescale_gyr(
        m_sub_init_msun,
        m_host_msun,
        t_dyn_gyr,
        a_strip=a_strip,
        zeta=zeta,
    )
    if t_elapsed == 0.0:
        return 1.0

    zeta_val = float(zeta)
    dimless_t = t_elapsed / tau_strip
    if zeta_val == 0.0:
        return math.exp(-dimless_t)
    return math.exp(-math.log1p(zeta_val * dimless_t) / zeta_val)


def subhalo_boost_factor_annihilation(
    f_sub: float,
    *,
    c_boost: float = DEFAULT_BOOST_COEFF,
    gamma_b: float = DEFAULT_BOOST_GAMMA,
) -> float:
    """Compute the subhalo dark-matter annihilation luminosity boost factor :math:`B`.

    Evaluates the phenomenological scaling relation for the enhancement of a
    host halo's dark-matter self-annihilation luminosity due to clumpy
    substructure (Springel et al. 2008):

    .. math::
        B = 1 + c_{\\mathrm{boost}} \\, f_{\\mathrm{sub}}^{\\gamma_b}

    Returns exact ``1.0`` when ``f_sub == 0.0``.

    Parameters
    ----------
    f_sub : float
        Subhalo mass fraction :math:`f_{\\mathrm{sub}} \\in [0, 1]`.
    c_boost : float, optional
        Boost amplitude coefficient :math:`c_{\\mathrm{boost}} \\ge 0`
        (default: ``1.0``).
    gamma_b : float, optional
        Power-law exponent :math:`\\gamma_b > 0` (default: ``0.7``).

    Returns
    -------
    float
        Dimensionless annihilation luminosity boost factor :math:`B \\ge 1`.
    """
    f_val = _validate_unit_interval_closed(f_sub, "f_sub")
    c_val = _validate_non_negative(c_boost, "c_boost")
    g_val = _validate_positive(gamma_b, "gamma_b")
    if f_val == 0.0:
        return 1.0
    return 1.0 + c_val * math.pow(f_val, g_val)


def subhalo_population_summary(
    psi_min: float,
    *,
    psi_max: float = 1.0,
    norm_a: float = DEFAULT_SHMF_NORM_A,
    slope_alpha: float = DEFAULT_SHMF_SLOPE_ALPHA,
    cutoff_beta: float = DEFAULT_SHMF_CUTOFF_BETA,
    cutoff_gamma: float = DEFAULT_SHMF_CUTOFF_GAMMA,
) -> SubhaloPopulationSummary:
    """Compute a summary of integrated unevolved subhalo population diagnostics.

    Parameters
    ----------
    psi_min : float
        Lower subhalo-to-host mass ratio bound :math:`\\psi_{\\min} \\in (0, \\psi_{\\max})`.
    psi_max : float, optional
        Upper subhalo-to-host mass ratio bound :math:`\\psi_{\\max} \\in (\\psi_{\\min}, 1]`
        (default: ``1.0``).
    norm_a : float, optional
        SHMF normalization :math:`A > 0` (default: ``0.22``).
    slope_alpha : float, optional
        Power-law slope :math:`\\alpha > 0` (default: ``0.91``).
    cutoff_beta : float, optional
        Exponential cutoff scale :math:`\\beta \\ge 0` (default: ``6.0``).
    cutoff_gamma : float, optional
        Exponential cutoff exponent :math:`\\gamma > 0` (default: ``3.0``).

    Returns
    -------
    SubhaloPopulationSummary
        Immutable summary containing cumulative count, unevolved mass fraction,
        and number-weighted mean mass ratio.
    """
    lo, hi = _validate_psi_bounds(psi_min, psi_max)
    count = subhalo_cumulative_count(
        lo,
        psi_max=hi,
        norm_a=norm_a,
        slope_alpha=slope_alpha,
        cutoff_beta=cutoff_beta,
        cutoff_gamma=cutoff_gamma,
    )
    f_sub = subhalo_mass_fraction(
        lo,
        psi_max=hi,
        norm_a=norm_a,
        slope_alpha=slope_alpha,
        cutoff_beta=cutoff_beta,
        cutoff_gamma=cutoff_gamma,
    )
    mean_psi = f_sub / count if count > 0.0 else 0.0
    return SubhaloPopulationSummary(
        psi_min=lo,
        psi_max=hi,
        cumulative_count=count,
        mass_fraction=f_sub,
        mean_mass_ratio=mean_psi,
    )


def tidal_evolution_summary(
    t_elapsed_gyr: float,
    m_sub_init_msun: float,
    m_host_msun: float,
    t_dyn_gyr: float,
    *,
    a_strip: float = DEFAULT_TIDAL_A_STRIP,
    zeta: float = DEFAULT_TIDAL_ZETA,
) -> TidalEvolutionSummary:
    """Compute a summary of orbit-averaged tidal mass loss for an infalling subhalo.

    Parameters
    ----------
    t_elapsed_gyr : float
        Elapsed time since infall :math:`t \\ge 0` in Gyr.
    m_sub_init_msun : float
        Initial subhalo mass :math:`m_0` in :math:`M_\\odot`
        (:math:`0 < m_0 \\le M_{\\mathrm{host}}`).
    m_host_msun : float
        Host halo mass :math:`M_{\\mathrm{host}}` in :math:`M_\\odot` (:math:`> 0`).
    t_dyn_gyr : float
        Host halo dynamical time :math:`\\tau_{\\mathrm{dyn}}` in Gyr (:math:`> 0`).
    a_strip : float, optional
        Stripping efficiency :math:`A_{\\mathrm{strip}} > 0` (default: ``1.18``).
    zeta : float, optional
        Mass-ratio exponent :math:`\\zeta \\ge 0` (default: ``0.07``).

    Returns
    -------
    TidalEvolutionSummary
        Immutable summary containing stripping timescale, bound mass fraction,
        and remaining bound mass.
    """
    t_elapsed = _validate_non_negative(t_elapsed_gyr, "t_elapsed_gyr")
    tau_strip = tidal_mass_loss_timescale_gyr(
        m_sub_init_msun,
        m_host_msun,
        t_dyn_gyr,
        a_strip=a_strip,
        zeta=zeta,
    )
    bound_frac = evolved_subhalo_bound_fraction(
        t_elapsed,
        m_sub_init_msun,
        m_host_msun,
        t_dyn_gyr,
        a_strip=a_strip,
        zeta=zeta,
    )
    m_init = float(m_sub_init_msun)
    return TidalEvolutionSummary(
        m_sub_init_msun=m_init,
        m_host_msun=float(m_host_msun),
        t_dyn_gyr=float(t_dyn_gyr),
        t_elapsed_gyr=t_elapsed,
        stripping_timescale_gyr=tau_strip,
        bound_fraction=bound_frac,
        m_sub_evolved_msun=m_init * bound_frac,
    )
