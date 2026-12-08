"""Pure-Python Ly-alpha forest, FGPA optical depth, and IGM thermal state physics.

Zero-dependency, offline utilities for the Lyman-alpha forest effective optical
depth and mean transmission (Becker et al. 2013; Faucher-Giguere et al. 2008),
the Hui & Gnedin (1997) intergalactic medium (IGM) power-law temperature-density
relation, the Fluctuating Gunn-Peterson Approximation (Weinberg et al. 1997;
McQuinn 2016), the high-redshift homogeneous Gunn-Peterson (1965) optical depth,
and the atomic hydrogen thermal Doppler broadening parameter without requiring
``astropy`` or ``scipy``.

All physical constants follow SI 2019 / CODATA 2018 definitions, with Planck
2018 cosmological defaults (:math:`\\Omega_b h^2 = 0.02242`,
:math:`\\Omega_m h^2 = 0.1424`).

References
----------
- Gunn, J. E., & Peterson, B. A. (1965), ApJ, 142, 1633
  (homogeneous intergalactic H I Ly-alpha optical depth).
- Hui, L., & Gnedin, N. Y. (1997), MNRAS, 292, 27
  (IGM power-law temperature-density relation :math:`T(\\Delta) = T_0 \\Delta^{\\gamma - 1}`).
- Weinberg, D. H., Hernquist, L., Katz, N., Croft, R., & Miralda-Escude, J.
  (1997), ApJ, 490, 564 (Fluctuating Gunn-Peterson Approximation).
- Faucher-Giguere, C.-A., Prochaska, J. X., Lidz, A., Hernquist, L., &
  Zaldarriaga, M. (2008), ApJ, 681, 831 (power-law Ly-alpha forest effective
  optical depth :math:`\\tau_{\\mathrm{eff}}(z) = 0.0018 (1 + z)^{3.92}`).
- Becker, G. D., Hewett, P. C., Worseck, G., & Prochaska, J. X. (2013),
  MNRAS, 430, 2067, Eq. 5 (empirical mean Ly-alpha forest effective optical
  depth over :math:`2.0 \\le z \\le 5.0`).
- McQuinn, M. (2016), ARA&A, 54, 313 (review of the evolution of the
  intergalactic medium and the Fluctuating Gunn-Peterson Approximation).
- Planck Collaboration (2020), A&A, 641, A6 (Planck 2018 cosmological
  parameters :math:`\\Omega_b h^2 = 0.02242`, :math:`\\Omega_m h^2 = 0.1424`).
"""

from __future__ import annotations

from dataclasses import dataclass
import math
from typing import Any

__all__ = [
    "BECKER13_BETA_DEFAULT",
    "BECKER13_C_OFFSET_DEFAULT",
    "BECKER13_TAU0_DEFAULT",
    "BECKER13_Z0_DEFAULT",
    "BECKER13_Z_MAX",
    "BECKER13_Z_MIN",
    "CM_S_PER_KM_S",
    "FG08_A_NORM_DEFAULT",
    "FG08_GAMMA_SLOPE_DEFAULT",
    "FGPA_GAMMA_HI_1E12_DEFAULT",
    "FGPA_TAU_NORM",
    "GP_TAU_NORM_Z6",
    "IGMThermalState",
    "IGM_GAMMA_TDR_DEFAULT",
    "IGM_T0_K_DEFAULT",
    "K_B_ERG_K",
    "LyaForestSnapshot",
    "M_H_G",
    "OMEGA_B_H2_DEFAULT",
    "OMEGA_M_H2_DEFAULT",
    "becker13_mean_flux",
    "becker13_tau_eff_lya",
    "evaluate_lya_forest_state",
    "faucher_giguere08_tau_eff_lya",
    "fgpa_lya_optical_depth",
    "gunn_peterson_tau_from_xhi",
    "igm_temperature_density_k",
    "lya_thermal_line_width_kms",
]

#: Boltzmann constant [erg K^-1] (SI 2019 exact).
K_B_ERG_K: float = 1.380_649e-16

#: Atomic hydrogen mass [g] (CODATA 2018).
M_H_G: float = 1.673_557_5e-24

#: Velocity conversion factor [cm s^-1 / (km s^-1)].
CM_S_PER_KM_S: float = 1.0e5

#: Lower redshift bound of the Becker et al. (2013) empirical calibration.
BECKER13_Z_MIN: float = 2.0

#: Upper redshift bound of the Becker et al. (2013) empirical calibration.
BECKER13_Z_MAX: float = 5.0

#: Becker et al. (2013, MNRAS 430, 2067, Eq. 5) normalization tau_0.
BECKER13_TAU0_DEFAULT: float = 0.751

#: Becker et al. (2013, MNRAS 430, 2067, Eq. 5) power-law exponent beta.
BECKER13_BETA_DEFAULT: float = 2.90

#: Becker et al. (2013, MNRAS 430, 2067, Eq. 5) additive offset C.
BECKER13_C_OFFSET_DEFAULT: float = -0.132

#: Becker et al. (2013, MNRAS 430, 2067, Eq. 5) pivot redshift z_0.
BECKER13_Z0_DEFAULT: float = 3.5

#: Faucher-Giguere et al. (2008, ApJ 681, 831) power-law normalization A.
FG08_A_NORM_DEFAULT: float = 0.0018

#: Faucher-Giguere et al. (2008, ApJ 681, 831) power-law exponent gamma.
FG08_GAMMA_SLOPE_DEFAULT: float = 3.92

#: Fiducial IGM temperature at cosmic mean density Delta = 1 [K].
IGM_T0_K_DEFAULT: float = 1.0e4

#: Fiducial Hui & Gnedin (1997) temperature-density relation slope gamma.
IGM_GAMMA_TDR_DEFAULT: float = 1.4

#: Fiducial FGPA Ly-alpha optical depth prefactor at z = 3, Delta = 1,
#: Gamma_HI = 10^-12 s^-1, T_0 = 10^4 K (Weinberg et al. 1997; McQuinn 2016).
FGPA_TAU_NORM: float = 0.36

#: Fiducial H I photoionization rate in units of 10^-12 s^-1.
FGPA_GAMMA_HI_1E12_DEFAULT: float = 1.0

#: Homogeneous Gunn-Peterson (1965) optical depth prefactor at z = 6 for
#: Omega_b h^2 = 0.022, Omega_m h^2 = 0.14, x_HI = 1.
GP_TAU_NORM_Z6: float = 4.9e5

#: Default Planck 2018 physical baryon density parameter Omega_b h^2.
OMEGA_B_H2_DEFAULT: float = 0.02242

#: Default Planck 2018 physical matter density parameter Omega_m h^2.
OMEGA_M_H2_DEFAULT: float = 0.1424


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


def _validate_unit_interval(value: float, name: str) -> float:
    out = _require_finite_float(value, name)
    if out < 0.0 or out > 1.0:
        raise ValueError(f"{name} must lie in [0, 1], got {value!r}")
    return out


def _validate_finite_result(value: float, name: str) -> float:
    if not math.isfinite(value):
        raise ValueError(f"{name} overflowed to non-finite value {value!r}")
    return value


def becker13_tau_eff_lya(
    redshift: float,
    *,
    tau0: float = BECKER13_TAU0_DEFAULT,
    beta: float = BECKER13_BETA_DEFAULT,
    c_offset: float = BECKER13_C_OFFSET_DEFAULT,
    z0: float = BECKER13_Z0_DEFAULT,
) -> float:
    """Mean Ly-alpha forest effective optical depth from Becker et al. (2013).

    Evaluates Eq. 5 of Becker et al. (2013, MNRAS, 430, 2067):

    .. math::

        \\tau_{\\mathrm{eff}}(z) = \\tau_0 \\left(\\frac{1 + z}{1 + z_0}\\right)^{\\beta} + C

    With the fiducial parameters (:math:`\\tau_0 = 0.751`, :math:`\\beta = 2.90`,
    :math:`C = -0.132`, :math:`z_0 = 3.5`), the calibration is valid over
    :math:`2.0 \\le z \\le 5.0` and evaluates to
    :math:`\\tau_{\\mathrm{eff}}(3.5) = \\tau_0 + C = 0.619`.

    Parameters
    ----------
    redshift : float
        Cosmological redshift :math:`z` within ``[2.0, 5.0]``.
    tau0 : float, optional
        Power-law normalization :math:`\\tau_0 > 0` (default ``0.751``).
    beta : float, optional
        Power-law redshift slope :math:`\\beta > 0` (default ``2.90``).
    c_offset : float, optional
        Additive offset :math:`C` (default ``-0.132``).
    z0 : float, optional
        Pivot redshift :math:`z_0 \\ge 0` (default ``3.5``).

    Returns
    -------
    float
        Strictly positive effective Ly-alpha optical depth :math:`\\tau_{\\mathrm{eff}}(z)`.

    Raises
    ------
    ValueError
        If inputs are non-finite, booleans, outside the valid domain
        ``2.0 <= redshift <= 5.0``, or yield :math:`\\tau_{\\mathrm{eff}} \\le 0`.
    """
    z = _require_finite_float(redshift, "redshift")
    if z < BECKER13_Z_MIN or z > BECKER13_Z_MAX:
        raise ValueError(
            f"redshift must be within [{BECKER13_Z_MIN}, {BECKER13_Z_MAX}] for the "
            f"Becker et al. (2013) calibration, got {redshift!r}"
        )
    t0 = _validate_positive(tau0, "tau0")
    b = _validate_positive(beta, "beta")
    c = _require_finite_float(c_offset, "c_offset")
    z_ref = _validate_non_negative(z0, "z0")

    tau_eff = t0 * math.pow((1.0 + z) / (1.0 + z_ref), b) + c
    _validate_finite_result(tau_eff, "tau_eff")
    if tau_eff <= 0.0:
        raise ValueError(
            f"becker13_tau_eff_lya evaluated to non-positive tau_eff={tau_eff!r} at z={z!r}"
        )
    return tau_eff


def becker13_mean_flux(
    redshift: float,
    *,
    tau0: float = BECKER13_TAU0_DEFAULT,
    beta: float = BECKER13_BETA_DEFAULT,
    c_offset: float = BECKER13_C_OFFSET_DEFAULT,
    z0: float = BECKER13_Z0_DEFAULT,
) -> float:
    """Mean transmitted Ly-alpha forest flux from Becker et al. (2013).

    Computes :math:`\\langle F(z) \\rangle = \\exp(-\\tau_{\\mathrm{eff}}(z))`
    using :func:`becker13_tau_eff_lya`.

    Parameters
    ----------
    redshift : float
        Cosmological redshift :math:`z` within ``[2.0, 5.0]``.
    tau0 : float, optional
        Power-law normalization :math:`\\tau_0 > 0` (default ``0.751``).
    beta : float, optional
        Power-law redshift slope :math:`\\beta > 0` (default ``2.90``).
    c_offset : float, optional
        Additive offset :math:`C` (default ``-0.132``).
    z0 : float, optional
        Pivot redshift :math:`z_0 \\ge 0` (default ``3.5``).

    Returns
    -------
    float
        Mean transmitted flux :math:`\\langle F(z) \\rangle \\in (0, 1)`.
    """
    tau_eff = becker13_tau_eff_lya(
        redshift,
        tau0=tau0,
        beta=beta,
        c_offset=c_offset,
        z0=z0,
    )
    return math.exp(-tau_eff)


def faucher_giguere08_tau_eff_lya(
    redshift: float,
    *,
    a_norm: float = FG08_A_NORM_DEFAULT,
    gamma_slope: float = FG08_GAMMA_SLOPE_DEFAULT,
) -> float:
    """Power-law Ly-alpha forest effective optical depth (Faucher-Giguere et al. 2008).

    Evaluates the power-law fit of Faucher-Giguere et al. (2008, ApJ, 681, 831):

    .. math::

        \\tau_{\\mathrm{eff}}(z) = A (1 + z)^{\\gamma}

    with default parameters :math:`A = 0.0018` and :math:`\\gamma = 3.92`.

    Parameters
    ----------
    redshift : float
        Cosmological redshift :math:`z \\ge 0`.
    a_norm : float, optional
        Power-law normalization :math:`A > 0` (default ``0.0018``).
    gamma_slope : float, optional
        Power-law exponent :math:`\\gamma > 0` (default ``3.92``).

    Returns
    -------
    float
        Effective Ly-alpha optical depth :math:`\\tau_{\\mathrm{eff}}(z) > 0`.
    """
    z = _validate_non_negative(redshift, "redshift")
    a = _validate_positive(a_norm, "a_norm")
    g = _validate_positive(gamma_slope, "gamma_slope")

    tau_eff = a * math.pow(1.0 + z, g)
    return _validate_finite_result(tau_eff, "tau_eff")


def igm_temperature_density_k(
    overdensity_delta: float,
    t0_k: float = IGM_T0_K_DEFAULT,
    gamma_tdr: float = IGM_GAMMA_TDR_DEFAULT,
) -> float:
    """IGM power-law temperature-density relation (Hui & Gnedin 1997).

    Evaluates the photoionized low-density IGM equation of state from
    Hui & Gnedin (1997, MNRAS, 292, 27):

    .. math::

        T(\\Delta) = T_0 \\Delta^{\\gamma - 1}

    where :math:`\\Delta = \\rho / \\bar{\\rho}` is the normalized baryon
    overdensity. Returns ``t0_k`` identically at :math:`\\Delta = 1` and for
    an isothermal IGM (:math:`\\gamma = 1`).

    Parameters
    ----------
    overdensity_delta : float
        Normalized baryon overdensity :math:`\\Delta = \\rho / \\bar{\\rho} > 0`.
    t0_k : float, optional
        Temperature at cosmic mean density :math:`\\Delta = 1` in K (default ``1e4``).
    gamma_tdr : float, optional
        Power-law slope :math:`\\gamma` (default ``1.4``; ``1.0`` is isothermal,
        :math:`\\approx 1.6` is the post-reionization asymptotic limit).

    Returns
    -------
    float
        IGM gas temperature :math:`T(\\Delta)` in Kelvin.
    """
    delta = _validate_positive(overdensity_delta, "overdensity_delta")
    t0 = _validate_positive(t0_k, "t0_k")
    gamma = _require_finite_float(gamma_tdr, "gamma_tdr")

    temp_k = t0 * math.pow(delta, gamma - 1.0)
    return _validate_finite_result(temp_k, "temp_k")


def fgpa_lya_optical_depth(
    overdensity_delta: float,
    redshift: float,
    *,
    gamma_hi_1e12_s: float = FGPA_GAMMA_HI_1E12_DEFAULT,
    t0_1e4_k: float = 1.0,
    gamma_tdr: float = IGM_GAMMA_TDR_DEFAULT,
) -> float:
    """Fluctuating Gunn-Peterson Approximation (FGPA) Ly-alpha optical depth.

    Evaluates the local Ly-alpha optical depth in photoionization equilibrium
    in the diffuse IGM (Weinberg et al. 1997, ApJ, 490, 564; McQuinn 2016,
    ARA&A, 54, 313):

    .. math::

        \\tau_{\\mathrm{FGPA}}(\\Delta, z) = 0.36
        \\left(\\frac{1 + z}{4}\\right)^{4.5}
        \\left(\\frac{\\Gamma_{\\mathrm{HI}}}{10^{-12}\\,\\mathrm{s}^{-1}}\\right)^{-1}
        \\left(\\frac{T_0}{10^4\\,\\mathrm{K}}\\right)^{-0.7}
        \\Delta^{2 - 0.7(\\gamma - 1)}

    where the :math:`T^{-0.7}` factor reflects the temperature dependence of
    the Case-A H I recombination coefficient.

    Parameters
    ----------
    overdensity_delta : float
        Normalized baryon overdensity :math:`\\Delta = \\rho / \\bar{\\rho} > 0`.
    redshift : float
        Cosmological redshift :math:`z \\ge 0`.
    gamma_hi_1e12_s : float, optional
        H I photoionization rate :math:`\\Gamma_{\\mathrm{HI}} / (10^{-12}\\,\\mathrm{s}^{-1}) > 0`
        (default ``1.0``).
    t0_1e4_k : float, optional
        Mean-density IGM temperature :math:`T_0 / (10^4\\,\\mathrm{K}) > 0` (default ``1.0``).
    gamma_tdr : float, optional
        Temperature-density relation slope :math:`\\gamma` (default ``1.4``).

    Returns
    -------
    float
        Local FGPA Ly-alpha optical depth :math:`\\tau_{\\mathrm{FGPA}} > 0`.
    """
    delta = _validate_positive(overdensity_delta, "overdensity_delta")
    z = _validate_non_negative(redshift, "redshift")
    gamma_hi = _validate_positive(gamma_hi_1e12_s, "gamma_hi_1e12_s")
    t0_scaled = _validate_positive(t0_1e4_k, "t0_1e4_k")
    gamma = _require_finite_float(gamma_tdr, "gamma_tdr")

    delta_exp = 2.0 - 0.7 * (gamma - 1.0)
    tau = (
        FGPA_TAU_NORM
        * math.pow((1.0 + z) / 4.0, 4.5)
        * (1.0 / gamma_hi)
        * math.pow(t0_scaled, -0.7)
        * math.pow(delta, delta_exp)
    )
    return _validate_finite_result(tau, "tau_fgpa")


def gunn_peterson_tau_from_xhi(
    x_hi: float,
    redshift: float,
    *,
    omega_b_h2: float = OMEGA_B_H2_DEFAULT,
    omega_m_h2: float = OMEGA_M_H2_DEFAULT,
) -> float:
    """High-redshift homogeneous Gunn-Peterson (1965) Ly-alpha optical depth.

    Evaluates the high-redshift matter-dominated scaling of the Gunn & Peterson
    (1965, ApJ, 142, 1633) optical depth for a uniform IGM with volume-averaged
    neutral hydrogen fraction :math:`x_{\\mathrm{HI}}`:

    .. math::

        \\tau_{\\mathrm{GP}}(x_{\\mathrm{HI}}, z) \\approx 4.9 \\times 10^5\\, x_{\\mathrm{HI}}
        \\left(\\frac{\\Omega_b h^2}{0.022}\\right)
        \\left(\\frac{\\Omega_m h^2}{0.14}\\right)^{-1/2}
        \\left(\\frac{1 + z}{7}\\right)^{3/2}

    Even a tiny neutral fraction :math:`x_{\\mathrm{HI}} \\sim 10^{-4}` at
    :math:`z = 6` yields :math:`\\tau_{\\mathrm{GP}} \\sim 50`, producing a
    complete Gunn-Peterson absorption trough.

    Parameters
    ----------
    x_hi : float
        Neutral hydrogen fraction :math:`x_{\\mathrm{HI}} \\in [0, 1]`.
    redshift : float
        Cosmological redshift :math:`z \\ge 0`.
    omega_b_h2 : float, optional
        Physical baryon density :math:`\\Omega_b h^2 > 0` (default Planck 2018 ``0.02242``).
    omega_m_h2 : float, optional
        Physical matter density :math:`\\Omega_m h^2 > 0` (default Planck 2018 ``0.1424``).

    Returns
    -------
    float
        Homogeneous Gunn-Peterson Ly-alpha optical depth :math:`\\tau_{\\mathrm{GP}} \\ge 0`.
    """
    x = _validate_unit_interval(x_hi, "x_hi")
    z = _validate_non_negative(redshift, "redshift")
    ob = _validate_positive(omega_b_h2, "omega_b_h2")
    om = _validate_positive(omega_m_h2, "omega_m_h2")

    tau_gp = (
        GP_TAU_NORM_Z6
        * x
        * (ob / 0.022)
        * math.pow(om / 0.14, -0.5)
        * math.pow((1.0 + z) / 7.0, 1.5)
    )
    return _validate_finite_result(tau_gp, "tau_gp")


def lya_thermal_line_width_kms(temp_k: float) -> float:
    """Atomic hydrogen thermal Doppler broadening parameter :math:`b_{\\mathrm{th}}`.

    Computes the one-dimensional Maxwell-Boltzmann thermal Doppler width for
    atomic hydrogen:

    .. math::

        b_{\\mathrm{th}}(T) = \\sqrt{\\frac{2 k_B T}{m_H}}

    expressed in :math:`\\mathrm{km\\,s^{-1}}` (:math:`\\approx 12.85\\,\\mathrm{km\\,s^{-1}}`
    at :math:`T = 10^4\\,\\mathrm{K}`).

    Parameters
    ----------
    temp_k : float
        Gas kinetic temperature :math:`T > 0` in Kelvin.

    Returns
    -------
    float
        Thermal Doppler parameter :math:`b_{\\mathrm{th}}` in :math:`\\mathrm{km\\,s^{-1}}`.
    """
    t = _validate_positive(temp_k, "temp_k")
    b_cm_s = math.sqrt(2.0 * K_B_ERG_K * t / M_H_G)
    return _validate_finite_result(b_cm_s / CM_S_PER_KM_S, "b_th_kms")


@dataclass(frozen=True)
class IGMThermalState:
    """Immutable parameterization of the photoionized IGM thermal and ionizing state.

    Attributes
    ----------
    t0_k : float
        Gas temperature at cosmic mean density (:math:`\\Delta = 1`) in K.
    gamma_tdr : float
        Hui & Gnedin (1997) temperature-density relation slope :math:`\\gamma`.
    gamma_hi_1e12_s : float
        Metagalactic H I photoionization rate in units of :math:`10^{-12}\\,\\mathrm{s}^{-1}`.
    """

    t0_k: float = IGM_T0_K_DEFAULT
    gamma_tdr: float = IGM_GAMMA_TDR_DEFAULT
    gamma_hi_1e12_s: float = FGPA_GAMMA_HI_1E12_DEFAULT

    def __post_init__(self) -> None:
        object.__setattr__(self, "t0_k", _validate_positive(self.t0_k, "t0_k"))
        object.__setattr__(self, "gamma_tdr", _require_finite_float(self.gamma_tdr, "gamma_tdr"))
        object.__setattr__(
            self,
            "gamma_hi_1e12_s",
            _validate_positive(self.gamma_hi_1e12_s, "gamma_hi_1e12_s"),
        )

    def temperature_k(self, overdensity_delta: float) -> float:
        """Return :math:`T(\\Delta)` in K via :func:`igm_temperature_density_k`."""
        return igm_temperature_density_k(
            overdensity_delta,
            t0_k=self.t0_k,
            gamma_tdr=self.gamma_tdr,
        )

    def thermal_b_kms(self, overdensity_delta: float = 1.0) -> float:
        """Return thermal Doppler width :math:`b_{\\mathrm{th}}(\\Delta)` in km/s."""
        return lya_thermal_line_width_kms(self.temperature_k(overdensity_delta))

    def fgpa_optical_depth(self, overdensity_delta: float, redshift: float) -> float:
        """Return :math:`\\tau_{\\mathrm{FGPA}}(\\Delta, z)` via :func:`fgpa_lya_optical_depth`."""
        return fgpa_lya_optical_depth(
            overdensity_delta,
            redshift,
            gamma_hi_1e12_s=self.gamma_hi_1e12_s,
            t0_1e4_k=self.t0_k / 1.0e4,
            gamma_tdr=self.gamma_tdr,
        )


@dataclass(frozen=True)
class LyaForestSnapshot:
    """Immutable summary of local FGPA and global mean Ly-alpha forest quantities.

    Attributes
    ----------
    redshift : float
        Cosmological redshift :math:`z \\ge 0`.
    overdensity_delta : float
        Normalized baryon overdensity :math:`\\Delta > 0`.
    temperature_k : float
        Local IGM temperature :math:`T(\\Delta)` in K.
    thermal_b_kms : float
        Local H I thermal Doppler width :math:`b_{\\mathrm{th}}` in km/s.
    fgpa_tau : float
        Local FGPA Ly-alpha optical depth :math:`\\tau_{\\mathrm{FGPA}}`.
    fgpa_transmission : float
        Local transmitted flux :math:`\\exp(-\\tau_{\\mathrm{FGPA}})`.
    fg08_tau_eff : float
        Faucher-Giguere et al. (2008) mean effective optical depth at ``redshift``.
    becker13_tau_eff : float | None
        Becker et al. (2013) mean effective optical depth when ``2.0 <= redshift <= 5.0``,
        otherwise ``None``.
    becker13_mean_flux : float | None
        Becker et al. (2013) mean transmitted flux when ``2.0 <= redshift <= 5.0``,
        otherwise ``None``.
    """

    redshift: float
    overdensity_delta: float
    temperature_k: float
    thermal_b_kms: float
    fgpa_tau: float
    fgpa_transmission: float
    fg08_tau_eff: float
    becker13_tau_eff: float | None
    becker13_mean_flux: float | None

    def __post_init__(self) -> None:
        object.__setattr__(self, "redshift", _validate_non_negative(self.redshift, "redshift"))
        object.__setattr__(
            self,
            "overdensity_delta",
            _validate_positive(self.overdensity_delta, "overdensity_delta"),
        )
        object.__setattr__(
            self,
            "temperature_k",
            _validate_positive(self.temperature_k, "temperature_k"),
        )
        object.__setattr__(
            self,
            "thermal_b_kms",
            _validate_positive(self.thermal_b_kms, "thermal_b_kms"),
        )
        object.__setattr__(self, "fgpa_tau", _validate_non_negative(self.fgpa_tau, "fgpa_tau"))
        object.__setattr__(
            self,
            "fgpa_transmission",
            _validate_unit_interval(self.fgpa_transmission, "fgpa_transmission"),
        )
        object.__setattr__(
            self,
            "fg08_tau_eff",
            _validate_positive(self.fg08_tau_eff, "fg08_tau_eff"),
        )
        if self.becker13_tau_eff is not None:
            object.__setattr__(
                self,
                "becker13_tau_eff",
                _validate_positive(self.becker13_tau_eff, "becker13_tau_eff"),
            )
        if self.becker13_mean_flux is not None:
            object.__setattr__(
                self,
                "becker13_mean_flux",
                _validate_unit_interval(self.becker13_mean_flux, "becker13_mean_flux"),
            )


def evaluate_lya_forest_state(
    overdensity_delta: float,
    redshift: float,
    thermal_state: IGMThermalState | None = None,
) -> LyaForestSnapshot:
    """Evaluate local FGPA and mean Ly-alpha forest observables at ``(overdensity_delta, redshift)``.

    Parameters
    ----------
    overdensity_delta : float
        Normalized baryon overdensity :math:`\\Delta > 0`.
    redshift : float
        Cosmological redshift :math:`z \\ge 0`.
    thermal_state : IGMThermalState | None, optional
        IGM thermal and ionizing state. Defaults to ``IGMThermalState()``.

    Returns
    -------
    LyaForestSnapshot
        Frozen snapshot of local FGPA and global mean Ly-alpha forest quantities.
    """
    state = IGMThermalState() if thermal_state is None else thermal_state
    if not isinstance(state, IGMThermalState):
        raise ValueError(
            f"thermal_state must be an IGMThermalState or None, got {type(state).__name__}"
        )

    z = _validate_non_negative(redshift, "redshift")
    delta = _validate_positive(overdensity_delta, "overdensity_delta")

    temp_k = state.temperature_k(delta)
    b_kms = lya_thermal_line_width_kms(temp_k)
    tau_fgpa = state.fgpa_optical_depth(delta, z)
    trans_fgpa = math.exp(-tau_fgpa)
    fg08_tau = faucher_giguere08_tau_eff_lya(z)

    b13_tau: float | None
    b13_flux: float | None
    if BECKER13_Z_MIN <= z <= BECKER13_Z_MAX:
        tau_val = becker13_tau_eff_lya(z)
        b13_tau = tau_val
        b13_flux = math.exp(-tau_val)
    else:
        b13_tau = None
        b13_flux = None

    return LyaForestSnapshot(
        redshift=z,
        overdensity_delta=delta,
        temperature_k=temp_k,
        thermal_b_kms=b_kms,
        fgpa_tau=tau_fgpa,
        fgpa_transmission=trans_fgpa,
        fg08_tau_eff=fg08_tau,
        becker13_tau_eff=b13_tau,
        becker13_mean_flux=b13_flux,
    )
