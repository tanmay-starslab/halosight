"""Pure-Python Subhalo Abundance Matching (SHAM), Schechter SMF, and progenitor number-density evolution utilities.

Zero-dependency, offline utilities for connecting galaxy stellar mass functions
(SMFs) to dark-matter halo populations without requiring ``astropy`` or
``scipy``:

- Single-Schechter stellar mass function :math:`\\Phi(\\log_{10} M)` in
  :math:`\\mathrm{Mpc}^{-3}\\,\\mathrm{dex}^{-1}` with overflow/underflow
  guards at extreme stellar masses.
- Cumulative galaxy number density :math:`n(> M_{\\min})` via composite
  16-point Gauss-Legendre quadrature (exact analytic limit
  :math:`\\Phi^* e^{-x_{\\min}}` at :math:`\\alpha = 0` and exponential integral
  :math:`\\Phi^* E_1(x_{\\min})` at :math:`\\alpha = -1`).
- Exact bracketed bisection inverting :math:`n(> M_{\\min})` to recover
  :math:`\\log_{10} M_\\star` at any target cumulative number density (the core
  SHAM abundance-matching step).
- Torrey et al. (2015) median progenitor cumulative number-density evolution
  :math:`\\log_{10} n(z) = \\log_{10} n(0) + a z`, accounting for galaxy
  mergers relative to constant-number-density tracking (van Dokkum et al. 2010;
  Behroozi et al. 2013).
- Analytical Eddington bias shift :math:`\\Delta(\\log_{10} M) = \\frac{\\ln 10}{2}\\,\\beta\\,\\sigma_{\\rm dex}^2`
  for a power-law mass function convolved with log-normal scatter.
- Exact monotonic 1-to-1 rank-order SHAM pairing between halo and galaxy mass
  catalogs.

References
----------
- Conroy, C., Wechsler, R. H., & Kravtsov, A. V. (2006), ApJ, 647, 201
  (subhalo abundance matching across cosmic time).
- van Dokkum, P. G., Whitaker, K. E., Brammer, G., et al. (2010), ApJ, 709,
  1018 (constant cumulative number-density progenitor tracking).
- Behroozi, P. S., Marchesini, D., Wechsler, R. H., et al. (2013), ApJ, 777,
  L10 (evolving cumulative number densities of galaxy progenitors);
  Behroozi, P. S., Wechsler, R. H., & Conroy, C. (2013), ApJ, 770, 57
  (stellar-to-halo mass relation and log-normal scatter).
- Torrey, P., Wellons, S., Machado, F., et al. (2015), MNRAS, 454, 2770
  (median progenitor cumulative number-density evolution
  :math:`\\log_{10} n(z) = \\log_{10} n(0) + a z` with :math:`a \\approx 0.18`).
- Wechsler, R. H., & Tinker, J. L. (2018), ARA&A, 56, 435
  (review of the galaxy-halo connection, SHAM, and Eddington bias).
"""

from __future__ import annotations

from dataclasses import dataclass
import math
from typing import Callable, Sequence

__all__ = [
    "DEFAULT_LOG10_M_STAR",
    "DEFAULT_PHI_STAR_MPC3_DEX",
    "DEFAULT_SCHECHTER_ALPHA",
    "DEFAULT_SCHECHTER_SMF",
    "DEFAULT_TORREY15_SLOPE_A",
    "ProgenitorEvolutionResult",
    "SchechterSMFParams",
    "eddington_bias_lognormal_shift_dex",
    "schechter_cumulative_density_mpc3",
    "schechter_mass_at_number_density",
    "schechter_smf_phi_dex",
    "sham_rank_match_pair",
    "torrey15_progenitor_mass_evolution",
    "torrey15_progenitor_number_density_mpc3",
]

_LN10: float = math.log(10.0)
_HALF_LN10: float = 0.5 * _LN10

# Default local single-Schechter stellar mass function parameters (fiducial z ~ 0).
DEFAULT_LOG10_M_STAR: float = 10.65
DEFAULT_PHI_STAR_MPC3_DEX: float = 3.5e-3
DEFAULT_SCHECHTER_ALPHA: float = -1.25

# Torrey et al. (2015, MNRAS 454, 2770) fiducial progenitor density evolution slope.
DEFAULT_TORREY15_SLOPE_A: float = 0.18

# Positive half of 16-point Gauss-Legendre quadrature nodes and weights on [-1, 1].
_GL16_HALF_NODES_WEIGHTS: tuple[tuple[float, float], ...] = (
    (0.9894009349916499, 0.027152459411754058),
    (0.9445750230732326, 0.062253523938647776),
    (0.8656312023878318, 0.0951585116824929),
    (0.755404408355003, 0.12462897125553395),
    (0.6178762444026438, 0.14959598881657682),
    (0.45801677765722737, 0.16915651939500256),
    (0.2816035507792589, 0.1826034150449236),
    (0.09501250983763744, 0.18945061045506847),
)


def _is_bool_like(value: object) -> bool:
    return isinstance(value, bool) or type(value).__name__ == "bool_"


def _require_finite_float(value: object, name: str) -> float:
    if _is_bool_like(value) or not isinstance(value, (int, float)):
        raise ValueError(f"{name} must be a finite real number, got {type(value).__name__}")
    out = float(value)
    if not math.isfinite(out):
        raise ValueError(f"{name} must be finite, got {value!r}")
    return out


def _require_positive_float(value: object, name: str) -> float:
    out = _require_finite_float(value, name)
    if out <= 0.0:
        raise ValueError(f"{name} must be > 0, got {value!r}")
    return out


def _require_non_negative_float(value: object, name: str) -> float:
    out = _require_finite_float(value, name)
    if out < 0.0:
        raise ValueError(f"{name} must be >= 0, got {value!r}")
    return out


def _gl16_panel(func: Callable[[float], float], a: float, b: float) -> float:
    """Evaluate 16-point Gauss-Legendre quadrature on ``[a, b]``."""
    mid = 0.5 * (a + b)
    half = 0.5 * (b - a)
    total = 0.0
    for node, weight in _GL16_HALF_NODES_WEIGHTS:
        dx = half * node
        total += weight * (func(mid - dx) + func(mid + dx))
    return half * total


def _composite_gl16(
    func: Callable[[float], float],
    a: float,
    b: float,
    *,
    max_panel_width: float = 0.4,
) -> float:
    """Composite 16-point Gauss-Legendre quadrature over ``[a, b]``."""
    if b <= a:
        return 0.0
    n_panels = max(4, math.ceil((b - a) / max_panel_width))
    step = (b - a) / n_panels
    total = 0.0
    for idx in range(n_panels):
        lo = a + idx * step
        hi = b if idx == n_panels - 1 else a + (idx + 1) * step
        total += _gl16_panel(func, lo, hi)
    return total


@dataclass(frozen=True)
class SchechterSMFParams:
    """Parameters of a single-Schechter galaxy stellar mass function (SMF).

    Attributes
    ----------
    log10_m_star : float
        Characteristic knee mass :math:`\\log_{10}(M^* / M_\\odot)`.
    phi_star_mpc3_dex : float
        Normalization :math:`\\Phi^*` in :math:`\\mathrm{Mpc}^{-3}\\,\\mathrm{dex}^{-1}`.
    alpha : float
        Low-mass power-law slope :math:`\\alpha` in :math:`\\Phi(M)\\,dM \\propto M^\\alpha e^{-M/M^*}\\,dM`.
    """

    log10_m_star: float = DEFAULT_LOG10_M_STAR
    phi_star_mpc3_dex: float = DEFAULT_PHI_STAR_MPC3_DEX
    alpha: float = DEFAULT_SCHECHTER_ALPHA

    def __post_init__(self) -> None:
        log10_m_star = _require_finite_float(self.log10_m_star, "log10_m_star")
        phi_star = _require_positive_float(self.phi_star_mpc3_dex, "phi_star_mpc3_dex")
        alpha = _require_finite_float(self.alpha, "alpha")
        object.__setattr__(self, "log10_m_star", log10_m_star)
        object.__setattr__(self, "phi_star_mpc3_dex", phi_star)
        object.__setattr__(self, "alpha", alpha)

    def phi_dex(self, log10_m: float) -> float:
        """Evaluate :math:`\\Phi(\\log_{10} M)` in :math:`\\mathrm{Mpc}^{-3}\\,\\mathrm{dex}^{-1}`."""
        return schechter_smf_phi_dex(
            log10_m,
            log10_m_star=self.log10_m_star,
            phi_star_mpc3_dex=self.phi_star_mpc3_dex,
            alpha=self.alpha,
        )

    def cumulative_density_mpc3(self, log10_m_min: float) -> float:
        """Evaluate cumulative number density :math:`n(> M_{\\min})` in :math:`\\mathrm{Mpc}^{-3}`."""
        return schechter_cumulative_density_mpc3(
            log10_m_min,
            log10_m_star=self.log10_m_star,
            phi_star_mpc3_dex=self.phi_star_mpc3_dex,
            alpha=self.alpha,
        )

    def mass_at_number_density(self, target_n_mpc3: float, *, rtol: float = 1e-9) -> float:
        """Invert :math:`n(> M_{\\min})` to recover :math:`\\log_{10} M` at ``target_n_mpc3``."""
        return schechter_mass_at_number_density(
            target_n_mpc3,
            log10_m_star=self.log10_m_star,
            phi_star_mpc3_dex=self.phi_star_mpc3_dex,
            alpha=self.alpha,
            rtol=rtol,
        )


DEFAULT_SCHECHTER_SMF: SchechterSMFParams = SchechterSMFParams()


@dataclass(frozen=True)
class ProgenitorEvolutionResult:
    """Result of tracking a descendant population back to redshift ``z`` via Torrey et al. (2015).

    Attributes
    ----------
    redshift : float
        Target progenitor redshift :math:`z \\ge 0`.
    n_z0_mpc3 : float
        Descendant cumulative number density at :math:`z = 0` in :math:`\\mathrm{Mpc}^{-3}`.
    n_z_mpc3 : float
        Evolved median progenitor cumulative number density at redshift :math:`z` in :math:`\\mathrm{Mpc}^{-3}`.
    log10_m_star_z : float
        Inferred progenitor stellar mass :math:`\\log_{10}(M_\\star / M_\\odot)` at redshift :math:`z`
        obtained by abundance-matching ``n_z_mpc3`` against the SMF at redshift :math:`z`.
    slope_a : float
        Torrey et al. (2015) logarithmic density evolution slope :math:`a`.
    """

    redshift: float
    n_z0_mpc3: float
    n_z_mpc3: float
    log10_m_star_z: float
    slope_a: float


def schechter_smf_phi_dex(
    log10_m: float,
    *,
    log10_m_star: float = DEFAULT_LOG10_M_STAR,
    phi_star_mpc3_dex: float = DEFAULT_PHI_STAR_MPC3_DEX,
    alpha: float = DEFAULT_SCHECHTER_ALPHA,
) -> float:
    """Evaluate the single-Schechter stellar mass function per dex.

    Computes

    .. math::

        \\Phi(\\log_{10} M) = \\ln(10)\\,\\Phi^*\\,10^{(\\alpha + 1)(\\log_{10} M - \\log_{10} M^*)}
        \\exp\\!\\left(-10^{\\log_{10} M - \\log_{10} M^*}\\right)

    in units of :math:`\\mathrm{Mpc}^{-3}\\,\\mathrm{dex}^{-1}`. Evaluated in
    log-space with an explicit overflow/underflow guard so arbitrarily large
    positive ``log10_m - log10_m_star`` cleanly returns ``0.0``.

    Parameters
    ----------
    log10_m : float
        Logarithmic stellar mass :math:`\\log_{10}(M_\\star / M_\\odot)`.
    log10_m_star : float, optional
        Characteristic Schechter knee mass :math:`\\log_{10}(M^* / M_\\odot)`.
    phi_star_mpc3_dex : float, optional
        Normalization :math:`\\Phi^*` in :math:`\\mathrm{Mpc}^{-3}\\,\\mathrm{dex}^{-1}` (must be ``> 0``).
    alpha : float, optional
        Faint-end / low-mass slope :math:`\\alpha`.

    Returns
    -------
    float
        Differential number density :math:`\\Phi(\\log_{10} M)` in :math:`\\mathrm{Mpc}^{-3}\\,\\mathrm{dex}^{-1}`.
    """
    m = _require_finite_float(log10_m, "log10_m")
    m_star = _require_finite_float(log10_m_star, "log10_m_star")
    phi_star = _require_positive_float(phi_star_mpc3_dex, "phi_star_mpc3_dex")
    slope = _require_finite_float(alpha, "alpha")

    delta = m - m_star
    # For delta > 300, 10**delta overflows float64 and exp(-10**delta) == 0.
    if delta > 300.0:
        return 0.0
    x = 0.0 if delta < -300.0 else math.pow(10.0, delta)
    log_phi = math.log(_LN10 * phi_star) + (slope + 1.0) * delta * _LN10 - x
    if log_phi < -745.0:
        return 0.0
    if log_phi > 709.0:
        raise OverflowError(
            f"Schechter SMF overflows float64 at log10_m={m!r} (log_phi={log_phi:.2f})"
        )
    return math.exp(log_phi)


def schechter_cumulative_density_mpc3(
    log10_m_min: float,
    *,
    log10_m_star: float = DEFAULT_LOG10_M_STAR,
    phi_star_mpc3_dex: float = DEFAULT_PHI_STAR_MPC3_DEX,
    alpha: float = DEFAULT_SCHECHTER_ALPHA,
) -> float:
    """Compute cumulative galaxy number density :math:`n(> M_{\\min})` in :math:`\\mathrm{Mpc}^{-3}`.

    Integrates the single-Schechter SMF from ``log10_m_min`` to :math:`+\\infty`:

    .. math::

        n(> M_{\\min}) = \\int_{\\log_{10} M_{\\min}}^{\\infty} \\Phi(\\log_{10} M)\\,d\\log_{10} M
        = \\Phi^* \\int_{x_{\\min}}^{\\infty} x^{\\alpha} e^{-x}\\,dx
        = \\Phi^*\\,\\Gamma(\\alpha + 1, x_{\\min})

    where :math:`x_{\\min} = 10^{\\log_{10} M_{\\min} - \\log_{10} M^*}`. Uses
    composite 16-point Gauss-Legendre quadrature over :math:`\\log_{10} M`.
    Note that for :math:`\\alpha = 0` the integral reduces analytically to
    :math:`\\Phi^* e^{-x_{\\min}}`, while for :math:`\\alpha = -1` it reduces
    to :math:`\\Phi^* E_1(x_{\\min})`.

    Parameters
    ----------
    log10_m_min : float
        Lower mass threshold :math:`\\log_{10}(M_{\\min} / M_\\odot)`.
    log10_m_star : float, optional
        Characteristic Schechter knee mass :math:`\\log_{10}(M^* / M_\\odot)`.
    phi_star_mpc3_dex : float, optional
        Normalization :math:`\\Phi^*` in :math:`\\mathrm{Mpc}^{-3}\\,\\mathrm{dex}^{-1}` (must be ``> 0``).
    alpha : float, optional
        Low-mass slope :math:`\\alpha`.

    Returns
    -------
    float
        Cumulative comoving number density :math:`n(> M_{\\min})` in :math:`\\mathrm{Mpc}^{-3}`.
    """
    m_min = _require_finite_float(log10_m_min, "log10_m_min")
    m_star = _require_finite_float(log10_m_star, "log10_m_star")
    phi_star = _require_positive_float(phi_star_mpc3_dex, "phi_star_mpc3_dex")
    slope = _require_finite_float(alpha, "alpha")

    u_min = m_min - m_star
    if u_min > 300.0:
        return 0.0

    # Upper truncation in x = 10^u such that exp(-(x_max - x_start)) < 1e-20
    # and well past the peak x = max(0, alpha) for positive alpha.
    x_start = 0.0 if u_min < -300.0 else math.pow(10.0, u_min)
    x_peak = max(0.0, slope)
    x_max = max(x_start, x_peak) + 50.0 + 10.0 * x_peak
    u_max = math.log10(x_max)
    if u_max <= u_min:
        return 0.0

    # For u <= -16, 10^u <= 1e-16 so exp(-10^u) == 1.0 to float64 precision.
    # Split analytically below u_cut = -16 to handle arbitrarily low mass limits
    # without creating excessive quadrature panels.
    u_cut = -16.0
    tail_integral = 0.0
    quad_start = u_min
    if u_min < u_cut:
        ap1 = slope + 1.0
        if ap1 == 0.0:
            tail_integral = _LN10 * phi_star * (u_cut - u_min)
        else:
            log_term_cut = ap1 * u_cut * _LN10
            log_term_min = ap1 * u_min * _LN10
            if max(log_term_cut, log_term_min) > 700.0:
                raise OverflowError(
                    f"Cumulative Schechter density overflows float64 at log10_m_min={m_min!r}"
                )
            tail_integral = phi_star * (math.exp(log_term_cut) - math.exp(log_term_min)) / ap1
        quad_start = u_cut

    log_prefactor = math.log(_LN10 * phi_star)
    ap1_ln10 = (slope + 1.0) * _LN10

    def _integrand(u: float) -> float:
        x = math.pow(10.0, u)
        log_val = log_prefactor + ap1_ln10 * u - x
        if log_val < -745.0:
            return 0.0
        return math.exp(log_val)

    # Split at u = 0 when straddling the exponential knee for optimal smoothness.
    if quad_start < 0.0 < u_max:
        quad_integral = _composite_gl16(_integrand, quad_start, 0.0, max_panel_width=0.4) + (
            _composite_gl16(_integrand, 0.0, u_max, max_panel_width=0.25)
        )
    else:
        panel_w = 0.25 if quad_start >= 0.0 else 0.4
        quad_integral = _composite_gl16(_integrand, quad_start, u_max, max_panel_width=panel_w)

    return tail_integral + quad_integral


def schechter_mass_at_number_density(
    target_n_mpc3: float,
    *,
    log10_m_star: float = DEFAULT_LOG10_M_STAR,
    phi_star_mpc3_dex: float = DEFAULT_PHI_STAR_MPC3_DEX,
    alpha: float = DEFAULT_SCHECHTER_ALPHA,
    rtol: float = 1e-9,
) -> float:
    """Invert the cumulative Schechter SMF to find :math:`\\log_{10} M_\\star` at ``target_n_mpc3``.

    Solves :math:`n(> M_\\star) = n_{\\rm target}` using exact bracketed
    bisection, implementing the core Subhalo Abundance Matching (SHAM)
    monotonic mapping (Conroy, Wechsler & Kravtsov 2006; Wechsler & Tinker 2018).

    Parameters
    ----------
    target_n_mpc3 : float
        Target cumulative galaxy number density in :math:`\\mathrm{Mpc}^{-3}` (must be ``> 0``).
    log10_m_star : float, optional
        Characteristic Schechter knee mass :math:`\\log_{10}(M^* / M_\\odot)`.
    phi_star_mpc3_dex : float, optional
        Normalization :math:`\\Phi^*` in :math:`\\mathrm{Mpc}^{-3}\\,\\mathrm{dex}^{-1}` (must be ``> 0``).
    alpha : float, optional
        Low-mass slope :math:`\\alpha`.
    rtol : float, optional
        Relative tolerance on both mass bracket width and recovered cumulative
        number density (must satisfy ``0 < rtol < 1``).

    Returns
    -------
    float
        Stellar mass :math:`\\log_{10}(M_\\star / M_\\odot)` such that
        ``schechter_cumulative_density_mpc3(log10_m) == target_n_mpc3`` within ``rtol``.

    Raises
    ------
    ValueError
        If inputs are invalid or if ``alpha > -1`` and ``target_n_mpc3``
        exceeds the finite total Schechter density :math:`\\Phi^*\\Gamma(\\alpha + 1)`.
    """
    target = _require_positive_float(target_n_mpc3, "target_n_mpc3")
    m_star = _require_finite_float(log10_m_star, "log10_m_star")
    phi_star = _require_positive_float(phi_star_mpc3_dex, "phi_star_mpc3_dex")
    slope = _require_finite_float(alpha, "alpha")
    tol = _require_positive_float(rtol, "rtol")
    if tol >= 1.0:
        raise ValueError(f"rtol must be < 1, got {rtol!r}")

    # When alpha > -1, the total cumulative density converges to Phi* * Gamma(alpha + 1).
    if slope > -1.0:
        max_n = phi_star * math.gamma(slope + 1.0)
        if target >= max_n:
            raise ValueError(
                f"target_n_mpc3={target!r} exceeds finite total Schechter density "
                f"{max_n:.6e} for alpha={slope!r}"
            )

    def _n_gt(log10_m: float) -> float:
        return schechter_cumulative_density_mpc3(
            log10_m,
            log10_m_star=m_star,
            phi_star_mpc3_dex=phi_star,
            alpha=slope,
        )

    n_at_star = _n_gt(m_star)
    if n_at_star == target:
        return m_star

    # Bracket the root: n(lo) >= target >= n(hi) since n(> M) is strictly decreasing.
    if n_at_star < target:
        hi = m_star
        lo = m_star
        step = 0.5
        for _ in range(80):
            lo -= step
            if _n_gt(lo) >= target:
                break
            step *= 2.0
        else:
            raise ValueError(
                f"Failed to bracket lower mass bound for target_n_mpc3={target!r}"
            )
    else:
        lo = m_star
        hi = m_star
        step = 0.25
        for _ in range(80):
            hi += step
            if _n_gt(hi) <= target:
                break
            step = min(step * 1.5, 0.5)
        else:
            raise ValueError(
                f"Failed to bracket upper mass bound for target_n_mpc3={target!r}"
            )

    # Exact bracketed bisection.
    mid = 0.5 * (lo + hi)
    for _ in range(200):
        mid = 0.5 * (lo + hi)
        if mid == lo or mid == hi:
            break
        n_mid = _n_gt(mid)
        if n_mid == target:
            return mid
        if n_mid > target:
            lo = mid
        else:
            hi = mid
        width = hi - lo
        if width <= tol * max(1.0, abs(mid)) and abs(n_mid - target) <= tol * target:
            break
        if width <= 1e-14 * max(1.0, abs(mid)):
            break

    return mid


def torrey15_progenitor_number_density_mpc3(
    n_z0_mpc3: float,
    redshift: float,
    *,
    slope_a: float = DEFAULT_TORREY15_SLOPE_A,
) -> float:
    """Evolve median progenitor cumulative number density following Torrey et al. (2015).

    Computes the median progenitor cumulative number density at redshift ``z``
    for descendants selected at :math:`z = 0` with cumulative number density
    ``n_z0_mpc3`` (Torrey et al. 2015, MNRAS 454, 2770):

    .. math::

        \\log_{10} n(z) = \\log_{10} n(0) + a\\,z
        \\quad\\Longleftrightarrow\\quad
        n(z) = n(0)\\cdot 10^{a z}

    For ``slope_a > 0`` (fiducial ``0.18``), the cumulative number density
    increases toward higher redshift because galaxy mergers reduce the comoving
    number density of descendants over cosmic time (improving upon the
    constant-number-density approximation of van Dokkum et al. 2010 and
    matching the merger-driven evolution highlighted by Behroozi et al. 2013).

    Parameters
    ----------
    n_z0_mpc3 : float
        Descendant cumulative number density at :math:`z = 0` in :math:`\\mathrm{Mpc}^{-3}` (must be ``> 0``).
    redshift : float
        Progenitor redshift :math:`z \\ge 0`.
    slope_a : float, optional
        Evolution slope :math:`a` in :math:`\\mathrm{dex}` per unit redshift (default ``0.18``).

    Returns
    -------
    float
        Progenitor cumulative number density :math:`n(z)` in :math:`\\mathrm{Mpc}^{-3}`.
    """
    n0 = _require_positive_float(n_z0_mpc3, "n_z0_mpc3")
    z = _require_non_negative_float(redshift, "redshift")
    a = _require_finite_float(slope_a, "slope_a")

    if z == 0.0:
        return n0

    exponent = a * z
    log10_n = math.log10(n0) + exponent
    if log10_n > 308.0:
        raise OverflowError(
            f"Progenitor number density overflows float64 at redshift={z!r}, slope_a={a!r}"
        )
    if log10_n < -323.0:
        return 0.0
    return n0 * math.pow(10.0, exponent)


def torrey15_progenitor_mass_evolution(
    n_z0_mpc3: float,
    redshift: float,
    smf_at_z: SchechterSMFParams = DEFAULT_SCHECHTER_SMF,
    *,
    slope_a: float = DEFAULT_TORREY15_SLOPE_A,
    rtol: float = 1e-9,
) -> ProgenitorEvolutionResult:
    """Combine Torrey et al. (2015) density evolution with SMF inversion at redshift ``z``.

    Parameters
    ----------
    n_z0_mpc3 : float
        Descendant cumulative number density at :math:`z = 0` in :math:`\\mathrm{Mpc}^{-3}`.
    redshift : float
        Target progenitor redshift :math:`z \\ge 0`.
    smf_at_z : SchechterSMFParams, optional
        Single-Schechter SMF parameters describing the galaxy population at ``redshift``.
    slope_a : float, optional
        Torrey et al. (2015) evolution slope :math:`a` (default ``0.18``).
    rtol : float, optional
        Relative tolerance passed to :func:`schechter_mass_at_number_density`.

    Returns
    -------
    ProgenitorEvolutionResult
        Frozen summary containing evolved density and abundance-matched progenitor mass.
    """
    if not isinstance(smf_at_z, SchechterSMFParams):
        raise ValueError(
            f"smf_at_z must be a SchechterSMFParams instance, got {type(smf_at_z).__name__}"
        )
    n0 = _require_positive_float(n_z0_mpc3, "n_z0_mpc3")
    z = _require_non_negative_float(redshift, "redshift")
    a = _require_finite_float(slope_a, "slope_a")

    n_z = torrey15_progenitor_number_density_mpc3(n0, z, slope_a=a)
    log10_m_z = smf_at_z.mass_at_number_density(n_z, rtol=rtol)
    return ProgenitorEvolutionResult(
        redshift=z,
        n_z0_mpc3=n0,
        n_z_mpc3=n_z,
        log10_m_star_z=log10_m_z,
        slope_a=a,
    )


def eddington_bias_lognormal_shift_dex(
    slope_beta: float,
    scatter_dex: float,
) -> float:
    """Analytical Eddington bias shift in :math:`\\log_{10} M` under Gaussian scatter.

    For a power-law differential mass function
    :math:`n(\\log_{10} M) \\propto 10^{-\\beta \\log_{10} M}` convolved with a
    Gaussian scatter kernel of standard deviation :math:`\\sigma_{\\rm dex}` in
    :math:`\\log_{10} M`, the convolved distribution shifts horizontally by

    .. math::

        \\Delta(\\log_{10} M) = \\frac{\\ln(10)}{2}\\,\\beta\\,\\sigma_{\\rm dex}^2

    (Behroozi, Wechsler & Conroy 2013; Wechsler & Tinker 2018). For steep
    high-mass tails (:math:`\\beta > 0`), log-normal scatter boosts the
    observed abundance at fixed mass (positive shift in :math:`\\log_{10} M` at
    fixed number density).

    Parameters
    ----------
    slope_beta : float
        Negative logarithmic slope :math:`\\beta` in :math:`n(\\log_{10} M) \\propto 10^{-\\beta \\log_{10} M}`.
    scatter_dex : float
        Gaussian scatter :math:`\\sigma_{\\rm dex} \\ge 0` in dex.

    Returns
    -------
    float
        Horizontal shift :math:`\\Delta(\\log_{10} M)` in dex (exact ``0.0`` when ``scatter_dex == 0.0``).
    """
    beta = _require_finite_float(slope_beta, "slope_beta")
    sigma = _require_non_negative_float(scatter_dex, "scatter_dex")
    if sigma == 0.0:
        return 0.0
    return _HALF_LN10 * beta * sigma * sigma


def sham_rank_match_pair(
    target_masses: Sequence[float],
    halo_masses: Sequence[float],
) -> list[tuple[float, float]]:
    """Perform exact monotonic 1-to-1 rank-order Subhalo Abundance Matching.

    Pairs the rank-ordered descending ``halo_masses`` with the rank-ordered
    descending ``target_masses`` (e.g., stellar masses) of equal non-empty
    length, returning ``(m_halo, m_star)`` tuples sorted in descending
    ``m_halo`` order (Conroy, Wechsler & Kravtsov 2006; Wechsler & Tinker 2018).

    Parameters
    ----------
    target_masses : Sequence[float]
        Non-empty sequence of finite galaxy stellar masses (linear or log10).
    halo_masses : Sequence[float]
        Non-empty sequence of finite dark-matter halo masses of the same length
        as ``target_masses``.

    Returns
    -------
    list[tuple[float, float]]
        List of ``(m_halo, m_star)`` pairs in descending halo-mass order.

    Raises
    ------
    ValueError
        If either sequence is empty, if lengths differ, or if any element is
        non-finite or boolean.
    """
    if isinstance(target_masses, (str, bytes)):
        raise ValueError("target_masses must be a sequence of finite real numbers")
    if isinstance(halo_masses, (str, bytes)):
        raise ValueError("halo_masses must be a sequence of finite real numbers")

    n_target = len(target_masses)
    n_halo = len(halo_masses)
    if n_target == 0 or n_halo == 0:
        raise ValueError(
            f"target_masses and halo_masses must be non-empty, got lengths {n_target} and {n_halo}"
        )
    if n_target != n_halo:
        raise ValueError(
            f"target_masses and halo_masses must have equal length, got {n_target} and {n_halo}"
        )

    validated_targets = [
        _require_finite_float(val, f"target_masses[{idx}]")
        for idx, val in enumerate(target_masses)
    ]
    validated_halos = [
        _require_finite_float(val, f"halo_masses[{idx}]")
        for idx, val in enumerate(halo_masses)
    ]

    sorted_halos = sorted(validated_halos, reverse=True)
    sorted_targets = sorted(validated_targets, reverse=True)
    return list(zip(sorted_halos, sorted_targets))
