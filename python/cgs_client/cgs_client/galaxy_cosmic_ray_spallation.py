"""Pure-Python cosmic-ray spallation: leaky-box B/C grammage, residence time & 10Be/9Be clock.

Zero-dependency, offline utilities implementing the standard leaky-box and
thin-disk / diffusive-halo relations for Galactic cosmic-ray (CR) propagation,
secondary-to-primary spallation ratios (e.g., B/C), mean ISM residence times,
and the radioactive :math:`^{10}\\mathrm{Be}/^{9}\\mathrm{Be}` chronometer:

- Rigidity-dependent leaky-box escape grammage:
  :math:`X_{\\rm esc}(R) = X_0 (R / R_0)^{-\\delta}` in :math:`\\mathrm{g\\,cm^{-2}}`
  (Meneguzzi, Audouze & Reeves 1971; Aguilar et al. 2016; Evoli et al. 2020).
- Steady-state leaky-box secondary-to-primary ratio (e.g., B/C):
  :math:`N_s / N_p = (X_{\\rm esc} / X_{\\rm prod}) / (1 + X_{\\rm esc} / X_{\\rm spall,s})`,
  which scales linearly with :math:`X_{\\rm esc}` in the high-rigidity
  escape-dominated regime (:math:`X_{\\rm esc} \\ll X_{\\rm spall,s}`) and
  saturates at :math:`X_{\\rm spall,s} / X_{\\rm prod}` in the high-grammage
  spallation-dominated limit (Strong, Moskalenko & Ptuskin 2007; Blasi 2013).
- Mean cosmic-ray residence time in the Galactic volume:
  :math:`\\tau_{\\rm esc} = X_{\\rm esc} / (\\bar{\\rho} \\beta c)` with
  :math:`\\bar{\\rho} = \\mu_{\\rm H} m_p \\bar{n}_{\\rm H}`, yielding
  :math:`\\tau_{\\rm esc} \\approx 15\\text{--}20\\,\\mathrm{Myr}` for
  Milky Way parameters (:math:`X_{\\rm esc} \\approx 10\\,\\mathrm{g\\,cm^{-2}}`,
  :math:`\\bar{n}_{\\rm H} \\approx 0.3\\,\\mathrm{cm}^{-3}`).
- Leaky-box radioactive clock :math:`^{10}\\mathrm{Be}` surviving fraction:
  :math:`f_s = [1 + \\tau_{\\rm esc} / (\\gamma \\tau_{\\rm dec})]^{-1}` and its
  exact algebraic inverse
  :math:`\\tau_{\\rm esc} = \\gamma \\tau_{\\rm dec} (1 - f_s) / f_s`, using the
  rest-frame mean lifetime
  :math:`\\tau_{\\rm dec} = t_{1/2} / \\ln 2 \\approx 2.001\\,\\mathrm{Myr}`
  (:math:`t_{1/2}(^{10}\\mathrm{Be}) = 1.387\\,\\mathrm{Myr}`).
- Thin-disk / diffusive-halo grammage relation:
  :math:`X_{\\rm esc} = \\Sigma_{\\rm gas} \\beta c H / (2 D) \\implies
  H = 2 D X_{\\rm esc} / (\\Sigma_{\\rm gas} \\beta c)`, giving a diffusive
  halo half-height :math:`H \\approx 3\\text{--}6\\,\\mathrm{kpc}` for typical
  Milky Way parameters (Blasi 2013; Evoli et al. 2020).

References
----------
- Meneguzzi, M., Audouze, J., & Reeves, H. (1971), A&A, 15, 337 (leaky-box
  spallation production of Li, Be, B from Galactic cosmic rays).
- Strong, A. W., Moskalenko, I. V., & Ptuskin, V. S. (2007), ARNPS, 57, 285
  (comprehensive review of cosmic-ray propagation, B/C grammage, and
  :math:`^{10}\\mathrm{Be}/^{9}\\mathrm{Be}` halo constraints).
- Chmeleff, J., et al. (2010), Nucl. Instrum. Methods Phys. Res. B, 268, 192;
  Korschinek, G., et al. (2010), Nucl. Instrum. Methods Phys. Res. B, 268, 187
  (precision measurement :math:`t_{1/2}(^{10}\\mathrm{Be}) = 1.387 \\pm 0.012\\,\\mathrm{Myr}`).
- Blasi, P. (2013), A&ARv, 21, 70 (origin of Galactic cosmic rays, leaky-box
  and thin-disk / diffusive-halo grammage relations).
- Aguilar, M., et al. (AMS Collaboration) (2016), PRL, 117, 231102 (precision
  AMS-02 measurement of the boron-to-carbon flux ratio from 1.9 GV to 2.6 TV
  supporting Kolmogorov-like :math:`\\delta \\approx 1/3` at high rigidity).
- Evoli, C., Morlino, G., Blasi, P., & Aloisio, R. (2020), PRD, 101, 023013
  (AMS-02 B/C and Be/B constraints on halo half-height :math:`H` and
  diffusion coefficient :math:`D(R)`).
"""

from __future__ import annotations

from dataclasses import dataclass
import math
from typing import Any

__all__ = [
    "BE10_HALF_LIFE_MYR",
    "BE10_MEAN_LIFETIME_MYR",
    "C_CM_S",
    "DEFAULT_DELTA",
    "DEFAULT_MU_H",
    "DEFAULT_R0_GV",
    "DEFAULT_X0_G_CM2",
    "DEFAULT_X_PROD_G_CM2",
    "DEFAULT_X_SPALL_SEC_G_CM2",
    "JULIAN_YEAR_S",
    "KPC_CM",
    "MYR_S",
    "M_P_G",
    "Be10ClockSummary",
    "CosmicRayHaloSummary",
    "LeakyBoxSpallationModel",
    "be10_clock_summary",
    "be10_surviving_fraction",
    "cosmic_ray_spallation_summary",
    "cr_escape_grammage_g_cm2",
    "cr_halo_half_height_kpc",
    "cr_residence_time_myr",
    "leaky_box_secondary_to_primary_ratio",
    "leaky_box_spallation_model",
    "tau_esc_from_be10_fraction_myr",
]

#: Exact speed of light in vacuum [cm s^-1] (SI 2019 / CODATA 2018).
C_CM_S: float = 2.997_924_58e10

#: Proton rest mass [g] (CODATA 2018).
M_P_G: float = 1.672_621_923_69e-24

#: Exact Julian year [s] (365.25 * 86400 s).
JULIAN_YEAR_S: float = 365.25 * 86_400.0

#: One megayear in seconds [s Myr^-1].
MYR_S: float = 1.0e6 * JULIAN_YEAR_S

#: Kiloparsec in centimeters [cm kpc^-1] (IAU 2012 exact parsec definition).
KPC_CM: float = 3.085_677_581_491_367_3e21

#: Laboratory half-life of :math:`^{10}\\mathrm{Be}` [Myr]
#: (Chmeleff et al. 2010; Korschinek et al. 2010).
BE10_HALF_LIFE_MYR: float = 1.387

#: Rest-frame mean decay lifetime of :math:`^{10}\\mathrm{Be}`,
#: :math:`\\tau_{\\rm dec} = t_{1/2} / \\ln 2 \\approx 2.001\\,\\mathrm{Myr}`.
BE10_MEAN_LIFETIME_MYR: float = 2.001

#: Fiducial leaky-box escape grammage normalization :math:`X_0` [g cm^-2].
DEFAULT_X0_G_CM2: float = 10.0

#: Fiducial reference rigidity :math:`R_0` [GV].
DEFAULT_R0_GV: float = 4.0

#: Fiducial Kolmogorov diffusion spectral index :math:`\\delta`.
DEFAULT_DELTA: float = 0.33

#: Fiducial secondary production grammage :math:`X_{\\rm prod}` [g cm^-2] (C -> B).
DEFAULT_X_PROD_G_CM2: float = 35.0

#: Fiducial secondary destruction/spallation grammage :math:`X_{\\rm spall,s}` [g cm^-2] (B).
DEFAULT_X_SPALL_SEC_G_CM2: float = 10.0

#: Fiducial ISM gas mass per hydrogen nucleus in units of :math:`m_p` (H + 10% He by number).
DEFAULT_MU_H: float = 1.4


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


def _validate_beta(value: Any, name: str = "beta_v_c") -> float:
    out = _require_finite_float(value, name)
    if out <= 0.0 or out > 1.0:
        raise ValueError(f"{name} must lie in (0, 1], got {value!r}")
    return out


def _validate_lorentz_gamma(value: Any, name: str = "lorentz_gamma") -> float:
    out = _require_finite_float(value, name)
    if out < 1.0:
        raise ValueError(f"{name} must be >= 1.0, got {value!r}")
    return out


def _validate_open_unit_interval(value: Any, name: str) -> float:
    out = _require_finite_float(value, name)
    if out <= 0.0 or out >= 1.0:
        raise ValueError(f"{name} must lie strictly in (0, 1), got {value!r}")
    return out


def _pow_checked(base: float, exponent: float, quantity: str) -> float:
    try:
        out = math.pow(base, exponent)
    except (OverflowError, ValueError) as exc:
        raise ValueError(f"{quantity} failed for base={base!r}, exponent={exponent!r}") from exc
    if not math.isfinite(out) or out <= 0.0:
        raise ValueError(f"{quantity} produced non-positive or non-finite value: {out!r}")
    return out


def cr_escape_grammage_g_cm2(
    rigidity_gv: float,
    *,
    x0_g_cm2: float = DEFAULT_X0_G_CM2,
    r0_gv: float = DEFAULT_R0_GV,
    delta: float = DEFAULT_DELTA,
) -> float:
    """Compute the rigidity-dependent leaky-box escape grammage :math:`X_{\\rm esc}(R)`.

    Implements the standard power-law escape grammage relation:

    .. math::
        X_{\\rm esc}(R) = X_0 \\left(\\frac{R}{R_0}\\right)^{-\\delta}

    where :math:`R = p c / (Z e)` is the magnetic rigidity in GV and
    :math:`\\delta \\ge 0` is the diffusion rigidity slope (e.g.,
    :math:`\\delta \\approx 1/3` for Kolmogorov turbulence as constrained by
    AMS-02 B/C measurements above a few GV; Aguilar et al. 2016).

    Parameters
    ----------
    rigidity_gv : float
        Cosmic-ray magnetic rigidity :math:`R` [GV] (> 0).
    x0_g_cm2 : float, optional
        Escape grammage normalization :math:`X_0` at :math:`R = R_0`
        [g cm^-2] (> 0). Default is ``10.0``.
    r0_gv : float, optional
        Reference rigidity :math:`R_0` [GV] (> 0). Default is ``4.0``.
    delta : float, optional
        Rigidity power-law index :math:`\\delta` (>= 0). Default is ``0.33``.

    Returns
    -------
    float
        Escape grammage :math:`X_{\\rm esc}(R)` [g cm^-2]. Equals ``x0_g_cm2``
        exactly when ``rigidity_gv == r0_gv`` or ``delta == 0.0``.
    """
    r_val = _validate_positive(rigidity_gv, "rigidity_gv")
    x0_val = _validate_positive(x0_g_cm2, "x0_g_cm2")
    r0_val = _validate_positive(r0_gv, "r0_gv")
    delta_val = _validate_non_negative(delta, "delta")

    if r_val == r0_val or delta_val == 0.0:
        return x0_val

    scale = _pow_checked(r_val / r0_val, -delta_val, "cr_escape_grammage_g_cm2")
    out = x0_val * scale
    if not math.isfinite(out) or out <= 0.0:
        raise ValueError(f"cr_escape_grammage_g_cm2 overflowed/underflowed: {out!r}")
    return out


def leaky_box_secondary_to_primary_ratio(
    x_esc_g_cm2: float,
    *,
    x_prod_g_cm2: float = DEFAULT_X_PROD_G_CM2,
    x_spall_sec_g_cm2: float = DEFAULT_X_SPALL_SEC_G_CM2,
) -> float:
    """Compute the steady-state leaky-box secondary-to-primary abundance ratio.

    In the homogeneous leaky-box approximation (Meneguzzi, Audouze & Reeves
    1971; Strong, Moskalenko & Ptuskin 2007; Blasi 2013), neglecting tertiary
    re-spallation and energy losses, the equilibrium ratio of a stable
    secondary nucleus (e.g., B) to its primary progenitor (e.g., C) is:

    .. math::
        \\frac{N_s}{N_p} = \\frac{X_{\\rm esc} / X_{\\rm prod}}{1 + X_{\\rm esc} / X_{\\rm spall,s}}

    where :math:`X_{\\rm prod} = \\bar{m} / \\sigma_{p \\to s}` is the
    spallation production grammage and
    :math:`X_{\\rm spall,s} = \\bar{m} / \\sigma_s` is the inelastic
    destruction grammage of the secondary species. At high rigidity
    (:math:`X_{\\rm esc} \\ll X_{\\rm spall,s}`),
    :math:`N_s / N_p \\approx X_{\\rm esc} / X_{\\rm prod}` scales linearly with
    grammage; at high grammage (:math:`X_{\\rm esc} \\gg X_{\\rm spall,s}`), it
    saturates at :math:`X_{\\rm spall,s} / X_{\\rm prod}`.

    Parameters
    ----------
    x_esc_g_cm2 : float
        Cosmic-ray escape grammage :math:`X_{\\rm esc}` [g cm^-2] (> 0).
    x_prod_g_cm2 : float, optional
        Primary-to-secondary spallation production grammage
        :math:`X_{\\rm prod}` [g cm^-2] (> 0). Default is ``35.0``.
    x_spall_sec_g_cm2 : float, optional
        Secondary inelastic destruction grammage :math:`X_{\\rm spall,s}`
        [g cm^-2] (> 0). Default is ``10.0``.

    Returns
    -------
    float
        Dimensionless equilibrium secondary-to-primary number ratio
        :math:`N_s / N_p`.
    """
    x_esc = _validate_positive(x_esc_g_cm2, "x_esc_g_cm2")
    x_prod = _validate_positive(x_prod_g_cm2, "x_prod_g_cm2")
    x_spall = _validate_positive(x_spall_sec_g_cm2, "x_spall_sec_g_cm2")

    if x_esc <= x_spall:
        ratio = (x_esc / x_prod) / (1.0 + x_esc / x_spall)
    else:
        # Rewrite as (X_spall / X_prod) / (1 + X_spall / X_esc) to avoid
        # overflow when X_esc >> X_spall.
        ratio = (x_spall / x_prod) / (1.0 + x_spall / x_esc)

    if not math.isfinite(ratio) or ratio <= 0.0:
        raise ValueError(
            f"leaky_box_secondary_to_primary_ratio produced invalid value: {ratio!r}"
        )
    return ratio


def cr_residence_time_myr(
    grammage_g_cm2: float,
    mean_n_h_cm3: float,
    *,
    beta_v_c: float = 1.0,
    mu_h: float = DEFAULT_MU_H,
) -> float:
    """Compute the mean cosmic-ray residence time :math:`\\tau_{\\rm esc}` in Myr.

    Relates the traversed grammage :math:`X_{\\rm esc}` to the average ISM
    hydrogen number density :math:`\\bar{n}_{\\rm H}` sampled over the
    confinement volume:

    .. math::
        \\tau_{\\rm esc} = \\frac{X_{\\rm esc}}{\\bar{\\rho} \\beta c},
        \\qquad \\bar{\\rho} = \\mu_{\\rm H} m_p \\bar{n}_{\\rm H}

    For Milky Way values (:math:`X_{\\rm esc} = 10\\,\\mathrm{g\\,cm^{-2}}`,
    :math:`\\bar{n}_{\\rm H} = 0.3\\,\\mathrm{cm}^{-3}`, :math:`\\beta = 1`,
    :math:`\\mu_{\\rm H} = 1.4`), this yields
    :math:`\\tau_{\\rm esc} \\approx 15.05\\,\\mathrm{Myr}` (Strong, Moskalenko
    & Ptuskin 2007).

    Parameters
    ----------
    grammage_g_cm2 : float
        Traversed grammage :math:`X_{\\rm esc}` [g cm^-2] (> 0).
    mean_n_h_cm3 : float
        Volume-averaged hydrogen number density :math:`\\bar{n}_{\\rm H}`
        sampled by cosmic rays [cm^-3] (> 0).
    beta_v_c : float, optional
        Dimensionless particle speed :math:`\\beta = v / c` in ``(0, 1]``.
        Default is ``1.0``.
    mu_h : float, optional
        Mean gas mass per hydrogen nucleus in units of :math:`m_p` (> 0).
        Default is ``1.4`` (accounting for ~10% He by number).

    Returns
    -------
    float
        Mean cosmic-ray residence time :math:`\\tau_{\\rm esc}` [Myr].
    """
    x_esc = _validate_positive(grammage_g_cm2, "grammage_g_cm2")
    n_h = _validate_positive(mean_n_h_cm3, "mean_n_h_cm3")
    beta = _validate_beta(beta_v_c, "beta_v_c")
    mu = _validate_positive(mu_h, "mu_h")

    rho_g_cm3 = mu * M_P_G * n_h
    tau_s = x_esc / (rho_g_cm3 * beta * C_CM_S)
    tau_myr = tau_s / MYR_S
    if not math.isfinite(tau_myr) or tau_myr <= 0.0:
        raise ValueError(f"cr_residence_time_myr produced invalid value: {tau_myr!r}")
    return tau_myr


def be10_surviving_fraction(
    tau_esc_myr: float,
    *,
    lorentz_gamma: float = 1.0,
    tau_decay_rest_myr: float = BE10_MEAN_LIFETIME_MYR,
) -> float:
    """Compute the leaky-box :math:`^{10}\\mathrm{Be}` surviving fraction :math:`f_s`.

    In the leaky-box model, radioactive decay competes with escape at rate
    :math:`1 / (\\gamma \\tau_{\\rm dec})` against :math:`1 / \\tau_{\\rm esc}`,
    giving the surviving fraction (Strong, Moskalenko & Ptuskin 2007):

    .. math::
        f_s = \\frac{1}{1 + \\tau_{\\rm esc} / (\\gamma \\tau_{\\rm dec})}
        \\in (0, 1]

    where :math:`\\gamma \\ge 1` is the Lorentz time-dilation factor and
    :math:`\\tau_{\\rm dec} = t_{1/2} / \\ln 2 \\approx 2.001\\,\\mathrm{Myr}`
    for :math:`t_{1/2}(^{10}\\mathrm{Be}) = 1.387\\,\\mathrm{Myr}`.

    Parameters
    ----------
    tau_esc_myr : float
        Cosmic-ray residence/escape time :math:`\\tau_{\\rm esc}` [Myr] (> 0).
    lorentz_gamma : float, optional
        Lorentz factor :math:`\\gamma` (>= 1.0). Default is ``1.0``.
    tau_decay_rest_myr : float, optional
        Rest-frame mean radioactive lifetime :math:`\\tau_{\\rm dec}` [Myr]
        (> 0). Default is ``2.001``.

    Returns
    -------
    float
        Surviving fraction :math:`f_s \\in (0, 1]`.
    """
    tau_esc = _validate_positive(tau_esc_myr, "tau_esc_myr")
    gamma = _validate_lorentz_gamma(lorentz_gamma, "lorentz_gamma")
    tau_dec = _validate_positive(tau_decay_rest_myr, "tau_decay_rest_myr")

    eff_decay = gamma * tau_dec
    out = 1.0 / (1.0 + tau_esc / eff_decay)
    if not math.isfinite(out) or out <= 0.0:
        raise ValueError(f"be10_surviving_fraction underflowed or produced invalid value: {out!r}")
    return out


def tau_esc_from_be10_fraction_myr(
    f_surv: float,
    *,
    lorentz_gamma: float = 1.0,
    tau_decay_rest_myr: float = BE10_MEAN_LIFETIME_MYR,
) -> float:
    """Invert the leaky-box :math:`^{10}\\mathrm{Be}` surviving fraction for :math:`\\tau_{\\rm esc}`.

    Exact algebraic inverse of :func:`be10_surviving_fraction`:

    .. math::
        \\tau_{\\rm esc} = \\gamma \\tau_{\\rm dec} \\frac{1 - f_s}{f_s}

    Parameters
    ----------
    f_surv : float
        Measured :math:`^{10}\\mathrm{Be}` surviving fraction :math:`f_s`
        strictly in ``(0, 1)``.
    lorentz_gamma : float, optional
        Lorentz factor :math:`\\gamma` (>= 1.0). Default is ``1.0``.
    tau_decay_rest_myr : float, optional
        Rest-frame mean radioactive lifetime :math:`\\tau_{\\rm dec}` [Myr]
        (> 0). Default is ``2.001``.

    Returns
    -------
    float
        Inferred cosmic-ray residence time :math:`\\tau_{\\rm esc}` [Myr].
    """
    f_s = _validate_open_unit_interval(f_surv, "f_surv")
    gamma = _validate_lorentz_gamma(lorentz_gamma, "lorentz_gamma")
    tau_dec = _validate_positive(tau_decay_rest_myr, "tau_decay_rest_myr")

    tau_esc = gamma * tau_dec * ((1.0 - f_s) / f_s)
    if not math.isfinite(tau_esc) or tau_esc <= 0.0:
        raise ValueError(f"tau_esc_from_be10_fraction_myr produced invalid value: {tau_esc!r}")
    return tau_esc


def cr_halo_half_height_kpc(
    grammage_g_cm2: float,
    sigma_gas_disk_g_cm2: float,
    diffusion_cm2_s: float,
    *,
    beta_v_c: float = 1.0,
) -> float:
    """Compute the diffusive cosmic-ray halo half-height :math:`H` in kpc.

    In the thin-disk / 1D diffusive-halo model (Blasi 2013; Evoli et al. 2020),
    cosmic rays produced in a thin gas disk of total surface density
    :math:`\\Sigma_{\\rm gas}` diffuse through a magnetized halo of half-height
    :math:`H` with diffusion coefficient :math:`D`, accumulating grammage:

    .. math::
        X_{\\rm esc} = \\frac{\\Sigma_{\\rm gas} \\beta c H}{2 D}
        \\implies H = \\frac{2 D X_{\\rm esc}}{\\Sigma_{\\rm gas} \\beta c}

    For canonical Milky Way parameters (:math:`D = 3 \\times 10^{28}\\,\\mathrm{cm^2\\,s^{-1}}`,
    :math:`X_{\\rm esc} = 10\\,\\mathrm{g\\,cm^{-2}}`,
    :math:`\\Sigma_{\\rm gas} = 2 \\times 10^{-3}\\,\\mathrm{g\\,cm^{-2}}`,
    :math:`\\beta = 1`), this yields :math:`H \\approx 3.24\\,\\mathrm{kpc}`.

    Parameters
    ----------
    grammage_g_cm2 : float
        Cosmic-ray escape grammage :math:`X_{\\rm esc}` [g cm^-2] (> 0).
    sigma_gas_disk_g_cm2 : float
        Total gas surface density of the thin Galactic disk
        :math:`\\Sigma_{\\rm gas}` [g cm^-2] (> 0).
    diffusion_cm2_s : float
        Spatial diffusion coefficient :math:`D` [cm^2 s^-1] (> 0).
    beta_v_c : float, optional
        Dimensionless particle speed :math:`\\beta = v / c` in ``(0, 1]``.
        Default is ``1.0``.

    Returns
    -------
    float
        Diffusive halo half-height :math:`H` [kpc].
    """
    x_esc = _validate_positive(grammage_g_cm2, "grammage_g_cm2")
    sigma_gas = _validate_positive(sigma_gas_disk_g_cm2, "sigma_gas_disk_g_cm2")
    d_cm2_s = _validate_positive(diffusion_cm2_s, "diffusion_cm2_s")
    beta = _validate_beta(beta_v_c, "beta_v_c")

    h_cm = (2.0 * d_cm2_s * x_esc) / (sigma_gas * beta * C_CM_S)
    h_kpc = h_cm / KPC_CM
    if not math.isfinite(h_kpc) or h_kpc <= 0.0:
        raise ValueError(f"cr_halo_half_height_kpc produced invalid value: {h_kpc!r}")
    return h_kpc


@dataclass(frozen=True)
class LeakyBoxSpallationModel:
    """Immutable snapshot of leaky-box grammage and secondary-to-primary ratio."""

    rigidity_gv: float
    x_esc_g_cm2: float
    secondary_to_primary: float
    x0_g_cm2: float
    r0_gv: float
    delta: float
    x_prod_g_cm2: float
    x_spall_sec_g_cm2: float

    def __post_init__(self) -> None:
        _validate_positive(self.rigidity_gv, "rigidity_gv")
        _validate_positive(self.x_esc_g_cm2, "x_esc_g_cm2")
        _validate_positive(self.secondary_to_primary, "secondary_to_primary")
        _validate_positive(self.x0_g_cm2, "x0_g_cm2")
        _validate_positive(self.r0_gv, "r0_gv")
        _validate_non_negative(self.delta, "delta")
        _validate_positive(self.x_prod_g_cm2, "x_prod_g_cm2")
        _validate_positive(self.x_spall_sec_g_cm2, "x_spall_sec_g_cm2")


@dataclass(frozen=True)
class Be10ClockSummary:
    """Immutable summary of the leaky-box :math:`^{10}\\mathrm{Be}` radioactive clock."""

    tau_esc_myr: float
    surviving_fraction: float
    lorentz_gamma: float
    tau_decay_rest_myr: float
    effective_decay_time_myr: float

    def __post_init__(self) -> None:
        _validate_positive(self.tau_esc_myr, "tau_esc_myr")
        f_s = _require_finite_float(self.surviving_fraction, "surviving_fraction")
        if f_s <= 0.0 or f_s > 1.0:
            raise ValueError(
                f"surviving_fraction must lie in (0, 1], got {self.surviving_fraction!r}"
            )
        _validate_lorentz_gamma(self.lorentz_gamma, "lorentz_gamma")
        _validate_positive(self.tau_decay_rest_myr, "tau_decay_rest_myr")
        _validate_positive(self.effective_decay_time_myr, "effective_decay_time_myr")


@dataclass(frozen=True)
class CosmicRayHaloSummary:
    """Immutable coupled summary of CR spallation, residence time, clock, and halo height."""

    rigidity_gv: float
    x_esc_g_cm2: float
    secondary_to_primary: float
    tau_esc_myr: float
    be10_surviving_fraction: float
    halo_half_height_kpc: float
    mean_n_h_cm3: float
    sigma_gas_disk_g_cm2: float
    diffusion_cm2_s: float
    beta_v_c: float
    lorentz_gamma: float

    def __post_init__(self) -> None:
        _validate_positive(self.rigidity_gv, "rigidity_gv")
        _validate_positive(self.x_esc_g_cm2, "x_esc_g_cm2")
        _validate_positive(self.secondary_to_primary, "secondary_to_primary")
        _validate_positive(self.tau_esc_myr, "tau_esc_myr")
        f_s = _require_finite_float(self.be10_surviving_fraction, "be10_surviving_fraction")
        if f_s <= 0.0 or f_s > 1.0:
            raise ValueError(
                "be10_surviving_fraction must lie in (0, 1], "
                f"got {self.be10_surviving_fraction!r}"
            )
        _validate_positive(self.halo_half_height_kpc, "halo_half_height_kpc")
        _validate_positive(self.mean_n_h_cm3, "mean_n_h_cm3")
        _validate_positive(self.sigma_gas_disk_g_cm2, "sigma_gas_disk_g_cm2")
        _validate_positive(self.diffusion_cm2_s, "diffusion_cm2_s")
        _validate_beta(self.beta_v_c, "beta_v_c")
        _validate_lorentz_gamma(self.lorentz_gamma, "lorentz_gamma")


def leaky_box_spallation_model(
    rigidity_gv: float,
    *,
    x0_g_cm2: float = DEFAULT_X0_G_CM2,
    r0_gv: float = DEFAULT_R0_GV,
    delta: float = DEFAULT_DELTA,
    x_prod_g_cm2: float = DEFAULT_X_PROD_G_CM2,
    x_spall_sec_g_cm2: float = DEFAULT_X_SPALL_SEC_G_CM2,
) -> LeakyBoxSpallationModel:
    """Evaluate escape grammage and secondary-to-primary ratio at a given rigidity."""
    r_val = _validate_positive(rigidity_gv, "rigidity_gv")
    x0_val = _validate_positive(x0_g_cm2, "x0_g_cm2")
    r0_val = _validate_positive(r0_gv, "r0_gv")
    delta_val = _validate_non_negative(delta, "delta")
    x_prod_val = _validate_positive(x_prod_g_cm2, "x_prod_g_cm2")
    x_spall_val = _validate_positive(x_spall_sec_g_cm2, "x_spall_sec_g_cm2")

    x_esc = cr_escape_grammage_g_cm2(
        r_val, x0_g_cm2=x0_val, r0_gv=r0_val, delta=delta_val
    )
    ratio = leaky_box_secondary_to_primary_ratio(
        x_esc, x_prod_g_cm2=x_prod_val, x_spall_sec_g_cm2=x_spall_val
    )
    return LeakyBoxSpallationModel(
        rigidity_gv=r_val,
        x_esc_g_cm2=x_esc,
        secondary_to_primary=ratio,
        x0_g_cm2=x0_val,
        r0_gv=r0_val,
        delta=delta_val,
        x_prod_g_cm2=x_prod_val,
        x_spall_sec_g_cm2=x_spall_val,
    )


def be10_clock_summary(
    tau_esc_myr: float,
    *,
    lorentz_gamma: float = 1.0,
    tau_decay_rest_myr: float = BE10_MEAN_LIFETIME_MYR,
) -> Be10ClockSummary:
    """Evaluate the :math:`^{10}\\mathrm{Be}` surviving fraction and dilated lifetime."""
    tau_esc = _validate_positive(tau_esc_myr, "tau_esc_myr")
    gamma = _validate_lorentz_gamma(lorentz_gamma, "lorentz_gamma")
    tau_dec = _validate_positive(tau_decay_rest_myr, "tau_decay_rest_myr")

    f_s = be10_surviving_fraction(
        tau_esc, lorentz_gamma=gamma, tau_decay_rest_myr=tau_dec
    )
    return Be10ClockSummary(
        tau_esc_myr=tau_esc,
        surviving_fraction=f_s,
        lorentz_gamma=gamma,
        tau_decay_rest_myr=tau_dec,
        effective_decay_time_myr=gamma * tau_dec,
    )


def cosmic_ray_spallation_summary(
    rigidity_gv: float,
    mean_n_h_cm3: float,
    sigma_gas_disk_g_cm2: float,
    diffusion_cm2_s: float,
    *,
    x0_g_cm2: float = DEFAULT_X0_G_CM2,
    r0_gv: float = DEFAULT_R0_GV,
    delta: float = DEFAULT_DELTA,
    x_prod_g_cm2: float = DEFAULT_X_PROD_G_CM2,
    x_spall_sec_g_cm2: float = DEFAULT_X_SPALL_SEC_G_CM2,
    beta_v_c: float = 1.0,
    mu_h: float = DEFAULT_MU_H,
    lorentz_gamma: float = 1.0,
    tau_decay_rest_myr: float = BE10_MEAN_LIFETIME_MYR,
) -> CosmicRayHaloSummary:
    """Compute a coupled leaky-box spallation, :math:`^{10}\\mathrm{Be}` clock, and halo summary."""
    r_val = _validate_positive(rigidity_gv, "rigidity_gv")
    n_h = _validate_positive(mean_n_h_cm3, "mean_n_h_cm3")
    sigma_gas = _validate_positive(sigma_gas_disk_g_cm2, "sigma_gas_disk_g_cm2")
    d_cm2_s = _validate_positive(diffusion_cm2_s, "diffusion_cm2_s")
    beta = _validate_beta(beta_v_c, "beta_v_c")
    gamma = _validate_lorentz_gamma(lorentz_gamma, "lorentz_gamma")

    x_esc = cr_escape_grammage_g_cm2(
        r_val, x0_g_cm2=x0_g_cm2, r0_gv=r0_gv, delta=delta
    )
    ratio = leaky_box_secondary_to_primary_ratio(
        x_esc, x_prod_g_cm2=x_prod_g_cm2, x_spall_sec_g_cm2=x_spall_sec_g_cm2
    )
    tau_esc = cr_residence_time_myr(
        x_esc, n_h, beta_v_c=beta, mu_h=mu_h
    )
    f_surv = be10_surviving_fraction(
        tau_esc, lorentz_gamma=gamma, tau_decay_rest_myr=tau_decay_rest_myr
    )
    h_kpc = cr_halo_half_height_kpc(
        x_esc, sigma_gas, d_cm2_s, beta_v_c=beta
    )
    return CosmicRayHaloSummary(
        rigidity_gv=r_val,
        x_esc_g_cm2=x_esc,
        secondary_to_primary=ratio,
        tau_esc_myr=tau_esc,
        be10_surviving_fraction=f_surv,
        halo_half_height_kpc=h_kpc,
        mean_n_h_cm3=n_h,
        sigma_gas_disk_g_cm2=sigma_gas,
        diffusion_cm2_s=d_cm2_s,
        beta_v_c=beta,
        lorentz_gamma=gamma,
    )
