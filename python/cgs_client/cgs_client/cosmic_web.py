"""Pure-Python halo multiplicity, linear bias, and spherical top-hat window utilities.

Zero-dependency, offline utilities implementing canonical analytical models of
large-scale structure formation, dark-matter halo abundance, and Eulerian
linear halo bias without requiring ``astropy``, ``colossus``, or ``scipy``:

- **Spherical top-hat Fourier window** :math:`W(x)` with an exact Maclaurin
  expansion for :math:`x < 0.1` to eliminate catastrophic cancellation as
  :math:`x \\to 0`.
- **Lagrangian comoving radius** :math:`R_L(M)` enclosing halo mass :math:`M`
  at the mean comoving matter density :math:`\\rho_{m,0}`.
- **Dimensionless peak height** :math:`\\nu = \\delta_c / \\sigma(M)`.
- **Press & Schechter (1974)** halo multiplicity function
  :math:`f_{\\mathrm{PS}}(\\nu)`.
- **Sheth & Tormen (1999)** ellipsoidal-collapse halo multiplicity function
  :math:`f_{\\mathrm{ST}}(\\nu)`.
- **Mo & White (1996)** spherical-collapse Eulerian linear halo bias
  :math:`b_{\\mathrm{MW}}(\\nu)`.
- **Tinker et al. (2010)** universal Eulerian linear halo bias
  :math:`b(\\nu; \\Delta)` calibrated to :math:`N`-body simulations.

References
----------
- Gunn, J. E., & Gott, J. R., III (1972), ApJ, 176, 1
  (spherical top-hat collapse threshold :math:`\\delta_c \\approx 1.686`).
- Press, W. H., & Schechter, P. (1974), ApJ, 187, 425
  (self-similar gravitational condensation and halo multiplicity).
- Mo, H. J., & White, S. D. M. (1996), MNRAS, 282, 347
  (analytic peak-background split Eulerian linear halo bias).
- Sheth, R. K., & Tormen, G. (1999), MNRAS, 308, 119
  (ellipsoidal-collapse halo multiplicity function).
- Tinker, J. L., Robertson, B. E., Kravtsov, A. V., Klypin, A., Warren, M. S.,
  Yepes, G., & Gottlöber, S. (2010), ApJ, 724, 878, Eq. 6 & Table 2
  (universal linear halo bias as a function of peak height and overdensity).
- Planck Collaboration VI (2020), A&A, 641, A6, Table 2
  (mean comoving matter density :math:`\\rho_{m,0} \\approx 3.95 \\times 10^{10}\\,M_\\odot\\,\\mathrm{Mpc}^{-3}`).
"""

from __future__ import annotations

from dataclasses import dataclass
import math
from typing import Any

__all__ = [
    "DEFAULT_DELTA_C",
    "DEFAULT_RHO_M0_MSUN_MPC3",
    "DEFAULT_TINKER10_DELTA_VIR",
    "SHETH_TORMEN99_A",
    "SHETH_TORMEN99_A_NORM",
    "SHETH_TORMEN99_P",
    "TINKER10_B",
    "TINKER10_B_EXP",
    "TINKER10_C_EXP",
    "HaloPeakSummary",
    "Tinker10BiasParams",
    "halo_peak_summary",
    "lagrangian_radius_mpc",
    "mo_white96_halo_bias",
    "peak_height_nu",
    "press_schechter_f_nu",
    "sheth_tormen_f_nu",
    "tinker10_bias_parameters",
    "tinker10_halo_bias",
    "tophat_window_fourier",
]

#: Linear spherical-collapse critical overdensity threshold (Einstein-de Sitter).
DEFAULT_DELTA_C: float = 1.686

#: Default mean comoving matter density rho_{m,0} [Msun Mpc^-3] (Planck 2018).
DEFAULT_RHO_M0_MSUN_MPC3: float = 3.95e10

#: Sheth & Tormen (1999, MNRAS, 308, 119) multiplicity normalization A.
SHETH_TORMEN99_A_NORM: float = 0.3222

#: Sheth & Tormen (1999, MNRAS, 308, 119) ellipsoidal-collapse parameter a.
SHETH_TORMEN99_A: float = 0.707

#: Sheth & Tormen (1999, MNRAS, 308, 119) low-mass shape parameter p.
SHETH_TORMEN99_P: float = 0.3

#: Default halo overdensity Delta relative to mean matter density (Tinker et al. 2010).
DEFAULT_TINKER10_DELTA_VIR: float = 200.0

#: Tinker et al. (2010, Table 2) universal bias parameter B.
TINKER10_B: float = 0.183

#: Tinker et al. (2010, Table 2) universal bias exponent b.
TINKER10_B_EXP: float = 1.5

#: Tinker et al. (2010, Table 2) universal bias exponent c.
TINKER10_C_EXP: float = 2.4

#: Cutoff below which tophat_window_fourier uses its exact Maclaurin series.
_TOPHAT_TAYLOR_CUTOFF: float = 0.1

#: Precomputed sqrt(2 / pi) for Press-Schechter and Sheth-Tormen multiplicity.
_SQRT_TWO_OVER_PI: float = math.sqrt(2.0 / math.pi)


def _is_bool_like(value: Any) -> bool:
    return isinstance(value, bool) or type(value).__name__ == "bool_"


def _require_finite_float(value: Any, name: str) -> float:
    if _is_bool_like(value) or not isinstance(value, (int, float)):
        raise ValueError(f"{name} must be a finite real number, got {type(value).__name__}")
    out = float(value)
    if not math.isfinite(out):
        raise ValueError(f"{name} must be finite, got {value!r}")
    return out


def _validate_non_negative(value: Any, name: str) -> float:
    out = _require_finite_float(value, name)
    if out < 0.0:
        raise ValueError(f"{name} must be non-negative, got {value!r}")
    return out


def _validate_positive(value: Any, name: str) -> float:
    out = _require_finite_float(value, name)
    if out <= 0.0:
        raise ValueError(f"{name} must be strictly positive, got {value!r}")
    return out


@dataclass(frozen=True)
class Tinker10BiasParams:
    """Tinker et al. (2010, ApJ, 724, 878, Table 2) linear halo bias parameters.

    Attributes
    ----------
    delta_vir : float
        Halo overdensity :math:`\\Delta > 1` relative to the mean matter density.
    y : float
        Base-10 logarithm of the overdensity, :math:`y = \\log_{10} \\Delta`.
    A : float
        Low-peak-height suppression amplitude
        :math:`A = 1.0 + 0.24 y \\exp[-(4 / y)^4]`.
    a : float
        Low-peak-height slope :math:`a = 0.44 y - 0.88`.
    B : float
        Intermediate-peak-height amplitude (:math:`0.183`).
    b : float
        Intermediate-peak-height exponent (:math:`1.5`).
    C : float
        High-peak-height amplitude
        :math:`C = 0.019 + 0.107 y + 0.19 \\exp[-(4 / y)^4]`.
    c : float
        High-peak-height exponent (:math:`2.4`).
    """

    delta_vir: float
    y: float
    A: float
    a: float
    B: float
    b: float
    C: float
    c: float


@dataclass(frozen=True)
class HaloPeakSummary:
    """Frozen summary of a dark-matter halo's peak-height, multiplicity, and bias.

    Attributes
    ----------
    halo_mass_msun : float
        Halo mass :math:`M` in :math:`M_\\odot`.
    sigma_m : float
        Linear matter density variance root-mean-square :math:`\\sigma(M)`.
    delta_c : float
        Linear spherical-collapse threshold :math:`\\delta_c`.
    lagrangian_radius_mpc : float
        Lagrangian comoving radius :math:`R_L(M)` in Mpc.
    nu : float
        Dimensionless peak height :math:`\\nu = \\delta_c / \\sigma(M)`.
    f_ps : float
        Press & Schechter (1974) multiplicity :math:`f_{\\mathrm{PS}}(\\nu)`.
    f_st : float
        Sheth & Tormen (1999) multiplicity :math:`f_{\\mathrm{ST}}(\\nu)`.
    bias_mw96 : float
        Mo & White (1996) Eulerian linear halo bias :math:`b_{\\mathrm{MW}}(\\nu)`.
    bias_tinker10 : float
        Tinker et al. (2010) Eulerian linear halo bias :math:`b_{\\mathrm{T10}}(\\nu; \\Delta)`.
    delta_vir : float
        Overdensity :math:`\\Delta` used for the Tinker et al. (2010) bias.
    """

    halo_mass_msun: float
    sigma_m: float
    delta_c: float
    lagrangian_radius_mpc: float
    nu: float
    f_ps: float
    f_st: float
    bias_mw96: float
    bias_tinker10: float
    delta_vir: float


def tophat_window_fourier(x: float) -> float:
    """Spherical top-hat Fourier-space window function :math:`W(x)`.

    Evaluates

    .. math::
        W(x) = \\frac{3 (\\sin x - x \\cos x)}{x^3}, \\qquad x = k R \\ge 0.

    For :math:`x < 0.1`, uses the exact 8th-order Maclaurin series

    .. math::
        W(x) = 1 - \\frac{x^2}{10} + \\frac{x^4}{280}
               - \\frac{x^6}{15120} + \\frac{x^8}{1330560} + \\mathcal{O}(x^{10}),

    which eliminates catastrophic cancellation near :math:`x \\to 0` and achieves
    full IEEE-754 double precision across the crossover at :math:`x = 0.1`.

    Parameters
    ----------
    x : float
        Dimensionless wavenumber-radius product :math:`x = k R \\ge 0`.

    Returns
    -------
    float
        Spherical top-hat window value :math:`W(x)` with :math:`W(0) = 1.0`.
    """
    x_val = _validate_non_negative(x, "x")
    if x_val < _TOPHAT_TAYLOR_CUTOFF:
        x2 = x_val * x_val
        return 1.0 + x2 * (
            -1.0 / 10.0
            + x2 * (1.0 / 280.0 + x2 * (-1.0 / 15120.0 + x2 / 1330560.0))
        )
    inv_x = 1.0 / x_val
    return 3.0 * (math.sin(x_val) * inv_x - math.cos(x_val)) * (inv_x * inv_x)


def lagrangian_radius_mpc(
    halo_mass_msun: float,
    rho_m0_msun_mpc3: float = DEFAULT_RHO_M0_MSUN_MPC3,
) -> float:
    """Comoving Lagrangian radius :math:`R_L` of a dark-matter halo in Mpc.

    Evaluates

    .. math::
        R_L(M) = \\left( \\frac{3 M}{4 \\pi \\rho_{m,0}} \\right)^{1/3},

    the comoving radius of a uniform sphere enclosing mass :math:`M` at the
    background mean comoving matter density :math:`\\rho_{m,0}`.

    Parameters
    ----------
    halo_mass_msun : float
        Dark-matter halo mass :math:`M` in :math:`M_\\odot` (:math:`> 0`).
    rho_m0_msun_mpc3 : float, optional
        Mean comoving matter density :math:`\\rho_{m,0}` in
        :math:`M_\\odot\\,\\mathrm{Mpc}^{-3}` (:math:`> 0`). Defaults to
        ``3.95e10`` (Planck 2018).

    Returns
    -------
    float
        Lagrangian comoving radius :math:`R_L` in Mpc.
    """
    mass = _validate_positive(halo_mass_msun, "halo_mass_msun")
    rho_m0 = _validate_positive(rho_m0_msun_mpc3, "rho_m0_msun_mpc3")
    return math.pow((3.0 * mass) / (4.0 * math.pi * rho_m0), 1.0 / 3.0)


def peak_height_nu(sigma_m: float, *, delta_c: float = DEFAULT_DELTA_C) -> float:
    """Dimensionless peak height :math:`\\nu = \\delta_c / \\sigma(M)`.

    Parameters
    ----------
    sigma_m : float
        Root-mean-square linear matter density fluctuation :math:`\\sigma(M)`
        smoothed on the halo Lagrangian scale (:math:`> 0`).
    delta_c : float, optional
        Linear spherical-collapse critical overdensity threshold
        :math:`\\delta_c > 0` (default ``1.686``; Gunn & Gott 1972).

    Returns
    -------
    float
        Dimensionless peak height :math:`\\nu = \\delta_c / \\sigma(M)`.
    """
    sigma = _validate_positive(sigma_m, "sigma_m")
    dc = _validate_positive(delta_c, "delta_c")
    return dc / sigma


def press_schechter_f_nu(nu: float) -> float:
    """Press & Schechter (1974) halo multiplicity function :math:`f_{\\mathrm{PS}}(\\nu)`.

    Evaluates

    .. math::
        f_{\\mathrm{PS}}(\\nu) = \\sqrt{\\frac{2}{\\pi}} \\, \\nu \\,
        \\exp\\!\\left(-\\frac{\\nu^2}{2}\\right),

    normalized such that :math:`\\int_0^\\infty f_{\\mathrm{PS}}(\\nu)\\,d\\ln\\nu = 1`
    (Press & Schechter 1974, ApJ, 187, 425).

    Parameters
    ----------
    nu : float
        Dimensionless peak height :math:`\\nu = \\delta_c / \\sigma(M) > 0`.

    Returns
    -------
    float
        Press-Schechter multiplicity :math:`f_{\\mathrm{PS}}(\\nu) \\ge 0`.
    """
    nu_val = _validate_positive(nu, "nu")
    if nu_val > 40.0:
        # exp(-nu^2 / 2) < exp(-800) == 0.0 in IEEE-754 float64.
        return 0.0
    return _SQRT_TWO_OVER_PI * nu_val * math.exp(-0.5 * nu_val * nu_val)


def sheth_tormen_f_nu(
    nu: float,
    *,
    a_norm: float = SHETH_TORMEN99_A_NORM,
    a_st: float = SHETH_TORMEN99_A,
    p_st: float = SHETH_TORMEN99_P,
) -> float:
    """Sheth & Tormen (1999) ellipsoidal-collapse halo multiplicity function.

    Evaluates (Sheth & Tormen 1999, MNRAS, 308, 119):

    .. math::
        f_{\\mathrm{ST}}(\\nu) = A \\sqrt{\\frac{2 a}{\\pi}}
        \\left[ 1 + (a \\nu^2)^{-p} \\right]
        \\nu \\exp\\!\\left(-\\frac{a \\nu^2}{2}\\right).

    Setting ``a_norm=0.5``, ``a_st=1.0``, and ``p_st=0.0`` recovers the
    Press & Schechter (1974) multiplicity :func:`press_schechter_f_nu` exactly.

    Parameters
    ----------
    nu : float
        Dimensionless peak height :math:`\\nu = \\delta_c / \\sigma(M) > 0`.
    a_norm : float, optional
        Overall normalization :math:`A > 0` (default ``0.3222``).
    a_st : float, optional
        Ellipsoidal-collapse rescaling :math:`a > 0` (default ``0.707``).
    p_st : float, optional
        Low-mass power-law shape parameter :math:`0 \\le p < 0.5`
        (default ``0.3``).

    Returns
    -------
    float
        Sheth-Tormen multiplicity :math:`f_{\\mathrm{ST}}(\\nu) \\ge 0`.
    """
    nu_val = _validate_positive(nu, "nu")
    a_n = _validate_positive(a_norm, "a_norm")
    a_val = _validate_positive(a_st, "a_st")
    p_val = _validate_non_negative(p_st, "p_st")
    if p_val >= 0.5:
        raise ValueError(f"p_st must be strictly less than 0.5 for convergence, got {p_st!r}")

    # Guard against float64 overflow in a * nu^2 when the exponential vanishes.
    sqrt_a = math.sqrt(a_val)
    if nu_val > 40.0 / sqrt_a:
        return 0.0

    # Combine s = sqrt(a) * nu with [1 + s^(-2p)] as (s + s^(1 - 2p)) where
    # 1 - 2p > 0, avoiding 0**(-p) underflow errors for tiny positive nu.
    s = sqrt_a * nu_val
    return a_n * _SQRT_TWO_OVER_PI * (s + math.pow(s, 1.0 - 2.0 * p_val)) * math.exp(-0.5 * s * s)


def mo_white96_halo_bias(
    nu: float,
    *,
    delta_c: float = DEFAULT_DELTA_C,
) -> float:
    """Mo & White (1996) Eulerian linear halo bias :math:`b_{\\mathrm{MW}}(\\nu)`.

    Evaluates the spherical-collapse peak-background split bias
    (Mo & White 1996, MNRAS, 282, 347):

    .. math::
        b_{\\mathrm{MW}}(\\nu) = 1 + \\frac{\\nu^2 - 1}{\\delta_c}.

    Satisfies :math:`b_{\\mathrm{MW}}(1) = 1`, :math:`b_{\\mathrm{MW}}(\\nu) > 1`
    for rare peaks (:math:`\\nu > 1`), and :math:`b_{\\mathrm{MW}}(\\nu) < 1`
    for low-mass halos (:math:`\\nu < 1`).

    Parameters
    ----------
    nu : float
        Dimensionless peak height :math:`\\nu = \\delta_c / \\sigma(M) > 0`.
    delta_c : float, optional
        Linear spherical-collapse critical overdensity threshold
        :math:`\\delta_c > 0` (default ``1.686``).

    Returns
    -------
    float
        Eulerian linear halo bias :math:`b_{\\mathrm{MW}}(\\nu)`.
    """
    nu_val = _validate_positive(nu, "nu")
    dc = _validate_positive(delta_c, "delta_c")
    return 1.0 + (nu_val * nu_val - 1.0) / dc


def tinker10_bias_parameters(
    delta_vir: float = DEFAULT_TINKER10_DELTA_VIR,
) -> Tinker10BiasParams:
    """Compute Tinker et al. (2010, Table 2) bias parameters for overdensity :math:`\\Delta`.

    Parameters
    ----------
    delta_vir : float, optional
        Halo overdensity :math:`\\Delta > 1` relative to the mean matter
        density (default ``200.0``).

    Returns
    -------
    Tinker10BiasParams
        Frozen dataclass containing ``(delta_vir, y, A, a, B, b, C, c)``.
    """
    delta = _validate_positive(delta_vir, "delta_vir")
    if delta <= 1.0:
        raise ValueError(f"delta_vir must be strictly greater than 1.0, got {delta_vir!r}")

    y = math.log10(delta)
    # For 4 / y > 6, (4 / y)^4 > 1296 so exp(-(4 / y)^4) == 0.0 in float64.
    four_over_y = 4.0 / y
    exp_term = 0.0 if four_over_y > 6.0 else math.exp(-math.pow(four_over_y, 4.0))

    big_a = 1.0 + 0.24 * y * exp_term
    small_a = 0.44 * y - 0.88
    big_c = 0.019 + 0.107 * y + 0.19 * exp_term

    return Tinker10BiasParams(
        delta_vir=delta,
        y=y,
        A=big_a,
        a=small_a,
        B=TINKER10_B,
        b=TINKER10_B_EXP,
        C=big_c,
        c=TINKER10_C_EXP,
    )


def tinker10_halo_bias(
    nu: float,
    *,
    delta_vir: float = DEFAULT_TINKER10_DELTA_VIR,
    delta_c: float = DEFAULT_DELTA_C,
) -> float:
    """Tinker et al. (2010) universal Eulerian linear halo bias :math:`b(\\nu; \\Delta)`.

    Evaluates Eq. 6 and Table 2 of Tinker et al. (2010, ApJ, 724, 878):

    .. math::
        b(\\nu) = 1 - A \\frac{\\nu^a}{\\nu^a + \\delta_c^a}
                  + B \\nu^b + C \\nu^c,

    with :math:`y = \\log_{10} \\Delta`,
    :math:`A = 1.0 + 0.24 y \\exp[-(4/y)^4]`,
    :math:`a = 0.44 y - 0.88`,
    :math:`B = 0.183`, :math:`b = 1.5`,
    :math:`C = 0.019 + 0.107 y + 0.19 \\exp[-(4/y)^4]`, and
    :math:`c = 2.4`.

    Parameters
    ----------
    nu : float
        Dimensionless peak height :math:`\\nu = \\delta_c / \\sigma(M) > 0`.
    delta_vir : float, optional
        Halo overdensity :math:`\\Delta > 1` relative to the mean matter
        density (default ``200.0``).
    delta_c : float, optional
        Linear spherical-collapse critical overdensity threshold
        :math:`\\delta_c > 0` (default ``1.686``).

    Returns
    -------
    float
        Universal Eulerian linear halo bias :math:`b(\\nu; \\Delta)`.
    """
    nu_val = _validate_positive(nu, "nu")
    dc = _validate_positive(delta_c, "delta_c")
    params = tinker10_bias_parameters(delta_vir)

    # Compute nu^a / (nu^a + delta_c^a) = 1 / (1 + exp(a * ln(delta_c / nu)))
    # to avoid overflow/underflow for extreme peak heights or negative a.
    log_ratio = params.a * math.log(dc / nu_val)
    if log_ratio > 700.0:
        suppression = 0.0
    elif log_ratio < -700.0:
        suppression = 1.0
    else:
        suppression = 1.0 / (1.0 + math.exp(log_ratio))

    return (
        1.0
        - params.A * suppression
        + params.B * math.pow(nu_val, params.b)
        + params.C * math.pow(nu_val, params.c)
    )


def halo_peak_summary(
    halo_mass_msun: float,
    sigma_m: float,
    *,
    rho_m0_msun_mpc3: float = DEFAULT_RHO_M0_MSUN_MPC3,
    delta_c: float = DEFAULT_DELTA_C,
    delta_vir: float = DEFAULT_TINKER10_DELTA_VIR,
) -> HaloPeakSummary:
    """Compute a combined frozen summary of halo scale, multiplicity, and linear bias.

    Parameters
    ----------
    halo_mass_msun : float
        Dark-matter halo mass :math:`M` in :math:`M_\\odot` (:math:`> 0`).
    sigma_m : float
        Linear density fluctuation RMS :math:`\\sigma(M) > 0`.
    rho_m0_msun_mpc3 : float, optional
        Mean comoving matter density :math:`\\rho_{m,0}` in
        :math:`M_\\odot\\,\\mathrm{Mpc}^{-3}` (default ``3.95e10``).
    delta_c : float, optional
        Linear spherical-collapse threshold :math:`\\delta_c > 0` (default ``1.686``).
    delta_vir : float, optional
        Halo overdensity :math:`\\Delta > 1` for Tinker et al. (2010) bias
        (default ``200.0``).

    Returns
    -------
    HaloPeakSummary
        Frozen dataclass aggregating Lagrangian radius, peak height,
        Press-Schechter and Sheth-Tormen multiplicities, and Mo-White and
        Tinker linear biases.
    """
    mass = _validate_positive(halo_mass_msun, "halo_mass_msun")
    sigma = _validate_positive(sigma_m, "sigma_m")
    r_lag = lagrangian_radius_mpc(mass, rho_m0_msun_mpc3=rho_m0_msun_mpc3)
    nu = peak_height_nu(sigma, delta_c=delta_c)
    return HaloPeakSummary(
        halo_mass_msun=mass,
        sigma_m=sigma,
        delta_c=float(delta_c),
        lagrangian_radius_mpc=r_lag,
        nu=nu,
        f_ps=press_schechter_f_nu(nu),
        f_st=sheth_tormen_f_nu(nu),
        bias_mw96=mo_white96_halo_bias(nu, delta_c=delta_c),
        bias_tinker10=tinker10_halo_bias(nu, delta_vir=delta_vir, delta_c=delta_c),
        delta_vir=float(delta_vir),
    )
