"""Pure-Python Voigt/Hjerting function and synthetic absorption line profiles.

Zero-dependency, offline utilities for evaluating the astrophysical Voigt /
Hjerting function :math:`H(a, u)`, optical-depth profiles :math:`\\tau(v)`,
normalized transmission profiles :math:`F(v) = \\exp(-\\tau(v))`, and
rest-frame equivalent widths :math:`W_r` across the linear (optically thin),
flat (saturated), and square-root (damped Lorentzian wing / DLA) regimes of
the curve of growth.

All physical constants follow exact SI 2019 / CODATA 2018 values in Gaussian
CGS units.

References
----------
- Hjerting, F. (1938), ApJ, 88, 508 (tables facilitating the calculation of
  line absorption coefficients; definition of :math:`H(a, u)`).
- Humlicek, J. (1982), JQSRT, 27, 437 (optimized computation of the Voigt and
  complex probability functions; four-region W4 complex rational
  approximation).
- Tepper-García, T. (2006), MNRAS, 369, 2025 (Voigt profile fitting to quasar
  absorption lines: an analytic approximation to the Voigt-Hjerting function).
- Draine, B. T. (2011), *Physics of the Interstellar and Intergalactic Medium*,
  Princeton University Press, Ch. 6 & Ch. 9 (optical depth, damping parameter,
  and curve-of-growth asymptotics).
"""

from __future__ import annotations

from dataclasses import dataclass
import math
from typing import Final, Sequence
from .units import (
    C_CM_S,
    KM_CM as KM_TO_CM,
)

__all__ = [
    "ANGSTROM_TO_CM",
    "C_CM_S",
    "C_KMS",
    "E_ESU",
    "INV_SQRT_PI",
    "KM_TO_CM",
    "M_E_G",
    "PI_E2_OVER_MEC2",
    "SQRT_PI_E2_OVER_MEC",
    "VoigtComponent",
    "VoigtProfileResult",
    "hjerting_h",
    "line_center_optical_depth",
    "synthesize_voigt_profile",
    "voigt_damping_parameter",
    "voigt_equivalent_width_angstrom",
    "voigt_flux_profile",
    "voigt_optical_depth",
]


#: Exact speed of light in vacuum :math:`c` [km s^-1] (SI 2019).
C_KMS: Final[float] = 299_792.458

#: Elementary charge :math:`e` in Gaussian CGS [statC / esu] (SI 2019 exact).
E_ESU: Final[float] = 4.803_204_712_570_263e-10

#: Electron rest mass :math:`m_e` [g] (CODATA 2018).
M_E_G: Final[float] = 9.109_383_7015e-28

#: Conversion factor from Angstrom to cm [cm A^-1].
ANGSTROM_TO_CM: Final[float] = 1.0e-8


#: Combined factor :math:`(\\mathrm{\\AA} \\to \\mathrm{cm}) / (\\mathrm{km} \\to \\mathrm{cm})`.
_ANGSTROM_OVER_KM: Final[float] = ANGSTROM_TO_CM / KM_TO_CM

#: :math:`1 / \\sqrt{\\pi}`.
INV_SQRT_PI: Final[float] = 1.0 / math.sqrt(math.pi)

#: Line-center optical-depth prefactor :math:`\\sqrt{\\pi}\\,e^2 / (m_e c)` [cm^2 s^-1].
SQRT_PI_E2_OVER_MEC: Final[float] = math.sqrt(math.pi) * (E_ESU * E_ESU) / (M_E_G * C_CM_S)

#: Optically-thin equivalent-width prefactor :math:`\\pi e^2 / (m_e c^2)` [cm].
PI_E2_OVER_MEC2: Final[float] = math.pi * (E_ESU * E_ESU) / (M_E_G * C_CM_S * C_CM_S)

# Asymptotic overflow guard threshold for |u| or a in hjerting_h.
_ASYMPTOTIC_GUARD: Final[float] = 1.0e75

# Gaussian underflow cutoff for a == 0 (exp(-28^2) = exp(-784) == 0.0 in float64).
_GAUSSIAN_UNDERFLOW_U: Final[float] = 28.0

# 8-point Gauss-Legendre quadrature nodes and weights on [-1, 1].
_GL8_NODES: Final[tuple[float, ...]] = (
    -0.960_289_856_497_536_3,
    -0.796_666_477_413_626_7,
    -0.525_532_409_916_329_0,
    -0.183_434_642_495_649_8,
    0.183_434_642_495_649_8,
    0.525_532_409_916_329_0,
    0.796_666_477_413_626_7,
    0.960_289_856_497_536_3,
)
_GL8_WEIGHTS: Final[tuple[float, ...]] = (
    0.101_228_536_290_376_26,
    0.222_381_034_453_374_47,
    0.313_706_645_877_887_3,
    0.362_683_783_378_362_0,
    0.362_683_783_378_362_0,
    0.313_706_645_877_887_3,
    0.222_381_034_453_374_47,
    0.101_228_536_290_376_26,
)

# Number of uniform panels in theta in [0, pi/2) for composite GL8 EW quadrature.
_EW_QUADRATURE_PANELS: Final[int] = 64


def _validate_finite(value: float, name: str) -> float:
    """Validate that ``value`` is a finite real number (rejecting booleans)."""
    if isinstance(value, bool) or type(value).__name__ == "bool_" or not isinstance(value, (int, float)):
        raise ValueError(f"{name} must be a finite real number, got {type(value).__name__}")
    out = float(value)
    if not math.isfinite(out):
        raise ValueError(f"{name} must be finite, got {value!r}")
    return out


def _validate_non_negative(value: float, name: str) -> float:
    """Validate that ``value`` is finite and >= 0."""
    out = _validate_finite(value, name)
    if out < 0.0:
        raise ValueError(f"{name} must be non-negative, got {value!r}")
    return out


def _validate_positive(value: float, name: str) -> float:
    """Validate that ``value`` is finite and strictly > 0."""
    out = _validate_finite(value, name)
    if out <= 0.0:
        raise ValueError(f"{name} must be strictly positive, got {value!r}")
    return out


def _validate_velocity_grid(vel_kms_grid: Sequence[float]) -> tuple[float, ...]:
    """Validate a sequence of finite velocity coordinates [km s^-1]."""
    if isinstance(vel_kms_grid, (str, bytes, bytearray)):
        raise ValueError(f"vel_kms_grid must be a sequence of finite numbers, got {type(vel_kms_grid).__name__}")
    if not isinstance(vel_kms_grid, Sequence):
        raise ValueError(f"vel_kms_grid must be a sequence of finite numbers, got {type(vel_kms_grid).__name__}")
    return tuple(_validate_finite(v, f"vel_kms_grid[{idx}]") for idx, v in enumerate(vel_kms_grid))


def _hjerting_h_unchecked(a: float, u: float) -> float:
    """Evaluate :math:`H(a, u)` assuming validated ``a >= 0`` and finite ``u``."""
    x = abs(u)
    y = a

    if y == 0.0:
        if x > _GAUSSIAN_UNDERFLOW_U:
            return 0.0
        return math.exp(-(x * x))

    if x > _ASYMPTOTIC_GUARD or y > _ASYMPTOTIC_GUARD:
        # Overflow-safe asymptotic form: H(a, u) ~ (1/sqrt(pi)) * a / (u^2 + a^2).
        r = math.hypot(x, y)
        return INV_SQRT_PI * ((y / r) / r)

    s = x + y
    t = complex(y, -x)

    if s >= 15.0:
        # Humlicek (1982) W4 Region I.
        w = (t * INV_SQRT_PI) / (0.5 + t * t)
        return max(0.0, w.real)

    if s >= 5.5:
        # Humlicek (1982) W4 Region II.
        u2 = t * t
        w = (t * (1.410474 + u2 * 0.5641896)) / (0.75 + u2 * (3.0 + u2))
        return max(0.0, w.real)

    if y >= 0.195 * x - 0.176:
        # Humlicek (1982) W4 Region III.
        w = (16.4955 + t * (20.20933 + t * (11.96482 + t * (3.778987 + t * 0.5642236)))) / (
            16.4955 + t * (38.82363 + t * (39.27121 + t * (21.69274 + t * (6.699398 + t))))
        )
        return max(0.0, w.real)

    # Humlicek (1982) W4 Region IV.
    u2 = t * t
    num = t * (
        36183.31
        - u2 * (3321.9905 - u2 * (1540.787 - u2 * (219.0313 - u2 * (35.76683 - u2 * (1.320522 - u2 * 0.56419)))))
    )
    den = 32066.6 - u2 * (
        24322.84 - u2 * (9022.228 - u2 * (2186.181 - u2 * (364.2191 - u2 * (61.57037 - u2 * (1.841439 - u2)))))
    )
    exp_real = math.exp(y * y - x * x) * math.cos(2.0 * x * y)
    return max(0.0, exp_real - (num / den).real)


def hjerting_h(a: float, u: float) -> float:
    """Compute the Voigt / Hjerting function :math:`H(a, u)`.

    Defined by Hjerting (1938, ApJ, 88, 508) as

    .. math::

        H(a, u) = \\frac{a}{\\pi}
        \\int_{-\\infty}^{\\infty} \\frac{e^{-y^2}}{(u - y)^2 + a^2}\\,dy
        = \\mathrm{Re}\\,[w(u + i a)],

    normalized such that :math:`\\int_{-\\infty}^{\\infty} H(a, u)\\,du = \\sqrt{\\pi}`.

    Uses the four-region complex rational W4 approximation of Humlicek (1982,
    JQSRT, 27, 437), achieving relative accuracy better than :math:`10^{-4}`
    across the :math:`(a, u)` plane (and :math:`< 10^{-6}` over typical
    astrophysical parameter regimes; cf. Tepper-García 2006). For :math:`a = 0`,
    returns the exact Gaussian :math:`e^{-u^2}`. For :math:`|u| > 10^{75}` or
    :math:`a > 10^{75}`, uses the overflow-safe asymptotic expansion
    :math:`H(a, u) \\sim a / (\\sqrt{\\pi}(u^2 + a^2))`.

    Parameters
    ----------
    a : float
        Dimensionless Voigt damping parameter (:math:`a \\ge 0`).
    u : float
        Dimensionless frequency/velocity offset :math:`u = (v - v_0) / b`.

    Returns
    -------
    float
        Value of :math:`H(a, u) \\ge 0`.

    Raises
    ------
    ValueError
        If ``a < 0``, or if ``a`` or ``u`` is non-finite or boolean.
    """
    a_val = _validate_non_negative(a, "a")
    u_val = _validate_finite(u, "u")
    return _hjerting_h_unchecked(a_val, u_val)


def voigt_damping_parameter(
    lambda0_angstrom: float,
    gamma_s: float,
    b_kms: float,
) -> float:
    """Compute the dimensionless Voigt damping parameter :math:`a`.

    Following Draine (2011, Ch. 6):

    .. math::

        a = \\frac{\\Gamma \\lambda_0}{4 \\pi b},

    where :math:`\\Gamma` is the natural radiative damping constant
    [:math:`\\mathrm{s}^{-1}`], :math:`\\lambda_0` is the rest-frame
    wavelength [:math:`\\mathrm{\\AA}`], and :math:`b` is the Doppler
    broadening parameter [:math:`\\mathrm{km\\,s}^{-1}`].

    Parameters
    ----------
    lambda0_angstrom : float
        Rest-frame transition wavelength :math:`\\lambda_0` [Angstrom], > 0.
    gamma_s : float
        Natural radiative damping constant :math:`\\Gamma` [s^-1], >= 0.
    b_kms : float
        Doppler :math:`b`-parameter [km s^-1], > 0.

    Returns
    -------
    float
        Dimensionless damping parameter :math:`a \\ge 0`.
    """
    lam = _validate_positive(lambda0_angstrom, "lambda0_angstrom")
    gam = _validate_non_negative(gamma_s, "gamma_s")
    b = _validate_positive(b_kms, "b_kms")
    return (gam * lam * _ANGSTROM_OVER_KM) / (4.0 * math.pi * b)


def line_center_optical_depth(
    n_cm2: float,
    lambda0_angstrom: float,
    f_osc: float,
    b_kms: float,
) -> float:
    """Compute the dimensionless line-center optical depth :math:`\\tau_0`.

    Following Draine (2011, Eq. 9.8):

    .. math::

        \\tau_0 = \\frac{\\sqrt{\\pi}\\,e^2}{m_e c}
        \\frac{N f \\lambda_0}{b}.

    Note that the actual optical depth at :math:`v = 0` is
    :math:`\\tau(0) = \\tau_0 H(a, 0) = \\tau_0\\,\\mathrm{erfcx}(a)`, which
    equals :math:`\\tau_0` in the Doppler limit :math:`a \\to 0`.

    Parameters
    ----------
    n_cm2 : float
        Absorber column density :math:`N` [cm^-2], > 0.
    lambda0_angstrom : float
        Rest-frame transition wavelength :math:`\\lambda_0` [Angstrom], > 0.
    f_osc : float
        Absorption oscillator strength :math:`f` (dimensionless), > 0.
    b_kms : float
        Doppler :math:`b`-parameter [km s^-1], > 0.

    Returns
    -------
    float
        Dimensionless line-center optical depth :math:`\\tau_0 > 0`.
    """
    n = _validate_positive(n_cm2, "n_cm2")
    lam = _validate_positive(lambda0_angstrom, "lambda0_angstrom")
    f = _validate_positive(f_osc, "f_osc")
    b = _validate_positive(b_kms, "b_kms")
    return SQRT_PI_E2_OVER_MEC * n * f * (lam * _ANGSTROM_OVER_KM / b)


def _doppler_offset(v: float, b_kms: float, v0: float = 0.0) -> float:
    """Voigt argument ``u`` at pixel ``v`` of a line at ``v0``. The axis is ``lambda = lambda_0 (1 + v/c)`` and the profile is symmetric in frequency."""
    return (v - v0) / (b_kms * max(1.0 + v / C_KMS, 1e-6))


def voigt_optical_depth(
    vel_kms: float,
    n_cm2: float,
    b_kms: float,
    lambda0_angstrom: float,
    f_osc: float,
    gamma_s: float,
) -> float:
    """Evaluate the Voigt optical depth :math:`\\tau(v) = \\tau_0 H(a, v/(b(1 + v/c)))`.

    Parameters
    ----------
    vel_kms : float
        Velocity offset :math:`v` relative to line center [km s^-1].
    n_cm2 : float
        Absorber column density :math:`N` [cm^-2], > 0.
    b_kms : float
        Doppler :math:`b`-parameter [km s^-1], > 0.
    lambda0_angstrom : float
        Rest-frame transition wavelength :math:`\\lambda_0` [Angstrom], > 0.
    f_osc : float
        Absorption oscillator strength :math:`f` (dimensionless), > 0.
    gamma_s : float
        Natural radiative damping constant :math:`\\Gamma` [s^-1], >= 0.

    Returns
    -------
    float
        Optical depth :math:`\\tau(v) \\ge 0`.
    """
    v = _validate_finite(vel_kms, "vel_kms")
    tau0 = line_center_optical_depth(n_cm2, lambda0_angstrom, f_osc, b_kms)
    a = voigt_damping_parameter(lambda0_angstrom, gamma_s, b_kms)
    return tau0 * _hjerting_h_unchecked(a, _doppler_offset(v, b_kms))


def voigt_flux_profile(
    vel_kms_grid: Sequence[float],
    n_cm2: float,
    b_kms: float,
    lambda0_angstrom: float,
    f_osc: float,
    gamma_s: float,
) -> list[float]:
    """Compute normalized transmission :math:`F(v) = \\exp(-\\tau(v))` on a grid.

    Parameters
    ----------
    vel_kms_grid : Sequence[float]
        Sequence of velocity offsets [km s^-1] relative to line center.
    n_cm2 : float
        Absorber column density :math:`N` [cm^-2], > 0.
    b_kms : float
        Doppler :math:`b`-parameter [km s^-1], > 0.
    lambda0_angstrom : float
        Rest-frame transition wavelength :math:`\\lambda_0` [Angstrom], > 0.
    f_osc : float
        Absorption oscillator strength :math:`f` (dimensionless), > 0.
    gamma_s : float
        Natural radiative damping constant :math:`\\Gamma` [s^-1], >= 0.

    Returns
    -------
    list[float]
        Normalized transmitted flux :math:`F(v) \\in [0, 1]` for each velocity.
    """
    velocities = _validate_velocity_grid(vel_kms_grid)
    tau0 = line_center_optical_depth(n_cm2, lambda0_angstrom, f_osc, b_kms)
    a = voigt_damping_parameter(lambda0_angstrom, gamma_s, b_kms)
    return [math.exp(-(tau0 * _hjerting_h_unchecked(a, _doppler_offset(v, b_kms)))) for v in velocities]


def voigt_equivalent_width_angstrom(
    n_cm2: float,
    b_kms: float,
    lambda0_angstrom: float,
    f_osc: float,
    gamma_s: float,
) -> float:
    """Compute the rest-frame equivalent width :math:`W_r` [Angstrom].

    Evaluates the exact integral (Draine 2011, Eq. 9.4)

    .. math::

        W_r = \\frac{\\lambda_0}{c}
        \\int_{-\\infty}^{\\infty} \\left(1 - e^{-\\tau(v)}\\right)\\,dv
        = \\frac{2 \\lambda_0 b}{c}
        \\int_{0}^{\\infty} \\left(1 - e^{-\\tau_0 H(a, u)}\\right)\\,du

    using the smooth algebraic mapping :math:`u = u_0 \\tan\\theta`
    (:math:`\\theta \\in [0, \\pi/2)`) with adaptive characteristic scale
    :math:`u_0 = \\max(1, a, \\sqrt{\\ln\\max(1, \\tau_0)}, \\sqrt{\\tau_0 a / \\sqrt{\\pi}})`
    and 64-panel 8-point Gauss-Legendre quadrature. Uses ``-math.expm1(-tau)``
    to preserve full precision in the optically thin limit.

    Recovers both analytical curve-of-growth asymptotes:

    - Optically thin (linear) limit:
      :math:`W_r = \\frac{\\pi e^2}{m_e c^2} N f \\lambda_0^2`.
    - Damped Lorentzian wing (square-root / DLA) limit:
      :math:`W_r = \\frac{\\lambda_0^2}{c} \\sqrt{\\frac{e^2 f \\Gamma N}{m_e c}}`.

    Parameters
    ----------
    n_cm2 : float
        Absorber column density :math:`N` [cm^-2], > 0.
    b_kms : float
        Doppler :math:`b`-parameter [km s^-1], > 0.
    lambda0_angstrom : float
        Rest-frame transition wavelength :math:`\\lambda_0` [Angstrom], > 0.
    f_osc : float
        Absorption oscillator strength :math:`f` (dimensionless), > 0.
    gamma_s : float
        Natural radiative damping constant :math:`\\Gamma` [s^-1], >= 0.

    Returns
    -------
    float
        Rest-frame equivalent width :math:`W_r` [Angstrom] (>= 0).
    """
    tau0 = line_center_optical_depth(n_cm2, lambda0_angstrom, f_osc, b_kms)
    a = voigt_damping_parameter(lambda0_angstrom, gamma_s, b_kms)

    u_gauss = math.sqrt(max(1.0, math.log(max(1.0, tau0))))
    u_lorentz = math.sqrt(tau0) * math.sqrt(a * INV_SQRT_PI) if a > 0.0 else 0.0
    u0 = max(1.0, a, u_gauss, u_lorentz)

    half_pi = 0.5 * math.pi
    dtheta = half_pi / float(_EW_QUADRATURE_PANELS)
    integral = 0.0

    for panel in range(_EW_QUADRATURE_PANELS):
        th_lo = float(panel) * dtheta
        th_hi = float(panel + 1) * dtheta
        mid = 0.5 * (th_lo + th_hi)
        half = 0.5 * (th_hi - th_lo)
        panel_sum = 0.0
        for node, weight in zip(_GL8_NODES, _GL8_WEIGHTS):
            th = mid + half * node
            cos_th = math.cos(th)
            u = u0 * math.tan(th)
            tau = tau0 * _hjerting_h_unchecked(a, u)
            abs_frac = -math.expm1(-tau)
            if abs_frac != 0.0:
                panel_sum += weight * abs_frac * (u0 / (cos_th * cos_th))
        integral += half * panel_sum

    return (2.0 * lambda0_angstrom * b_kms / C_KMS) * integral


@dataclass(frozen=True)
class VoigtComponent:
    """Immutable physical specification of a single Voigt absorption component.

    Attributes
    ----------
    n_cm2 : float
        Absorber column density :math:`N` [cm^-2], > 0.
    b_kms : float
        Doppler :math:`b`-parameter [km s^-1], > 0.
    lambda0_angstrom : float
        Rest-frame transition wavelength :math:`\\lambda_0` [Angstrom], > 0.
    f_osc : float
        Absorption oscillator strength :math:`f` (dimensionless), > 0.
    gamma_s : float
        Natural radiative damping constant :math:`\\Gamma` [s^-1], >= 0.
    v_center_kms : float
        Line-center velocity offset :math:`v_0` [km s^-1] (default ``0.0``).
    """

    n_cm2: float
    b_kms: float
    lambda0_angstrom: float
    f_osc: float
    gamma_s: float
    v_center_kms: float = 0.0

    def __post_init__(self) -> None:
        object.__setattr__(self, "n_cm2", _validate_positive(self.n_cm2, "n_cm2"))
        object.__setattr__(self, "b_kms", _validate_positive(self.b_kms, "b_kms"))
        object.__setattr__(
            self,
            "lambda0_angstrom",
            _validate_positive(self.lambda0_angstrom, "lambda0_angstrom"),
        )
        object.__setattr__(self, "f_osc", _validate_positive(self.f_osc, "f_osc"))
        object.__setattr__(self, "gamma_s", _validate_non_negative(self.gamma_s, "gamma_s"))
        object.__setattr__(
            self,
            "v_center_kms",
            _validate_finite(self.v_center_kms, "v_center_kms"),
        )

    @property
    def damping_a(self) -> float:
        """Dimensionless Voigt damping parameter :math:`a`."""
        return voigt_damping_parameter(self.lambda0_angstrom, self.gamma_s, self.b_kms)

    @property
    def tau0(self) -> float:
        """Dimensionless line-center optical depth :math:`\\tau_0`."""
        return line_center_optical_depth(self.n_cm2, self.lambda0_angstrom, self.f_osc, self.b_kms)

    def optical_depth(self, vel_kms: float) -> float:
        """Evaluate :math:`\\tau(v)` at velocity ``vel_kms`` [km s^-1]."""
        v = _validate_finite(vel_kms, "vel_kms")
        return voigt_optical_depth(
            v - self.v_center_kms,
            self.n_cm2,
            self.b_kms,
            self.lambda0_angstrom,
            self.f_osc,
            self.gamma_s,
        )

    def equivalent_width_angstrom(self) -> float:
        """Compute rest-frame equivalent width :math:`W_r` [Angstrom]."""
        return voigt_equivalent_width_angstrom(
            self.n_cm2,
            self.b_kms,
            self.lambda0_angstrom,
            self.f_osc,
            self.gamma_s,
        )


@dataclass(frozen=True)
class VoigtProfileResult:
    """Immutable synthesized Voigt absorption profile on a velocity grid.

    Attributes
    ----------
    vel_kms : tuple[float, ...]
        Velocity grid [km s^-1].
    tau : tuple[float, ...]
        Optical depth :math:`\\tau(v)` evaluated at each velocity.
    flux : tuple[float, ...]
        Normalized transmitted flux :math:`F(v) = \\exp(-\\tau(v)) \\in [0, 1]`.
    damping_a : float
        Dimensionless Voigt damping parameter :math:`a`.
    tau0 : float
        Dimensionless line-center optical depth :math:`\\tau_0`.
    equivalent_width_angstrom : float
        Integrated rest-frame equivalent width :math:`W_r` [Angstrom].
    """

    vel_kms: tuple[float, ...]
    tau: tuple[float, ...]
    flux: tuple[float, ...]
    damping_a: float
    tau0: float
    equivalent_width_angstrom: float


def synthesize_voigt_profile(
    vel_kms_grid: Sequence[float],
    component: VoigtComponent,
) -> VoigtProfileResult:
    """Synthesize a complete :class:`VoigtProfileResult` for a component.

    Parameters
    ----------
    vel_kms_grid : Sequence[float]
        Sequence of velocity coordinates [km s^-1].
    component : VoigtComponent
        Validated absorption component parameters.

    Returns
    -------
    VoigtProfileResult
        Frozen profile container holding velocities, optical depths,
        transmitted fluxes, damping parameter, :math:`\\tau_0`, and
        rest-frame equivalent width.
    """
    if not isinstance(component, VoigtComponent):
        raise ValueError(f"component must be a VoigtComponent, got {type(component).__name__}")
    velocities = _validate_velocity_grid(vel_kms_grid)
    a = component.damping_a
    tau0 = component.tau0
    b, v0 = component.b_kms, component.v_center_kms

    taus = tuple(tau0 * _hjerting_h_unchecked(a, _doppler_offset(v, b, v0)) for v in velocities)
    fluxes = tuple(math.exp(-t) for t in taus)
    ew_a = component.equivalent_width_angstrom()

    return VoigtProfileResult(
        vel_kms=velocities,
        tau=taus,
        flux=fluxes,
        damping_a=a,
        tau0=tau0,
        equivalent_width_angstrom=ew_a,
    )
