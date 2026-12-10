"""Pure-Python linear cosmological perturbation theory utilities.

Zero-dependency, offline utilities for computing evolving matter and dark-energy
density parameters, the Carroll, Press & Turner (1992) linear growth suppression
factor and normalized growth factor :math:`D(z)`, the Linder (2005) logarithmic
growth rate :math:`f(z) \\approx \\Omega_m(z)^\\gamma`, the redshift-space
distortion observable :math:`f\\sigma_8(z)`, the Eisenstein & Hu (1998)
matter-radiation equality epoch :math:`(z_{\\mathrm{eq}}, k_{\\mathrm{eq}})`,
and the Bardeen, Bond, Kaiser & Szalay (1986; BBKS) cold dark matter transfer
function :math:`T(q)` without requiring ``astropy`` or ``scipy``.

Default cosmological parameters follow Planck Collaboration (2020; TT,TE,EE +
lowE + lensing + BAO) and the COBE/FIRAS CMB monopole temperature
:math:`T_{\\mathrm{CMB},0} = 2.72548\\,\\mathrm{K}` (Fixsen 2009).

References
----------
- Bardeen, J. M., Bond, J. R., Kaiser, N., & Szalay, A. S. (1986), ApJ, 304, 15
  (BBKS cold dark matter transfer function, Eq. G3).
- Carroll, S. M., Press, W. H., & Turner, E. L. (1992), ARA&A, 30, 499
  (linear growth suppression factor :math:`g(\\Omega_m, \\Omega_\\Lambda)`, Eq. 29).
- Eisenstein, D. J., & Hu, W. (1998), ApJ, 496, 605 (matter-radiation equality
  redshift :math:`z_{\\mathrm{eq}}` and horizon wavevector :math:`k_{\\mathrm{eq}}`,
  Eqs. 2 & 3).
- Linder, E. V. (2005), Phys. Rev. D, 72, 043529 (growth index parameterization
  :math:`f(z) \\approx \\Omega_m(z)^\\gamma` with :math:`\\gamma \\approx 0.545`
  for flat :math:`\\Lambda`CDM).
- Fixsen, D. J. (2009), ApJ, 707, 916 (CMB monopole temperature
  :math:`T_{\\mathrm{CMB},0} = 2.72548 \\pm 0.00057\\,\\mathrm{K}`).
- Planck Collaboration et al. (2020), A&A, 641, A6 (Planck 2018 cosmological
  parameters, Table 2: TT,TE,EE+lowE+lensing+BAO).
"""

from __future__ import annotations

import math
from dataclasses import dataclass
from typing import Any

__all__ = [
    "DEFAULT_T_CMB0_K",
    "LINDER05_GAMMA_LCDM",
    "PLANCK18_OMEGA_LAMBDA0",
    "PLANCK18_OMEGA_M0",
    "PLANCK18_OMEGA_M_H2",
    "PLANCK18_SIGMA8_0",
    "GrowthSnapshot",
    "MatterRadiationEquality",
    "bbks86_transfer_function",
    "carroll92_growth_suppression_g",
    "fsigma8_at_z",
    "linear_growth_factor_d",
    "linear_growth_snapshot",
    "linder05_growth_rate_f",
    "matter_radiation_equality",
    "matter_radiation_equality_summary",
    "omega_lambda_at_z",
    "omega_m_at_z",
]

#: Planck 2018 present-day matter density parameter (TT,TE,EE+lowE+lensing+BAO).
PLANCK18_OMEGA_M0: float = 0.3111

#: Planck 2018 present-day dark-energy density parameter (flat LambdaCDM).
PLANCK18_OMEGA_LAMBDA0: float = 0.6889

#: Planck 2018 present-day linear matter fluctuation amplitude on 8 h^-1 Mpc scales.
PLANCK18_SIGMA8_0: float = 0.8102

#: Planck 2018 physical matter density Omega_m * h^2 (TT,TE,EE+lowE+lensing+BAO).
PLANCK18_OMEGA_M_H2: float = 0.1424

#: COBE/FIRAS CMB monopole temperature at z = 0 [K] (Fixsen 2009).
DEFAULT_T_CMB0_K: float = 2.72548

#: Linder (2005) growth index gamma for flat LambdaCDM (d ln D / d ln a ~ Omega_m^gamma).
LINDER05_GAMMA_LCDM: float = 0.545

_BBKS_SMALL_Q_THRESHOLD: float = 1.0e-7
_BBKS_LARGE_Q_THRESHOLD: float = 1.0e50


@dataclass(frozen=True)
class GrowthSnapshot:
    """Linear perturbation growth observables at a single redshift.

    Attributes
    ----------
    redshift : float
        Cosmological redshift :math:`z \\ge 0`.
    omega_m : float
        Evolving matter density parameter :math:`\\Omega_m(z)`.
    omega_lambda : float
        Evolving dark-energy density parameter :math:`\\Omega_\\Lambda(z)`.
    growth_suppression_g : float
        Carroll, Press & Turner (1992) growth suppression factor
        :math:`g(\\Omega_m(z), \\Omega_\\Lambda(z))`.
    linear_growth_factor_d : float
        Normalized linear growth factor :math:`D(z)` with :math:`D(0) = 1`.
    growth_rate_f : float
        Linder (2005) logarithmic growth rate :math:`f(z) = \\Omega_m(z)^\\gamma`.
    sigma8 : float
        Linear matter fluctuation amplitude :math:`\\sigma_8(z) = \\sigma_8(0) D(z)`.
    fsigma8 : float
        Redshift-space distortion observable :math:`f\\sigma_8(z) = f(z)\\sigma_8(z)`.
    """

    redshift: float
    omega_m: float
    omega_lambda: float
    growth_suppression_g: float
    linear_growth_factor_d: float
    growth_rate_f: float
    sigma8: float
    fsigma8: float


@dataclass(frozen=True)
class MatterRadiationEquality:
    """Matter-radiation equality epoch parameters (Eisenstein & Hu 1998).

    Attributes
    ----------
    omega_m_h2 : float
        Physical matter density :math:`\\Omega_m h^2`.
    t_cmb0_k : float
        Present-day CMB monopole temperature :math:`T_{\\mathrm{CMB},0}` in K.
    theta_27 : float
        Normalized CMB temperature :math:`\\Theta_{2.7} = T_{\\mathrm{CMB},0} / 2.7\\,\\mathrm{K}`.
    z_eq : float
        Matter-radiation equality redshift :math:`z_{\\mathrm{eq}}`.
    k_eq_mpc_inv : float
        Comoving horizon wavevector at equality :math:`k_{\\mathrm{eq}}` in
        :math:`\\mathrm{Mpc}^{-1}`.
    """

    omega_m_h2: float
    t_cmb0_k: float
    theta_27: float
    z_eq: float
    k_eq_mpc_inv: float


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


def _omega_components_at_z(
    redshift: float,
    omega_m0: float,
    omega_lambda0: float,
) -> tuple[float, float]:
    """Return ``(Omega_m(z), Omega_Lambda(z))`` with overflow-safe scaling."""
    z = _validate_non_negative(redshift, "redshift")
    om0 = _validate_positive(omega_m0, "omega_m0")
    ol0 = _require_finite_float(omega_lambda0, "omega_lambda0")

    if z == 0.0:
        return (om0, ol0)

    omega_k0 = 1.0 - om0 - ol0
    one_plus_z = 1.0 + z
    inv_one_plus_z = 1.0 / one_plus_z
    inv_cube = inv_one_plus_z * inv_one_plus_z * inv_one_plus_z

    # Divide numerator and denominator of E(z)^2 by (1 + z)^3 to prevent
    # floating-point overflow at arbitrarily large redshift.
    scaled_e_sq = om0 + omega_k0 * inv_one_plus_z + ol0 * inv_cube
    if scaled_e_sq <= 0.0 or not math.isfinite(scaled_e_sq):
        raise ValueError(
            "E(z)^2 must be strictly positive for the requested cosmology and redshift "
            f"(z={z!r}, omega_m0={om0!r}, omega_lambda0={ol0!r})"
        )

    om_z = om0 / scaled_e_sq
    ol_z = (ol0 * inv_cube) / scaled_e_sq
    return (om_z, ol_z)


def omega_m_at_z(
    redshift: float,
    *,
    omega_m0: float = PLANCK18_OMEGA_M0,
    omega_lambda0: float = PLANCK18_OMEGA_LAMBDA0,
) -> float:
    """Compute the evolving matter density parameter :math:`\\Omega_m(z)`.

    Evaluates

    .. math::
        \\Omega_m(z) =
        \\frac{\\Omega_{m,0} (1 + z)^3}
             {\\Omega_{m,0} (1 + z)^3 + \\Omega_{\\Lambda,0}
              + (1 - \\Omega_{m,0} - \\Omega_{\\Lambda,0})(1 + z)^2}

    which equals ``omega_m0`` identically at :math:`z = 0` and approaches
    ``1.0`` in the high-redshift matter-dominated limit.

    Parameters
    ----------
    redshift : float
        Cosmological redshift :math:`z \\ge 0`.
    omega_m0 : float, optional
        Present-day matter density parameter :math:`\\Omega_{m,0} > 0`.
        Defaults to Planck 2018 (``0.3111``).
    omega_lambda0 : float, optional
        Present-day dark-energy density parameter :math:`\\Omega_{\\Lambda,0}`.
        Defaults to Planck 2018 (``0.6889``).

    Returns
    -------
    float
        Matter density parameter :math:`\\Omega_m(z)`.
    """
    om_z, _ = _omega_components_at_z(redshift, omega_m0, omega_lambda0)
    return om_z


def omega_lambda_at_z(
    redshift: float,
    *,
    omega_m0: float = PLANCK18_OMEGA_M0,
    omega_lambda0: float = PLANCK18_OMEGA_LAMBDA0,
) -> float:
    """Compute the evolving dark-energy density parameter :math:`\\Omega_\\Lambda(z)`.

    Evaluates

    .. math::
        \\Omega_\\Lambda(z) =
        \\frac{\\Omega_{\\Lambda,0}}
             {\\Omega_{m,0} (1 + z)^3 + \\Omega_{\\Lambda,0}
              + (1 - \\Omega_{m,0} - \\Omega_{\\Lambda,0})(1 + z)^2}

    Parameters
    ----------
    redshift : float
        Cosmological redshift :math:`z \\ge 0`.
    omega_m0 : float, optional
        Present-day matter density parameter :math:`\\Omega_{m,0} > 0`.
        Defaults to Planck 2018 (``0.3111``).
    omega_lambda0 : float, optional
        Present-day dark-energy density parameter :math:`\\Omega_{\\Lambda,0}`.
        Defaults to Planck 2018 (``0.6889``).

    Returns
    -------
    float
        Dark-energy density parameter :math:`\\Omega_\\Lambda(z)`.
    """
    _, ol_z = _omega_components_at_z(redshift, omega_m0, omega_lambda0)
    return ol_z


def carroll92_growth_suppression_g(omega_m: float, omega_lambda: float) -> float:
    """Compute the Carroll, Press & Turner (1992) growth suppression factor.

    Evaluates the analytic fitting formula (Carroll, Press & Turner 1992,
    ARA&A 30, 499, Eq. 29):

    .. math::
        g(\\Omega_m, \\Omega_\\Lambda) =
        \\frac{5}{2} \\Omega_m
        \\left[
            \\Omega_m^{4/7} - \\Omega_\\Lambda
            + \\left(1 + \\frac{\\Omega_m}{2}\\right)
              \\left(1 + \\frac{\\Omega_\\Lambda}{70}\\right)
        \\right]^{-1}

    For an Einstein-de Sitter universe (:math:`\\Omega_m = 1, \\Omega_\\Lambda = 0`),
    :math:`g(1, 0) = 1.0` identically.

    Parameters
    ----------
    omega_m : float
        Matter density parameter :math:`\\Omega_m > 0`.
    omega_lambda : float
        Dark-energy density parameter :math:`\\Omega_\\Lambda`.

    Returns
    -------
    float
        Dimensionless growth suppression factor :math:`g(\\Omega_m, \\Omega_\\Lambda)`.
    """
    om = _validate_positive(omega_m, "omega_m")
    ol = _require_finite_float(omega_lambda, "omega_lambda")

    denom = math.pow(om, 4.0 / 7.0) - ol + (1.0 + 0.5 * om) * (1.0 + ol / 70.0)
    if denom <= 0.0 or not math.isfinite(denom):
        raise ValueError(
            f"Carroll+92 growth suppression denominator must be strictly positive (omega_m={om!r}, omega_lambda={ol!r})"
        )
    return 2.5 * om / denom


def linear_growth_factor_d(
    redshift: float,
    *,
    omega_m0: float = PLANCK18_OMEGA_M0,
    omega_lambda0: float = PLANCK18_OMEGA_LAMBDA0,
) -> float:
    """Compute the normalized linear growth factor :math:`D(z)`.

    Uses the Carroll, Press & Turner (1992) growth suppression approximation:

    .. math::
        D(z) = \\frac{g(\\Omega_m(z), \\Omega_\\Lambda(z))}
                    {g(\\Omega_{m,0}, \\Omega_{\\Lambda,0}) \\, (1 + z)}

    normalized such that :math:`D(0) = 1.0`. For an Einstein-de Sitter universe
    (:math:`\\Omega_{m,0} = 1, \\Omega_{\\Lambda,0} = 0`), :math:`D(z) = 1/(1 + z)`
    identically.

    Parameters
    ----------
    redshift : float
        Cosmological redshift :math:`z \\ge 0`.
    omega_m0 : float, optional
        Present-day matter density parameter :math:`\\Omega_{m,0} > 0`.
        Defaults to Planck 2018 (``0.3111``).
    omega_lambda0 : float, optional
        Present-day dark-energy density parameter :math:`\\Omega_{\\Lambda,0}`.
        Defaults to Planck 2018 (``0.6889``).

    Returns
    -------
    float
        Normalized linear growth factor :math:`D(z)`.
    """
    z = _validate_non_negative(redshift, "redshift")
    om0 = _validate_positive(omega_m0, "omega_m0")
    ol0 = _require_finite_float(omega_lambda0, "omega_lambda0")

    g0 = carroll92_growth_suppression_g(om0, ol0)
    if z == 0.0:
        return 1.0

    om_z, ol_z = _omega_components_at_z(z, om0, ol0)
    g_z = carroll92_growth_suppression_g(om_z, ol_z)
    return g_z / (g0 * (1.0 + z))


def linder05_growth_rate_f(
    redshift: float,
    *,
    omega_m0: float = PLANCK18_OMEGA_M0,
    omega_lambda0: float = PLANCK18_OMEGA_LAMBDA0,
    gamma_growth: float = LINDER05_GAMMA_LCDM,
) -> float:
    """Compute the Linder (2005) logarithmic linear growth rate :math:`f(z)`.

    Evaluates the growth-index parameterization (Linder 2005, Phys. Rev. D 72,
    043529):

    .. math::
        f(z) = \\frac{\\mathrm{d}\\ln D}{\\mathrm{d}\\ln a}
             \\approx \\Omega_m(z)^\\gamma

    with :math:`\\gamma = 0.545` for flat :math:`\\Lambda`CDM.

    Parameters
    ----------
    redshift : float
        Cosmological redshift :math:`z \\ge 0`.
    omega_m0 : float, optional
        Present-day matter density parameter :math:`\\Omega_{m,0} > 0`.
        Defaults to Planck 2018 (``0.3111``).
    omega_lambda0 : float, optional
        Present-day dark-energy density parameter :math:`\\Omega_{\\Lambda,0}`.
        Defaults to Planck 2018 (``0.6889``).
    gamma_growth : float, optional
        Growth index :math:`\\gamma > 0`. Defaults to ``0.545``.

    Returns
    -------
    float
        Logarithmic linear growth rate :math:`f(z)`.
    """
    gamma = _validate_positive(gamma_growth, "gamma_growth")
    om_z = omega_m_at_z(redshift, omega_m0=omega_m0, omega_lambda0=omega_lambda0)
    return math.pow(om_z, gamma)


def fsigma8_at_z(
    redshift: float,
    *,
    sigma8_0: float = PLANCK18_SIGMA8_0,
    omega_m0: float = PLANCK18_OMEGA_M0,
    omega_lambda0: float = PLANCK18_OMEGA_LAMBDA0,
    gamma_growth: float = LINDER05_GAMMA_LCDM,
) -> float:
    """Compute the redshift-space distortion observable :math:`f\\sigma_8(z)`.

    Evaluates

    .. math::
        f\\sigma_8(z) = f(z) \\, \\sigma_8(0) \\, D(z)

    combining the Linder (2005) growth rate :math:`f(z)` and the Carroll, Press
    & Turner (1992) normalized linear growth factor :math:`D(z)`.

    Parameters
    ----------
    redshift : float
        Cosmological redshift :math:`z \\ge 0`.
    sigma8_0 : float, optional
        Present-day linear matter fluctuation amplitude :math:`\\sigma_8(0) > 0`.
        Defaults to Planck 2018 (``0.8102``).
    omega_m0 : float, optional
        Present-day matter density parameter :math:`\\Omega_{m,0} > 0`.
        Defaults to Planck 2018 (``0.3111``).
    omega_lambda0 : float, optional
        Present-day dark-energy density parameter :math:`\\Omega_{\\Lambda,0}`.
        Defaults to Planck 2018 (``0.6889``).
    gamma_growth : float, optional
        Growth index :math:`\\gamma > 0`. Defaults to ``0.545``.

    Returns
    -------
    float
        Linear growth rate observable :math:`f\\sigma_8(z)`.
    """
    s8_0 = _validate_positive(sigma8_0, "sigma8_0")
    f_z = linder05_growth_rate_f(
        redshift,
        omega_m0=omega_m0,
        omega_lambda0=omega_lambda0,
        gamma_growth=gamma_growth,
    )
    d_z = linear_growth_factor_d(
        redshift,
        omega_m0=omega_m0,
        omega_lambda0=omega_lambda0,
    )
    return f_z * s8_0 * d_z


def linear_growth_snapshot(
    redshift: float,
    *,
    sigma8_0: float = PLANCK18_SIGMA8_0,
    omega_m0: float = PLANCK18_OMEGA_M0,
    omega_lambda0: float = PLANCK18_OMEGA_LAMBDA0,
    gamma_growth: float = LINDER05_GAMMA_LCDM,
) -> GrowthSnapshot:
    """Compute a complete :class:`GrowthSnapshot` at ``redshift``.

    Parameters
    ----------
    redshift : float
        Cosmological redshift :math:`z \\ge 0`.
    sigma8_0 : float, optional
        Present-day linear matter fluctuation amplitude :math:`\\sigma_8(0) > 0`.
        Defaults to Planck 2018 (``0.8102``).
    omega_m0 : float, optional
        Present-day matter density parameter :math:`\\Omega_{m,0} > 0`.
        Defaults to Planck 2018 (``0.3111``).
    omega_lambda0 : float, optional
        Present-day dark-energy density parameter :math:`\\Omega_{\\Lambda,0}`.
        Defaults to Planck 2018 (``0.6889``).
    gamma_growth : float, optional
        Growth index :math:`\\gamma > 0`. Defaults to ``0.545``.

    Returns
    -------
    GrowthSnapshot
        Frozen snapshot of density parameters, growth factor, growth rate, and
        :math:`f\\sigma_8(z)`.
    """
    z = _validate_non_negative(redshift, "redshift")
    s8_0 = _validate_positive(sigma8_0, "sigma8_0")
    om0 = _validate_positive(omega_m0, "omega_m0")
    ol0 = _require_finite_float(omega_lambda0, "omega_lambda0")
    gamma = _validate_positive(gamma_growth, "gamma_growth")

    g0 = carroll92_growth_suppression_g(om0, ol0)
    om_z, ol_z = _omega_components_at_z(z, om0, ol0)
    g_z = g0 if z == 0.0 else carroll92_growth_suppression_g(om_z, ol_z)
    d_z = 1.0 if z == 0.0 else g_z / (g0 * (1.0 + z))
    f_z = math.pow(om_z, gamma)
    sigma8_z = s8_0 * d_z
    fs8_z = f_z * sigma8_z

    return GrowthSnapshot(
        redshift=z,
        omega_m=om_z,
        omega_lambda=ol_z,
        growth_suppression_g=g_z,
        linear_growth_factor_d=d_z,
        growth_rate_f=f_z,
        sigma8=sigma8_z,
        fsigma8=fs8_z,
    )


def matter_radiation_equality(
    omega_m_h2: float = PLANCK18_OMEGA_M_H2,
    *,
    t_cmb0_k: float = DEFAULT_T_CMB0_K,
) -> tuple[float, float]:
    """Compute matter-radiation equality redshift and horizon wavevector.

    Evaluates Eisenstein & Hu (1998, ApJ 496, 605, Eqs. 2 & 3):

    .. math::
        z_{\\mathrm{eq}} = 2.50 \\times 10^4 \\, \\Omega_m h^2 \\, \\Theta_{2.7}^{-4},
        \\qquad
        k_{\\mathrm{eq}} = 7.46 \\times 10^{-2} \\, \\Omega_m h^2 \\, \\Theta_{2.7}^{-2}
        \\;\\mathrm{Mpc}^{-1}

    where :math:`\\Theta_{2.7} = T_{\\mathrm{CMB},0} / 2.7\\,\\mathrm{K}`.

    Parameters
    ----------
    omega_m_h2 : float, optional
        Physical matter density :math:`\\Omega_m h^2 > 0`.
        Defaults to Planck 2018 (``0.1424``).
    t_cmb0_k : float, optional
        Present-day CMB monopole temperature :math:`T_{\\mathrm{CMB},0} > 0` in K.
        Defaults to COBE/FIRAS (``2.72548`` K).

    Returns
    -------
    tuple[float, float]
        ``(z_eq, k_eq_mpc_inv)`` where ``z_eq`` is the equality redshift and
        ``k_eq_mpc_inv`` is the comoving horizon wavevector in :math:`\\mathrm{Mpc}^{-1}`.
    """
    om_h2 = _validate_positive(omega_m_h2, "omega_m_h2")
    t_cmb = _validate_positive(t_cmb0_k, "t_cmb0_k")

    theta_27 = t_cmb / 2.7
    inv_theta2 = 1.0 / (theta_27 * theta_27)
    inv_theta4 = inv_theta2 * inv_theta2

    z_eq = 2.50e4 * om_h2 * inv_theta4
    k_eq_mpc_inv = 7.46e-2 * om_h2 * inv_theta2
    return (z_eq, k_eq_mpc_inv)


def matter_radiation_equality_summary(
    omega_m_h2: float = PLANCK18_OMEGA_M_H2,
    *,
    t_cmb0_k: float = DEFAULT_T_CMB0_K,
) -> MatterRadiationEquality:
    """Compute a structured :class:`MatterRadiationEquality` summary.

    Parameters
    ----------
    omega_m_h2 : float, optional
        Physical matter density :math:`\\Omega_m h^2 > 0`.
        Defaults to Planck 2018 (``0.1424``).
    t_cmb0_k : float, optional
        Present-day CMB monopole temperature :math:`T_{\\mathrm{CMB},0} > 0` in K.
        Defaults to COBE/FIRAS (``2.72548`` K).

    Returns
    -------
    MatterRadiationEquality
        Frozen dataclass containing ``omega_m_h2``, ``t_cmb0_k``, ``theta_27``,
        ``z_eq``, and ``k_eq_mpc_inv``.
    """
    z_eq, k_eq_mpc_inv = matter_radiation_equality(omega_m_h2, t_cmb0_k=t_cmb0_k)
    om_h2 = float(omega_m_h2)
    t_cmb = float(t_cmb0_k)
    return MatterRadiationEquality(
        omega_m_h2=om_h2,
        t_cmb0_k=t_cmb,
        theta_27=t_cmb / 2.7,
        z_eq=z_eq,
        k_eq_mpc_inv=k_eq_mpc_inv,
    )


def bbks86_transfer_function(q: float) -> float:
    """Compute the BBKS (1986) cold dark matter transfer function :math:`T(q)`.

    Evaluates Bardeen, Bond, Kaiser & Szalay (1986, ApJ 304, 15, Eq. G3):

    .. math::
        T(q) = \\frac{\\ln(1 + 2.34 q)}{2.34 q}
               \\left[1 + 3.89 q + (16.1 q)^2 + (5.46 q)^3 + (6.71 q)^4\\right]^{-1/4}

    where :math:`q = k / (\\Gamma \\, h \\, \\mathrm{Mpc}^{-1})` is the
    dimensionless scaled wavenumber. Uses the exact large-scale limit
    :math:`T(0) = 1.0`, the first-order Taylor expansion
    :math:`\\ln(1 + 2.34 q)/(2.34 q) \\approx 1 - 1.17 q` for
    :math:`0 < q < 10^{-7}` to avoid catastrophic cancellation, and the
    asymptotic quartic scaling for :math:`q > 10^{50}` to avoid overflow.

    Parameters
    ----------
    q : float
        Dimensionless scaled wavenumber :math:`q \\ge 0`.

    Returns
    -------
    float
        Transfer function value :math:`T(q) \\in (0, 1]`.
    """
    q_val = _validate_non_negative(q, "q")
    if q_val == 0.0:
        return 1.0

    x = 2.34 * q_val
    if q_val < _BBKS_SMALL_Q_THRESHOLD:
        log_factor = 1.0 - 1.17 * q_val
    else:
        log_factor = math.log1p(x) / x

    if q_val > _BBKS_LARGE_Q_THRESHOLD:
        return log_factor / (6.71 * q_val)

    t1 = 3.89 * q_val
    t2 = 16.1 * q_val
    t3 = 5.46 * q_val
    t4 = 6.71 * q_val
    poly = 1.0 + t1 + (t2 * t2) + (t3 * t3 * t3) + (t4 * t4 * t4 * t4)
    return log_factor * math.pow(poly, -0.25)
