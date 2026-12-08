"""Pure-Python radio continuum SFR, FIR-radio correlation, brightness temperature, and Faraday RM.

Zero-dependency, offline utilities for extragalactic and circumgalactic radio
continuum diagnostics without requiring ``astropy`` or ``scipy``:

- Rayleigh-Jeans synthesized-beam brightness temperature :math:`T_b` for
  elliptical Gaussian beams (Wilson, Rohlfs & Hüttemeister 2013; Condon 1992).
- K-corrected rest-frame radio spectral luminosity :math:`L_\\nu` in
  :math:`\\mathrm{W\\,Hz^{-1}}` under the power-law convention
  :math:`S_\\nu \\propto \\nu^\\alpha`.
- 1.4 GHz radio star-formation rate calibration (Murphy et al. 2011).
- Total infrared-to-radio correlation parameter :math:`q_{\\mathrm{IR}}`
  (Helou et al. 1985; Bell 2003; Ivison et al. 2010).
- Thermal free-free fraction :math:`f_{\\mathrm{th}}(\\nu)` decomposition
  (Condon 1992).
- Uniform-slab Faraday rotation measure :math:`\\mathrm{RM}` and polarization
  position-angle rotation :math:`\\Delta\\chi = \\mathrm{RM}\\,\\lambda^2`
  (Rybicki & Lightman 1979).

All physical constants follow SI 2019 / CODATA 2018 exact definitions and
IAU 2012/2015 astronomical length standards.

References
----------
- Helou, G., Soifer, B. T., & Rowan-Robinson, M. (1985), ApJ, 298, L7
  (FIR-radio correlation :math:`q` parameter).
- Condon, J. J. (1992), ARA&A, 30, 575, Eq. 6
  (radio emission from normal galaxies, thermal/non-thermal decomposition).
- Bell, E. F. (2003), ApJ, 586, 794
  (total IR-radio correlation :math:`q_{\\mathrm{IR}} \\approx 2.64`).
- Ivison, R. J., et al. (2010), A&A, 518, L31
  (Herschel total IR-to-1.4 GHz :math:`q_{\\mathrm{IR}}` definition).
- Murphy, E. J., et al. (2011), ApJ, 737, 67, Eq. 17
  (calibrating 1.4 GHz radio continuum star-formation rates).
- Rybicki, G. B., & Lightman, A. P. (1979), *Radiative Processes in
  Astrophysics*, Wiley (Faraday rotation measure and plasma dispersion).
- Wilson, T. L., Rohlfs, K., & Hüttemeister, S. (2013), *Tools of Radio
  Astronomy*, 6th ed., Springer (Rayleigh-Jeans brightness temperature).
"""

from __future__ import annotations

import math
from dataclasses import dataclass
from typing import Any

__all__ = [
    "ALPHA_FREE_FREE_THIN",
    "ALPHA_SYNCHROTRON_DEFAULT",
    "ARCSEC_PER_RAD",
    "AU_M",
    "C_CM_S",
    "C_M_S",
    "E_CHARGE_ESU",
    "FARADAY_RM_COEFF_RAD_M2",
    "FIR_RADIO_BANDWIDTH_HZ",
    "JY_W_M2_HZ",
    "KB_J_K",
    "M_E_G",
    "MPC_M",
    "MURPHY11_RADIO_SFR_COEFF",
    "PC_M",
    "FaradaySlab",
    "RadioContinuumDiagnostics",
    "RadioContinuumObservation",
    "condon92_thermal_fraction",
    "faraday_rotation_angle_rad",
    "faraday_rotation_measure_rad_m2",
    "fir_radio_q_ir",
    "murphy11_radio_sfr_msun_yr",
    "radio_brightness_temperature_k",
    "radio_k_corrected_luminosity_w_hz",
    "summarize_radio_continuum",
]

#: Exact speed of light in vacuum [m s^-1] (SI 2019 / CODATA 2018).
C_M_S: float = 299_792_458.0

#: Exact speed of light in vacuum [cm s^-1] (SI 2019 / CODATA 2018).
C_CM_S: float = 2.997_924_58e10

#: Exact Boltzmann constant [J K^-1] (SI 2019 / CODATA 2018).
KB_J_K: float = 1.380_649e-23

#: Elementary charge in Gaussian CGS electrostatic units [esu] (SI 2019 / CODATA 2018).
E_CHARGE_ESU: float = 1.602_176_634e-19 * C_CM_S * 0.1

#: Electron rest mass [g] (CODATA 2018).
M_E_G: float = 9.109_383_7015e-28

#: Jansky flux density conversion [W m^-2 Hz^-1 Jy^-1].
JY_W_M2_HZ: float = 1.0e-26

#: Exact astronomical unit [m] (IAU 2012 Resolution B2).
AU_M: float = 149_597_870_700.0

#: Parsec [m] defined as (648000 / pi) au (IAU 2015 Resolution B2).
PC_M: float = (648_000.0 / math.pi) * AU_M

#: Megaparsec [m] (10^6 pc).
MPC_M: float = 1.0e6 * PC_M

#: Arcseconds per radian (180 * 3600 / pi).
ARCSEC_PER_RAD: float = 648_000.0 / math.pi

#: Gaussian beam solid-angle factor pi / (4 ln 2) relating FWHM axes to Omega_b.
_GAUSSIAN_BEAM_FACTOR: float = math.pi / (4.0 * math.log(2.0))

#: Murphy et al. (2011, ApJ, 737, 67, Eq. 17) 1.4 GHz radio SFR coefficient
#: [M_sun yr^-1 (W Hz^-1)^-1], converted from 6.35e-29 (erg s^-1 Hz^-1)^-1.
MURPHY11_RADIO_SFR_COEFF: float = 6.35e-22

#: Nominal IR bandwidth [Hz] in the Helou et al. (1985) / Ivison et al. (2010)
#: FIR-radio correlation definition (c / 80 um = 3.75e12 Hz).
FIR_RADIO_BANDWIDTH_HZ: float = 3.75e12

#: Optically thin thermal free-free radio spectral index (Condon 1992).
ALPHA_FREE_FREE_THIN: float = -0.1

#: Typical optically thin non-thermal synchrotron spectral index (Condon 1992).
ALPHA_SYNCHROTRON_DEFAULT: float = -0.8

#: Uniform-slab Faraday rotation measure prefactor [rad m^-2 cm^3 uG^-1 pc^-1],
#: derived from e^3 / (2 pi m_e^2 c^4) in Gaussian CGS (~0.8119).
FARADAY_RM_COEFF_RAD_M2: float = (
    (E_CHARGE_ESU**3 / (2.0 * math.pi * M_E_G**2 * C_CM_S**4))
    * (PC_M * 1.0e2)
    * 1.0e-6
    * 1.0e4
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


def _validate_open_unit_interval(value: float, name: str) -> float:
    out = _require_finite_float(value, name)
    if out <= 0.0 or out >= 1.0:
        raise ValueError(f"{name} must lie strictly between 0 and 1, got {value!r}")
    return out


def radio_brightness_temperature_k(
    flux_jy: float,
    freq_ghz: float,
    theta_maj_arcsec: float,
    theta_min_arcsec: float,
) -> float:
    """Compute Rayleigh-Jeans synthesized-beam brightness temperature in kelvin.

    Evaluates the standard radio-astronomy relation for an elliptical Gaussian
    synthesized beam with FWHM axes :math:`\\theta_{\\mathrm{maj}}` and
    :math:`\\theta_{\\mathrm{min}}` (Wilson, Rohlfs & Hüttemeister 2013;
    Condon 1992):

    .. math::

        T_b = \\frac{c^2 S_\\nu}{2 k_B \\nu^2 \\Omega_b},
        \\qquad
        \\Omega_b = \\frac{\\pi \\theta_{\\mathrm{maj}} \\theta_{\\mathrm{min}}}{4 \\ln 2},

    which yields :math:`T_b \\approx 1.222 \\times 10^6 \\, S_{\\mathrm{Jy}} /
    [(\\nu/\\mathrm{GHz})^2 \\theta_{\\mathrm{maj}}'' \\theta_{\\mathrm{min}}'']\\,\\mathrm{K}`.

    Parameters
    ----------
    flux_jy:
        Peak or beam-integrated flux density :math:`S_\\nu` in Jy (strictly positive).
    freq_ghz:
        Observing frequency :math:`\\nu` in GHz (strictly positive).
    theta_maj_arcsec:
        Synthesized beam major-axis FWHM in arcseconds (strictly positive).
    theta_min_arcsec:
        Synthesized beam minor-axis FWHM in arcseconds (strictly positive).

    Returns
    -------
    float
        Rayleigh-Jeans brightness temperature :math:`T_b` in K.

    Raises
    ------
    ValueError
        If any argument is boolean, non-numeric, non-finite, or ``<= 0``.
    """
    s_jy = _validate_positive(flux_jy, "flux_jy")
    nu_ghz = _validate_positive(freq_ghz, "freq_ghz")
    maj_arcsec = _validate_positive(theta_maj_arcsec, "theta_maj_arcsec")
    min_arcsec = _validate_positive(theta_min_arcsec, "theta_min_arcsec")

    s_si = s_jy * JY_W_M2_HZ
    nu_hz = nu_ghz * 1.0e9
    theta_maj_rad = maj_arcsec / ARCSEC_PER_RAD
    theta_min_rad = min_arcsec / ARCSEC_PER_RAD
    omega_b_sr = _GAUSSIAN_BEAM_FACTOR * theta_maj_rad * theta_min_rad
    return (C_M_S * C_M_S * s_si) / (2.0 * KB_J_K * nu_hz * nu_hz * omega_b_sr)


def radio_k_corrected_luminosity_w_hz(
    flux_jy: float,
    luminosity_distance_mpc: float,
    redshift: float,
    *,
    alpha: float = ALPHA_SYNCHROTRON_DEFAULT,
) -> float:
    """Compute K-corrected rest-frame radio spectral luminosity in W Hz^-1.

    Evaluates the standard cosmological K-correction under the power-law
    flux density convention :math:`S_\\nu \\propto \\nu^\\alpha` (Condon 1992):

    .. math::

        L_\\nu = 4\\pi D_L^2 S_\\nu (1 + z)^{-(1 + \\alpha)},

    returning the rest-frame monochromatic luminosity at the observing
    frequency in :math:`\\mathrm{W\\,Hz^{-1}}`.

    Parameters
    ----------
    flux_jy:
        Observed flux density :math:`S_\\nu` in Jy (strictly positive).
    luminosity_distance_mpc:
        Luminosity distance :math:`D_L` in Mpc (strictly positive).
    redshift:
        Source cosmological redshift :math:`z` (non-negative).
    alpha:
        Radio spectral index :math:`\\alpha` in :math:`S_\\nu \\propto \\nu^\\alpha`
        (default ``-0.8`` for optically thin synchrotron emission).

    Returns
    -------
    float
        Rest-frame spectral luminosity :math:`L_\\nu` in :math:`\\mathrm{W\\,Hz^{-1}}`.

    Raises
    ------
    ValueError
        If any argument is boolean, non-numeric, non-finite, or outside its
        physical domain.
    """
    s_jy = _validate_positive(flux_jy, "flux_jy")
    d_l_mpc = _validate_positive(luminosity_distance_mpc, "luminosity_distance_mpc")
    z = _validate_non_negative(redshift, "redshift")
    alpha_val = _require_finite_float(alpha, "alpha")

    d_l_m = d_l_mpc * MPC_M
    s_si = s_jy * JY_W_M2_HZ
    k_factor = math.pow(1.0 + z, -(1.0 + alpha_val))
    return 4.0 * math.pi * d_l_m * d_l_m * s_si * k_factor


def murphy11_radio_sfr_msun_yr(l_1p4ghz_w_hz: float) -> float:
    """Compute star-formation rate from 1.4 GHz radio luminosity (Murphy et al. 2011).

    Evaluates Murphy et al. (2011, ApJ, 737, 67, Eq. 17) assuming a Kroupa
    initial mass function, converted from CGS
    (:math:`6.35 \\times 10^{-29}\\,M_\\odot\\,\\mathrm{yr}^{-1}\\,(\\mathrm{erg\\,s^{-1}\\,Hz^{-1}})^{-1}`)
    to SI using :math:`1\\,\\mathrm{W} = 10^7\\,\\mathrm{erg\\,s^{-1}}`:

    .. math::

        \\mathrm{SFR}_{1.4\\,\\mathrm{GHz}} = 6.35 \\times 10^{-22}
        \\left(\\frac{L_{1.4\\,\\mathrm{GHz}}}{\\mathrm{W\\,Hz^{-1}}}\\right)
        \\,M_\\odot\\,\\mathrm{yr}^{-1}.

    Parameters
    ----------
    l_1p4ghz_w_hz:
        Rest-frame 1.4 GHz spectral luminosity :math:`L_{1.4\\,\\mathrm{GHz}}`
        in :math:`\\mathrm{W\\,Hz^{-1}}` (strictly positive).

    Returns
    -------
    float
        Star-formation rate in :math:`M_\\odot\\,\\mathrm{yr}^{-1}`.

    Raises
    ------
    ValueError
        If ``l_1p4ghz_w_hz`` is boolean, non-numeric, non-finite, or ``<= 0``.
    """
    lum = _validate_positive(l_1p4ghz_w_hz, "l_1p4ghz_w_hz")
    return MURPHY11_RADIO_SFR_COEFF * lum


def fir_radio_q_ir(l_ir_w: float, l_1p4ghz_w_hz: float) -> float:
    """Compute the total infrared-to-radio luminosity ratio :math:`q_{\\mathrm{IR}}`.

    Evaluates the logarithmic total IR (8--1000 um) to rest-frame 1.4 GHz
    luminosity ratio (Helou et al. 1985; Bell 2003; Ivison et al. 2010):

    .. math::

        q_{\\mathrm{IR}} = \\log_{10}\\!\\left(\\frac{L_{\\mathrm{IR}}}
        {3.75 \\times 10^{12}\\,\\mathrm{W}}\\right)
        - \\log_{10}\\!\\left(\\frac{L_{1.4\\,\\mathrm{GHz}}}
        {\\mathrm{W\\,Hz^{-1}}}\\right).

    Typical star-forming galaxies follow :math:`q_{\\mathrm{IR}} \\approx 2.64`
    (Bell 2003); radio-loud AGN exhibit significantly lower values.

    Parameters
    ----------
    l_ir_w:
        Total infrared luminosity :math:`L_{\\mathrm{IR}}` (8--1000 um) in W
        (strictly positive).
    l_1p4ghz_w_hz:
        Rest-frame 1.4 GHz spectral luminosity :math:`L_{1.4\\,\\mathrm{GHz}}`
        in :math:`\\mathrm{W\\,Hz^{-1}}` (strictly positive).

    Returns
    -------
    float
        Dimensionless FIR-radio correlation index :math:`q_{\\mathrm{IR}}`.

    Raises
    ------
    ValueError
        If either luminosity is boolean, non-numeric, non-finite, or ``<= 0``.
    """
    l_ir = _validate_positive(l_ir_w, "l_ir_w")
    l_radio = _validate_positive(l_1p4ghz_w_hz, "l_1p4ghz_w_hz")
    return math.log10(l_ir / FIR_RADIO_BANDWIDTH_HZ) - math.log10(l_radio)


def condon92_thermal_fraction(
    freq_ghz: float,
    *,
    thermal_frac_1ghz: float = 0.10,
    alpha_nt: float = ALPHA_SYNCHROTRON_DEFAULT,
) -> float:
    """Compute the thermal free-free fraction of radio continuum emission (Condon 1992).

    Evaluates Condon (1992, ARA&A, 30, 575, Eq. 6) assuming optically thin
    thermal bremsstrahlung with spectral index
    :math:`\\alpha_{\\mathrm{th}} = -0.1`:

    .. math::

        f_{\\mathrm{th}}(\\nu) = \\left[
            1 + \\frac{1 - f_{\\mathrm{th},1}}{f_{\\mathrm{th},1}}
            \\left(\\frac{\\nu}{1\\,\\mathrm{GHz}}\\right)^{\\alpha_{\\mathrm{nt}} + 0.1}
        \\right]^{-1}.

    Returns ``thermal_frac_1ghz`` identically at ``freq_ghz == 1.0`` and
    increases monotonically with frequency whenever :math:`\\alpha_{\\mathrm{nt}} < -0.1`.

    Parameters
    ----------
    freq_ghz:
        Rest-frame radio frequency :math:`\\nu` in GHz (strictly positive).
    thermal_frac_1ghz:
        Thermal free-free fraction at 1 GHz, :math:`f_{\\mathrm{th},1} \\in (0, 1)`
        (default ``0.10``).
    alpha_nt:
        Non-thermal synchrotron spectral index :math:`\\alpha_{\\mathrm{nt}}`
        (default ``-0.8``).

    Returns
    -------
    float
        Thermal free-free fraction :math:`f_{\\mathrm{th}}(\\nu) \\in [0, 1]`.

    Raises
    ------
    ValueError
        If any argument is boolean, non-numeric, non-finite, or outside its
        physical domain.
    """
    nu_ghz = _validate_positive(freq_ghz, "freq_ghz")
    f_th_1 = _validate_open_unit_interval(thermal_frac_1ghz, "thermal_frac_1ghz")
    alpha_nt_val = _require_finite_float(alpha_nt, "alpha_nt")

    if nu_ghz == 1.0:
        return f_th_1

    exponent = alpha_nt_val - ALPHA_FREE_FREE_THIN
    ratio = (1.0 - f_th_1) / f_th_1
    log_term = math.log(ratio) + exponent * math.log(nu_ghz)
    if log_term > 709.0:
        return 0.0
    if log_term < -709.0:
        return 1.0
    return 1.0 / (1.0 + math.exp(log_term))


def faraday_rotation_measure_rad_m2(
    n_e_cm3: float,
    b_parallel_ug: float,
    path_length_pc: float,
) -> float:
    """Compute uniform-slab Faraday rotation measure in rad m^-2.

    Evaluates the line-of-sight Faraday rotation measure for a uniform
    magnetized thermal plasma slab (Rybicki & Lightman 1979):

    .. math::

        \\mathrm{RM} = \\frac{e^3}{2\\pi m_e^2 c^4} \\int n_e B_\\parallel \\, dl
        \\approx 0.8119 \\left(\\frac{n_e}{\\mathrm{cm}^{-3}}\\right)
        \\left(\\frac{B_\\parallel}{\\mu\\mathrm{G}}\\right)
        \\left(\\frac{L}{\\mathrm{pc}}\\right)\\,\\mathrm{rad\\,m^{-2}}.

    The sign of :math:`\\mathrm{RM}` follows the sign of :math:`B_\\parallel`
    (positive when the magnetic field points toward the observer).

    Parameters
    ----------
    n_e_cm3:
        Free-electron number density :math:`n_e` in :math:`\\mathrm{cm}^{-3}`
        (strictly positive).
    b_parallel_ug:
        Line-of-sight magnetic field component :math:`B_\\parallel` in
        :math:`\\mu\\mathrm{G}` (signed finite real number).
    path_length_pc:
        Path length :math:`L` through the magnetized slab in pc (strictly positive).

    Returns
    -------
    float
        Faraday rotation measure :math:`\\mathrm{RM}` in :math:`\\mathrm{rad\\,m^{-2}}`.

    Raises
    ------
    ValueError
        If any argument is boolean, non-numeric, non-finite, or if ``n_e_cm3``
        or ``path_length_pc`` is ``<= 0``.
    """
    n_e = _validate_positive(n_e_cm3, "n_e_cm3")
    b_par = _require_finite_float(b_parallel_ug, "b_parallel_ug")
    length_pc = _validate_positive(path_length_pc, "path_length_pc")
    return FARADAY_RM_COEFF_RAD_M2 * n_e * b_par * length_pc


def faraday_rotation_angle_rad(rm_rad_m2: float, freq_ghz: float) -> float:
    """Compute Faraday polarization rotation angle in radians.

    Evaluates :math:`\\Delta\\chi = \\mathrm{RM}\\,\\lambda^2 = \\mathrm{RM}\\,(c / \\nu)^2`
    (Rybicki & Lightman 1979).

    Parameters
    ----------
    rm_rad_m2:
        Faraday rotation measure :math:`\\mathrm{RM}` in :math:`\\mathrm{rad\\,m^{-2}}`
        (signed finite real number).
    freq_ghz:
        Observing frequency :math:`\\nu` in GHz (strictly positive).

    Returns
    -------
    float
        Polarization angle rotation :math:`\\Delta\\chi` in radians.

    Raises
    ------
    ValueError
        If any argument is boolean, non-numeric, non-finite, or if ``freq_ghz <= 0``.
    """
    rm = _require_finite_float(rm_rad_m2, "rm_rad_m2")
    nu_ghz = _validate_positive(freq_ghz, "freq_ghz")
    wavelength_m = C_M_S / (nu_ghz * 1.0e9)
    return rm * wavelength_m * wavelength_m


@dataclass(frozen=True)
class RadioContinuumObservation:
    """Immutable, validated container for a radio continuum source observation.

    Attributes
    ----------
    flux_jy:
        Observed flux density :math:`S_\\nu` in Jy (strictly positive).
    freq_ghz:
        Observing frequency :math:`\\nu_{\\mathrm{obs}}` in GHz (strictly positive).
    luminosity_distance_mpc:
        Luminosity distance :math:`D_L` in Mpc (strictly positive).
    redshift:
        Source redshift :math:`z` (non-negative).
    theta_maj_arcsec:
        Synthesized beam major-axis FWHM in arcseconds (strictly positive).
    theta_min_arcsec:
        Synthesized beam minor-axis FWHM in arcseconds (strictly positive).
    alpha:
        Power-law radio spectral index :math:`\\alpha` in
        :math:`S_\\nu \\propto \\nu^\\alpha` (default ``-0.8``).
    """

    flux_jy: float
    freq_ghz: float
    luminosity_distance_mpc: float
    redshift: float
    theta_maj_arcsec: float
    theta_min_arcsec: float
    alpha: float = ALPHA_SYNCHROTRON_DEFAULT

    def __post_init__(self) -> None:
        object.__setattr__(self, "flux_jy", _validate_positive(self.flux_jy, "flux_jy"))
        object.__setattr__(self, "freq_ghz", _validate_positive(self.freq_ghz, "freq_ghz"))
        object.__setattr__(
            self,
            "luminosity_distance_mpc",
            _validate_positive(self.luminosity_distance_mpc, "luminosity_distance_mpc"),
        )
        object.__setattr__(self, "redshift", _validate_non_negative(self.redshift, "redshift"))
        object.__setattr__(
            self,
            "theta_maj_arcsec",
            _validate_positive(self.theta_maj_arcsec, "theta_maj_arcsec"),
        )
        object.__setattr__(
            self,
            "theta_min_arcsec",
            _validate_positive(self.theta_min_arcsec, "theta_min_arcsec"),
        )
        object.__setattr__(self, "alpha", _require_finite_float(self.alpha, "alpha"))

    def brightness_temperature_k(self) -> float:
        """Return Rayleigh-Jeans synthesized-beam brightness temperature in K."""
        return radio_brightness_temperature_k(
            self.flux_jy,
            self.freq_ghz,
            self.theta_maj_arcsec,
            self.theta_min_arcsec,
        )

    def k_corrected_luminosity_w_hz(self) -> float:
        """Return K-corrected rest-frame luminosity at ``freq_ghz`` in W Hz^-1."""
        return radio_k_corrected_luminosity_w_hz(
            self.flux_jy,
            self.luminosity_distance_mpc,
            self.redshift,
            alpha=self.alpha,
        )

    def luminosity_1p4ghz_w_hz(self) -> float:
        """Return rest-frame 1.4 GHz spectral luminosity in W Hz^-1.

        Scales the K-corrected luminosity from ``freq_ghz`` to 1.4 GHz using
        the observation's spectral index :math:`\\alpha`:
        :math:`L_{1.4} = L_{\\nu_{\\mathrm{obs}}} (1.4 / \\nu_{\\mathrm{obs}})^\\alpha`.
        """
        l_obs_rest = self.k_corrected_luminosity_w_hz()
        if self.freq_ghz == 1.4:
            return l_obs_rest
        return l_obs_rest * math.pow(1.4 / self.freq_ghz, self.alpha)


@dataclass(frozen=True)
class RadioContinuumDiagnostics:
    """Immutable summary of derived radio continuum physical diagnostics.

    Attributes
    ----------
    brightness_temperature_k:
        Synthesized-beam Rayleigh-Jeans brightness temperature [K].
    luminosity_w_hz:
        K-corrected rest-frame spectral luminosity at the observing frequency
        [W Hz^-1].
    luminosity_1p4ghz_w_hz:
        Rest-frame 1.4 GHz spectral luminosity [W Hz^-1].
    sfr_1p4ghz_msun_yr:
        Murphy et al. (2011) 1.4 GHz star-formation rate [M_sun yr^-1].
    thermal_fraction:
        Condon (1992) thermal free-free fraction at the rest-frame frequency
        :math:`\\nu_{\\mathrm{obs}}(1 + z)`.
    q_ir:
        Optional FIR-radio correlation index :math:`q_{\\mathrm{IR}}` when
        ``l_ir_w`` is supplied, otherwise ``None``.
    """

    brightness_temperature_k: float
    luminosity_w_hz: float
    luminosity_1p4ghz_w_hz: float
    sfr_1p4ghz_msun_yr: float
    thermal_fraction: float
    q_ir: float | None = None

    def __post_init__(self) -> None:
        object.__setattr__(
            self,
            "brightness_temperature_k",
            _validate_positive(self.brightness_temperature_k, "brightness_temperature_k"),
        )
        object.__setattr__(
            self,
            "luminosity_w_hz",
            _validate_positive(self.luminosity_w_hz, "luminosity_w_hz"),
        )
        object.__setattr__(
            self,
            "luminosity_1p4ghz_w_hz",
            _validate_positive(self.luminosity_1p4ghz_w_hz, "luminosity_1p4ghz_w_hz"),
        )
        object.__setattr__(
            self,
            "sfr_1p4ghz_msun_yr",
            _validate_positive(self.sfr_1p4ghz_msun_yr, "sfr_1p4ghz_msun_yr"),
        )
        f_th = _require_finite_float(self.thermal_fraction, "thermal_fraction")
        if f_th < 0.0 or f_th > 1.0:
            raise ValueError(f"thermal_fraction must lie in [0, 1], got {self.thermal_fraction!r}")
        object.__setattr__(self, "thermal_fraction", f_th)
        if self.q_ir is not None:
            object.__setattr__(self, "q_ir", _require_finite_float(self.q_ir, "q_ir"))


@dataclass(frozen=True)
class FaradaySlab:
    """Immutable, validated uniform magnetized plasma slab for Faraday rotation.

    Attributes
    ----------
    n_e_cm3:
        Free-electron density :math:`n_e` in :math:`\\mathrm{cm}^{-3}` (strictly positive).
    b_parallel_ug:
        Line-of-sight magnetic field :math:`B_\\parallel` in :math:`\\mu\\mathrm{G}`
        (signed finite real number).
    path_length_pc:
        Path length :math:`L` in pc (strictly positive).
    """

    n_e_cm3: float
    b_parallel_ug: float
    path_length_pc: float

    def __post_init__(self) -> None:
        object.__setattr__(self, "n_e_cm3", _validate_positive(self.n_e_cm3, "n_e_cm3"))
        object.__setattr__(
            self,
            "b_parallel_ug",
            _require_finite_float(self.b_parallel_ug, "b_parallel_ug"),
        )
        object.__setattr__(
            self,
            "path_length_pc",
            _validate_positive(self.path_length_pc, "path_length_pc"),
        )

    def rotation_measure_rad_m2(self) -> float:
        """Return the slab Faraday rotation measure in rad m^-2."""
        return faraday_rotation_measure_rad_m2(
            self.n_e_cm3,
            self.b_parallel_ug,
            self.path_length_pc,
        )

    def rotation_angle_rad(self, freq_ghz: float) -> float:
        """Return the Faraday polarization rotation angle at ``freq_ghz`` in rad."""
        return faraday_rotation_angle_rad(self.rotation_measure_rad_m2(), freq_ghz)


def summarize_radio_continuum(
    observation: RadioContinuumObservation,
    *,
    l_ir_w: float | None = None,
    thermal_frac_1ghz: float = 0.10,
    alpha_nt: float = ALPHA_SYNCHROTRON_DEFAULT,
) -> RadioContinuumDiagnostics:
    """Compute a complete set of radio continuum diagnostics for an observation.

    Parameters
    ----------
    observation:
        Validated :class:`RadioContinuumObservation` instance.
    l_ir_w:
        Optional total IR (8--1000 um) luminosity in W used to compute
        :math:`q_{\\mathrm{IR}}` (strictly positive when provided).
    thermal_frac_1ghz:
        Thermal free-free fraction at rest-frame 1 GHz (default ``0.10``).
    alpha_nt:
        Non-thermal synchrotron spectral index for thermal-fraction scaling
        (default ``-0.8``).

    Returns
    -------
    RadioContinuumDiagnostics
        Frozen diagnostics summary.

    Raises
    ------
    TypeError
        If ``observation`` is not a :class:`RadioContinuumObservation`.
    ValueError
        If any optional parameter is outside its physical domain.
    """
    if not isinstance(observation, RadioContinuumObservation):
        raise TypeError(
            f"observation must be a RadioContinuumObservation, got {type(observation).__name__}"
        )

    tb_k = observation.brightness_temperature_k()
    l_obs_rest = observation.k_corrected_luminosity_w_hz()
    l_1p4 = observation.luminosity_1p4ghz_w_hz()
    sfr = murphy11_radio_sfr_msun_yr(l_1p4)
    rest_freq_ghz = observation.freq_ghz * (1.0 + observation.redshift)
    f_th = condon92_thermal_fraction(
        rest_freq_ghz,
        thermal_frac_1ghz=thermal_frac_1ghz,
        alpha_nt=alpha_nt,
    )
    q_ir_val = fir_radio_q_ir(l_ir_w, l_1p4) if l_ir_w is not None else None
    return RadioContinuumDiagnostics(
        brightness_temperature_k=tb_k,
        luminosity_w_hz=l_obs_rest,
        luminosity_1p4ghz_w_hz=l_1p4,
        sfr_1p4ghz_msun_yr=sfr,
        thermal_fraction=f_th,
        q_ir=q_ir_val,
    )
