"""Pure-Python Intergalactic Medium (IGM) Ly-alpha forest and Gunn-Peterson physics.

Zero-dependency, offline utilities for cosmic mean hydrogen number density,
Gunn-Peterson (1965) Ly-alpha optical depth, the Fluctuating Gunn-Peterson
Approximation (FGPA), the Becker et al. (2013) empirical mean IGM effective
optical depth and transmission, and the Hui & Gnedin (1997) IGM
temperature-density relation without requiring ``astropy`` or ``scipy``.

All physical constants follow SI 2019 / CODATA 2018 / IAU 2012 definitions,
Planck 2018 cosmological defaults (:math:`\\Omega_b h^2 = 0.02242`,
:math:`\\Omega_m h^2 = 0.1424`), primordial hydrogen mass fraction
:math:`X_H = 0.76`, and Morton (2003) H I Ly-alpha atomic data.

References
----------
- Gunn, J. E., & Peterson, B. A. (1965), ApJ, 142, 1633
  (Ly-alpha optical depth of a uniform intergalactic neutral hydrogen medium).
- Hui, L., & Gnedin, N. Y. (1997), MNRAS, 292, 27
  (IGM power-law temperature-density relation :math:`T(\\Delta) = T_0 \\Delta^{\\gamma - 1}`).
- Weinberg, D. H., Hernsquist, L., Katz, N., Croft, R., & Miralda-Escudé, J.
  (1997), ApJ, 490, 564 (Fluctuating Gunn-Peterson Approximation).
- Morton, D. C. (2003), ApJS, 149, 205
  (H I Ly-alpha rest wavelength and oscillator strength).
- Becker, G. D., Hewett, P. C., Worseck, G., & Prochaska, J. X. (2013),
  MNRAS, 430, 2067 (empirical mean IGM Ly-alpha effective optical depth
  over :math:`2.0 \\le z \\le 5.0`).
- Becker, G. D., Bolton, J. S., & Lidz, A. (2015), PASA, 32, e045
  (review of the Ly-alpha forest and high-redshift IGM optical depth).
- Planck Collaboration (2020), A&A, 641, A6 (Planck 2018 cosmological parameters).
"""

from __future__ import annotations

import math
import numbers
from typing import Any

__all__ = [
    "ALPHA_A_HI_1E4K_CM3_S",
    "BECKER13_Z_MAX",
    "BECKER13_Z_MIN",
    "C_CM_S",
    "E_CHARGE_ESU",
    "G_CGS",
    "H100_S_INV",
    "LYA_F_OSC",
    "LYA_WAVELENGTH_CM",
    "M_E_G",
    "M_P_G",
    "MPC_CM",
    "OMEGA_B_H2_DEFAULT",
    "OMEGA_M_H2_DEFAULT",
    "RHO_CRIT_H2_G_CM3",
    "X_H_DEFAULT",
    "becker13_effective_tau_lya",
    "cosmic_mean_nh_cm3",
    "fgpa_lya_optical_depth",
    "gunn_peterson_optical_depth",
    "igm_temperature_density_relation",
    "mean_igm_transmission",
]

#: Exact speed of light in vacuum [cm s^-1] (SI 2019 / CODATA 2018).
C_CM_S: float = 2.997_924_58e10

#: Electron mass [g] (CODATA 2018).
M_E_G: float = 9.109_383_7015e-28

#: Proton mass [g] (CODATA 2018).
M_P_G: float = 1.672_621_92369e-24

#: Elementary charge in Gaussian CGS electrostatic units [statC = erg^1/2 cm^1/2].
E_CHARGE_ESU: float = 4.803_204_712_570_263e-10

#: Newtonian gravitational constant [cm^3 g^-1 s^-2] (CODATA 2018).
G_CGS: float = 6.674_30e-8

#: Megaparsec in centimetres [cm] (IAU 2012 exact AU + pc definition).
MPC_CM: float = 3.085_677_581_491_3673e24

#: Hubble parameter for h = 1, i.e. 100 km s^-1 Mpc^-1 [s^-1].
H100_S_INV: float = 1.0e7 / MPC_CM

#: Present-day critical density divided by h^2: 3 H_100^2 / (8 pi G) [g cm^-3].
RHO_CRIT_H2_G_CM3: float = 3.0 * H100_S_INV * H100_S_INV / (8.0 * math.pi * G_CGS)

#: H I Ly-alpha rest wavelength [cm] (1215.6701 Angstrom; Morton 2003).
LYA_WAVELENGTH_CM: float = 1.215_670_1e-5

#: H I Ly-alpha oscillator strength (Morton 2003).
LYA_F_OSC: float = 0.4164

#: Integrated Ly-alpha cross-section factor pi e^2 f_Lya lambda_Lya / (m_e c) [cm^3 s^-1].
_LYA_GP_CROSS_SECTION_CM3_S: float = (
    math.pi * E_CHARGE_ESU * E_CHARGE_ESU * LYA_F_OSC * LYA_WAVELENGTH_CM / (M_E_G * C_CM_S)
)

#: Case-A H I recombination coefficient at T = 10^4 K [cm^3 s^-1] (Hui & Gnedin 1997).
ALPHA_A_HI_1E4K_CM3_S: float = 4.2e-13

#: Default Planck 2018 physical baryon density parameter Omega_b h^2.
OMEGA_B_H2_DEFAULT: float = 0.02242

#: Default Planck 2018 physical matter density parameter Omega_m h^2.
OMEGA_M_H2_DEFAULT: float = 0.1424

#: Default primordial hydrogen mass fraction X_H (Y_p = 0.24).
X_H_DEFAULT: float = 0.76

#: Electron-to-hydrogen number ratio n_e / n_H for ionized H and singly ionized He.
_CHI_E_DEFAULT: float = 1.0 + (1.0 - X_H_DEFAULT) / (4.0 * X_H_DEFAULT)

#: Lower redshift bound of the Becker et al. (2013) empirical tau_eff calibration.
BECKER13_Z_MIN: float = 2.0

#: Upper redshift bound of the Becker et al. (2013) empirical tau_eff calibration.
BECKER13_Z_MAX: float = 5.0

#: Becker et al. (2013, MNRAS, 430, 2067) empirical tau_eff power-law coefficients.
_BECKER13_TAU0: float = 0.751
_BECKER13_Z0_PLUS_1: float = 4.5
_BECKER13_BETA: float = 2.90
_BECKER13_C: float = -0.132


def _is_bool_like(value: Any) -> bool:
    return isinstance(value, bool) or type(value).__name__ == "bool_"


def _require_finite_float(value: Any, name: str) -> float:
    if _is_bool_like(value) or not isinstance(value, numbers.Real):
        raise ValueError(f"{name} must be a finite real number, got {type(value).__name__}")
    out = float(value)
    if not math.isfinite(out):
        raise ValueError(f"{name} must be finite, got {value!r}")
    return out


def _validate_non_negative(value: float, name: str) -> float:
    out = _require_finite_float(value, name)
    if out < 0.0:
        raise ValueError(f"{name} must be non-negative, got {value!r}")
    return out


def _validate_positive(value: float, name: str) -> float:
    out = _require_finite_float(value, name)
    if out <= 0.0:
        raise ValueError(f"{name} must be strictly positive, got {value!r}")
    return out


def _validate_unit_interval(value: float, name: str, *, allow_zero: bool = True) -> float:
    out = _require_finite_float(value, name)
    if allow_zero:
        if out < 0.0 or out > 1.0:
            raise ValueError(f"{name} must lie in [0, 1], got {value!r}")
    else:
        if out <= 0.0 or out > 1.0:
            raise ValueError(f"{name} must lie in (0, 1], got {value!r}")
    return out


def _high_z_hubble_s_inv(redshift: float, omega_m_h2: float) -> float:
    """High-redshift matter-dominated Hubble rate H(z) = H_100 sqrt(Omega_m h^2) (1 + z)^(3/2) [s^-1]."""
    return H100_S_INV * math.sqrt(omega_m_h2) * math.pow(1.0 + redshift, 1.5)


def cosmic_mean_nh_cm3(
    redshift: float,
    *,
    omega_b_h2: float = OMEGA_B_H2_DEFAULT,
    x_h: float = X_H_DEFAULT,
) -> float:
    """Return the cosmic mean hydrogen number density :math:`\\bar{n}_H(z)` in :math:`\\mathrm{cm}^{-3}`.

    Computes

    .. math::

        \\bar{n}_H(z) = \\frac{X_H \\, (\\Omega_b h^2) \\, (\\rho_{\\mathrm{crit},0} / h^2)}{m_p} (1 + z)^3

    which evaluates to :math:`\\bar{n}_{H,0} \\approx 1.91 \\times 10^{-7}\\,\\mathrm{cm}^{-3}`
    at :math:`z = 0` for Planck 2018 defaults (:math:`\\Omega_b h^2 = 0.02242`, :math:`X_H = 0.76`).

    Parameters
    ----------
    redshift:
        Cosmological redshift :math:`z \\ge 0`.
    omega_b_h2:
        Physical baryon density parameter :math:`\\Omega_b h^2 > 0`.
    x_h:
        Hydrogen mass fraction :math:`X_H \\in (0, 1]`.

    Returns
    -------
    float
        Cosmic mean hydrogen number density :math:`\\bar{n}_H(z)` in :math:`\\mathrm{cm}^{-3}`.
    """
    z = _validate_non_negative(redshift, "redshift")
    ob_h2 = _validate_positive(omega_b_h2, "omega_b_h2")
    xh = _validate_unit_interval(x_h, "x_h", allow_zero=False)

    nh0 = xh * ob_h2 * RHO_CRIT_H2_G_CM3 / M_P_G
    return nh0 * math.pow(1.0 + z, 3.0)


def gunn_peterson_optical_depth(
    redshift: float,
    x_hi: float,
    *,
    omega_b_h2: float = OMEGA_B_H2_DEFAULT,
    omega_m_h2: float = OMEGA_M_H2_DEFAULT,
    x_h: float = X_H_DEFAULT,
) -> float:
    """Return the Gunn-Peterson (1965) Ly-alpha optical depth :math:`\\tau_{\\mathrm{GP}}(z)`.

    Computes the exact cosmological Gunn-Peterson optical depth in the
    high-redshift matter-dominated expansion regime
    (:math:`H(z) \\approx H_{100} \\sqrt{\\Omega_m h^2} (1 + z)^{3/2}`):

    .. math::

        \\tau_{\\mathrm{GP}}(z)
        = \\frac{\\pi e^2 f_{\\mathrm{Ly}\\alpha} \\lambda_{\\mathrm{Ly}\\alpha}}{m_e c \\, H(z)}
          \\bar{n}_H(z) \\, x_{\\mathrm{HI}}
        \\propto \\frac{\\Omega_b h^2}{\\sqrt{\\Omega_m h^2}} \\, x_{\\mathrm{HI}} \\, (1 + z)^{3/2}.

    At :math:`z = 6` with Planck 2018 defaults, :math:`\\tau_{\\mathrm{GP}}(z=6, x_{\\mathrm{HI}}=1)
    \\approx 3.89 \\times 10^5`, showing why even a tiny neutral fraction
    :math:`x_{\\mathrm{HI}} \\sim 10^{-4}` produces a complete Gunn-Peterson trough.

    Parameters
    ----------
    redshift:
        Cosmological redshift :math:`z \\ge 0`.
    x_hi:
        Neutral hydrogen fraction :math:`x_{\\mathrm{HI}} = n_{\\mathrm{HI}} / n_H \\in [0, 1]`.
    omega_b_h2:
        Physical baryon density parameter :math:`\\Omega_b h^2 > 0`.
    omega_m_h2:
        Physical matter density parameter :math:`\\Omega_m h^2 > 0`.
    x_h:
        Hydrogen mass fraction :math:`X_H \\in (0, 1]`.

    Returns
    -------
    float
        Dimensionless Gunn-Peterson Ly-alpha optical depth :math:`\\tau_{\\mathrm{GP}}(z)`.
    """
    z = _validate_non_negative(redshift, "redshift")
    neutral_frac = _validate_unit_interval(x_hi, "x_hi", allow_zero=True)
    ob_h2 = _validate_positive(omega_b_h2, "omega_b_h2")
    om_h2 = _validate_positive(omega_m_h2, "omega_m_h2")
    xh = _validate_unit_interval(x_h, "x_h", allow_zero=False)

    if neutral_frac == 0.0:
        return 0.0

    nh_z = cosmic_mean_nh_cm3(z, omega_b_h2=ob_h2, x_h=xh)
    h_z = _high_z_hubble_s_inv(z, om_h2)
    return _LYA_GP_CROSS_SECTION_CM3_S * nh_z * neutral_frac / h_z


def fgpa_lya_optical_depth(
    overdensity: float,
    redshift: float,
    temp_k: float,
    gamma_hi_s: float,
    *,
    omega_b_h2: float = OMEGA_B_H2_DEFAULT,
    omega_m_h2: float = OMEGA_M_H2_DEFAULT,
) -> float:
    """Return the Fluctuating Gunn-Peterson Approximation (FGPA) Ly-alpha optical depth.

    Assumes photoionization equilibrium in a highly ionized IGM with Case-A
    recombination coefficient
    :math:`\\alpha_A(T) = 4.2 \\times 10^{-13} (T / 10^4\\,\\mathrm{K})^{-0.7}\\,\\mathrm{cm}^3\\,\\mathrm{s}^{-1}`,
    primordial :math:`X_H = 0.76`, and singly ionized helium
    (:math:`\\chi_e = n_e / n_H = 1 + (1 - X_H) / (4 X_H) \\approx 1.079`):

    .. math::

        \\tau_{\\mathrm{Ly}\\alpha}
        = \\frac{\\pi e^2 f_{\\mathrm{Ly}\\alpha} \\lambda_{\\mathrm{Ly}\\alpha}}{m_e c \\, H(z)}
          \\frac{\\alpha_A(T) \\, \\chi_e \\, [\\Delta \\, \\bar{n}_H(z)]^2}{\\Gamma_{\\mathrm{HI}}}
        \\propto \\Delta^2 \\, T^{-0.7} \\, \\Gamma_{\\mathrm{HI}}^{-1} \\,
                (\\Omega_b h^2)^2 \\, (\\Omega_m h^2)^{-1/2} \\, (1 + z)^{9/2}.

    References: Weinberg et al. (1997, ApJ, 490, 564); Becker et al. (2015, PASA, 32, e045).

    Parameters
    ----------
    overdensity:
        Normalized baryon overdensity :math:`\\Delta = \\rho / \\bar{\\rho} > 0`.
    redshift:
        Cosmological redshift :math:`z \\ge 0`.
    temp_k:
        IGM gas temperature :math:`T > 0` in Kelvin.
    gamma_hi_s:
        H I photoionization rate :math:`\\Gamma_{\\mathrm{HI}} > 0` in :math:`\\mathrm{s}^{-1}`.
    omega_b_h2:
        Physical baryon density parameter :math:`\\Omega_b h^2 > 0`.
    omega_m_h2:
        Physical matter density parameter :math:`\\Omega_m h^2 > 0`.

    Returns
    -------
    float
        Dimensionless FGPA Ly-alpha optical depth :math:`\\tau_{\\mathrm{Ly}\\alpha}`.
    """
    delta = _validate_positive(overdensity, "overdensity")
    z = _validate_non_negative(redshift, "redshift")
    temp = _validate_positive(temp_k, "temp_k")
    gamma_hi = _validate_positive(gamma_hi_s, "gamma_hi_s")
    ob_h2 = _validate_positive(omega_b_h2, "omega_b_h2")
    om_h2 = _validate_positive(omega_m_h2, "omega_m_h2")

    nh_z = cosmic_mean_nh_cm3(z, omega_b_h2=ob_h2, x_h=X_H_DEFAULT)
    h_z = _high_z_hubble_s_inv(z, om_h2)
    alpha_a = ALPHA_A_HI_1E4K_CM3_S * math.pow(temp / 1.0e4, -0.7)
    n_hi_eq = alpha_a * _CHI_E_DEFAULT * (delta * nh_z) * (delta * nh_z) / gamma_hi
    return _LYA_GP_CROSS_SECTION_CM3_S * n_hi_eq / h_z


def becker13_effective_tau_lya(redshift: float) -> float:
    """Return the Becker et al. (2013) empirical mean IGM Ly-alpha effective optical depth.

    Evaluates Eq. (4) / Table 2 of Becker et al. (2013, MNRAS, 430, 2067):

    .. math::

        \\tau_{\\mathrm{eff}}(z) = 0.751 \\left(\\frac{1 + z}{4.5}\\right)^{2.90} - 0.132

    calibrated over :math:`z \\in [2.0, 5.0]`.

    Parameters
    ----------
    redshift:
        Cosmological redshift :math:`z \\in [2.0, 5.0]`.

    Returns
    -------
    float
        Empirical mean IGM Ly-alpha effective optical depth :math:`\\tau_{\\mathrm{eff}}(z)`.
    """
    z = _require_finite_float(redshift, "redshift")
    if z < BECKER13_Z_MIN or z > BECKER13_Z_MAX:
        raise ValueError(
            f"redshift must lie within the Becker et al. (2013) calibration range "
            f"[{BECKER13_Z_MIN}, {BECKER13_Z_MAX}], got {redshift!r}"
        )
    return _BECKER13_TAU0 * math.pow((1.0 + z) / _BECKER13_Z0_PLUS_1, _BECKER13_BETA) + _BECKER13_C


def mean_igm_transmission(tau_eff: float) -> float:
    """Return the mean IGM Ly-alpha flux transmission :math:`\\langle F \\rangle = e^{-\\tau_{\\mathrm{eff}}}`.

    Parameters
    ----------
    tau_eff:
        Non-negative effective optical depth :math:`\\tau_{\\mathrm{eff}} \\ge 0`.

    Returns
    -------
    float
        Mean flux transmission :math:`\\langle F \\rangle \\in (0, 1]`.
    """
    tau = _validate_non_negative(tau_eff, "tau_eff")
    return math.exp(-tau)


def igm_temperature_density_relation(
    overdensity: float,
    t0_k: float = 1.0e4,
    *,
    gamma_tdr: float = 1.4,
) -> float:
    """Return the Hui & Gnedin (1997) IGM power-law temperature-density relation.

    Computes

    .. math::

        T(\\Delta) = T_0 \\, \\Delta^{\\gamma - 1}

    for mildly nonlinear photoionized IGM gas (:math:`\\Delta = \\rho / \\bar{\\rho} \\lesssim 10`).

    Parameters
    ----------
    overdensity:
        Normalized baryon overdensity :math:`\\Delta = \\rho / \\bar{\\rho} > 0`.
    t0_k:
        Temperature at cosmic mean density (:math:`\\Delta = 1`) in Kelvin (:math:`T_0 > 0`).
    gamma_tdr:
        Power-law slope :math:`\\gamma` (typically :math:`1.0 \\le \\gamma \\le 1.62`;
        :math:`\\gamma = 1.0` corresponds to an isothermal IGM).

    Returns
    -------
    float
        IGM gas temperature :math:`T(\\Delta)` in Kelvin.
    """
    delta = _validate_positive(overdensity, "overdensity")
    t0 = _validate_positive(t0_k, "t0_k")
    gamma = _require_finite_float(gamma_tdr, "gamma_tdr")
    return t0 * math.pow(delta, gamma - 1.0)
