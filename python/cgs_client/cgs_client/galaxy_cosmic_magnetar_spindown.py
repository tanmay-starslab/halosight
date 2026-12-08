"""Pure-Python magnetar spin-down and superluminous supernova (SLSN) engine physics.

Zero-dependency, offline utilities implementing peer-reviewed analytical and
semi-analytic models for newborn millisecond magnetars powering superluminous
supernovae (SLSNe) and magnetar magnetic-energy flare / FRB budgets:

- Rotational energy reservoir
  :math:`E_{\\rm rot} = \\tfrac{1}{2} I \\Omega_0^2 \\approx 2 \\times 10^{52}\\,P_{0,\\rm ms}^{-2}\\,{\\rm erg}`
  (Kasen & Bildsten 2010; Woosley 2010).
- Vacuum magnetic-dipole spin-down timescale
  :math:`t_p = 6 I c^3 / (B^2 R^6 \\Omega_0^2 \\sin^2\\alpha)`
  (Shapiro & Teukolsky 1983; Kasen & Bildsten 2010; Inserra et al. 2013).
- Instantaneous dipole spin-down luminosity
  :math:`L_p(t) = (E_{\\rm rot} / t_p)(1 + t / t_p)^{-2}` and exact cumulative
  injected energy :math:`E_{\\rm inj}(t) = E_{\\rm rot}\\,(t / t_p) / (1 + t / t_p)`.
- Arnett (1982) ejecta photon diffusion timescale
  :math:`t_d = \\sqrt{2 \\kappa M_{\\rm ej} / (\\beta c v_{\\rm ej})}` with
  :math:`\\beta = 13.8`.
- Overflow-safe semi-analytic Arnett-integral SLSN bolometric light curve
  :math:`L_{\\rm bol}(t) = (2 / t_d) e^{-(t/t_d)^2} \\int_0^t L_p(t') e^{(t'/t_d)^2} (t'/t_d)\\,dt'`
  using composite Simpson quadrature with shifted exponents and a late-time
  exact variable substitution for :math:`t \\gg t_d`.
- Magnetar internal/dipole magnetic energy reservoir
  :math:`E_B = \\tfrac{1}{6} B^2 R^3` and giant-flare / FRB energy budget ratio
  (Thompson & Duncan 1995; Metzger et al. 2015).

References
----------
- Arnett, W. D. (1982), ApJ, 253, 785 (analytic supernova light-curve diffusion).
- Shapiro, S. L., & Teukolsky, S. A. (1983), Black Holes, White Dwarfs, and
  Neutron Stars (magnetic dipole braking).
- Thompson, C., & Duncan, R. C. (1995), MNRAS, 275, 255 (soft gamma repeaters
  and magnetar magnetic energy reservoirs).
- Kasen, D., & Bildsten, L. (2010), ApJ, 717, 245 (supernova light curves
  powered by young magnetars).
- Woosley, S. E. (2010), ApJL, 719, L204 (bright supernovae from magnetar birth).
- Inserra, C., et al. (2013), ApJ, 770, 128 (superluminous Type Ic supernovae
  powered by magnetar spin-down).
- Metzger, B. D., et al. (2015), MNRAS, 454, 3311 (diversity of transients from
  magnetar birth in core-collapse supernovae).
"""

from __future__ import annotations

from dataclasses import dataclass
import math
from typing import Any

__all__ = [
    "ARNETT_BETA",
    "C_CM_S",
    "DAY_S",
    "DEFAULT_FLARE_ENERGY_ERG",
    "DEFAULT_MOMENT_OF_INERTIA_CGS",
    "DEFAULT_NS_RADIUS_KM",
    "DEFAULT_OPACITY_CM2_G",
    "DEFAULT_SIN2_ALPHA",
    "KM_CM",
    "MS_S",
    "M_SUN_G",
    "MagnetarEngineParams",
    "MagnetarEngineSummary",
    "evaluate_magnetar_engine",
    "magnetar_cumulative_energy_erg",
    "magnetar_flare_energy_budget_ratio",
    "magnetar_magnetic_energy_erg",
    "magnetar_rotational_energy_erg",
    "magnetar_spindown_luminosity_erg_s",
    "magnetar_spindown_time_days",
    "slsn_bolometric_luminosity_erg_s",
    "slsn_diffusion_time_days",
    "slsn_peak_luminosity_and_time",
]

# Physical constants (CGS / IAU 2015 / CODATA 2018)
C_CM_S: float = 2.99792458e10
DAY_S: float = 86400.0
KM_CM: float = 1.0e5
MS_S: float = 1.0e-3
M_SUN_G: float = 1.988409870698051e33

# Canonical magnetar & SLSN defaults (Kasen & Bildsten 2010; Arnett 1982)
DEFAULT_MOMENT_OF_INERTIA_CGS: float = 1.0e45
DEFAULT_NS_RADIUS_KM: float = 10.0
DEFAULT_SIN2_ALPHA: float = 1.0
ARNETT_BETA: float = 13.8
DEFAULT_OPACITY_CM2_G: float = 0.2
DEFAULT_FLARE_ENERGY_ERG: float = 1.0e46

_LATE_TIME_X2_SWITCH: float = 20.0
_LATE_TIME_W_MAX: float = 36.0


def _validate_positive(name: str, value: float) -> float:
    val = float(value)
    if not math.isfinite(val) or val <= 0.0:
        raise ValueError(f"{name} must be finite and > 0, got {value!r}")
    return val


def _validate_non_negative(name: str, value: float) -> float:
    val = float(value)
    if not math.isfinite(val) or val < 0.0:
        raise ValueError(f"{name} must be finite and >= 0, got {value!r}")
    return val


def _validate_unit_interval_positive(name: str, value: float) -> float:
    val = float(value)
    if not math.isfinite(val) or val <= 0.0 or val > 1.0:
        raise ValueError(f"{name} must be finite and in (0, 1], got {value!r}")
    return val


def _validate_n_quad(n_quad: int) -> int:
    if isinstance(n_quad, bool) or not isinstance(n_quad, int) or n_quad < 2:
        raise ValueError(f"n_quad must be an integer >= 2, got {n_quad!r}")
    return n_quad if (n_quad % 2 == 0) else (n_quad + 1)


def magnetar_rotational_energy_erg(
    p0_ms: float,
    *,
    moment_of_inertia_cgs: float = DEFAULT_MOMENT_OF_INERTIA_CGS,
) -> float:
    """Initial rotational energy reservoir of a newborn magnetar in erg.

    Computes

    .. math::

        E_{\\rm rot} = \\frac{1}{2} I \\Omega_0^2 = \\frac{2 \\pi^2 I}{P_0^2},

    which evaluates to :math:`\\approx 1.97 \\times 10^{52}\\,P_{0,\\rm ms}^{-2}` erg
    for :math:`I = 10^{45}\\,{\\rm g\\,cm^2}`.

    Parameters
    ----------
    p0_ms:
        Initial spin period in milliseconds (must be > 0).
    moment_of_inertia_cgs:
        Neutron star moment of inertia in :math:`{\\rm g\\,cm^2}` (default ``1e45``).

    Returns
    -------
    float
        Initial rotational kinetic energy in erg.
    """
    p0 = _validate_positive("p0_ms", p0_ms)
    inertia = _validate_positive("moment_of_inertia_cgs", moment_of_inertia_cgs)
    omega0 = (2.0 * math.pi) / (p0 * MS_S)
    return 0.5 * inertia * omega0 * omega0


def magnetar_spindown_time_days(
    b14_gauss: float,
    p0_ms: float,
    *,
    sin2_alpha: float = DEFAULT_SIN2_ALPHA,
    radius_km: float = DEFAULT_NS_RADIUS_KM,
    moment_of_inertia_cgs: float = DEFAULT_MOMENT_OF_INERTIA_CGS,
) -> float:
    """Vacuum magnetic-dipole spin-down timescale :math:`t_p` in days.

    Computes (Shapiro & Teukolsky 1983; Kasen & Bildsten 2010 Eq. 2)

    .. math::

        t_p = \\frac{6 I c^3}{B^2 R^6 \\Omega_0^2 \\sin^2\\alpha}.

    Parameters
    ----------
    b14_gauss:
        Surface dipole magnetic field in units of :math:`10^{14}` G (must be > 0).
    p0_ms:
        Initial spin period in milliseconds (must be > 0).
    sin2_alpha:
        Squared sine of magnetic inclination angle :math:`\\sin^2\\alpha \\in (0, 1]`
        (default ``1.0`` for an orthogonal rotator).
    radius_km:
        Neutron star radius in km (default ``10.0``).
    moment_of_inertia_cgs:
        Neutron star moment of inertia in :math:`{\\rm g\\,cm^2}` (default ``1e45``).

    Returns
    -------
    float
        Characteristic dipole spin-down timescale in days.
    """
    b14 = _validate_positive("b14_gauss", b14_gauss)
    p0 = _validate_positive("p0_ms", p0_ms)
    s2a = _validate_unit_interval_positive("sin2_alpha", sin2_alpha)
    r_km = _validate_positive("radius_km", radius_km)
    inertia = _validate_positive("moment_of_inertia_cgs", moment_of_inertia_cgs)

    b_gauss = b14 * 1.0e14
    r_cm = r_km * KM_CM
    omega0 = (2.0 * math.pi) / (p0 * MS_S)

    c3 = C_CM_S * C_CM_S * C_CM_S
    r3 = r_cm * r_cm * r_cm
    r6 = r3 * r3

    t_p_s = (6.0 * inertia * c3) / (b_gauss * b_gauss * r6 * omega0 * omega0 * s2a)
    return t_p_s / DAY_S


def magnetar_spindown_luminosity_erg_s(
    t_days: float,
    e_rot_erg: float,
    t_p_days: float,
) -> float:
    """Instantaneous magnetic-dipole spin-down luminosity :math:`L_p(t)` in erg/s.

    Computes (braking index :math:`n = 3`)

    .. math::

        L_p(t) = \\frac{E_{\\rm rot}}{t_p} \\left(1 + \\frac{t}{t_p}\\right)^{-2}.

    Parameters
    ----------
    t_days:
        Time since core collapse in days (must be >= 0).
    e_rot_erg:
        Initial rotational energy reservoir in erg (must be > 0).
    t_p_days:
        Characteristic spin-down timescale in days (must be > 0).

    Returns
    -------
    float
        Spin-down power in erg/s.
    """
    t = _validate_non_negative("t_days", t_days)
    e_rot = _validate_positive("e_rot_erg", e_rot_erg)
    t_p = _validate_positive("t_p_days", t_p_days)

    t_p_s = t_p * DAY_S
    denom = 1.0 + (t / t_p)
    return (e_rot / t_p_s) / (denom * denom)


def magnetar_cumulative_energy_erg(
    t_days: float,
    e_rot_erg: float,
    t_p_days: float,
) -> float:
    """Exact cumulative dipole spin-down energy injected up to time :math:`t`.

    Computes

    .. math::

        E_{\\rm inj}(t) = \\int_0^t L_p(t')\\,dt' = E_{\\rm rot} \\frac{t / t_p}{1 + t / t_p}.

    Parameters
    ----------
    t_days:
        Time since core collapse in days (must be >= 0).
    e_rot_erg:
        Initial rotational energy reservoir in erg (must be > 0).
    t_p_days:
        Characteristic spin-down timescale in days (must be > 0).

    Returns
    -------
    float
        Cumulative energy injected in erg, bounded in :math:`[0, E_{\\rm rot})`.
    """
    t = _validate_non_negative("t_days", t_days)
    e_rot = _validate_positive("e_rot_erg", e_rot_erg)
    t_p = _validate_positive("t_p_days", t_p_days)

    tau = t / t_p
    return e_rot * (tau / (1.0 + tau))


def slsn_diffusion_time_days(
    m_ej_msun: float,
    v_ej_kms: float,
    kappa_cm2_g: float = DEFAULT_OPACITY_CM2_G,
    *,
    beta: float = ARNETT_BETA,
) -> float:
    """Arnett (1982) ejecta photon diffusion timescale :math:`t_d` in days.

    Computes

    .. math::

        t_d = \\sqrt{\\frac{2 \\kappa M_{\\rm ej}}{\\beta c v_{\\rm ej}}}

    with canonical :math:`\\beta = 13.8`.

    Parameters
    ----------
    m_ej_msun:
        Supernova ejecta mass in solar masses (must be > 0).
    v_ej_kms:
        Characteristic ejecta expansion velocity in km/s (must be > 0).
    kappa_cm2_g:
        Effective grey optical opacity in :math:`{\\rm cm^2\\,g^{-1}}` (default ``0.2``).
    beta:
        Arnett density-profile constant (default ``13.8``).

    Returns
    -------
    float
        Photon diffusion timescale in days.
    """
    m_ej = _validate_positive("m_ej_msun", m_ej_msun)
    v_ej = _validate_positive("v_ej_kms", v_ej_kms)
    kappa = _validate_positive("kappa_cm2_g", kappa_cm2_g)
    beta_val = _validate_positive("beta", beta)

    m_ej_g = m_ej * M_SUN_G
    v_ej_cm_s = v_ej * KM_CM
    t_d_s = math.sqrt((2.0 * kappa * m_ej_g) / (beta_val * C_CM_S * v_ej_cm_s))
    return t_d_s / DAY_S


def slsn_bolometric_luminosity_erg_s(
    t_days: float,
    e_rot_erg: float,
    t_p_days: float,
    t_d_days: float,
    *,
    n_quad: int = 128,
) -> float:
    """Semi-analytic Arnett-integral SLSN bolometric luminosity :math:`L_{\\rm bol}(t)`.

    Evaluates the Kasen & Bildsten (2010) / Arnett (1982) diffusion integral:

    .. math::

        L_{\\rm bol}(t) = \\frac{2}{t_d} e^{-(t/t_d)^2}
            \\int_0^t L_p(t') e^{(t'/t_d)^2} \\frac{t'}{t_d}\\,dt'.

    To guarantee overflow safety and full accuracy across all epochs (including
    :math:`t \\gg t_d`):

    - For :math:`(t/t_d)^2 \\le 20`, integrates on :math:`u = t'/t \\in [0, 1]`
      with shifted exponent :math:`\\exp((t/t_d)^2 (u^2 - 1)) \\le 1`.
    - For :math:`(t/t_d)^2 > 20`, applies the exact substitution
      :math:`w = (t/t_d)^2 (1 - u^2)` so
      :math:`L_{\\rm bol}(t) = \\int_0^{w_{\\max}} L_p(t\\sqrt{1 - w/x^2}) e^{-w}\\,dw`
      with :math:`w_{\\max} = \\min(0.95 x^2, 36)` (truncation error
      :math:`< 6 \\times 10^{-9}`).

    Note that in the Arnett (1982) homologous expansion model, a fraction of the
    injected spin-down energy is lost to adiabatic :math:`P\\,dV` work, so
    :math:`\\int_0^\\infty L_{\\rm bol}(t)\\,dt < E_{\\rm rot}`.

    Parameters
    ----------
    t_days:
        Time since explosion in days (must be >= 0).
    e_rot_erg:
        Initial rotational energy reservoir in erg (must be > 0).
    t_p_days:
        Magnetar spin-down timescale in days (must be > 0).
    t_d_days:
        Ejecta photon diffusion timescale in days (must be > 0).
    n_quad:
        Number of composite Simpson intervals (integer >= 2; rounded up to even
        if odd; default ``128``).

    Returns
    -------
    float
        Bolometric luminosity in erg/s.
    """
    t = _validate_non_negative("t_days", t_days)
    e_rot = _validate_positive("e_rot_erg", e_rot_erg)
    t_p = _validate_positive("t_p_days", t_p_days)
    t_d = _validate_positive("t_d_days", t_d_days)
    n = _validate_n_quad(n_quad)

    if t == 0.0:
        return 0.0

    x = t / t_d
    x2 = x * x
    l0 = e_rot / (t_p * DAY_S)
    t_over_tp = t / t_p

    if x2 <= _LATE_TIME_X2_SWITCH:
        # Composite Simpson's rule on u in [0, 1]
        h = 1.0 / float(n)
        # f(0) = 0; f(1) = l0 / (1 + t/t_p)^2
        denom1 = 1.0 + t_over_tp
        total = l0 / (denom1 * denom1)
        for i in range(1, n):
            u = float(i) * h
            denom = 1.0 + u * t_over_tp
            weight = 4.0 if (i % 2 == 1) else 2.0
            exponent = x2 * (u * u - 1.0)
            val = (l0 / (denom * denom)) * u * math.exp(exponent)
            total += weight * val
        return 2.0 * x2 * (h / 3.0) * total

    # Late-time regime (x^2 > 20): exact substitution w = x^2 * (1 - u^2)
    # on w in [0, min(0.95 * x^2, 36)], where 1 - w / x^2 >= 0.05 > 0 everywhere.
    w_max = min(0.95 * x2, _LATE_TIME_W_MAX)
    h_w = w_max / float(n)

    def _w_integrand(w: float) -> float:
        u = math.sqrt(1.0 - w / x2)
        denom = 1.0 + u * t_over_tp
        return (l0 / (denom * denom)) * math.exp(-w)

    total_w = _w_integrand(0.0) + _w_integrand(w_max)
    for i in range(1, n):
        w = float(i) * h_w
        weight = 4.0 if (i % 2 == 1) else 2.0
        total_w += weight * _w_integrand(w)
    return (h_w / 3.0) * total_w


def slsn_peak_luminosity_and_time(
    e_rot_erg: float,
    t_p_days: float,
    t_d_days: float,
    *,
    n_quad: int = 128,
) -> tuple[float, float]:
    """Find peak time (days) and peak bolometric luminosity (erg/s) of an SLSN.

    Brackets the maximum of :func:`slsn_bolometric_luminosity_erg_s` on a
    logarithmic time grid spanning the diffusion and spin-down scales and
    refines with golden-section search.

    Parameters
    ----------
    e_rot_erg:
        Initial rotational energy reservoir in erg (must be > 0).
    t_p_days:
        Magnetar spin-down timescale in days (must be > 0).
    t_d_days:
        Ejecta photon diffusion timescale in days (must be > 0).
    n_quad:
        Quadrature panel count passed to :func:`slsn_bolometric_luminosity_erg_s`.

    Returns
    -------
    tuple[float, float]
        ``(t_peak_days, l_peak_erg_s)``.
    """
    e_rot = _validate_positive("e_rot_erg", e_rot_erg)
    t_p = _validate_positive("t_p_days", t_p_days)
    t_d = _validate_positive("t_d_days", t_d_days)
    n = _validate_n_quad(n_quad)

    t_min = min(t_p, t_d) * 1.0e-3
    t_max = max(t_p, t_d) * 20.0
    log_min = math.log(t_min)
    log_max = math.log(t_max)
    n_grid = 80

    best_idx = 0
    best_l = -1.0
    grid_t: list[float] = []
    for i in range(n_grid + 1):
        t_val = math.exp(log_min + (log_max - log_min) * (float(i) / float(n_grid)))
        grid_t.append(t_val)
        l_val = slsn_bolometric_luminosity_erg_s(t_val, e_rot, t_p, t_d, n_quad=n)
        if l_val > best_l:
            best_l = l_val
            best_idx = i

    lo = grid_t[max(0, best_idx - 1)]
    hi = grid_t[min(n_grid, best_idx + 1)]

    # Golden-section maximization on [lo, hi]
    inv_phi = (math.sqrt(5.0) - 1.0) * 0.5
    c = hi - inv_phi * (hi - lo)
    d = lo + inv_phi * (hi - lo)
    fc = slsn_bolometric_luminosity_erg_s(c, e_rot, t_p, t_d, n_quad=n)
    fd = slsn_bolometric_luminosity_erg_s(d, e_rot, t_p, t_d, n_quad=n)

    for _ in range(48):
        if fc < fd:
            lo = c
            c = d
            fc = fd
            d = lo + inv_phi * (hi - lo)
            fd = slsn_bolometric_luminosity_erg_s(d, e_rot, t_p, t_d, n_quad=n)
        else:
            hi = d
            d = c
            fd = fc
            c = hi - inv_phi * (hi - lo)
            fc = slsn_bolometric_luminosity_erg_s(c, e_rot, t_p, t_d, n_quad=n)
        if (hi - lo) <= 1.0e-7 * max(lo, 1.0e-12):
            break

    t_peak = 0.5 * (lo + hi)
    l_peak = slsn_bolometric_luminosity_erg_s(t_peak, e_rot, t_p, t_d, n_quad=n)
    return (t_peak, l_peak)


def magnetar_magnetic_energy_erg(
    b15_gauss: float,
    *,
    radius_km: float = DEFAULT_NS_RADIUS_KM,
) -> float:
    """Magnetar internal/dipole magnetic energy reservoir :math:`E_B` in erg.

    Computes (Thompson & Duncan 1995; Metzger et al. 2015)

    .. math::

        E_B = \\frac{B^2}{8\\pi} \\cdot \\frac{4}{3} \\pi R^3 = \\frac{1}{6} B^2 R^3,

    which evaluates to :math:`\\approx 1.67 \\times 10^{47}\\,B_{15}^2\\,R_{10}^3` erg.

    Parameters
    ----------
    b15_gauss:
        Characteristic magnetic field strength in units of :math:`10^{15}` G
        (must be > 0).
    radius_km:
        Neutron star radius in km (default ``10.0``).

    Returns
    -------
    float
        Magnetic energy reservoir in erg.
    """
    b15 = _validate_positive("b15_gauss", b15_gauss)
    r_km = _validate_positive("radius_km", radius_km)

    b_gauss = b15 * 1.0e15
    r_cm = r_km * KM_CM
    r3 = r_cm * r_cm * r_cm
    return (b_gauss * b_gauss * r3) / 6.0


def magnetar_flare_energy_budget_ratio(
    flare_energy_erg: float,
    b15_gauss: float,
    *,
    radius_km: float = DEFAULT_NS_RADIUS_KM,
) -> float:
    """Ratio of a giant-flare or FRB energy to the magnetar magnetic energy budget.

    Computes :math:`f_{\\rm flare} = E_{\\rm flare} / E_B`.

    Parameters
    ----------
    flare_energy_erg:
        Giant flare or fast radio burst energy in erg (must be >= 0).
    b15_gauss:
        Characteristic magnetic field strength in units of :math:`10^{15}` G
        (must be > 0).
    radius_km:
        Neutron star radius in km (default ``10.0``).

    Returns
    -------
    float
        Dimensionless fraction :math:`E_{\\rm flare} / E_B`.
    """
    e_flare = _validate_non_negative("flare_energy_erg", flare_energy_erg)
    e_mag = magnetar_magnetic_energy_erg(b15_gauss, radius_km=radius_km)
    return e_flare / e_mag


def _classify_engine_regime(spindown_to_diffusion_ratio: float) -> str:
    if spindown_to_diffusion_ratio < 0.3:
        return "adiabatic_loss_dominated"
    if spindown_to_diffusion_ratio <= 3.0:
        return "radiative_efficient"
    return "slow_spindown"


@dataclass(frozen=True)
class MagnetarEngineParams:
    """Input parameters for a magnetar-powered SLSN central engine."""

    p0_ms: float
    b14_gauss: float
    m_ej_msun: float
    v_ej_kms: float
    kappa_cm2_g: float = DEFAULT_OPACITY_CM2_G
    sin2_alpha: float = DEFAULT_SIN2_ALPHA
    radius_km: float = DEFAULT_NS_RADIUS_KM
    moment_of_inertia_cgs: float = DEFAULT_MOMENT_OF_INERTIA_CGS
    beta: float = ARNETT_BETA
    flare_energy_erg: float = DEFAULT_FLARE_ENERGY_ERG

    def __post_init__(self) -> None:
        _validate_positive("p0_ms", self.p0_ms)
        _validate_positive("b14_gauss", self.b14_gauss)
        _validate_positive("m_ej_msun", self.m_ej_msun)
        _validate_positive("v_ej_kms", self.v_ej_kms)
        _validate_positive("kappa_cm2_g", self.kappa_cm2_g)
        _validate_unit_interval_positive("sin2_alpha", self.sin2_alpha)
        _validate_positive("radius_km", self.radius_km)
        _validate_positive("moment_of_inertia_cgs", self.moment_of_inertia_cgs)
        _validate_positive("beta", self.beta)
        _validate_non_negative("flare_energy_erg", self.flare_energy_erg)


@dataclass(frozen=True)
class MagnetarEngineSummary:
    """Derived diagnostic summary for a magnetar-powered SLSN engine."""

    rotational_energy_erg: float
    spindown_time_days: float
    initial_spindown_luminosity_erg_s: float
    diffusion_time_days: float
    spindown_to_diffusion_ratio: float
    peak_time_days: float
    peak_bolometric_luminosity_erg_s: float
    magnetic_energy_erg: float
    flare_energy_budget_ratio: float
    regime: str

    def to_dict(self) -> dict[str, Any]:
        """Serialize summary fields into a plain JSON-compatible dictionary."""
        return {
            "rotational_energy_erg": self.rotational_energy_erg,
            "spindown_time_days": self.spindown_time_days,
            "initial_spindown_luminosity_erg_s": self.initial_spindown_luminosity_erg_s,
            "diffusion_time_days": self.diffusion_time_days,
            "spindown_to_diffusion_ratio": self.spindown_to_diffusion_ratio,
            "peak_time_days": self.peak_time_days,
            "peak_bolometric_luminosity_erg_s": self.peak_bolometric_luminosity_erg_s,
            "magnetic_energy_erg": self.magnetic_energy_erg,
            "flare_energy_budget_ratio": self.flare_energy_budget_ratio,
            "regime": self.regime,
        }


def evaluate_magnetar_engine(
    params: MagnetarEngineParams,
    *,
    n_quad: int = 128,
) -> MagnetarEngineSummary:
    """Evaluate all magnetar spin-down, SLSN light-curve, and flare diagnostics.

    Parameters
    ----------
    params:
        Validated :class:`MagnetarEngineParams` instance.
    n_quad:
        Quadrature panel count for Arnett bolometric luminosity integration.

    Returns
    -------
    MagnetarEngineSummary
        Frozen dataclass containing timescales, peak SLSN luminosity, magnetic
        energy reservoir, flare budget ratio, and coupling regime.
    """
    e_rot = magnetar_rotational_energy_erg(
        params.p0_ms,
        moment_of_inertia_cgs=params.moment_of_inertia_cgs,
    )
    t_p = magnetar_spindown_time_days(
        params.b14_gauss,
        params.p0_ms,
        sin2_alpha=params.sin2_alpha,
        radius_km=params.radius_km,
        moment_of_inertia_cgs=params.moment_of_inertia_cgs,
    )
    l_p0 = magnetar_spindown_luminosity_erg_s(0.0, e_rot, t_p)
    t_d = slsn_diffusion_time_days(
        params.m_ej_msun,
        params.v_ej_kms,
        params.kappa_cm2_g,
        beta=params.beta,
    )
    ratio = t_p / t_d
    t_peak, l_peak = slsn_peak_luminosity_and_time(e_rot, t_p, t_d, n_quad=n_quad)
    b15 = params.b14_gauss * 0.1
    e_mag = magnetar_magnetic_energy_erg(b15, radius_km=params.radius_km)
    flare_ratio = magnetar_flare_energy_budget_ratio(
        params.flare_energy_erg,
        b15,
        radius_km=params.radius_km,
    )
    regime = _classify_engine_regime(ratio)

    return MagnetarEngineSummary(
        rotational_energy_erg=e_rot,
        spindown_time_days=t_p,
        initial_spindown_luminosity_erg_s=l_p0,
        diffusion_time_days=t_d,
        spindown_to_diffusion_ratio=ratio,
        peak_time_days=t_peak,
        peak_bolometric_luminosity_erg_s=l_peak,
        magnetic_energy_erg=e_mag,
        flare_energy_budget_ratio=flare_ratio,
        regime=regime,
    )
