"""Exact Voigt profile, Curve-of-Growth (CoG), and column-density inversion.

Pure-Python, zero-dependency, ``mypy --strict``-clean implementation of
absorption-line Curve-of-Growth physics building on :mod:`cgs_client.atomic_data`
and cross-checked against HaloSight's Rust core
(``crates/cgs-core/src/voigt.rs`` and ``crates/cgs-core/src/kinematics.rs``):

- :func:`voigt_h`: high-precision Voigt function :math:`H(a, u)` using
  Weideman's (1994) 40-term rational expansion in the core and an 8-point
  Gauss-Hermite wing path with large-argument asymptotic overflow guards,
  normalized so :math:`\\int_{-\\infty}^{\\infty} H(a, u)\\,du = \\sqrt{\\pi}`.
- :func:`line_center_tau0`: dimensionless line-center optical depth
  :math:`\\tau_0`.
- :func:`damping_parameter_a`: dimensionless Voigt damping parameter :math:`a`.
- :func:`curve_of_growth_ew_ma`: exact rest-frame equivalent width
  :math:`W_r` [mA] across the linear (optically thin), flat (saturated), and
  DLA square-root Lorentzian damping-wing regimes.
- :func:`invert_curve_of_growth_log_n`: monotone Brent/bisection inversion
  returning :math:`\\log_{10}(N / \\mathrm{cm}^{-2})` from measured
  :math:`(W_r, b)`.
"""

from __future__ import annotations

import math
import numbers
from typing import Any, Callable, Final

from cgs_client.atomic_data import AtomicTransition, get_transition

__all__ = [
    "DEFAULT_LOG_N_MAX",
    "DEFAULT_LOG_N_MIN",
    "INV_SQRT_PI",
    "SPEED_OF_LIGHT_KMS",
    "SQRT_PI_E2_OVER_MEC",
    "curve_of_growth_ew_ma",
    "damping_parameter_a",
    "invert_curve_of_growth_log_n",
    "line_center_tau0",
    "voigt_h",
]

#: Exact speed of light in vacuum :math:`c` [km s^-1].
SPEED_OF_LIGHT_KMS: Final[float] = 299_792.458

#: Classical absorption prefactor :math:`\\sqrt{\\pi}\\,e^2 / (m_e c)` [cm^2 s^-1].
#: Matches ``crates/cgs-core/src/voigt.rs::SQRT_PI_E2_OVER_MEC``.
SQRT_PI_E2_OVER_MEC: Final[float] = 0.014_973_585_06

#: :math:`1 / \\sqrt{\\pi}`.
INV_SQRT_PI: Final[float] = 1.0 / math.sqrt(math.pi)

#: Default lower bound on :math:`\\log_{10}(N / \\mathrm{cm}^{-2})` for CoG inversion.
DEFAULT_LOG_N_MIN: Final[float] = 6.0

#: Default upper bound on :math:`\\log_{10}(N / \\mathrm{cm}^{-2})` for CoG inversion.
DEFAULT_LOG_N_MAX: Final[float] = 25.0

# 8-point Gauss-Hermite positive nodes t_k^2 and weights c_k = 2 w_k / pi
# matching crates/cgs-core/src/voigt.rs for |z|^2 = u^2 + a^2 >= 100.
_GH8_T2: Final[tuple[float, float, float, float]] = (
    1.453_035_215_033_170_7e-1,
    1.339_097_288_126_361_4e0,
    3.926_963_501_358_287_5e0,
    8.588_635_689_012_035e0,
)
_GH8_C: Final[tuple[float, float, float, float]] = (
    4.208_992_606_363_341_5e-1,
    1.322_910_693_577_304e-1,
    1.087_218_165_467_698_4e-2,
    1.270_718_990_148_432_6e-4,
)

# 8-point Gauss-Legendre quadrature nodes and weights on [-1, 1]
# matching crates/cgs-core/src/kinematics.rs.
_GL8_NODES: Final[tuple[float, ...]] = (
    -0.960_289_856_497_536_3,
    -0.796_666_477_413_626_7,
    -0.525_532_409_916_329,
    -0.183_434_642_495_649_8,
    0.183_434_642_495_649_8,
    0.525_532_409_916_329,
    0.796_666_477_413_626_7,
    0.960_289_856_497_536_3,
)
_GL8_WEIGHTS: Final[tuple[float, ...]] = (
    0.101_228_536_290_376_26,
    0.222_381_034_453_374_47,
    0.313_706_645_877_887_3,
    0.362_683_783_378_362,
    0.362_683_783_378_362,
    0.313_706_645_877_887_3,
    0.222_381_034_453_374_47,
    0.101_228_536_290_376_26,
)

_WEIDEMAN_N: Final[int] = 40


def _build_weideman_table() -> tuple[float, tuple[float, ...]]:
    """Precompute Weideman (1994) 40-term Faddeeva expansion coefficients."""
    n = _WEIDEMAN_N
    m = 2 * n
    l_param = math.sqrt(float(n) / math.sqrt(2.0))
    l2 = l_param * l_param

    f_vals: list[float] = [0.0] * m
    f_vals[0] = l2
    pi_over_m = math.pi / float(m)
    for k in range(1, m):
        theta = float(k) * pi_over_m
        t = l_param * math.tan(0.5 * theta)
        t2 = t * t
        f_vals[k] = math.exp(-t2) * (l2 + t2)

    coeffs_desc: list[float] = [0.0] * n
    inv_2m = 1.0 / float(2 * m)
    for j in range(1, n + 1):
        j_pi_over_m = float(j) * pi_over_m
        acc = f_vals[0]
        for k in range(1, m):
            acc += 2.0 * f_vals[k] * math.cos(float(k) * j_pi_over_m)
        coeffs_desc[n - j] = acc * inv_2m

    return (l_param, tuple(coeffs_desc))


_WEIDEMAN_L, _WEIDEMAN_COEFFS_DESC = _build_weideman_table()


def _is_bool_like(value: Any) -> bool:
    return isinstance(value, bool) or type(value).__name__ == "bool_"


def _require_finite_float(value: Any, name: str) -> float:
    if _is_bool_like(value) or not isinstance(value, numbers.Real):
        raise ValueError(f"{name} must be a finite number, got {type(value).__name__}")
    out = float(value)
    if not math.isfinite(out):
        raise ValueError(f"{name} must be finite, got {value!r}")
    return out


def _require_positive_float(value: Any, name: str) -> float:
    out = _require_finite_float(value, name)
    if out <= 0.0:
        raise ValueError(f"{name} must be strictly positive, got {value!r}")
    return out


def _require_non_negative_float(value: Any, name: str) -> float:
    out = _require_finite_float(value, name)
    if out < 0.0:
        raise ValueError(f"{name} must be non-negative, got {value!r}")
    return out


def _resolve_transition(transition: AtomicTransition | str) -> AtomicTransition:
    """Resolve a transition identifier or validate an :class:`AtomicTransition`."""
    if isinstance(transition, str):
        resolved = get_transition(transition)
    elif isinstance(transition, AtomicTransition):
        resolved = transition
    else:
        raise ValueError(
            f"transition must be an AtomicTransition or str, got {type(transition).__name__}"
        )

    _require_positive_float(resolved.lambda_rest_a, "transition.lambda_rest_a")
    _require_positive_float(resolved.f_osc, "transition.f_osc")
    _require_non_negative_float(resolved.gamma_s, "transition.gamma_s")
    return resolved


def voigt_h(a: float, u: float) -> float:
    """Evaluate the Voigt function :math:`H(a, u) = \\operatorname{Re}[w(u + i a)]`.

    Normalized such that :math:`\\int_{-\\infty}^{\\infty} H(a, u)\\,du = \\sqrt{\\pi}`
    for all damping parameters :math:`a \\ge 0`.

    Uses:

    1. Rescaled leading Lorentzian asymptote for :math:`\\max(a, |u|) \\ge 10^{70}`
       so arbitrarily large arguments never overflow intermediate squares.
    2. Exact 4-term real 8-point Gauss-Hermite wing quadrature for
       :math:`u^2 + a^2 \\ge 100` (:math:`< 4.1 \\times 10^{-13}` max relative error).
    3. Weideman (1994) 40-term rational expansion via real-coefficient
       Clenshaw/Goertzel recurrence in the core (:math:`< 3 \\times 10^{-15}` absolute error).

    Args:
        a: Non-negative dimensionless Voigt damping parameter :math:`a \\ge 0`.
        u: Dimensionless frequency/velocity offset :math:`u = \\Delta v / b`.

    Returns:
        Voigt function value :math:`H(a, u) \\ge 0`.

    Raises:
        ValueError: If ``a < 0`` or either input is non-finite or boolean.
    """
    a_val = _require_non_negative_float(a, "a")
    u_abs = abs(_require_finite_float(u, "u"))

    if a_val == 0.0:
        if u_abs > 30.0:
            return 0.0
        return math.exp(-u_abs * u_abs)

    # Guard against intermediate squaring overflow for huge |z| = sqrt(u^2 + a^2).
    # For m >= 1e70, the next asymptotic term is O(1/r^2) < 1e-140 (< 0.5 ULP).
    m = max(a_val, u_abs)
    if m >= 1.0e70:
        a_hat = a_val / m
        u_hat = u_abs / m
        return (INV_SQRT_PI * a_hat / (a_hat * a_hat + u_hat * u_hat)) / m

    u2 = u_abs * u_abs
    a2 = a_val * a_val
    r2 = u2 + a2

    # 8-point Gauss-Hermite wing path for |z|^2 >= 100 (|z| >= 10).
    if r2 >= 100.0:
        sr = u2 - a2
        si2 = 4.0 * a2 * u2
        d0 = sr - _GH8_T2[0]
        d1 = sr - _GH8_T2[1]
        d2 = sr - _GH8_T2[2]
        d3 = sr - _GH8_T2[3]
        s = (
            _GH8_C[0] * (r2 + _GH8_T2[0]) / (d0 * d0 + si2)
            + _GH8_C[1] * (r2 + _GH8_T2[1]) / (d1 * d1 + si2)
            + _GH8_C[2] * (r2 + _GH8_T2[2]) / (d2 * d2 + si2)
            + _GH8_C[3] * (r2 + _GH8_T2[3]) / (d3 * d3 + si2)
        )
        return a_val * s

    # Core: Weideman (1994) 40-term rational expansion via Clenshaw recurrence.
    l_param = _WEIDEMAN_L
    dr = l_param + a_val
    inv_denom = 1.0 / (dr * dr + u2)
    inv_d_re = dr * inv_denom
    inv_d_im = u_abs * inv_denom

    nr = l_param - a_val
    zr = nr * inv_d_re - u_abs * inv_d_im
    zi = nr * inv_d_im + u_abs * inv_d_re

    p2 = 2.0 * zr
    neg_z2 = -(zr * zr + zi * zi)
    coeffs = _WEIDEMAN_COEFFS_DESC
    b0 = coeffs[0]
    b1 = coeffs[1] + p2 * b0
    for idx in range(2, _WEIDEMAN_N, 2):
        b0 = p2 * b1 + neg_z2 * b0 + coeffs[idx]
        b1 = p2 * b0 + neg_z2 * b1 + coeffs[idx + 1]

    pr = b1 - zr * b0
    pi_val = zi * b0

    inv_d2_re = inv_d_re * inv_d_re - inv_d_im * inv_d_im
    inv_d2_im = 2.0 * inv_d_re * inv_d_im

    term1_re = 2.0 * (pr * inv_d2_re - pi_val * inv_d2_im)
    term2_re = INV_SQRT_PI * inv_d_re
    out = term1_re + term2_re
    return out if out > 0.0 else 0.0


def line_center_tau0(
    log_n_cm2: float,
    b_kms: float,
    *,
    lambda_rest_a: float,
    f_osc: float,
) -> float:
    """Compute the dimensionless line-center optical depth :math:`\\tau_0`.

    .. math::
        \\tau_0 = \\frac{\\sqrt{\\pi}\\,e^2}{m_e c}
                  \\frac{f_{\\mathrm{osc}}\\,\\lambda_0\\,N}{b}

    where :math:`\\lambda_0` is converted from Angstroms to cm and :math:`b`
    from km/s to cm/s.

    Args:
        log_n_cm2: Base-10 logarithm of column density :math:`\\log_{10}(N / \\mathrm{cm}^{-2})`.
        b_kms: Doppler broadening parameter :math:`b` [km/s] (must be ``> 0``).
        lambda_rest_a: Rest-frame vacuum wavelength :math:`\\lambda_0` [Angstrom] (must be ``> 0``).
        f_osc: Dimensionless absorption oscillator strength :math:`f` (must be ``> 0``).

    Returns:
        Dimensionless line-center optical depth :math:`\\tau_0` (strictly positive
        unless underflowing to ``0.0`` at extreme negative ``log_n_cm2``).

    Raises:
        ValueError: If any input is invalid, non-finite, or out of domain, or if
            :math:`\\tau_0` overflows IEEE 754 double precision.
    """
    log_n = _require_finite_float(log_n_cm2, "log_n_cm2")
    b_val = _require_positive_float(b_kms, "b_kms")
    lam_a = _require_positive_float(lambda_rest_a, "lambda_rest_a")
    f_val = _require_positive_float(f_osc, "f_osc")

    prefactor = (SQRT_PI_E2_OVER_MEC * f_val * (lam_a * 1.0e-8)) / (b_val * 1.0e5)
    log10_tau0 = math.log10(prefactor) + log_n
    if log10_tau0 > 308.0:
        raise ValueError(
            f"line_center_tau0 overflowed float64 for log_n_cm2={log_n!r}, b_kms={b_val!r}"
        )
    if log10_tau0 < -324.0:
        return 0.0
    return float(10.0**log10_tau0)


def damping_parameter_a(
    b_kms: float,
    *,
    lambda_rest_a: float,
    gamma_s: float,
) -> float:
    """Compute the dimensionless Voigt damping parameter :math:`a`.

    .. math::
        a = \\frac{\\Gamma\\,\\lambda_0}{4\\pi b}

    where :math:`\\lambda_0` is converted from Angstroms to cm and :math:`b`
    from km/s to cm/s.

    Args:
        b_kms: Doppler broadening parameter :math:`b` [km/s] (must be ``> 0``).
        lambda_rest_a: Rest-frame vacuum wavelength :math:`\\lambda_0` [Angstrom] (must be ``> 0``).
        gamma_s: Radiative damping constant :math:`\\Gamma` [s^-1] (must be ``>= 0``).

    Returns:
        Dimensionless Voigt damping parameter :math:`a \\ge 0`.

    Raises:
        ValueError: If any input is invalid, non-finite, or out of domain.
    """
    b_val = _require_positive_float(b_kms, "b_kms")
    lam_a = _require_positive_float(lambda_rest_a, "lambda_rest_a")
    gamma_val = _require_non_negative_float(gamma_s, "gamma_s")

    a_val = (gamma_val * (lam_a * 1.0e-8)) / (4.0 * math.pi * (b_val * 1.0e5))
    if not math.isfinite(a_val):
        raise ValueError(
            f"damping_parameter_a overflowed float64 for b_kms={b_val!r}, "
            f"lambda_rest_a={lam_a!r}, gamma_s={gamma_val!r}"
        )
    return a_val


def _damping_asymptote_ma(
    log_n: float,
    lambda_rest_a: float,
    f_osc: float,
    gamma_s: float,
) -> float:
    """Exact Lorentzian damping-wing asymptote W_r [mA] independent of b."""
    if gamma_s <= 0.0:
        return 0.0
    e2_over_mec = SQRT_PI_E2_OVER_MEC * INV_SQRT_PI
    lambda_cm = lambda_rest_a * 1.0e-8
    log10_rad = 0.5 * (math.log10(e2_over_mec * f_osc * gamma_s) + log_n)
    log10_ew = (
        math.log10(1000.0 * (lambda_rest_a / SPEED_OF_LIGHT_KMS) * (lambda_cm / 1.0e5))
        + log10_rad
    )
    if log10_ew > 308.0:
        raise ValueError(
            f"curve_of_growth_ew_ma overflowed float64 for log_n_cm2={log_n!r}"
        )
    return float(10.0**log10_ew)


def _curve_of_growth_ew_ma_unchecked(
    log_n: float,
    b_val: float,
    lambda_rest_a: float,
    f_osc: float,
    gamma_s: float,
) -> float:
    """Internal validated CoG integrator matching ``cgs-core/src/kinematics.rs``."""
    lambda_cm = lambda_rest_a * 1.0e-8
    b_cms = b_val * 1.0e5
    a_damp = (gamma_s * lambda_cm) / (4.0 * math.pi * b_cms)

    prefactor = (SQRT_PI_E2_OVER_MEC * f_osc * lambda_cm) / b_cms
    log10_tau0 = math.log10(prefactor) + log_n
    if not math.isfinite(a_damp) or log10_tau0 > 300.0:
        return _damping_asymptote_ma(log_n, lambda_rest_a, f_osc, gamma_s)
    if log10_tau0 < -300.0:
        # Exact optically thin linear limit without underflow:
        # W_r [mA] = 1000 * (lambda_0 / c) * b * sqrt(pi) * tau_0.
        log10_ew = (
            math.log10(1000.0 * (lambda_rest_a / SPEED_OF_LIGHT_KMS) * b_val * math.sqrt(math.pi))
            + log10_tau0
        )
        return float(10.0**log10_ew) if log10_ew >= -324.0 else 0.0

    tau_0 = float(10.0**log10_tau0)
    if tau_0 <= 0.0:
        return 0.0

    # Characteristic Lorentzian wing radius u_d where tau(u_d) ~ (u_d / u)^2 = 1.
    u_d_sq = tau_0 * a_damp * INV_SQRT_PI
    if not math.isfinite(u_d_sq):
        return _damping_asymptote_ma(log_n, lambda_rest_a, f_osc, gamma_s)
    u_d = math.sqrt(max(0.0, u_d_sq))

    # Gaussian saturation shoulder u_gauss = sqrt(ln(tau_0)) for tau_0 > 1.
    u_gauss = math.sqrt(math.log(tau_0)) if tau_0 > 1.0 else 0.0
    u_core = max(u_gauss + 6.0, 10.0)

    # Ensure velocity span v_max = b * u_max captures arbitrarily wide DLA wings.
    damping_wing_u = max(200.0 * u_d, 200.0 * a_damp)
    u_max = max(25.0, damping_wing_u, 2.0 * u_core)
    if not math.isfinite(u_max):
        return _damping_asymptote_ma(log_n, lambda_rest_a, f_osc, gamma_s)

    def absorb_at(u_pt: float) -> float:
        tau = tau_0 * voigt_h(a_damp, u_pt)
        if not math.isfinite(tau):
            return 1.0 if tau > 0.0 else 0.0
        if tau <= 0.0:
            return 0.0
        if tau >= 700.0:
            return 1.0
        return -math.expm1(-tau)

    # 1. Core + saturated knee. When u_d >> u_core and u_d >> a_damp,
    #    tau(u) >= 400 on [0, 0.03 * u_d], so 1 - exp(-tau) == 1.0 to < 1e-170.
    if u_d > 25.0 * u_core and u_d > 25.0 * a_damp:
        u_sat = 0.03 * u_d
        half_integral = u_sat
        wing_start = u_sat
    else:
        core_panels = 16
        core_du = u_core / float(core_panels)
        half_core = 0.5 * core_du
        core_sum = 0.0
        for p in range(core_panels):
            mid = float(p) * core_du + half_core
            for node, weight in zip(_GL8_NODES, _GL8_WEIGHTS):
                core_sum += weight * absorb_at(mid + half_core * node)
        half_integral = half_core * core_sum
        wing_start = u_core

    # 2. Logarithmic damping-wing grid on [wing_start, u_max] via t = ln(u), du = u dt.
    wing_panels = 16
    t0 = math.log(wing_start)
    t1 = math.log(u_max)
    if t1 > t0:
        wing_dt = (t1 - t0) / float(wing_panels)
        half_wing = 0.5 * wing_dt
        wing_step = math.exp(wing_dt)
        node_exp = tuple(math.exp(half_wing * (1.0 + node)) for node in _GL8_NODES)
        wing_sum = 0.0
        u_panel = wing_start
        for _ in range(wing_panels):
            for ne, weight in zip(node_exp, _GL8_WEIGHTS):
                u_pt = u_panel * ne
                wing_sum += weight * u_pt * absorb_at(u_pt)
            u_panel *= wing_step
        half_integral += half_wing * wing_sum

    # 3. Exact analytic far-wing Lorentzian tail beyond u_max (tau(u) ~ u_d^2 / u^2 << 1).
    if a_damp > 0.0 and u_d_sq > 0.0:
        ratio = u_d_sq / u_max
        tau_edge = ratio / u_max
        tail = ratio * max(0.0, 1.0 - tau_edge / 6.0)
        if math.isfinite(tail):
            half_integral += tail

    ew_ma = 1000.0 * (lambda_rest_a / SPEED_OF_LIGHT_KMS) * (2.0 * b_val * half_integral)
    return ew_ma if (math.isfinite(ew_ma) and ew_ma > 0.0) else 0.0


def curve_of_growth_ew_ma(
    log_n_cm2: float,
    b_kms: float,
    transition: AtomicTransition | str,
) -> float:
    """Compute the exact Voigt Curve-of-Growth rest-frame equivalent width [mA].

    Integrates :math:`W_r = 1000\\,(\\lambda_0 / c)\\,\\int_{-\\infty}^{\\infty}
    (1 - e^{-\\tau(v)})\\,dv` across all three Curve-of-Growth regimes:

    - **Linear (optically thin)**: :math:`W_r \\propto N\\,f\\,\\lambda_0^2`.
    - **Flat (saturated Doppler core)**: :math:`W_r \\propto b\\,\\sqrt{\\ln \\tau_0}`.
    - **Damping wing (DLA square-root)**: :math:`W_r \\propto \\sqrt{N\\,f\\,\\Gamma}\\,\\lambda_0^2`.

    Args:
        log_n_cm2: Base-10 logarithm of column density :math:`\\log_{10}(N / \\mathrm{cm}^{-2})`.
        b_kms: Doppler broadening parameter :math:`b` [km/s] (must be ``> 0``).
        transition: :class:`~cgs_client.atomic_data.AtomicTransition` instance or
            transition name/alias accepted by :func:`~cgs_client.atomic_data.get_transition`
            (e.g. ``"HI_1216"``, ``"LyA"``, ``"OVI_1032"``).

    Returns:
        Rest-frame equivalent width :math:`W_r` in milli-Angstroms [mA].

    Raises:
        ValueError: If ``log_n_cm2``, ``b_kms``, or ``transition`` is invalid.
        KeyError: If ``transition`` is an unknown string identifier.
    """
    log_n = _require_finite_float(log_n_cm2, "log_n_cm2")
    b_val = _require_positive_float(b_kms, "b_kms")
    tr = _resolve_transition(transition)
    return _curve_of_growth_ew_ma_unchecked(
        log_n, b_val, tr.lambda_rest_a, tr.f_osc, tr.gamma_s
    )


def _brentq(
    func: Callable[[float], float],
    a: float,
    b: float,
    *,
    fa: float,
    fb: float,
    xtol: float,
    rtol: float,
    max_iter: int = 200,
) -> float:
    """Pure-Python Brent root finder on a strictly bracketed interval ``[a, b]``."""
    if fa == 0.0:
        return a
    if fb == 0.0:
        return b

    c = a
    fc = fa
    d = b - a
    e = d

    for _ in range(max_iter):
        if (fb > 0.0 and fc > 0.0) or (fb < 0.0 and fc < 0.0):
            c = a
            fc = fa
            d = b - a
            e = d

        if abs(fc) < abs(fb):
            a, b, c = b, c, b
            fa, fb, fc = fb, fc, fb

        tol = 2.0 * 2.220_446_049_250_313e-16 * abs(b) + 0.5 * (xtol + rtol * abs(b))
        m = 0.5 * (c - b)
        if abs(m) <= tol or fb == 0.0:
            return b

        if abs(e) >= tol and abs(fa) > abs(fb):
            s = fb / fa
            if a == c:
                p = 2.0 * m * s
                q = 1.0 - s
            else:
                q_ratio = fa / fc
                r_ratio = fb / fc
                p = s * (
                    2.0 * m * q_ratio * (q_ratio - r_ratio)
                    - (b - a) * (r_ratio - 1.0)
                )
                q = (q_ratio - 1.0) * (r_ratio - 1.0) * (s - 1.0)
            if p > 0.0:
                q = -q
            else:
                p = -p
            if 2.0 * p < min(3.0 * m * q - abs(tol * q), abs(e * q)):
                e = d
                d = p / q
            else:
                d = m
                e = m
        else:
            d = m
            e = m

        a = b
        fa = fb
        if abs(d) > tol:
            b += d
        else:
            b += tol if m > 0.0 else -tol
        fb = func(b)

    return b


def invert_curve_of_growth_log_n(
    ew_ma: float,
    b_kms: float,
    transition: AtomicTransition | str,
    *,
    log_n_min: float = DEFAULT_LOG_N_MIN,
    log_n_max: float = DEFAULT_LOG_N_MAX,
    rtol: float = 1.0e-10,
    atol: float = 1.0e-10,
) -> float:
    """Invert a measured rest-frame equivalent width to :math:`\\log_{10}(N / \\mathrm{cm}^{-2})`.

    Because :math:`W_r(\\log_{10} N;\\,b)` is strictly monotonically increasing
    across all three Curve-of-Growth regimes (linear, saturated/flat, and
    Lorentzian damping wing), solving
    :math:`\\ln W_r(\\log_{10} N) - \\ln W_{r,\\mathrm{obs}} = 0` via Brent's
    method recovers the unique column density to machine-level precision.

    Args:
        ew_ma: Measured rest-frame equivalent width :math:`W_r` [mA] (must be ``> 0``).
        b_kms: Doppler broadening parameter :math:`b` [km/s] (must be ``> 0``).
        transition: :class:`~cgs_client.atomic_data.AtomicTransition` instance or
            transition name/alias accepted by :func:`~cgs_client.atomic_data.get_transition`.
        log_n_min: Lower search bound for :math:`\\log_{10}(N / \\mathrm{cm}^{-2})`
            (default ``6.0``).
        log_n_max: Upper search bound for :math:`\\log_{10}(N / \\mathrm{cm}^{-2})`
            (default ``25.0``).
        rtol: Relative convergence tolerance on :math:`\\log_{10} N` (default ``1e-10``).
        atol: Absolute convergence tolerance on :math:`\\log_{10} N` [dex] (default ``1e-10``).

    Returns:
        Exact :math:`\\log_{10}(N / \\mathrm{cm}^{-2})` solving
        ``curve_of_growth_ew_ma(log_n, b_kms, transition) == ew_ma``.

    Raises:
        ValueError: If any input is invalid/non-finite, ``log_n_min >= log_n_max``,
            or ``ew_ma`` lies outside the achievable equivalent-width bracket on
            ``[log_n_min, log_n_max]``.
        KeyError: If ``transition`` is an unknown string identifier.
    """
    target_ew = _require_positive_float(ew_ma, "ew_ma")
    b_val = _require_positive_float(b_kms, "b_kms")
    tr = _resolve_transition(transition)
    lo = _require_finite_float(log_n_min, "log_n_min")
    hi = _require_finite_float(log_n_max, "log_n_max")
    if lo >= hi:
        raise ValueError(
            f"log_n_min ({lo!r}) must be strictly less than log_n_max ({hi!r})"
        )
    rel_tol = _require_positive_float(rtol, "rtol")
    abs_tol = _require_positive_float(atol, "atol")

    lam_a = tr.lambda_rest_a
    f_val = tr.f_osc
    gamma_val = tr.gamma_s

    ew_lo = _curve_of_growth_ew_ma_unchecked(lo, b_val, lam_a, f_val, gamma_val)
    ew_hi = _curve_of_growth_ew_ma_unchecked(hi, b_val, lam_a, f_val, gamma_val)

    if ew_lo <= 0.0:
        raise ValueError(
            f"log_n_min={lo!r} is too small for {tr.name} at b={b_val:.6g} km/s "
            "(equivalent width underflowed to 0.0)"
        )
    if ew_hi <= 0.0 or not math.isfinite(ew_hi):
        raise ValueError(
            f"log_n_max={hi!r} did not produce a finite positive equivalent width "
            f"for {tr.name} at b={b_val:.6g} km/s"
        )
    if target_ew < ew_lo or target_ew > ew_hi:
        raise ValueError(
            f"ew_ma={target_ew:.6g} mA is outside the invertible range "
            f"[{ew_lo:.6g}, {ew_hi:.6g}] mA for {tr.name} at b={b_val:.6g} km/s "
            f"over log10(N) in [{lo:.6g}, {hi:.6g}]"
        )

    log_target = math.log(target_ew)

    def residual(log_n: float) -> float:
        ew = _curve_of_growth_ew_ma_unchecked(log_n, b_val, lam_a, f_val, gamma_val)
        return math.log(ew) - log_target

    fa = math.log(ew_lo) - log_target
    fb = math.log(ew_hi) - log_target
    return _brentq(residual, lo, hi, fa=fa, fb=fb, xtol=abs_tol, rtol=rel_tol)
