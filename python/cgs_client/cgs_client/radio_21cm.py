"""Pure-Python 21 cm H I and Epoch-of-Reionization (EoR) radio diagnostics.

Zero-dependency, offline utilities for neutral-hydrogen 21 cm hyperfine
spectroscopy, extragalactic H I column densities and masses, Epoch-of-Reionization
differential brightness temperatures, and Rayleigh-Jeans synthesized-beam flux
conversions without requiring ``astropy`` or ``scipy``.

All physical constants follow SI 2019 / CODATA 2018 exact definitions, the
standard H I 21 cm rest frequency :math:`\\nu_0 = 1420.405751768\\,\\mathrm{MHz}`
(Hellwig et al. 1970), and the CMB monopole temperature
:math:`T_{\\mathrm{CMB},0} = 2.7255\\,\\mathrm{K}` (Fixsen 2009).

References
----------
- Hellwig, H., et al. (1970), IEEE Trans. Instrum. Meas., IM-19, 200
  (H I 21 cm hyperfine transition frequency).
- Dickey, J. M., & Lockman, F. J. (1990), ARA&A, 28, 215; Draine, B. T. (2011),
  *Physics of the Interstellar and Intergalactic Medium* (optically thin H I
  column density).
- Meyer, M., et al. (2017), PASA, 34, e052 (extragalactic H I mass from
  integrated 21 cm flux density).
- Furlanetto, S. R., Oh, S. P., & Briggs, F. H. (2006), Phys. Rep., 433, 181,
  Eq. 26 (21 cm differential brightness temperature during reionization).
- Fixsen, D. J. (2009), ApJ, 707, 916 (:math:`T_{\\mathrm{CMB},0} = 2.7255\\,\\mathrm{K}`).
- Wilson, T. L., Rohlfs, K., & Hüttemeister, S. (2013), *Tools of Radio
  Astronomy* (Rayleigh-Jeans brightness temperature and Gaussian beam conversion).
"""

from __future__ import annotations

import math
import numbers
from typing import Any

__all__ = [
    "ARCSEC_PER_RAD",
    "C_M_S",
    "EOR_DELTA_TB_PREFACTOR_MK",
    "HI_21CM_COLUMN_COEFF_CM2_PER_K_KMS",
    "HI_21CM_MASS_COEFF_MSUN",
    "HI_21CM_REST_FREQ_MHZ",
    "JY_W_M2_HZ",
    "KB_J_K",
    "T_CMB_K_DEFAULT",
    "eor_21cm_delta_tb_mk",
    "hi_21cm_obs_frequency_mhz",
    "hi_column_from_21cm_tb_cm2",
    "hi_mass_from_21cm_flux_msun",
    "rayleigh_jeans_tb_to_flux_jy",
    "redshift_from_21cm_frequency_mhz",
]

#: Exact H I 21 cm hyperfine transition rest frequency [MHz] (Hellwig et al. 1970).
HI_21CM_REST_FREQ_MHZ: float = 1420.405751768

#: Optically thin H I 21 cm column density coefficient [cm^-2 / (K km s^-1)]
#: (Dickey & Lockman 1990; Draine 2011).
HI_21CM_COLUMN_COEFF_CM2_PER_K_KMS: float = 1.82243e18

#: Extragalactic H I mass coefficient [M_sun / (Mpc^2 Jy km s^-1)] (Meyer et al. 2017).
HI_21CM_MASS_COEFF_MSUN: float = 2.356e5

#: Default present-day CMB monopole temperature [K] (Fixsen 2009, ApJ, 707, 916).
T_CMB_K_DEFAULT: float = 2.7255

#: Furlanetto, Oh & Briggs (2006, Eq. 26) 21 cm brightness temperature prefactor [mK].
EOR_DELTA_TB_PREFACTOR_MK: float = 27.0

#: Exact speed of light in vacuum [m s^-1] (SI 2019 / CODATA 2018).
C_M_S: float = 299_792_458.0

#: Exact Boltzmann constant [J K^-1] (SI 2019 / CODATA 2018).
KB_J_K: float = 1.380_649e-23

#: Jansky unit conversion [W m^-2 Hz^-1 Jy^-1].
JY_W_M2_HZ: float = 1.0e-26

#: Arcseconds per radian (180 * 3600 / pi).
ARCSEC_PER_RAD: float = 648_000.0 / math.pi

#: Gaussian beam solid-angle factor pi / (4 ln 2) relating FWHM^2 to Omega_beam.
_GAUSSIAN_BEAM_FACTOR: float = math.pi / (4.0 * math.log(2.0))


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


def hi_21cm_obs_frequency_mhz(redshift: float) -> float:
    """Return the observed H I 21 cm frequency in MHz at a given redshift.

    Computes :math:`\\nu_{\\mathrm{obs}} = \\nu_0 / (1 + z)` using the exact
    rest-frame hyperfine transition frequency
    :math:`\\nu_0 = 1420.405751768\\,\\mathrm{MHz}`.

    Parameters
    ----------
    redshift:
        Source redshift :math:`z` (must satisfy :math:`z > -1`).

    Returns
    -------
    float
        Observed frequency in MHz.

    Raises
    ------
    ValueError
        If ``redshift`` is boolean, non-numeric, non-finite, or ``<= -1``.
    """
    z = _require_finite_float(redshift, "redshift")
    if z <= -1.0:
        raise ValueError(f"redshift must be strictly greater than -1, got {redshift!r}")
    return HI_21CM_REST_FREQ_MHZ / (1.0 + z)


def redshift_from_21cm_frequency_mhz(freq_mhz: float) -> float:
    """Return the redshift corresponding to an observed H I 21 cm frequency.

    Computes :math:`z = \\nu_0 / \\nu_{\\mathrm{obs}} - 1` using
    :math:`\\nu_0 = 1420.405751768\\,\\mathrm{MHz}`.

    Parameters
    ----------
    freq_mhz:
        Observed 21 cm frequency in MHz (must be strictly positive).

    Returns
    -------
    float
        Corresponding redshift :math:`z`.

    Raises
    ------
    ValueError
        If ``freq_mhz`` is boolean, non-numeric, non-finite, or ``<= 0``.
    """
    nu = _validate_positive(freq_mhz, "freq_mhz")
    return (HI_21CM_REST_FREQ_MHZ / nu) - 1.0


def hi_column_from_21cm_tb_cm2(integrated_tb_k_kms: float) -> float:
    """Compute optically thin H I column density from integrated 21 cm brightness temperature.

    Evaluates the standard optically thin relation (Dickey & Lockman 1990;
    Draine 2011):

    .. math::

        N_{\\mathrm{HI}} = 1.82243 \\times 10^{18}\\,\\mathrm{cm}^{-2}
        \\left(\\frac{\\int T_b(v)\\,dv}{\\mathrm{K\\,km\\,s^{-1}}}\\right).

    Parameters
    ----------
    integrated_tb_k_kms:
        Velocity-integrated 21 cm brightness temperature
        :math:`\\int T_b\\,dv` in :math:`\\mathrm{K\\,km\\,s^{-1}}` (non-negative).

    Returns
    -------
    float
        Optically thin H I column density :math:`N_{\\mathrm{HI}}` in :math:`\\mathrm{cm}^{-2}`.

    Raises
    ------
    ValueError
        If ``integrated_tb_k_kms`` is boolean, non-numeric, non-finite, or negative.
    """
    tb_int = _validate_non_negative(integrated_tb_k_kms, "integrated_tb_k_kms")
    return HI_21CM_COLUMN_COEFF_CM2_PER_K_KMS * tb_int


def hi_mass_from_21cm_flux_msun(
    s_int_jy_kms: float,
    luminosity_distance_mpc: float,
    *,
    redshift: float = 0.0,
) -> float:
    """Compute extragalactic H I mass from integrated 21 cm flux density.

    Evaluates the standard optically thin extragalactic relation
    (Meyer et al. 2017, PASA, 34, e052):

    .. math::

        M_{\\mathrm{HI}} = \\frac{2.356 \\times 10^5}{1 + z}
        \\left(\\frac{D_L}{\\mathrm{Mpc}}\\right)^2
        \\left(\\frac{S_{\\mathrm{int}}}{\\mathrm{Jy\\,km\\,s^{-1}}}\\right)\\,M_\\odot.

    Parameters
    ----------
    s_int_jy_kms:
        Velocity-integrated 21 cm flux density :math:`S_{\\mathrm{int}}` in
        :math:`\\mathrm{Jy\\,km\\,s^{-1}}` (non-negative).
    luminosity_distance_mpc:
        Luminosity distance :math:`D_L` in Mpc (non-negative).
    redshift:
        Cosmological redshift :math:`z` (default ``0.0``, must be non-negative).

    Returns
    -------
    float
        H I mass :math:`M_{\\mathrm{HI}}` in solar masses (:math:`M_\\odot`).

    Raises
    ------
    ValueError
        If any argument is boolean, non-numeric, non-finite, or negative.
    """
    s_int = _validate_non_negative(s_int_jy_kms, "s_int_jy_kms")
    d_l = _validate_non_negative(luminosity_distance_mpc, "luminosity_distance_mpc")
    z = _validate_non_negative(redshift, "redshift")
    return (HI_21CM_MASS_COEFF_MSUN / (1.0 + z)) * (d_l * d_l) * s_int


def eor_21cm_delta_tb_mk(
    redshift: float,
    x_hi: float,
    delta_b: float,
    t_spin_k: float,
    *,
    omega_b_h2: float = 0.02242,
    omega_m_h2: float = 0.1424,
    h: float = 0.6766,
) -> float:
    """Compute the EoR differential 21 cm brightness temperature in mK.

    Evaluates Furlanetto, Oh & Briggs (2006, Phys. Rep., 433, 181, Eq. 26)
    against the CMB background :math:`T_{\\mathrm{CMB}}(z) = 2.7255(1 + z)\\,\\mathrm{K}`:

    .. math::

        \\delta T_b = 27\\,x_{\\mathrm{HI}}(1 + \\delta_b)
        \\left(\\frac{\\Omega_b h^2}{0.023}\\right)
        \\left(\\frac{0.15}{\\Omega_m h^2}\\frac{1 + z}{10}\\right)^{1/2}
        \\left(1 - \\frac{T_{\\mathrm{CMB}}(z)}{T_S}\\right)\\,\\mathrm{mK}.

    Yields emission (:math:`\\delta T_b > 0`) when :math:`T_S > T_{\\mathrm{CMB}}(z)`,
    absorption (:math:`\\delta T_b < 0`) when :math:`T_S < T_{\\mathrm{CMB}}(z)`,
    and zero when :math:`x_{\\mathrm{HI}} = 0`, :math:`\\delta_b = -1`, or
    :math:`T_S = T_{\\mathrm{CMB}}(z)`.

    Parameters
    ----------
    redshift:
        Cosmological redshift :math:`z` (non-negative).
    x_hi:
        Neutral hydrogen fraction :math:`x_{\\mathrm{HI}} \\in [0, 1]`.
    delta_b:
        Baryon overdensity :math:`\\delta_b = (\\rho_b - \\bar{\\rho}_b) / \\bar{\\rho}_b`
        (must satisfy :math:`\\delta_b \\ge -1`).
    t_spin_k:
        21 cm spin temperature :math:`T_S` in K (strictly positive).
    omega_b_h2:
        Physical baryon density :math:`\\Omega_b h^2` (default Planck 2018: ``0.02242``).
    omega_m_h2:
        Physical total matter density :math:`\\Omega_m h^2` (default Planck 2018: ``0.1424``).
    h:
        Dimensionless Hubble parameter :math:`H_0 / (100\\,\\mathrm{km\\,s^{-1}\\,Mpc^{-1}})`
        (default Planck 2018: ``0.6766``, validated to be strictly positive; in the
        matter-dominated Eq. 26 scaling the Hubble dependence is absorbed into
        ``omega_b_h2`` and ``omega_m_h2``).

    Returns
    -------
    float
        Differential 21 cm brightness temperature :math:`\\delta T_b` in mK.

    Raises
    ------
    ValueError
        If any argument is boolean, non-numeric, non-finite, or outside its
        physical domain.
    """
    z = _validate_non_negative(redshift, "redshift")
    x_neutral = _require_finite_float(x_hi, "x_hi")
    if x_neutral < 0.0 or x_neutral > 1.0:
        raise ValueError(f"x_hi must lie in [0, 1], got {x_hi!r}")
    delta = _require_finite_float(delta_b, "delta_b")
    if delta < -1.0:
        raise ValueError(f"delta_b must be >= -1, got {delta_b!r}")
    t_spin = _validate_positive(t_spin_k, "t_spin_k")
    ob_h2 = _validate_positive(omega_b_h2, "omega_b_h2")
    om_h2 = _validate_positive(omega_m_h2, "omega_m_h2")
    _validate_positive(h, "h")

    t_cmb_z = T_CMB_K_DEFAULT * (1.0 + z)
    cosmo_factor = (ob_h2 / 0.023) * math.sqrt((0.15 / om_h2) * ((1.0 + z) / 10.0))
    spin_contrast = 1.0 - (t_cmb_z / t_spin)
    return EOR_DELTA_TB_PREFACTOR_MK * x_neutral * (1.0 + delta) * cosmo_factor * spin_contrast


def rayleigh_jeans_tb_to_flux_jy(
    tb_k: float,
    freq_ghz: float,
    beam_fwhm_arcsec: float,
) -> float:
    """Convert Rayleigh-Jeans brightness temperature to flux density over a Gaussian beam.

    Computes the flux density in Jy for a circular Gaussian synthesized beam of
    FWHM :math:`\\theta_{\\mathrm{FWHM}}`:

    .. math::

        S_\\nu = \\frac{2 k_B T_b \\nu^2}{c^2} \\Omega_{\\mathrm{beam}},
        \\qquad
        \\Omega_{\\mathrm{beam}} = \\frac{\\pi}{4 \\ln 2} \\theta_{\\mathrm{FWHM}}^2.

    Negative brightness temperatures (e.g., 21 cm absorption against continuum
    or CMB) are supported and map linearly to negative flux densities.

    Parameters
    ----------
    tb_k:
        Brightness temperature :math:`T_b` in K (any finite real number).
    freq_ghz:
        Observing frequency :math:`\\nu` in GHz (strictly positive).
    beam_fwhm_arcsec:
        Circular Gaussian synthesized beam FWHM in arcseconds (strictly positive).

    Returns
    -------
    float
        Flux density :math:`S_\\nu` in Jy (per beam).

    Raises
    ------
    ValueError
        If any argument is boolean, non-numeric, non-finite, or if ``freq_ghz``
        or ``beam_fwhm_arcsec`` is ``<= 0``.
    """
    tb = _require_finite_float(tb_k, "tb_k")
    nu_ghz = _validate_positive(freq_ghz, "freq_ghz")
    fwhm_arcsec = _validate_positive(beam_fwhm_arcsec, "beam_fwhm_arcsec")

    nu_hz = nu_ghz * 1.0e9
    theta_rad = fwhm_arcsec / ARCSEC_PER_RAD
    omega_beam_sr = _GAUSSIAN_BEAM_FACTOR * theta_rad * theta_rad
    intensity_w_m2_hz_sr = (2.0 * KB_J_K * tb * nu_hz * nu_hz) / (C_M_S * C_M_S)
    return (intensity_w_m2_hz_sr * omega_beam_sr) / JY_W_M2_HZ
