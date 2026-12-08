"""Pure-Python multi-messenger CGM/ICM diagnostics (X-ray, SZ, FRB, Faraday RM).

Zero-dependency, offline utilities for computing thermal and kinetic
Sunyaev-Zel'dovich (tSZ/kSZ) observables, Fast Radio Burst (FRB) dispersion
measures, Faraday rotation measures, and cosmological Tolman bolometric
surface-brightness dimming without requiring ``astropy`` or ``scipy``.

All physical constants follow CODATA 2018 / SI 2019 exact CGS values and
IAU 2012/2015 astronomical length definitions, with the default CMB monopole
temperature :math:`T_{\\mathrm{CMB}} = 2.7255\\,\\mathrm{K}` (Fixsen 2009).

References
----------
- Sunyaev, R. A., & Zel'dovich, Y. B. (1970), Ap&SS, 7, 3; (1972), CoASP, 4, 173
  (thermal and kinetic Sunyaev-Zel'dovich effects).
- Carlstrom, J. E., Holder, G. P., & Reese, E. D. (2002), ARA&A, 40, 643
  (cosmology with the Sunyaev-Zel'dovich effect).
- Fixsen, D. J. (2009), ApJ, 707, 916 (:math:`T_{\\mathrm{CMB}} = 2.7255\\,\\mathrm{K}`).
- Deng, W., & Zhang, B. (2014), ApJ, 783, L35; Macquart, J.-P., et al. (2020),
  Nature, 581, 391 (cosmological FRB dispersion measure).
- Brentjens, M. A., & de Bruyn, A. G. (2005), A&A, 441, 1217 (Faraday rotation).
- Tolman, R. C. (1930), PNAS, 16, 511 (bolometric surface-brightness dimming).
"""

from __future__ import annotations

import math
import numbers
from typing import Any

__all__ = [
    "AU_CM",
    "C_CM_S",
    "C_KMS",
    "FARADAY_RM_COEFF",
    "H_PLANCK_ERG_S",
    "KB_ERG_K",
    "KPC_CM",
    "M_E_C2_ERG",
    "M_E_G",
    "PC_CM",
    "SIGMA_T_CM2",
    "T_CMB_K_DEFAULT",
    "compton_y_increment",
    "faraday_rm_rad_m2",
    "frb_dm_pc_cm3",
    "ksz_delta_t_uk",
    "sz_delta_t_uk",
    "sz_spectral_function_g",
    "tolman_sb_dimming",
]

#: Exact speed of light in vacuum [cm s^-1] (SI 2019 / CODATA 2018).
C_CM_S: float = 2.997_924_58e10

#: Exact speed of light in vacuum [km s^-1] (SI 2019 / CODATA 2018).
C_KMS: float = 299_792.458

#: Exact Boltzmann constant [erg K^-1] (SI 2019 / CODATA 2018).
KB_ERG_K: float = 1.380_649e-16

#: Exact Planck constant [erg s] (SI 2019 / CODATA 2018).
H_PLANCK_ERG_S: float = 6.626_070_15e-27

#: Electron mass [g] (CODATA 2018).
M_E_G: float = 9.109_383_701_5e-28

#: Electron rest-mass energy m_e c^2 [erg] (CODATA 2018).
M_E_C2_ERG: float = M_E_G * C_CM_S * C_CM_S

#: Thomson scattering cross section [cm^2] (CODATA 2018).
SIGMA_T_CM2: float = 6.652_458_732_1e-25

#: Exact astronomical unit [cm] (IAU 2012 Resolution B2).
AU_CM: float = 1.495_978_707e13

#: Parsec [cm] defined as (648000 / pi) au (IAU 2015 Resolution B2).
PC_CM: float = (648_000.0 / math.pi) * AU_CM

#: Kiloparsec [cm] (10^3 pc).
KPC_CM: float = 1.0e3 * PC_CM

#: Default CMB monopole temperature [K] (Fixsen 2009, ApJ, 707, 916).
T_CMB_K_DEFAULT: float = 2.7255

#: Standard Faraday rotation measure prefactor [rad m^-2 cm^3 uG^-1 pc^-1].
FARADAY_RM_COEFF: float = 0.812

#: Small-x threshold below which the Taylor expansion of g(x) is exact in float64.
_SZ_SMALL_X_THRESHOLD: float = 1.0e-4

#: Large-x threshold above which coth(x / 2) == 1.0 to full float64 precision.
_SZ_LARGE_X_THRESHOLD: float = 40.0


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


def compton_y_increment(n_e_cm3: float, temp_k: float, dl_kpc: float) -> float:
    """Thermal Sunyaev-Zel'dovich Compton-:math:`y` path increment.

    Computes the dimensionless Compton-:math:`y` contribution from a uniform
    plasma segment of electron number density :math:`n_e`, electron temperature
    :math:`T`, and physical path length :math:`\\Delta l`:

    .. math::
        \\Delta y = \\frac{\\sigma_T}{m_e c^2} n_e k_B T \\,\\Delta l.

    Parameters
    ----------
    n_e_cm3 : float
        Free electron number density in :math:`\\mathrm{cm^{-3}}` (:math:`\\ge 0`).
    temp_k : float
        Electron temperature in Kelvin (:math:`\\ge 0`).
    dl_kpc : float
        Physical path-length segment in kpc (:math:`\\ge 0`).

    Returns
    -------
    float
        Dimensionless Compton-:math:`y` increment :math:`\\Delta y \\ge 0`.
    """
    n_e = _validate_non_negative(n_e_cm3, "n_e_cm3")
    temp = _validate_non_negative(temp_k, "temp_k")
    dl = _validate_non_negative(dl_kpc, "dl_kpc")
    return (SIGMA_T_CM2 / M_E_C2_ERG) * n_e * KB_ERG_K * temp * (dl * KPC_CM)


def sz_spectral_function_g(freq_ghz: float, *, t_cmb_k: float = T_CMB_K_DEFAULT) -> float:
    """Non-relativistic thermal SZ spectral distortion function :math:`g(x)`.

    Evaluates

    .. math::
        g(x) = x \\coth\\!\\left(\\frac{x}{2}\\right) - 4,
        \\qquad x = \\frac{h \\nu}{k_B T_{\\mathrm{CMB}}},

    using a fourth-order Taylor expansion for :math:`x < 10^{-4}`
    (:math:`g(x) = -2 + x^2 / 6 - x^4 / 360`) and the asymptotic form
    :math:`g(x) = x - 4` for :math:`x > 40` to avoid catastrophic cancellation
    and hyperbolic overflow.

    The function crosses zero at :math:`x_0 \\approx 3.8300`
    (:math:`\\nu_0 \\approx 217.5\\,\\mathrm{GHz}` for
    :math:`T_{\\mathrm{CMB}} = 2.7255\\,\\mathrm{K}`), is negative (decrement)
    below :math:`\\nu_0`, and positive (increment) above :math:`\\nu_0`.

    Parameters
    ----------
    freq_ghz : float
        Observing frequency in GHz (:math:`\\ge 0`).
    t_cmb_k : float, optional
        CMB monopole temperature in Kelvin (:math:`> 0`). Default is
        ``2.7255`` K (Fixsen 2009).

    Returns
    -------
    float
        Dimensionless tSZ spectral factor :math:`g(x)`.
    """
    freq = _validate_non_negative(freq_ghz, "freq_ghz")
    t_cmb = _validate_positive(t_cmb_k, "t_cmb_k")
    x = (H_PLANCK_ERG_S * (freq * 1.0e9)) / (KB_ERG_K * t_cmb)
    if x < _SZ_SMALL_X_THRESHOLD:
        x2 = x * x
        return -2.0 + (x2 / 6.0) - ((x2 * x2) / 360.0)
    if x > _SZ_LARGE_X_THRESHOLD:
        return x - 4.0
    return (x / math.tanh(0.5 * x)) - 4.0


def sz_delta_t_uk(
    compton_y: float,
    freq_ghz: float,
    *,
    t_cmb_k: float = T_CMB_K_DEFAULT,
) -> float:
    """Non-relativistic thermal SZ CMB temperature shift in microkelvin.

    Computes

    .. math::
        \\Delta T_{\\mathrm{tSZ}} = g(x)\\, y\\, T_{\\mathrm{CMB}} \\times 10^6
        \\quad [\\mu\\mathrm{K}].

    Parameters
    ----------
    compton_y : float
        Dimensionless Compton-:math:`y` parameter (:math:`\\ge 0`).
    freq_ghz : float
        Observing frequency in GHz (:math:`\\ge 0`).
    t_cmb_k : float, optional
        CMB monopole temperature in Kelvin (:math:`> 0`). Default is
        ``2.7255`` K.

    Returns
    -------
    float
        Thermal SZ thermodynamic temperature shift in :math:`\\mu\\mathrm{K}`.
    """
    y_val = _validate_non_negative(compton_y, "compton_y")
    g_val = sz_spectral_function_g(freq_ghz, t_cmb_k=t_cmb_k)
    if y_val == 0.0:
        return 0.0
    return g_val * y_val * float(t_cmb_k) * 1.0e6


def ksz_delta_t_uk(
    n_e_cm3: float,
    v_los_kms: float,
    dl_kpc: float,
    *,
    t_cmb_k: float = T_CMB_K_DEFAULT,
) -> float:
    """Kinetic Sunyaev-Zel'dovich CMB temperature shift in microkelvin.

    Computes the frequency-independent kSZ thermodynamic temperature shift from
    a plasma segment moving with line-of-sight peculiar velocity
    :math:`v_{\\mathrm{los}}` (positive receding from the observer):

    .. math::
        \\frac{\\Delta T_{\\mathrm{kSZ}}}{T_{\\mathrm{CMB}}}
        = -\\sigma_T n_e \\frac{v_{\\mathrm{los}}}{c} \\Delta l.

    Parameters
    ----------
    n_e_cm3 : float
        Free electron number density in :math:`\\mathrm{cm^{-3}}` (:math:`\\ge 0`).
    v_los_kms : float
        Line-of-sight peculiar velocity in :math:`\\mathrm{km\\,s^{-1}}`
        (positive receding produces a negative temperature shift).
    dl_kpc : float
        Physical path-length segment in kpc (:math:`\\ge 0`).
    t_cmb_k : float, optional
        CMB monopole temperature in Kelvin (:math:`> 0`). Default is
        ``2.7255`` K.

    Returns
    -------
    float
        Kinetic SZ thermodynamic temperature shift in :math:`\\mu\\mathrm{K}`.
    """
    n_e = _validate_non_negative(n_e_cm3, "n_e_cm3")
    v_los = _require_finite_float(v_los_kms, "v_los_kms")
    dl = _validate_non_negative(dl_kpc, "dl_kpc")
    t_cmb = _validate_positive(t_cmb_k, "t_cmb_k")
    if n_e == 0.0 or v_los == 0.0 or dl == 0.0:
        return 0.0
    tau = SIGMA_T_CM2 * n_e * (dl * KPC_CM)
    return -tau * (v_los / C_KMS) * t_cmb * 1.0e6


def frb_dm_pc_cm3(
    n_e_cm3: float,
    dl_kpc: float,
    *,
    redshift: float = 0.0,
) -> float:
    """Observed Fast Radio Burst (FRB) dispersion measure contribution.

    Computes the observer-frame dispersion measure from a plasma segment at
    cosmological redshift :math:`z`:

    .. math::
        \\mathrm{DM}_{\\mathrm{obs}} = \\frac{n_e \\,\\Delta l_{\\mathrm{pc}}}{1 + z}
        \\quad [\\mathrm{pc\\,cm^{-3}}].

    Parameters
    ----------
    n_e_cm3 : float
        Free electron number density in :math:`\\mathrm{cm^{-3}}` (:math:`\\ge 0`).
    dl_kpc : float
        Proper physical path length in kpc (:math:`\\ge 0`).
    redshift : float, optional
        Cosmological redshift :math:`z \\ge 0`. Default is ``0.0``.

    Returns
    -------
    float
        Observer-frame dispersion measure in :math:`\\mathrm{pc\\,cm^{-3}}`.
    """
    n_e = _validate_non_negative(n_e_cm3, "n_e_cm3")
    dl = _validate_non_negative(dl_kpc, "dl_kpc")
    z = _validate_non_negative(redshift, "redshift")
    return (n_e * (dl * 1.0e3)) / (1.0 + z)


def faraday_rm_rad_m2(
    n_e_cm3: float,
    b_los_ug: float,
    dl_kpc: float,
    *,
    redshift: float = 0.0,
) -> float:
    """Observed Faraday rotation measure contribution in :math:`\\mathrm{rad\\,m^{-2}}`.

    Computes the observer-frame Faraday rotation measure from a magnetized
    plasma segment at cosmological redshift :math:`z`:

    .. math::
        \\mathrm{RM}_{\\mathrm{obs}}
        = \\frac{0.812\\, n_e\\, B_{\\parallel,\\mu\\mathrm{G}}\\, \\Delta l_{\\mathrm{pc}}}
               {(1 + z)^2}
        \\quad [\\mathrm{rad\\,m^{-2}}].

    Parameters
    ----------
    n_e_cm3 : float
        Free electron number density in :math:`\\mathrm{cm^{-3}}` (:math:`\\ge 0`).
    b_los_ug : float
        Line-of-sight magnetic field component :math:`B_\\parallel` in
        :math:`\\mu\\mathrm{G}` (signed; positive toward observer yields
        positive RM).
    dl_kpc : float
        Proper physical path length in kpc (:math:`\\ge 0`).
    redshift : float, optional
        Cosmological redshift :math:`z \\ge 0`. Default is ``0.0``.

    Returns
    -------
    float
        Observer-frame Faraday rotation measure in :math:`\\mathrm{rad\\,m^{-2}}`.
    """
    n_e = _validate_non_negative(n_e_cm3, "n_e_cm3")
    b_los = _require_finite_float(b_los_ug, "b_los_ug")
    dl = _validate_non_negative(dl_kpc, "dl_kpc")
    z = _validate_non_negative(redshift, "redshift")
    if n_e == 0.0 or b_los == 0.0 or dl == 0.0:
        return 0.0
    zp1 = 1.0 + z
    return (FARADAY_RM_COEFF * n_e * b_los * (dl * 1.0e3)) / (zp1 * zp1)


def tolman_sb_dimming(redshift: float) -> float:
    """Cosmological Tolman bolometric surface-brightness dimming factor.

    Computes the exact bolometric surface-brightness attenuation factor
    :math:`(1 + z)^{-4}` in an expanding FLRW universe (Tolman 1930).

    Parameters
    ----------
    redshift : float
        Cosmological redshift :math:`z \\ge 0`.

    Returns
    -------
    float
        Dimensionless surface-brightness dimming factor :math:`(1 + z)^{-4} \\in (0, 1]`.
    """
    z = _validate_non_negative(redshift, "redshift")
    zp1 = 1.0 + z
    zp1_sq = zp1 * zp1
    return 1.0 / (zp1_sq * zp1_sq)
