"""Pure-Python dark-energy CPL equation of state, deceleration, and pivot-redshift utilities.

Zero-dependency, offline utilities for dynamical dark energy in the
Chevallier-Polarski-Linder (CPL) parametrization without requiring ``astropy``
or ``scipy``:

- CPL dark-energy equation of state
  :math:`w(z) = w_0 + w_a \\frac{z}{1 + z} = w_0 + w_a (1 - a)`
  (Chevallier & Polarski 2001; Linder 2003).
- Exact analytical dark-energy density evolution
  :math:`f_{\\mathrm{DE}}(z) = \\rho_{\\mathrm{DE}}(z) / \\rho_{\\mathrm{DE}}(0)
  = (1 + z)^{3(1 + w_0 + w_a)} \\exp\\!\\left(-3 w_a \\frac{z}{1 + z}\\right)`.
- Dimensionless Friedmann Hubble parameter
  :math:`E(z) = H(z) / H_0 = \\sqrt{\\Omega_{m,0}(1 + z)^3 + \\Omega_{k,0}(1 + z)^2
  + \\Omega_{\\mathrm{DE},0} f_{\\mathrm{DE}}(z)}` with
  :math:`\\Omega_{k,0} = 1 - \\Omega_{m,0} - \\Omega_{\\mathrm{DE},0}`.
- Exact Friedmann deceleration parameter
  :math:`q(z) = \\frac{1}{2} \\Omega_m(z) + \\frac{1}{2}(1 + 3 w(z)) \\Omega_{\\mathrm{DE}}(z)`
  (Riess et al. 1998; Perlmutter et al. 1999).
- Exact analytical :math:`\\Lambda`CDM deceleration-to-acceleration transition
  redshift :math:`z_{\\mathrm{tr}} = (2 \\Omega_{\\Lambda,0} / \\Omega_{m,0})^{1/3} - 1`.
- Dark Energy Task Force (DETF) pivot scale factor and pivot redshift
  :math:`a_p = 1 + \\mathrm{Cov}(w_0, w_a) / \\sigma_{w_a}^2`,
  :math:`z_p = a_p^{-1} - 1` (Albrecht et al. 2006).
- Combined :class:`DarkEnergyState` snapshot at any redshift :math:`z \\ge 0`.

References
----------
- Riess, A. G., Filippenko, A. V., Challis, P., et al. (1998), AJ, 116, 1009
  (observational evidence from Type Ia supernovae for an accelerating universe
  and a cosmological constant, :math:`q_0 < 0`).
- Chevallier, M., & Polarski, D. (2001), IJMPD, 10, 213
  (accelerating universes with scaling dark matter; introduction of the
  :math:`w(z) = w_0 + w_a z / (1 + z)` parametrization).
- Linder, E. V. (2003), PRL, 90, 091301
  (exploring the expansion history of the universe; CPL equation-of-state
  parametrization :math:`w(a) = w_0 + w_a (1 - a)`).
- Albrecht, A., Bernstein, G., Cahn, R., et al. (2006), Report of the Dark
  Energy Task Force (DETF), arXiv:astro-ph/0609591
  (pivot scale factor :math:`a_p` and pivot redshift :math:`z_p` where
  :math:`w_p` and :math:`w_a` are uncorrelated).
- Planck Collaboration, Aghanim, N., Akrami, Y., et al. (2020), A&A, 641, A6,
  Table 2 (Planck 2018 TT,TE,EE+lowE+lensing+BAO flat :math:`\\Lambda`CDM
  cosmological parameters: :math:`\\Omega_{m,0} = 0.3111`,
  :math:`\\Omega_{\\Lambda,0} = 0.6889`).
- DESI Collaboration, Adame, A. G., Aguilar, J., et al. (2024), JCAP, 2025,
  021 / arXiv:2404.03002 (DESI 2024 VI: cosmological constraints from the
  measurements of baryon acoustic oscillations in the :math:`w_0 w_a`CDM model).
"""

from __future__ import annotations

import math
from dataclasses import dataclass
from typing import Any

__all__ = [
    "LCDM_W0",
    "LCDM_WA",
    "PLANCK18_OMEGA_DE0",
    "PLANCK18_OMEGA_M0",
    "DarkEnergyState",
    "cpl_dark_energy_density_factor",
    "cpl_hubble_ez",
    "cpl_w_of_z",
    "dark_energy_pivot_redshift",
    "dark_energy_state",
    "deceleration_parameter_q",
    "lcdm_acceleration_transition_redshift",
]

#: Planck 2018 total matter density parameter Omega_{m,0} (Planck Collaboration 2020, Table 2).
PLANCK18_OMEGA_M0: float = 0.3111

#: Planck 2018 flat-universe dark energy density parameter Omega_{DE,0} = 1 - Omega_{m,0}.
PLANCK18_OMEGA_DE0: float = 0.6889

#: Cosmological-constant (LambdaCDM) present-day equation-of-state parameter w_0 = -1.
LCDM_W0: float = -1.0

#: Cosmological-constant (LambdaCDM) equation-of-state evolution parameter w_a = 0.
LCDM_WA: float = 0.0


@dataclass(frozen=True)
class DarkEnergyState:
    """Instantaneous dark-energy and Friedmann expansion state at redshift :math:`z`.

    Attributes
    ----------
    redshift : float
        Cosmological redshift :math:`z \\ge 0`.
    scale_factor : float
        Cosmic scale factor :math:`a = (1 + z)^{-1} \\in (0, 1]`.
    w_z : float
        Dark-energy equation of state :math:`w(z) = w_0 + w_a z / (1 + z)`.
    density_factor : float
        Normalized dark-energy density evolution
        :math:`f_{\\mathrm{DE}}(z) = \\rho_{\\mathrm{DE}}(z) / \\rho_{\\mathrm{DE}}(0)`.
    hubble_ez : float
        Dimensionless Hubble expansion rate :math:`E(z) = H(z) / H_0`.
    omega_m_z : float
        Matter density parameter at redshift :math:`z`,
        :math:`\\Omega_m(z) = \\Omega_{m,0} (1 + z)^3 / E(z)^2`.
    omega_de_z : float
        Dark-energy density parameter at redshift :math:`z`,
        :math:`\\Omega_{\\mathrm{DE}}(z) = \\Omega_{\\mathrm{DE},0} f_{\\mathrm{DE}}(z) / E(z)^2`.
    omega_k_z : float
        Curvature density parameter at redshift :math:`z`,
        :math:`\\Omega_k(z) = \\Omega_{k,0} (1 + z)^2 / E(z)^2`.
    deceleration_q : float
        Dimensionless Friedmann deceleration parameter
        :math:`q(z) = \\frac{1}{2}\\Omega_m(z) + \\frac{1}{2}(1 + 3 w(z))\\Omega_{\\mathrm{DE}}(z)`.
    is_accelerating : bool
        ``True`` if cosmic expansion is accelerating at redshift :math:`z`
        (:math:`q(z) < 0`), ``False`` otherwise.
    """

    redshift: float
    scale_factor: float
    w_z: float
    density_factor: float
    hubble_ez: float
    omega_m_z: float
    omega_de_z: float
    omega_k_z: float
    deceleration_q: float
    is_accelerating: bool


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


def _ensure_finite_positive_result(value: float, label: str) -> float:
    if not math.isfinite(value) or value <= 0.0:
        raise ValueError(f"Computed {label} overflowed or underflowed to {value!r}")
    return value


def _ensure_finite_result(value: float, label: str) -> float:
    if not math.isfinite(value):
        raise ValueError(f"Computed {label} overflowed to {value!r}")
    return value


def _compute_expansion_components(
    redshift: float,
    omega_m0: float,
    omega_de0: float,
    w0: float,
    wa: float,
) -> tuple[float, float, float, float, float, float, float]:
    """Validate inputs and return ``(z, w_z, f_de, ez_sq, matter_term, de_term, curv_term)``."""
    z = _validate_non_negative(redshift, "redshift")
    om0 = _validate_positive(omega_m0, "omega_m0")
    ode0 = _validate_positive(omega_de0, "omega_de0")
    w0_f = _require_finite_float(w0, "w0")
    wa_f = _require_finite_float(wa, "wa")

    ok0 = 1.0 - om0 - ode0
    w_z = cpl_w_of_z(z, w0=w0_f, wa=wa_f)

    if z == 0.0:
        return z, w_z, 1.0, 1.0, om0, ode0, ok0

    f_de = cpl_dark_energy_density_factor(z, w0=w0_f, wa=wa_f)
    one_plus_z = 1.0 + z
    try:
        one_plus_z_sq = one_plus_z * one_plus_z
        one_plus_z_cu = one_plus_z_sq * one_plus_z
    except OverflowError as exc:
        raise ValueError(f"Redshift {z!r} overflowed (1 + z)^3") from exc

    matter_term = om0 * one_plus_z_cu
    curv_term = ok0 * one_plus_z_sq
    de_term = ode0 * f_de
    ez_sq = matter_term + curv_term + de_term

    if not math.isfinite(ez_sq):
        raise ValueError(f"Computed E(z)^2 overflowed at redshift {z!r}")
    if ez_sq <= 0.0:
        raise ValueError(
            f"Friedmann E(z)^2 must be strictly positive at redshift {z!r}, got {ez_sq!r} "
            "(non-physical or bouncing cosmology)"
        )

    return z, w_z, f_de, ez_sq, matter_term, de_term, curv_term


def cpl_w_of_z(
    redshift: float,
    *,
    w0: float = LCDM_W0,
    wa: float = LCDM_WA,
) -> float:
    """Evaluate the Chevallier-Polarski-Linder (CPL) dark-energy equation of state.

    Computes

    .. math::

        w(z) = w_0 + w_a \\frac{z}{1 + z} = w_0 + w_a (1 - a),

    where :math:`a = (1 + z)^{-1}` is the cosmic scale factor
    (Chevallier & Polarski 2001; Linder 2003). The function returns ``w0``
    identically at :math:`z = 0` (and for all :math:`z \\ge 0` when
    :math:`w_a = 0`, including :math:`w(z) = -1` for :math:`\\Lambda`CDM), and
    asymptotically approaches :math:`w_0 + w_a` as :math:`z \\to \\infty`.

    Parameters
    ----------
    redshift : float
        Cosmological redshift :math:`z \\ge 0`.
    w0 : float, optional
        Present-day (:math:`z = 0`) dark-energy equation-of-state parameter
        :math:`w_0`. Default is ``-1.0`` (:math:`\\Lambda`CDM).
    wa : float, optional
        Equation-of-state evolution parameter :math:`w_a = -\\mathrm{d}w/\\mathrm{d}a`.
        Default is ``0.0`` (:math:`\\Lambda`CDM).

    Returns
    -------
    float
        Dark-energy equation of state :math:`w(z)`.

    Raises
    ------
    ValueError
        If ``redshift`` is negative or non-finite, if ``w0`` or ``wa`` is
        non-finite, if any argument is boolean, or if the result overflows.
    """
    z = _validate_non_negative(redshift, "redshift")
    w0_f = _require_finite_float(w0, "w0")
    wa_f = _require_finite_float(wa, "wa")

    if z == 0.0 or wa_f == 0.0:
        return w0_f

    result = w0_f + wa_f * (z / (1.0 + z))
    return _ensure_finite_result(result, "w(z)")


def cpl_dark_energy_density_factor(
    redshift: float,
    *,
    w0: float = LCDM_W0,
    wa: float = LCDM_WA,
) -> float:
    """Compute the analytical CPL dark-energy density evolution factor :math:`f_{\\mathrm{DE}}(z)`.

    Integrates the fluid continuity equation
    :math:`\\mathrm{d}\\ln\\rho_{\\mathrm{DE}} / \\mathrm{d}\\ln(1 + z) = 3(1 + w(z))`
    for the CPL equation of state :math:`w(z) = w_0 + w_a z / (1 + z)` to obtain
    the exact closed-form density ratio (Chevallier & Polarski 2001; Linder 2003):

    .. math::

        f_{\\mathrm{DE}}(z)
        \\equiv \\frac{\\rho_{\\mathrm{DE}}(z)}{\\rho_{\\mathrm{DE}}(0)}
        = (1 + z)^{3(1 + w_0 + w_a)} \\exp\\!\\left(-3 w_a \\frac{z}{1 + z}\\right).

    Evaluated in log-space using :func:`math.log1p` for numerical stability at
    small and large redshifts. Returns ``1.0`` identically at :math:`z = 0` and
    for all :math:`z \\ge 0` in :math:`\\Lambda`CDM (:math:`w_0 = -1, w_a = 0`).

    Parameters
    ----------
    redshift : float
        Cosmological redshift :math:`z \\ge 0`.
    w0 : float, optional
        Present-day dark-energy equation-of-state parameter :math:`w_0`.
        Default is ``-1.0``.
    wa : float, optional
        Equation-of-state evolution parameter :math:`w_a`. Default is ``0.0``.

    Returns
    -------
    float
        Strictly positive density evolution factor :math:`f_{\\mathrm{DE}}(z)`.

    Raises
    ------
    ValueError
        If ``redshift < 0``, any argument is non-finite or boolean, or the
        exponential overflows/underflows double precision.
    """
    z = _validate_non_negative(redshift, "redshift")
    w0_f = _require_finite_float(w0, "w0")
    wa_f = _require_finite_float(wa, "wa")

    if z == 0.0 or (w0_f == -1.0 and wa_f == 0.0):
        return 1.0

    log_f = 3.0 * (1.0 + w0_f + wa_f) * math.log1p(z) - 3.0 * wa_f * (z / (1.0 + z))
    if not math.isfinite(log_f):
        raise ValueError(f"Computed ln(f_DE(z)) is non-finite at redshift {z!r}")

    try:
        value = math.exp(log_f)
    except OverflowError as exc:
        raise ValueError(f"Computed f_DE(z) overflowed at redshift {z!r}") from exc

    return _ensure_finite_positive_result(value, "f_DE(z)")


def cpl_hubble_ez(
    redshift: float,
    *,
    omega_m0: float = PLANCK18_OMEGA_M0,
    omega_de0: float = PLANCK18_OMEGA_DE0,
    w0: float = LCDM_W0,
    wa: float = LCDM_WA,
) -> float:
    """Compute the dimensionless Friedmann Hubble parameter :math:`E(z) = H(z) / H_0`.

    Evaluates the late-time (matter + curvature + CPL dark energy) Friedmann
    equation (Planck Collaboration 2020; DESI Collaboration 2024):

    .. math::

        E(z) = \\sqrt{
            \\Omega_{m,0} (1 + z)^3
            + \\Omega_{k,0} (1 + z)^2
            + \\Omega_{\\mathrm{DE},0} f_{\\mathrm{DE}}(z)
        },

    where :math:`\\Omega_{k,0} = 1 - \\Omega_{m,0} - \\Omega_{\\mathrm{DE},0}`.
    Returns ``1.0`` identically at :math:`z = 0`.

    Parameters
    ----------
    redshift : float
        Cosmological redshift :math:`z \\ge 0`.
    omega_m0 : float, optional
        Present-day matter density parameter :math:`\\Omega_{m,0} > 0`.
        Default is ``0.3111`` (Planck Collaboration 2020, Table 2).
    omega_de0 : float, optional
        Present-day dark-energy density parameter :math:`\\Omega_{\\mathrm{DE},0} > 0`.
        Default is ``0.6889`` (flat Planck 2018 cosmology).
    w0 : float, optional
        Present-day dark-energy equation-of-state parameter :math:`w_0`.
        Default is ``-1.0``.
    wa : float, optional
        Equation-of-state evolution parameter :math:`w_a`. Default is ``0.0``.

    Returns
    -------
    float
        Dimensionless Hubble parameter :math:`E(z) > 0`.

    Raises
    ------
    ValueError
        If ``redshift < 0``, ``omega_m0 <= 0``, ``omega_de0 <= 0``, any input
        is non-finite or boolean, or :math:`E(z)^2 \\le 0` (e.g. a bouncing
        closed cosmology).
    """
    z, _w_z, _f_de, ez_sq, _m, _de, _k = _compute_expansion_components(
        redshift, omega_m0, omega_de0, w0, wa
    )
    if z == 0.0:
        return 1.0
    return _ensure_finite_positive_result(math.sqrt(ez_sq), "E(z)")


def deceleration_parameter_q(
    redshift: float,
    *,
    omega_m0: float = PLANCK18_OMEGA_M0,
    omega_de0: float = PLANCK18_OMEGA_DE0,
    w0: float = LCDM_W0,
    wa: float = LCDM_WA,
) -> float:
    """Compute the exact Friedmann deceleration parameter :math:`q(z)`.

    From the Friedmann acceleration equation (neglecting radiation at late
    times; Riess et al. 1998; Linder 2003):

    .. math::

        q(z) \\equiv -\\frac{\\ddot{a} a}{\\dot{a}^2}
        = \\frac{1}{2} \\Omega_m(z) + \\frac{1}{2}\\bigl(1 + 3 w(z)\\bigr) \\Omega_{\\mathrm{DE}}(z),

    where :math:`\\Omega_m(z) = \\Omega_{m,0}(1 + z)^3 / E(z)^2` and
    :math:`\\Omega_{\\mathrm{DE}}(z) = \\Omega_{\\mathrm{DE},0} f_{\\mathrm{DE}}(z) / E(z)^2`.
    Spatial curvature has effective :math:`w_k = -1/3` and therefore enters
    only through :math:`E(z)^2` in the denominators.

    For Planck 2018 flat :math:`\\Lambda`CDM (:math:`\\Omega_{m,0} = 0.3111`,
    :math:`\\Omega_{\\Lambda,0} = 0.6889`), :math:`q(0) = \\frac{1}{2}\\Omega_{m,0}
    - \\Omega_{\\Lambda,0} = -0.53335 < 0` (accelerating today), while
    :math:`q(z \\gg 1) \\to +0.5` (Einstein-de Sitter matter-dominated
    deceleration).

    Parameters
    ----------
    redshift : float
        Cosmological redshift :math:`z \\ge 0`.
    omega_m0 : float, optional
        Present-day matter density parameter :math:`\\Omega_{m,0} > 0`.
        Default is ``0.3111``.
    omega_de0 : float, optional
        Present-day dark-energy density parameter :math:`\\Omega_{\\mathrm{DE},0} > 0`.
        Default is ``0.6889``.
    w0 : float, optional
        Present-day dark-energy equation-of-state parameter :math:`w_0`.
        Default is ``-1.0``.
    wa : float, optional
        Equation-of-state evolution parameter :math:`w_a`. Default is ``0.0``.

    Returns
    -------
    float
        Deceleration parameter :math:`q(z)` (negative for accelerating
        expansion, positive for decelerating expansion).

    Raises
    ------
    ValueError
        If ``redshift < 0``, ``omega_m0 <= 0``, ``omega_de0 <= 0``, any input
        is non-finite or boolean, or :math:`E(z)^2 \\le 0`.
    """
    _z, w_z, _f_de, ez_sq, matter_term, de_term, _curv_term = _compute_expansion_components(
        redshift, omega_m0, omega_de0, w0, wa
    )
    omega_m_z = matter_term / ez_sq
    omega_de_z = de_term / ez_sq
    q_val = 0.5 * omega_m_z + 0.5 * (1.0 + 3.0 * w_z) * omega_de_z
    return _ensure_finite_result(q_val, "q(z)")


def lcdm_acceleration_transition_redshift(
    *,
    omega_m0: float = PLANCK18_OMEGA_M0,
    omega_lambda0: float = PLANCK18_OMEGA_DE0,
) -> float:
    """Compute the exact :math:`\\Lambda`CDM deceleration-to-acceleration transition redshift.

    Solves :math:`q(z_{\\mathrm{tr}}) = 0` for a cosmological constant
    (:math:`w_0 = -1, w_a = 0`), where matter deceleration balances dark-energy
    acceleration (:math:`\\frac{1}{2}\\Omega_{m,0}(1 + z_{\\mathrm{tr}})^3
    = \\Omega_{\\Lambda,0}`):

    .. math::

        z_{\\mathrm{tr}} = \\left(\\frac{2 \\Omega_{\\Lambda,0}}{\\Omega_{m,0}}\\right)^{1/3} - 1.

    For Planck 2018 flat :math:`\\Lambda`CDM (:math:`\\Omega_{m,0} = 0.3111`,
    :math:`\\Omega_{\\Lambda,0} = 0.6889`; Planck Collaboration 2020),
    :math:`z_{\\mathrm{tr}} \\approx 0.6422`. Note that
    :math:`z_{\\mathrm{tr}} > 0` when :math:`2\\Omega_{\\Lambda,0} > \\Omega_{m,0}`
    (past transition), :math:`z_{\\mathrm{tr}} = 0` when
    :math:`2\\Omega_{\\Lambda,0} = \\Omega_{m,0}`, and
    :math:`z_{\\mathrm{tr}} \\in (-1, 0)` when :math:`2\\Omega_{\\Lambda,0} < \\Omega_{m,0}`
    (transition lies in the future).

    Parameters
    ----------
    omega_m0 : float, optional
        Present-day matter density parameter :math:`\\Omega_{m,0} > 0`.
        Default is ``0.3111``.
    omega_lambda0 : float, optional
        Present-day cosmological-constant density parameter
        :math:`\\Omega_{\\Lambda,0} > 0`. Default is ``0.6889``.

    Returns
    -------
    float
        Exact transition redshift :math:`z_{\\mathrm{tr}} > -1`.

    Raises
    ------
    ValueError
        If ``omega_m0 <= 0``, ``omega_lambda0 <= 0``, or either argument is
        non-finite or boolean.
    """
    om0 = _validate_positive(omega_m0, "omega_m0")
    ol0 = _validate_positive(omega_lambda0, "omega_lambda0")

    ratio = _ensure_finite_positive_result(2.0 * ol0 / om0, "2 * omega_lambda0 / omega_m0")
    z_tr = (ratio ** (1.0 / 3.0)) - 1.0
    return _ensure_finite_result(z_tr, "z_tr")


def dark_energy_pivot_redshift(
    sigma_w0_wa_cov: float,
    sigma_wa_sq: float,
) -> float:
    """Compute the DETF dark-energy pivot redshift :math:`z_p` from :math:`(w_0, w_a)` covariance.

    In the Dark Energy Task Force (DETF) formalism (Albrecht et al. 2006;
    DESI Collaboration 2024), reparametrizing the CPL equation of state around
    the pivot scale factor :math:`a_p` as :math:`w(a) = w_p + (a_p - a) w_a`
    decorrelates the uncertainties on :math:`w_p` and :math:`w_a` when

    .. math::

        a_p = 1 + \\frac{\\mathrm{Cov}(w_0, w_a)}{\\sigma_{w_a}^2},
        \\qquad
        z_p = \\frac{1}{a_p} - 1.

    Parameters
    ----------
    sigma_w0_wa_cov : float
        Posterior covariance :math:`\\mathrm{Cov}(w_0, w_a)` between
        :math:`w_0` and :math:`w_a`. Typical cosmological datasets exhibit
        anti-correlation (:math:`\\mathrm{Cov}(w_0, w_a) < 0`), yielding
        :math:`0 < a_p < 1` and :math:`z_p > 0`.
    sigma_wa_sq : float
        Posterior variance :math:`\\sigma_{w_a}^2 > 0` of :math:`w_a`.

    Returns
    -------
    float
        Pivot redshift :math:`z_p \\ge 0`.

    Raises
    ------
    ValueError
        If ``sigma_wa_sq <= 0``, either argument is non-finite or boolean, or
        the resulting pivot scale factor violates :math:`0 < a_p \\le 1`.
    """
    cov = _require_finite_float(sigma_w0_wa_cov, "sigma_w0_wa_cov")
    var_wa = _validate_positive(sigma_wa_sq, "sigma_wa_sq")

    a_p = 1.0 + cov / var_wa
    if not math.isfinite(a_p) or a_p <= 0.0 or a_p > 1.0:
        raise ValueError(
            "Pivot scale factor a_p = 1 + sigma_w0_wa_cov / sigma_wa_sq must satisfy "
            f"0 < a_p <= 1, got {a_p!r}"
        )

    if a_p == 1.0:
        return 0.0

    z_p = (1.0 / a_p) - 1.0
    return _ensure_finite_result(z_p, "z_p")


def dark_energy_state(
    redshift: float,
    *,
    omega_m0: float = PLANCK18_OMEGA_M0,
    omega_de0: float = PLANCK18_OMEGA_DE0,
    w0: float = LCDM_W0,
    wa: float = LCDM_WA,
) -> DarkEnergyState:
    """Compute a complete :class:`DarkEnergyState` snapshot at redshift :math:`z`.

    Bundles the CPL equation of state :math:`w(z)`, normalized dark-energy
    density factor :math:`f_{\\mathrm{DE}}(z)`, dimensionless Hubble rate
    :math:`E(z)`, evolving density parameters
    :math:`(\\Omega_m(z), \\Omega_{\\mathrm{DE}}(z), \\Omega_k(z))`, and
    deceleration parameter :math:`q(z)` into an immutable record.

    Parameters
    ----------
    redshift : float
        Cosmological redshift :math:`z \\ge 0`.
    omega_m0 : float, optional
        Present-day matter density parameter :math:`\\Omega_{m,0} > 0`.
        Default is ``0.3111``.
    omega_de0 : float, optional
        Present-day dark-energy density parameter :math:`\\Omega_{\\mathrm{DE},0} > 0`.
        Default is ``0.6889``.
    w0 : float, optional
        Present-day dark-energy equation-of-state parameter :math:`w_0`.
        Default is ``-1.0``.
    wa : float, optional
        Equation-of-state evolution parameter :math:`w_a`. Default is ``0.0``.

    Returns
    -------
    DarkEnergyState
        Frozen snapshot of dark-energy and expansion-history quantities at
        ``redshift``.

    Raises
    ------
    ValueError
        If any input violates its physical domain or :math:`E(z)^2 \\le 0`.
    """
    z, w_z, f_de, ez_sq, matter_term, de_term, curv_term = _compute_expansion_components(
        redshift, omega_m0, omega_de0, w0, wa
    )
    ez = 1.0 if z == 0.0 else _ensure_finite_positive_result(math.sqrt(ez_sq), "E(z)")
    omega_m_z = matter_term / ez_sq
    omega_de_z = de_term / ez_sq
    omega_k_z = curv_term / ez_sq
    q_val = _ensure_finite_result(
        0.5 * omega_m_z + 0.5 * (1.0 + 3.0 * w_z) * omega_de_z,
        "q(z)",
    )
    return DarkEnergyState(
        redshift=z,
        scale_factor=1.0 / (1.0 + z),
        w_z=w_z,
        density_factor=f_de,
        hubble_ez=ez,
        omega_m_z=omega_m_z,
        omega_de_z=omega_de_z,
        omega_k_z=omega_k_z,
        deceleration_q=q_val,
        is_accelerating=q_val < 0.0,
    )
