"""Pure-Python quasar/AGN bolometric luminosity function, emissivity, and obscured fraction utilities.

Zero-dependency, offline utilities for active galactic nucleus (AGN) and quasar
luminosity function (QLF) modeling without requiring ``astropy`` or ``scipy``:

- Canonical double power-law bolometric QLF
  :math:`\\Phi(\\log_{10} L) = \\Phi^* / [(L/L^*)^{\\gamma_1} + (L/L^*)^{\\gamma_2}]`
  in :math:`\\mathrm{Mpc}^{-3}\\,\\mathrm{dex}^{-1}`, evaluated in log-space via
  log-sum-exp so extreme luminosities never overflow (Hopkins, Richards &
  Hernquist 2007; Kulkarni, Worseck & Hennawi 2019; Shen et al. 2020).
- Integrated comoving AGN number density
  :math:`n(> L_{\\min}) = \\int \\Phi(\\log_{10} L)\\,d\\log_{10} L` via
  composite 16-point Gauss-Legendre quadrature.
- Integrated comoving AGN bolometric emissivity (luminosity density)
  :math:`\\epsilon_{\\mathrm{bol}} = \\int L\\,\\Phi(\\log_{10} L)\\,d\\log_{10} L`
  in :math:`\\mathrm{erg\\,s^{-1}\\,Mpc^{-3}}` via composite 16-point
  Gauss-Legendre quadrature (convergent over :math:`(-\\infty, +\\infty)` when
  :math:`\\gamma_1 < 1 < \\gamma_2`).
- Empirical AGN duty cycle :math:`f_{\\mathrm{duty}} = n_{\\mathrm{AGN}} / n_{\\mathrm{host}}`.
- Luminosity-dependent obscured (Type 2) AGN fraction from Merloni et al.
  (2014, MNRAS, 437, 3550, Eq. 1; see also Ueda et al. 2014).
- Mean comoving inter-quasar separation :math:`\\bar{d} = n_{\\mathrm{QSO}}^{-1/3}`
  in Mpc.

References
----------
- Hopkins, P. F., Richards, G. T., & Hernquist, L. (2007), ApJ, 654, 731
  (observational determination of the bolometric quasar luminosity function
  from :math:`z = 0` to :math:`z = 6`).
- Ueda, Y., Akiyama, M., Hasinger, G., Miyaji, T., & Watson, M. G. (2014),
  ApJ, 786, 104 (toward the standard population synthesis model of the X-ray
  background: evolution of X-ray luminosity and absorption functions of AGN).
- Merloni, A., Bongiorno, A., Brusa, M., Iwasawa, K., Mainieri, V., Magnelli,
  B., Salvato, M., Berta, S., Cappelluti, N., Comastri, A., Fiore, F., Gilli,
  R., Koekemoer, A., Le Floc'h, E., Lusso, E., Lutz, D., Miyaji, T., Pozzi, F.,
  Riguccini, L., Rosario, D. J., Silverman, J., Symeonidis, M., Treister, E.,
  Vignali, C., & Zamorani, G. (2014), MNRAS, 437, 3550, Eq. 1 (incidence of
  obscuration in active galactic nuclei in XMM-COSMOS).
- Kulkarni, G., Worseck, G., & Hennawi, J. F. (2019), MNRAS, 488, 1035
  (evolution of the AGN UV luminosity function from :math:`z = 0` to
  :math:`z = 7.5` and implications for reionization emissivity).
- Shen, X., Hopkins, P. F., Faucher-Giguere, C.-A., Alexander, D. M., Richards,
  G. T., Ross, N. P., & Hickox, R. C. (2020), MNRAS, 495, 3252 (the bolometric
  quasar luminosity function at :math:`z = 0\\text{--}7`).
"""

from __future__ import annotations

import math
from dataclasses import dataclass
from typing import Any, Callable

__all__ = [
    "DEFAULT_GAMMA1",
    "DEFAULT_GAMMA2",
    "DEFAULT_LOG10_L_STAR_ERG_S",
    "DEFAULT_LOG10_PHI_STAR",
    "MERLONI14_F_PIVOT",
    "MERLONI14_LOG10_LX_PIVOT_ERG_S",
    "MERLONI14_TRANSITION_WIDTH_DEX",
    "DoublePowerLawQLFParameters",
    "QuasarLuminositySummary",
    "agn_duty_cycle",
    "double_powerlaw_qlf_dex",
    "merloni14_obscured_agn_fraction",
    "qlf_bolometric_luminosity_density_erg_s_mpc3",
    "qlf_cumulative_number_density_mpc3",
    "quasar_luminosity_summary",
    "quasar_mean_separation_mpc",
]

#: Canonical characteristic comoving QLF normalization log10(Phi* / [Mpc^-3 dex^-1]).
DEFAULT_LOG10_PHI_STAR: float = -4.5

#: Canonical break bolometric luminosity log10(L* / [erg s^-1]).
DEFAULT_LOG10_L_STAR_ERG_S: float = 46.0

#: Canonical faint-end double power-law slope gamma_1 (Hopkins et al. 2007; Shen et al. 2020).
DEFAULT_GAMMA1: float = 0.5

#: Canonical bright-end double power-law slope gamma_2 (Hopkins et al. 2007; Shen et al. 2020).
DEFAULT_GAMMA2: float = 2.2

#: Merloni et al. (2014, MNRAS, 437, 3550, Eq. 1) obscured fraction at pivot luminosity.
MERLONI14_F_PIVOT: float = 0.56

#: Merloni et al. (2014, MNRAS, 437, 3550, Eq. 1) pivot X-ray luminosity log10(L_X / [erg s^-1]).
MERLONI14_LOG10_LX_PIVOT_ERG_S: float = 43.89

#: Merloni et al. (2014, MNRAS, 437, 3550, Eq. 1) transition width sigma_X [dex].
MERLONI14_TRANSITION_WIDTH_DEX: float = 0.46

#: Natural logarithm of 10.
_LN10: float = math.log(10.0)

#: Safe upper argument bound for IEEE-754 float64 math.exp().
_MAX_EXP_ARG: float = 709.0

#: Positive half of 16-point Gauss-Legendre quadrature nodes on [-1, 1].
_GL16_HALF_X: tuple[float, ...] = (
    0.095_012_509_837_637_44,
    0.281_603_550_779_258_9,
    0.458_016_777_657_227_4,
    0.617_876_244_402_643_8,
    0.755_404_408_355_003,
    0.865_631_202_387_831_8,
    0.944_575_023_073_232_6,
    0.989_400_934_991_649_9,
)

#: Corresponding 16-point Gauss-Legendre quadrature weights on [-1, 1].
_GL16_HALF_W: tuple[float, ...] = (
    0.189_450_610_455_068_5,
    0.182_603_415_044_923_58,
    0.169_156_519_395_002_54,
    0.149_595_988_816_576_74,
    0.124_628_971_255_533_88,
    0.095_158_511_682_492_79,
    0.062_253_523_938_647_894,
    0.027_152_459_411_754_096,
)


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


def _validate_qlf_params(
    log10_phi_star: float,
    log10_l_star: float,
    gamma1: float,
    gamma2: float,
) -> tuple[float, float, float, float]:
    lp = _require_finite_float(log10_phi_star, "log10_phi_star")
    ll = _require_finite_float(log10_l_star, "log10_l_star")
    g1 = _require_finite_float(gamma1, "gamma1")
    g2 = _require_finite_float(gamma2, "gamma2")
    if g2 <= g1:
        raise ValueError(f"gamma2 must be strictly greater than gamma1, got gamma1={g1!r}, gamma2={g2!r}")
    return lp, ll, g1, g2


def _validate_log10_l_bounds(log10_l_min: float, log10_l_max: float) -> tuple[float, float]:
    lo = _require_finite_float(log10_l_min, "log10_l_min")
    hi = _require_finite_float(log10_l_max, "log10_l_max")
    if lo >= hi:
        raise ValueError(f"log10_l_min must be strictly less than log10_l_max, got [{lo!r}, {hi!r}]")
    return lo, hi


def _log_double_powerlaw_qlf(
    log10_l: float,
    log10_phi_star: float,
    log10_l_star: float,
    gamma1: float,
    gamma2: float,
) -> float:
    """Return :math:`\\ln \\Phi(\\log_{10} L)` via overflow-safe log-sum-exp."""
    delta = log10_l - log10_l_star
    a = gamma1 * delta * _LN10
    b = gamma2 * delta * _LN10
    hi = a if a >= b else b
    diff = abs(a - b)
    log_denom = hi + math.log1p(math.exp(-diff))
    return log10_phi_star * _LN10 - log_denom


def _safe_exp(log_val: float, label: str) -> float:
    if log_val > _MAX_EXP_ARG:
        raise ValueError(f"Computed {label} overflows IEEE-754 float64 (ln value = {log_val!r})")
    return math.exp(log_val)


def _gl16_subinterval(func: Callable[[float], float], lo: float, hi: float) -> float:
    """Integrate ``func`` over ``[lo, hi]`` with composite 16-point Gauss-Legendre quadrature."""
    width = hi - lo
    n_panels = min(max(8, int(math.ceil(width / 0.5))), 256)
    step = width / n_panels
    panel_sums: list[float] = []
    for i in range(n_panels):
        p_lo = lo + i * step
        p_hi = hi if i == n_panels - 1 else lo + (i + 1) * step
        mid = 0.5 * (p_lo + p_hi)
        half = 0.5 * (p_hi - p_lo)
        acc = 0.0
        for x_node, weight in zip(_GL16_HALF_X, _GL16_HALF_W):
            dx = half * x_node
            acc += weight * (func(mid - dx) + func(mid + dx))
        panel_sums.append(half * acc)
    return math.fsum(panel_sums)


def _composite_gl16(
    func: Callable[[float], float],
    lo: float,
    hi: float,
    *,
    split_point: float | None = None,
) -> float:
    """Composite 16-point Gauss-Legendre quadrature, optionally split at the QLF knee."""
    if split_point is not None and lo < split_point < hi:
        return _gl16_subinterval(func, lo, split_point) + _gl16_subinterval(func, split_point, hi)
    return _gl16_subinterval(func, lo, hi)


@dataclass(frozen=True)
class DoublePowerLawQLFParameters:
    """Validated double power-law quasar luminosity function parameters.

    Represents the canonical four-parameter double power-law QLF
    (Hopkins et al. 2007; Kulkarni et al. 2019; Shen et al. 2020):

    .. math::

        \\Phi(\\log_{10} L) =
            \\frac{\\Phi^*}{(L / L^*)^{\\gamma_1} + (L / L^*)^{\\gamma_2}}

    Attributes
    ----------
    log10_phi_star : float
        Base-10 logarithm of the characteristic comoving space density
        :math:`\\Phi^*` in :math:`\\mathrm{Mpc}^{-3}\\,\\mathrm{dex}^{-1}`.
    log10_l_star : float
        Base-10 logarithm of the break bolometric luminosity :math:`L^*` in
        :math:`\\mathrm{erg\\,s^{-1}}`.
    gamma1 : float
        Faint-end power-law slope :math:`\\gamma_1`
        (:math:`\\Phi \\propto L^{-\\gamma_1}` for :math:`L \\ll L^*`).
    gamma2 : float
        Bright-end power-law slope :math:`\\gamma_2`
        (:math:`\\Phi \\propto L^{-\\gamma_2}` for :math:`L \\gg L^*`),
        requiring :math:`\\gamma_2 > \\gamma_1`.
    """

    log10_phi_star: float = DEFAULT_LOG10_PHI_STAR
    log10_l_star: float = DEFAULT_LOG10_L_STAR_ERG_S
    gamma1: float = DEFAULT_GAMMA1
    gamma2: float = DEFAULT_GAMMA2

    def __post_init__(self) -> None:
        lp, ll, g1, g2 = _validate_qlf_params(
            self.log10_phi_star,
            self.log10_l_star,
            self.gamma1,
            self.gamma2,
        )
        object.__setattr__(self, "log10_phi_star", lp)
        object.__setattr__(self, "log10_l_star", ll)
        object.__setattr__(self, "gamma1", g1)
        object.__setattr__(self, "gamma2", g2)


@dataclass(frozen=True)
class QuasarLuminositySummary:
    """Integrated quasar luminosity function diagnostics over a luminosity window.

    Attributes
    ----------
    log10_l_min : float
        Lower integration bound :math:`\\log_{10}(L_{\\min}/\\mathrm{erg\\,s^{-1}})`.
    log10_l_max : float
        Upper integration bound :math:`\\log_{10}(L_{\\max}/\\mathrm{erg\\,s^{-1}})`.
    log10_phi_star : float
        Characteristic QLF normalization :math:`\\log_{10}(\\Phi^*/\\mathrm{Mpc}^{-3}\\,\\mathrm{dex}^{-1})`.
    log10_l_star : float
        Break luminosity :math:`\\log_{10}(L^*/\\mathrm{erg\\,s^{-1}})`.
    gamma1 : float
        Faint-end slope :math:`\\gamma_1`.
    gamma2 : float
        Bright-end slope :math:`\\gamma_2`.
    phi_at_l_star_mpc3_dex : float
        QLF evaluated at the break luminosity, :math:`\\Phi(\\log_{10} L^*) = 0.5\\,\\Phi^*`,
        in :math:`\\mathrm{Mpc}^{-3}\\,\\mathrm{dex}^{-1}`.
    cumulative_number_density_mpc3 : float
        Integrated comoving AGN number density
        :math:`n(L_{\\min} < L < L_{\\max})` in :math:`\\mathrm{Mpc}^{-3}`.
    bolometric_luminosity_density_erg_s_mpc3 : float
        Integrated comoving bolometric emissivity :math:`\\epsilon_{\\mathrm{bol}}`
        in :math:`\\mathrm{erg\\,s^{-1}\\,Mpc^{-3}}`.
    mean_luminosity_erg_s : float
        Number-weighted mean bolometric luminosity
        :math:`\\langle L \\rangle = \\epsilon_{\\mathrm{bol}} / n` in
        :math:`\\mathrm{erg\\,s^{-1}}`.
    mean_separation_mpc : float
        Mean comoving inter-quasar separation :math:`\\bar{d} = n^{-1/3}` in Mpc.
    """

    log10_l_min: float
    log10_l_max: float
    log10_phi_star: float
    log10_l_star: float
    gamma1: float
    gamma2: float
    phi_at_l_star_mpc3_dex: float
    cumulative_number_density_mpc3: float
    bolometric_luminosity_density_erg_s_mpc3: float
    mean_luminosity_erg_s: float
    mean_separation_mpc: float


def double_powerlaw_qlf_dex(
    log10_l_erg_s: float,
    *,
    log10_phi_star: float = DEFAULT_LOG10_PHI_STAR,
    log10_l_star: float = DEFAULT_LOG10_L_STAR_ERG_S,
    gamma1: float = DEFAULT_GAMMA1,
    gamma2: float = DEFAULT_GAMMA2,
) -> float:
    """Evaluate the canonical double power-law bolometric quasar luminosity function.

    Computes

    .. math::

        \\Phi(\\log_{10} L) =
            \\frac{\\Phi^*}{(L / L^*)^{\\gamma_1} + (L / L^*)^{\\gamma_2}}

    in units of :math:`\\mathrm{Mpc}^{-3}\\,\\mathrm{dex}^{-1}` using log-space
    evaluation (log-sum-exp) so extreme luminosities never suffer intermediate
    floating-point overflow (Hopkins, Richards & Hernquist 2007; Kulkarni,
    Worseck & Hennawi 2019; Shen et al. 2020).

    At :math:`L = L^*`, :math:`\\Phi(\\log_{10} L^*) = 0.5\\,\\Phi^*` exactly.
    Asymptotically, :math:`\\Phi \\propto L^{-\\gamma_1}` at the faint end
    (:math:`L \\ll L^*`) and :math:`\\Phi \\propto L^{-\\gamma_2}` at the bright
    end (:math:`L \\gg L^*`).

    Parameters
    ----------
    log10_l_erg_s : float
        Base-10 logarithm of the bolometric luminosity :math:`\\log_{10}(L / \\mathrm{erg\\,s^{-1}})`.
    log10_phi_star : float, optional
        Characteristic normalization :math:`\\log_{10}(\\Phi^* / \\mathrm{Mpc}^{-3}\\,\\mathrm{dex}^{-1})`.
        Default is ``-4.5``.
    log10_l_star : float, optional
        Characteristic break luminosity :math:`\\log_{10}(L^* / \\mathrm{erg\\,s^{-1}})`.
        Default is ``46.0``.
    gamma1 : float, optional
        Faint-end power-law slope :math:`\\gamma_1`. Default is ``0.5``.
    gamma2 : float, optional
        Bright-end power-law slope :math:`\\gamma_2` (must satisfy ``gamma2 > gamma1``).
        Default is ``2.2``.

    Returns
    -------
    float
        Comoving space density per logarithmic luminosity decade
        :math:`\\Phi(\\log_{10} L)` in :math:`\\mathrm{Mpc}^{-3}\\,\\mathrm{dex}^{-1}`.

    Raises
    ------
    ValueError
        If any input is non-finite or boolean, if ``gamma2 <= gamma1``, or if the
        resulting density overflows IEEE-754 float64.
    """
    ll_val = _require_finite_float(log10_l_erg_s, "log10_l_erg_s")
    lp, ll_star, g1, g2 = _validate_qlf_params(log10_phi_star, log10_l_star, gamma1, gamma2)

    if ll_val == ll_star:
        log_val = lp * _LN10 - math.log(2.0)
        if log_val > _MAX_EXP_ARG:
            raise ValueError(f"Computed QLF overflows IEEE-754 float64 (ln value = {log_val!r})")
        return 0.5 * math.pow(10.0, lp)

    log_phi = _log_double_powerlaw_qlf(ll_val, lp, ll_star, g1, g2)
    return _safe_exp(log_phi, "double_powerlaw_qlf_dex")


def qlf_cumulative_number_density_mpc3(
    log10_l_min: float,
    log10_l_max: float = 50.0,
    *,
    log10_phi_star: float = DEFAULT_LOG10_PHI_STAR,
    log10_l_star: float = DEFAULT_LOG10_L_STAR_ERG_S,
    gamma1: float = DEFAULT_GAMMA1,
    gamma2: float = DEFAULT_GAMMA2,
) -> float:
    """Integrate the QLF to obtain the comoving AGN number density in :math:`\\mathrm{Mpc}^{-3}`.

    Evaluates

    .. math::

        n(L_{\\min} < L < L_{\\max}) =
            \\int_{\\log_{10} L_{\\min}}^{\\log_{10} L_{\\max}}
            \\Phi(\\log_{10} L)\\,d\\log_{10} L

    using composite 16-point Gauss-Legendre quadrature, splitting the integration
    domain at :math:`\\log_{10} L^*` when the break lies inside the interval for
    high accuracy across the knee (Hopkins et al. 2007; Shen et al. 2020).

    Parameters
    ----------
    log10_l_min : float
        Lower luminosity bound :math:`\\log_{10}(L_{\\min} / \\mathrm{erg\\,s^{-1}})`.
    log10_l_max : float, optional
        Upper luminosity bound :math:`\\log_{10}(L_{\\max} / \\mathrm{erg\\,s^{-1}})`.
        Default is ``50.0``.
    log10_phi_star : float, optional
        Characteristic normalization :math:`\\log_{10}(\\Phi^* / \\mathrm{Mpc}^{-3}\\,\\mathrm{dex}^{-1})`.
        Default is ``-4.5``.
    log10_l_star : float, optional
        Characteristic break luminosity :math:`\\log_{10}(L^* / \\mathrm{erg\\,s^{-1}})`.
        Default is ``46.0``.
    gamma1 : float, optional
        Faint-end power-law slope :math:`\\gamma_1`. Default is ``0.5``.
    gamma2 : float, optional
        Bright-end power-law slope :math:`\\gamma_2` (must satisfy ``gamma2 > gamma1``).
        Default is ``2.2``.

    Returns
    -------
    float
        Comoving AGN number density :math:`n` in :math:`\\mathrm{Mpc}^{-3}`.

    Raises
    ------
    ValueError
        If any input is non-finite or boolean, if ``log10_l_min >= log10_l_max``,
        if ``gamma2 <= gamma1``, or if the integral overflows IEEE-754 float64.
    """
    lo, hi = _validate_log10_l_bounds(log10_l_min, log10_l_max)
    lp, ll_star, g1, g2 = _validate_qlf_params(log10_phi_star, log10_l_star, gamma1, gamma2)

    def _integrand(x: float) -> float:
        return _safe_exp(_log_double_powerlaw_qlf(x, lp, ll_star, g1, g2), "QLF integrand")

    result = _composite_gl16(_integrand, lo, hi, split_point=ll_star)
    if not math.isfinite(result):
        raise ValueError(f"Computed cumulative number density overflowed to {result!r}")
    return result


def qlf_bolometric_luminosity_density_erg_s_mpc3(
    log10_l_min: float = 42.0,
    log10_l_max: float = 50.0,
    *,
    log10_phi_star: float = DEFAULT_LOG10_PHI_STAR,
    log10_l_star: float = DEFAULT_LOG10_L_STAR_ERG_S,
    gamma1: float = DEFAULT_GAMMA1,
    gamma2: float = DEFAULT_GAMMA2,
) -> float:
    """Integrate the QLF to obtain the comoving AGN bolometric emissivity.

    Evaluates

    .. math::

        \\epsilon_{\\mathrm{bol}} =
            \\int_{\\log_{10} L_{\\min}}^{\\log_{10} L_{\\max}}
            L\\,\\Phi(\\log_{10} L)\\,d\\log_{10} L

    in units of :math:`\\mathrm{erg\\,s^{-1}\\,Mpc^{-3}}` via composite 16-point
    Gauss-Legendre quadrature. The improper integral over
    :math:`(-\\infty, +\\infty)` converges whenever :math:`\\gamma_1 < 1 < \\gamma_2`,
    with exact analytical limit

    .. math::

        \\epsilon_{\\mathrm{bol}}^{\\infty} =
            \\frac{\\Phi^* L^*}{(\\gamma_2 - \\gamma_1)\\ln 10}
            \\frac{\\pi}{\\sin\\!\\left(\\pi\\frac{1 - \\gamma_1}{\\gamma_2 - \\gamma_1}\\right)}

    (Hopkins, Richards & Hernquist 2007; Kulkarni, Worseck & Hennawi 2019;
    Shen et al. 2020).

    Parameters
    ----------
    log10_l_min : float, optional
        Lower luminosity bound :math:`\\log_{10}(L_{\\min} / \\mathrm{erg\\,s^{-1}})`.
        Default is ``42.0``.
    log10_l_max : float, optional
        Upper luminosity bound :math:`\\log_{10}(L_{\\max} / \\mathrm{erg\\,s^{-1}})`.
        Default is ``50.0``.
    log10_phi_star : float, optional
        Characteristic normalization :math:`\\log_{10}(\\Phi^* / \\mathrm{Mpc}^{-3}\\,\\mathrm{dex}^{-1})`.
        Default is ``-4.5``.
    log10_l_star : float, optional
        Characteristic break luminosity :math:`\\log_{10}(L^* / \\mathrm{erg\\,s^{-1}})`.
        Default is ``46.0``.
    gamma1 : float, optional
        Faint-end power-law slope :math:`\\gamma_1`. Default is ``0.5``.
    gamma2 : float, optional
        Bright-end power-law slope :math:`\\gamma_2` (must satisfy ``gamma2 > gamma1``).
        Default is ``2.2``.

    Returns
    -------
    float
        Comoving AGN bolometric luminosity density :math:`\\epsilon_{\\mathrm{bol}}`
        in :math:`\\mathrm{erg\\,s^{-1}\\,Mpc^{-3}}`.

    Raises
    ------
    ValueError
        If any input is non-finite or boolean, if ``log10_l_min >= log10_l_max``,
        if ``gamma2 <= gamma1``, or if the integral overflows IEEE-754 float64.
    """
    lo, hi = _validate_log10_l_bounds(log10_l_min, log10_l_max)
    lp, ll_star, g1, g2 = _validate_qlf_params(log10_phi_star, log10_l_star, gamma1, gamma2)

    def _integrand(x: float) -> float:
        log_val = _log_double_powerlaw_qlf(x, lp, ll_star, g1, g2) + x * _LN10
        return _safe_exp(log_val, "bolometric emissivity integrand")

    result = _composite_gl16(_integrand, lo, hi, split_point=ll_star)
    if not math.isfinite(result):
        raise ValueError(f"Computed bolometric luminosity density overflowed to {result!r}")
    return result


def agn_duty_cycle(n_agn_mpc3: float, n_host_mpc3: float) -> float:
    """Compute the empirical AGN duty cycle :math:`f_{\\mathrm{duty}} = n_{\\mathrm{AGN}} / n_{\\mathrm{host}}`.

    Represents the fraction of eligible host galaxies (or dark matter halos)
    actively shining as AGN above a given luminosity threshold, lying in
    :math:`(0, 1]`.

    Parameters
    ----------
    n_agn_mpc3 : float
        Comoving space density of active AGN :math:`n_{\\mathrm{AGN}}` in
        :math:`\\mathrm{Mpc}^{-3}` (must satisfy ``0 < n_agn_mpc3 <= n_host_mpc3``).
    n_host_mpc3 : float
        Comoving space density of host galaxies or halos :math:`n_{\\mathrm{host}}`
        in :math:`\\mathrm{Mpc}^{-3}` (must be strictly positive).

    Returns
    -------
    float
        Dimensionless AGN duty cycle :math:`f_{\\mathrm{duty}} \\in (0, 1]`.

    Raises
    ------
    ValueError
        If either density is non-finite, boolean, non-positive, or if
        ``n_agn_mpc3 > n_host_mpc3``.
    """
    n_agn = _validate_positive(n_agn_mpc3, "n_agn_mpc3")
    n_host = _validate_positive(n_host_mpc3, "n_host_mpc3")
    if n_agn > n_host:
        raise ValueError(
            f"n_agn_mpc3 cannot exceed n_host_mpc3, got n_agn_mpc3={n_agn!r}, n_host_mpc3={n_host!r}"
        )
    return n_agn / n_host


def merloni14_obscured_agn_fraction(
    log10_lx_erg_s: float,
    *,
    f_max: float = MERLONI14_F_PIVOT,
    slope: float = MERLONI14_TRANSITION_WIDTH_DEX,
    log10_lx_pivot: float = MERLONI14_LOG10_LX_PIVOT_ERG_S,
) -> float:
    """Compute the Merloni et al. (2014) luminosity-dependent obscured (Type 2) AGN fraction.

    Evaluates the XMM-COSMOS relation from Merloni et al. (2014, MNRAS, 437,
    3550, Eq. 1; see also Ueda et al. 2014):

    .. math::

        f_{\\mathrm{obs}}(L_X) =
            \\mathrm{clip}\\!\\left(
                f_{\\mathrm{pivot}} + \\frac{1}{\\pi}\\,
                \\arctan\\!\\left(\\frac{\\log_{10} L_{X,\\mathrm{pivot}} - \\log_{10} L_X}{\\sigma_X}\\right),
                \\;0,\\;1
            \\right)

    with default parameters :math:`f_{\\mathrm{pivot}} = 0.56` (``f_max``),
    :math:`\\log_{10}(L_{X,\\mathrm{pivot}} / \\mathrm{erg\\,s^{-1}}) = 43.89`
    (``log10_lx_pivot``), and :math:`\\sigma_X = 0.46\\,\\mathrm{dex}`
    (``slope``). The obscured fraction decreases monotonically with hard X-ray
    luminosity, from high obscuration at Seyfert luminosities
    (:math:`L_X \\sim 10^{42}\\,\\mathrm{erg\\,s^{-1}}`) down to
    :math:`\\sim 0.19` at luminous quasars
    (:math:`L_X \\sim 10^{45}\\,\\mathrm{erg\\,s^{-1}}`).

    Parameters
    ----------
    log10_lx_erg_s : float
        Base-10 logarithm of the intrinsic 2--10 keV X-ray luminosity
        :math:`\\log_{10}(L_X / \\mathrm{erg\\,s^{-1}})`.
    f_max : float, optional
        Obscured fraction evaluated at the pivot luminosity
        ``log10_lx_pivot`` (must lie in ``[0.0, 1.0]``). Default is ``0.56``.
    slope : float, optional
        Transition width :math:`\\sigma_X` in dex (must be strictly positive).
        Default is ``0.46``.
    log10_lx_pivot : float, optional
        Pivot X-ray luminosity :math:`\\log_{10}(L_{X,\\mathrm{pivot}} / \\mathrm{erg\\,s^{-1}})`.
        Default is ``43.89``.

    Returns
    -------
    float
        Obscured (Type 2) AGN fraction clamped to ``[0.0, 1.0]``.

    Raises
    ------
    ValueError
        If any input is non-finite or boolean, if ``f_max`` is outside
        ``[0.0, 1.0]``, or if ``slope <= 0``.
    """
    llx = _require_finite_float(log10_lx_erg_s, "log10_lx_erg_s")
    f_piv = _require_finite_float(f_max, "f_max")
    if f_piv < 0.0 or f_piv > 1.0:
        raise ValueError(f"f_max must be in [0.0, 1.0], got {f_max!r}")
    width = _validate_positive(slope, "slope")
    pivot = _require_finite_float(log10_lx_pivot, "log10_lx_pivot")

    raw = f_piv + (1.0 / math.pi) * math.atan((pivot - llx) / width)
    return min(1.0, max(0.0, raw))


def quasar_mean_separation_mpc(n_qso_mpc3: float) -> float:
    """Compute the mean comoving inter-quasar separation :math:`\\bar{d} = n_{\\mathrm{QSO}}^{-1/3}` in Mpc.

    Parameters
    ----------
    n_qso_mpc3 : float
        Comoving quasar number density :math:`n_{\\mathrm{QSO}}` in
        :math:`\\mathrm{Mpc}^{-3}` (must be strictly positive).

    Returns
    -------
    float
        Mean comoving separation :math:`\\bar{d}` in Mpc.

    Raises
    ------
    ValueError
        If ``n_qso_mpc3`` is non-finite, boolean, non-positive, or if the
        resulting separation overflows IEEE-754 float64.
    """
    n_qso = _validate_positive(n_qso_mpc3, "n_qso_mpc3")
    sep = math.pow(n_qso, -1.0 / 3.0)
    if not math.isfinite(sep) or sep <= 0.0:
        raise ValueError(f"Computed mean separation overflowed or underflowed to {sep!r}")
    return sep


def quasar_luminosity_summary(
    log10_l_min: float = 42.0,
    log10_l_max: float = 50.0,
    *,
    params: DoublePowerLawQLFParameters | None = None,
) -> QuasarLuminositySummary:
    """Compute a complete set of integrated QLF diagnostics over ``[log10_l_min, log10_l_max]``.

    Parameters
    ----------
    log10_l_min : float, optional
        Lower luminosity bound :math:`\\log_{10}(L_{\\min} / \\mathrm{erg\\,s^{-1}})`.
        Default is ``42.0``.
    log10_l_max : float, optional
        Upper luminosity bound :math:`\\log_{10}(L_{\\max} / \\mathrm{erg\\,s^{-1}})`.
        Default is ``50.0``.
    params : DoublePowerLawQLFParameters or None, optional
        Double power-law QLF parameters. If ``None``, uses the canonical
        default :class:`DoublePowerLawQLFParameters`.

    Returns
    -------
    QuasarLuminositySummary
        Frozen summary dataclass containing the break space density, cumulative
        number density, bolometric emissivity, number-weighted mean luminosity,
        and mean comoving separation.

    Raises
    ------
    ValueError
        If ``params`` is not a :class:`DoublePowerLawQLFParameters` (or ``None``),
        if luminosity bounds are invalid, or if the integrated number density
        underflows to zero (preventing a finite mean luminosity and separation).
    """
    lo, hi = _validate_log10_l_bounds(log10_l_min, log10_l_max)
    if params is None:
        p = DoublePowerLawQLFParameters()
    elif isinstance(params, DoublePowerLawQLFParameters):
        p = params
    else:
        raise ValueError(f"params must be DoublePowerLawQLFParameters or None, got {type(params).__name__}")

    phi_star_half = double_powerlaw_qlf_dex(
        p.log10_l_star,
        log10_phi_star=p.log10_phi_star,
        log10_l_star=p.log10_l_star,
        gamma1=p.gamma1,
        gamma2=p.gamma2,
    )
    n_agn = qlf_cumulative_number_density_mpc3(
        lo,
        hi,
        log10_phi_star=p.log10_phi_star,
        log10_l_star=p.log10_l_star,
        gamma1=p.gamma1,
        gamma2=p.gamma2,
    )
    if n_agn <= 0.0:
        raise ValueError(
            "Integrated cumulative number density underflowed to 0.0 over "
            f"[{lo!r}, {hi!r}]; mean luminosity and separation are undefined"
        )
    eps_bol = qlf_bolometric_luminosity_density_erg_s_mpc3(
        lo,
        hi,
        log10_phi_star=p.log10_phi_star,
        log10_l_star=p.log10_l_star,
        gamma1=p.gamma1,
        gamma2=p.gamma2,
    )
    mean_lum = eps_bol / n_agn
    if not math.isfinite(mean_lum):
        raise ValueError(f"Computed mean luminosity overflowed to {mean_lum!r}")
    mean_sep = quasar_mean_separation_mpc(n_agn)

    return QuasarLuminositySummary(
        log10_l_min=lo,
        log10_l_max=hi,
        log10_phi_star=p.log10_phi_star,
        log10_l_star=p.log10_l_star,
        gamma1=p.gamma1,
        gamma2=p.gamma2,
        phi_at_l_star_mpc3_dex=phi_star_half,
        cumulative_number_density_mpc3=n_agn,
        bolometric_luminosity_density_erg_s_mpc3=eps_bol,
        mean_luminosity_erg_s=mean_lum,
        mean_separation_mpc=mean_sep,
    )
