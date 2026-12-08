"""Pure-Python CMB radiation field and thermal/kinetic Sunyaev-Zel'dovich utilities.

Zero-dependency, offline utilities for computing the Cosmic Microwave Background
(CMB) blackbody temperature, radiation energy density, equivalent magnetic field
strength :math:`B_{\\mathrm{CMB}}(z)`, photon number density, and non-relativistic
thermal and kinetic Sunyaev-Zel'dovich (tSZ/kSZ) spectral distortions without
requiring ``astropy`` or ``scipy``.

All physical constants follow CODATA 2018 / SI 2019 exact Gaussian CGS values,
with the default present-day CMB monopole temperature
:math:`T_{\\mathrm{CMB},0} = 2.72548\\,\\mathrm{K}` (Fixsen 2009).

References
----------
- Fixsen, D. J. (2009), ApJ, 707, 916
  (COBE/FIRAS + WMAP CMB monopole temperature
  :math:`T_0 = 2.72548 \\pm 0.00057\\,\\mathrm{K}`).
- Sunyaev, R. A., & Zel'dovich, Y. B. (1970), Ap&SS, 7, 3; (1972), CoASP, 4, 173
  (thermal and kinetic Sunyaev-Zel'dovich spectral distortions).
- Birkinshaw, M. (1999), Physics Reports, 310, 97
  (review of the Sunyaev-Zel'dovich effect and its frequency dependence).
- Carlstrom, J. E., Holder, G. P., & Reese, E. D. (2002), ARA&A, 40, 643
  (cosmology with the Sunyaev-Zel'dovich effect; :math:`g(x)` crossover near
  :math:`217.5\\,\\mathrm{GHz}`).
"""

from __future__ import annotations

from dataclasses import dataclass
import math
from typing import Any

__all__ = [
    "A_RAD_ERG_CM3_K4",
    "C_CM_S",
    "C_KMS",
    "G_TO_UG",
    "GHZ_TO_HZ",
    "H_PLANCK_ERG_S",
    "K_TO_UK",
    "KB_ERG_K",
    "T_CMB0_K_DEFAULT",
    "TSZ_NULL_X",
    "ZETA_3",
    "CmbRadiationState",
    "SzDistortionState",
    "cmb_energy_density_erg_cm3",
    "cmb_equivalent_bfield_ug",
    "cmb_photon_number_density_cm3",
    "cmb_temperature_k",
    "evaluate_cmb_radiation_state",
    "evaluate_sz_distortion",
    "ksz_delta_t_uk",
    "tsz_delta_t_uk",
    "tsz_dimensionless_x",
    "tsz_null_frequency_ghz",
    "tsz_spectral_function_g",
]

#: Exact speed of light in vacuum [cm s^-1] (SI 2019 / CODATA 2018).
C_CM_S: float = 2.997_924_58e10

#: Exact speed of light in vacuum [km s^-1] (SI 2019 / CODATA 2018).
C_KMS: float = 299_792.458

#: Exact Planck constant in CGS [erg s] (SI 2019 / CODATA 2018).
H_PLANCK_ERG_S: float = 6.626_070_15e-27

#: Exact Boltzmann constant in CGS [erg K^-1] (SI 2019 / CODATA 2018).
KB_ERG_K: float = 1.380_649e-16

#: Radiation density constant :math:`a_{\\mathrm{rad}} = 8 \\pi^5 k_B^4 / (15 h^3 c^3)`
#: [:math:`\\mathrm{erg\\,cm^{-3}\\,K^{-4}}`].
A_RAD_ERG_CM3_K4: float = (
    8.0 * math.pow(math.pi, 5) * math.pow(KB_ERG_K, 4)
) / (15.0 * math.pow(H_PLANCK_ERG_S, 3) * math.pow(C_CM_S, 3))

#: Apéry's constant :math:`\\zeta(3) = \\sum_{n=1}^{\\infty} n^{-3}`.
ZETA_3: float = 1.2020569031595942

#: Default present-day (:math:`z = 0`) CMB monopole temperature [K]
#: (Fixsen 2009, ApJ, 707, 916).
T_CMB0_K_DEFAULT: float = 2.72548

#: Conversion factor from gigahertz to hertz [Hz GHz^-1].
GHZ_TO_HZ: float = 1.0e9

#: Conversion factor from kelvin to microkelvin [uK K^-1].
K_TO_UK: float = 1.0e6

#: Conversion factor from gauss to microgauss [uG G^-1].
G_TO_UG: float = 1.0e6

#: Exact dimensionless frequency :math:`x_0` where the non-relativistic tSZ
#: spectral function crosses zero (:math:`x_0 \\coth(x_0 / 2) - 4 = 0`).
TSZ_NULL_X: float = 3.830016096309075

#: Photon number density prefactor :math:`16 \\pi \\zeta(3) k_B^3 / (h^3 c^3)`
#: [:math:`\\mathrm{cm^{-3}\\,K^{-3}}`].
_PHOTON_DENSITY_PREFACTOR: float = (
    16.0 * math.pi * ZETA_3 * math.pow(KB_ERG_K, 3)
) / (math.pow(H_PLANCK_ERG_S, 3) * math.pow(C_CM_S, 3))

#: Equivalent magnetic field prefactor :math:`\\sqrt{8 \\pi a_{\\mathrm{rad}}} \\times 10^6`
#: [:math:`\\mu\\mathrm{G\\,K^{-2}}`].
_BFIELD_PREFACTOR_UG_K2: float = math.sqrt(8.0 * math.pi * A_RAD_ERG_CM3_K4) * G_TO_UG

#: Small-x threshold below which the cancellation-free Taylor series for g(x) is used.
_TSZ_SMALL_X: float = 1.0e-3

#: Large-x threshold above which coth(x / 2) == 1 to full float64 precision.
_TSZ_LARGE_X: float = 500.0


def _is_bool_like(value: Any) -> bool:
    return isinstance(value, bool) or type(value).__name__ == "bool_"


def _require_finite_float(value: Any, name: str) -> float:
    if _is_bool_like(value) or not isinstance(value, (int, float)):
        raise ValueError(
            f"{name} must be a finite real number, got {type(value).__name__}"
        )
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


def _validate_subluminal_velocity(value: float, name: str = "v_los_kms") -> float:
    out = _require_finite_float(value, name)
    if abs(out) >= C_KMS:
        raise ValueError(
            f"{name} must satisfy |{name}| < c ({C_KMS} km s^-1), got {value!r}"
        )
    return out


@dataclass(frozen=True)
class CmbRadiationState:
    """Immutable snapshot of CMB blackbody radiation properties at redshift *z*.

    Attributes
    ----------
    redshift : float
        Cosmological redshift :math:`z \\ge 0`.
    t_cmb0_k : float
        Present-day (:math:`z = 0`) CMB monopole temperature [K].
    temperature_k : float
        CMB blackbody temperature :math:`T_{\\mathrm{CMB}}(z)` [K].
    energy_density_erg_cm3 : float
        CMB radiation energy density :math:`u_{\\mathrm{CMB}}(z)` [erg cm^-3].
    equivalent_bfield_ug : float
        CMB-equivalent magnetic field :math:`B_{\\mathrm{CMB}}(z)` [uG].
    photon_number_density_cm3 : float
        CMB photon number density :math:`n_\\gamma(z)` [cm^-3].
    """

    redshift: float
    t_cmb0_k: float
    temperature_k: float
    energy_density_erg_cm3: float
    equivalent_bfield_ug: float
    photon_number_density_cm3: float


@dataclass(frozen=True)
class SzDistortionState:
    """Immutable summary of non-relativistic tSZ and kSZ temperature distortions.

    Attributes
    ----------
    freq_ghz : float
        Observing frequency [GHz].
    t_cmb0_k : float
        Present-day CMB monopole temperature [K].
    dimensionless_x : float
        Dimensionless frequency :math:`x = h\\nu / (k_B T_0)`.
    spectral_function_g : float
        Non-relativistic tSZ spectral function :math:`g(x) = x\\coth(x/2) - 4`.
    compton_y : float
        Line-of-sight Compton-:math:`y` parameter (dimensionless).
    optical_depth_tau : float
        Thomson electron optical depth :math:`\\tau_e` (dimensionless).
    v_los_kms : float
        Peculiar line-of-sight velocity :math:`v_{\\mathrm{los}}` [km s^-1]
        (positive when receding from the observer).
    tsz_delta_t_uk : float
        Thermal SZ thermodynamic temperature shift [uK].
    ksz_delta_t_uk : float
        Kinetic SZ thermodynamic temperature shift [uK].
    total_delta_t_uk : float
        Combined tSZ + kSZ thermodynamic temperature shift [uK].
    """

    freq_ghz: float
    t_cmb0_k: float
    dimensionless_x: float
    spectral_function_g: float
    compton_y: float
    optical_depth_tau: float
    v_los_kms: float
    tsz_delta_t_uk: float
    ksz_delta_t_uk: float
    total_delta_t_uk: float


def cmb_temperature_k(
    redshift: float = 0.0,
    *,
    t_cmb0_k: float = T_CMB0_K_DEFAULT,
) -> float:
    """Return the CMB blackbody temperature :math:`T_{\\mathrm{CMB}}(z)` [K].

    For adiabatic expansion of a photon gas in a Friedmann-Lemaitre-Robertson-Walker
    universe,

    .. math::

        T_{\\mathrm{CMB}}(z) = T_0 (1 + z),

    with default :math:`T_0 = 2.72548\\,\\mathrm{K}` (Fixsen 2009, ApJ, 707, 916).

    Parameters
    ----------
    redshift : float, optional
        Cosmological redshift :math:`z \\ge 0` (default ``0.0``).
    t_cmb0_k : float, optional
        Present-day CMB monopole temperature [K] (default ``2.72548``).

    Returns
    -------
    float
        CMB temperature :math:`T_{\\mathrm{CMB}}(z)` [K].

    Raises
    ------
    ValueError
        If ``redshift < 0``, ``t_cmb0_k <= 0``, or any input is non-finite or boolean.
    """
    z = _validate_non_negative(redshift, "redshift")
    t0 = _validate_positive(t_cmb0_k, "t_cmb0_k")
    return t0 * (1.0 + z)


def cmb_energy_density_erg_cm3(
    redshift: float = 0.0,
    *,
    t_cmb0_k: float = T_CMB0_K_DEFAULT,
) -> float:
    """Return the CMB radiation energy density :math:`u_{\\mathrm{CMB}}(z)` [erg cm^-3].

    Computes the Stefan-Boltzmann blackbody radiation energy density

    .. math::

        u_{\\mathrm{CMB}}(z) = a_{\\mathrm{rad}} T_{\\mathrm{CMB}}(z)^4
        = \\frac{8 \\pi^5 k_B^4}{15 h^3 c^3} T_0^4 (1 + z)^4,

    yielding :math:`u_{\\mathrm{CMB}}(0) \\approx 4.175 \\times 10^{-13}\\,\\mathrm{erg\\,cm^{-3}}`
    for :math:`T_0 = 2.72548\\,\\mathrm{K}` (Fixsen 2009).

    Parameters
    ----------
    redshift : float, optional
        Cosmological redshift :math:`z \\ge 0` (default ``0.0``).
    t_cmb0_k : float, optional
        Present-day CMB monopole temperature [K] (default ``2.72548``).

    Returns
    -------
    float
        CMB energy density :math:`u_{\\mathrm{CMB}}(z)` [erg cm^-3].
    """
    t_cmb = cmb_temperature_k(redshift, t_cmb0_k=t_cmb0_k)
    t2 = t_cmb * t_cmb
    return A_RAD_ERG_CM3_K4 * t2 * t2


def cmb_equivalent_bfield_ug(
    redshift: float = 0.0,
    *,
    t_cmb0_k: float = T_CMB0_K_DEFAULT,
) -> float:
    """Return the CMB-equivalent magnetic field :math:`B_{\\mathrm{CMB}}(z)` [uG].

    Defined as the magnetic field strength whose magnetic energy density
    :math:`u_B = B^2 / (8\\pi)` equals the CMB radiation energy density
    :math:`u_{\\mathrm{CMB}}(z)`:

    .. math::

        B_{\\mathrm{CMB}}(z) = \\sqrt{8\\pi u_{\\mathrm{CMB}}(z)}
        = \\sqrt{8\\pi a_{\\mathrm{rad}}} \\, T_0^2 (1 + z)^2,

    yielding :math:`B_{\\mathrm{CMB}}(0) \\approx 3.239\\,\\mu\\mathrm{G}` at :math:`z = 0`
    and scaling strictly as :math:`(1 + z)^2`. This field sets the boundary
    between synchrotron-dominated and inverse-Compton (IC-CMB) cooling for
    relativistic electrons in galaxy clusters and the CGM.

    Parameters
    ----------
    redshift : float, optional
        Cosmological redshift :math:`z \\ge 0` (default ``0.0``).
    t_cmb0_k : float, optional
        Present-day CMB monopole temperature [K] (default ``2.72548``).

    Returns
    -------
    float
        CMB-equivalent magnetic field :math:`B_{\\mathrm{CMB}}(z)` [uG].
    """
    t_cmb = cmb_temperature_k(redshift, t_cmb0_k=t_cmb0_k)
    return _BFIELD_PREFACTOR_UG_K2 * t_cmb * t_cmb


def cmb_photon_number_density_cm3(
    redshift: float = 0.0,
    *,
    t_cmb0_k: float = T_CMB0_K_DEFAULT,
) -> float:
    """Return the CMB photon number density :math:`n_\\gamma(z)` [cm^-3].

    Integrates the Bose-Einstein blackbody photon distribution over all
    frequencies:

    .. math::

        n_\\gamma(z) = \\frac{16 \\pi \\zeta(3) k_B^3}{h^3 c^3} T_{\\mathrm{CMB}}(z)^3,

    where :math:`\\zeta(3) \\approx 1.2020569031595942`, yielding
    :math:`n_\\gamma(0) \\approx 410.72\\,\\mathrm{cm}^{-3}` at :math:`z = 0` for
    :math:`T_0 = 2.72548\\,\\mathrm{K}` (Fixsen 2009).

    Parameters
    ----------
    redshift : float, optional
        Cosmological redshift :math:`z \\ge 0` (default ``0.0``).
    t_cmb0_k : float, optional
        Present-day CMB monopole temperature [K] (default ``2.72548``).

    Returns
    -------
    float
        CMB photon number density :math:`n_\\gamma(z)` [cm^-3].
    """
    t_cmb = cmb_temperature_k(redshift, t_cmb0_k=t_cmb0_k)
    return _PHOTON_DENSITY_PREFACTOR * t_cmb * t_cmb * t_cmb


def tsz_dimensionless_x(
    freq_ghz: float,
    *,
    t_cmb0_k: float = T_CMB0_K_DEFAULT,
) -> float:
    """Return the dimensionless frequency :math:`x = h\\nu / (k_B T_0)`.

    Because both photon frequency :math:`\\nu(z) = \\nu_{\\mathrm{obs}}(1 + z)` and
    the CMB temperature :math:`T_{\\mathrm{CMB}}(z) = T_0(1 + z)` scale identically
    with :math:`(1 + z)`, the dimensionless frequency :math:`x` is strictly
    redshift-independent (Sunyaev & Zel'dovich 1970, 1972; Carlstrom et al. 2002).

    Parameters
    ----------
    freq_ghz : float
        Observing frequency [GHz], strictly positive.
    t_cmb0_k : float, optional
        Present-day CMB monopole temperature [K] (default ``2.72548``).

    Returns
    -------
    float
        Dimensionless frequency :math:`x` (dimensionless).
    """
    nu_ghz = _validate_positive(freq_ghz, "freq_ghz")
    t0 = _validate_positive(t_cmb0_k, "t_cmb0_k")
    return (H_PLANCK_ERG_S * nu_ghz * GHZ_TO_HZ) / (KB_ERG_K * t0)


def tsz_spectral_function_g(
    freq_ghz: float,
    *,
    t_cmb0_k: float = T_CMB0_K_DEFAULT,
) -> float:
    """Return the non-relativistic tSZ spectral function :math:`g(x)`.

    Computes the thermodynamic temperature spectral shape of the non-relativistic
    thermal Sunyaev-Zel'dovich effect (Sunyaev & Zel'dovich 1970, 1972;
    Birkinshaw 1999; Carlstrom, Holder & Reese 2002):

    .. math::

        g(x) = x \\frac{e^x + 1}{e^x - 1} - 4 = x \\coth\\!\\left(\\frac{x}{2}\\right) - 4,

    where :math:`x = h\\nu / (k_B T_0)`. To avoid catastrophic cancellation at
    low frequencies and exponential overflow at high frequencies:

    - For :math:`x < 10^{-3}`, evaluates the exact Taylor expansion
      :math:`g(x) = -2 + x^2 / 6 - x^4 / 360`.
    - For :math:`x > 500`, evaluates the asymptotic limit :math:`g(x) = x - 4`.
    - Otherwise, evaluates :math:`x + 2x / \\mathrm{expm1}(x) - 4`.

    In the Rayleigh-Jeans limit (:math:`x \\to 0`), :math:`g(x) \\to -2`;
    the null crossover occurs at :math:`x_0 \\approx 3.8300`
    (:math:`\\nu \\approx 217.51\\,\\mathrm{GHz}` for :math:`T_0 = 2.72548\\,\\mathrm{K}`),
    above which :math:`g(x) > 0`.

    Parameters
    ----------
    freq_ghz : float
        Observing frequency [GHz], strictly positive.
    t_cmb0_k : float, optional
        Present-day CMB monopole temperature [K] (default ``2.72548``).

    Returns
    -------
    float
        Dimensionless tSZ thermodynamic spectral function :math:`g(x)`.
    """
    x = tsz_dimensionless_x(freq_ghz, t_cmb0_k=t_cmb0_k)
    if x < _TSZ_SMALL_X:
        x2 = x * x
        return -2.0 + x2 / 6.0 - (x2 * x2) / 360.0
    if x > _TSZ_LARGE_X:
        return x - 4.0
    return x + (2.0 * x) / math.expm1(x) - 4.0


def tsz_null_frequency_ghz(*, t_cmb0_k: float = T_CMB0_K_DEFAULT) -> float:
    """Return the non-relativistic tSZ null crossover frequency [GHz].

    At :math:`x_0 \\approx 3.830016096309075`, :math:`g(x_0) = 0`, corresponding
    to :math:`\\nu_{\\mathrm{null}} \\approx 217.51\\,\\mathrm{GHz}` for
    :math:`T_0 = 2.72548\\,\\mathrm{K}` (Birkinshaw 1999; Carlstrom et al. 2002).

    Parameters
    ----------
    t_cmb0_k : float, optional
        Present-day CMB monopole temperature [K] (default ``2.72548``).

    Returns
    -------
    float
        tSZ null crossover frequency [GHz].
    """
    t0 = _validate_positive(t_cmb0_k, "t_cmb0_k")
    return (TSZ_NULL_X * KB_ERG_K * t0) / (H_PLANCK_ERG_S * GHZ_TO_HZ)


def tsz_delta_t_uk(
    compton_y: float,
    freq_ghz: float,
    *,
    t_cmb0_k: float = T_CMB0_K_DEFAULT,
) -> float:
    """Return the non-relativistic tSZ thermodynamic temperature shift [uK].

    Computes

    .. math::

        \\Delta T_{\\mathrm{tSZ}} = T_0 \\, g(x) \\, y \\times 10^6\\,\\mu\\mathrm{K},

    which is a temperature decrement (:math:`\\Delta T < 0`) below the null
    frequency (:math:`\\approx 217.5\\,\\mathrm{GHz}`, e.g., at 90 or 150 GHz)
    and a temperature increment (:math:`\\Delta T > 0`) above it (e.g., at 270
    or 350 GHz; Sunyaev & Zel'dovich 1970, 1972; Carlstrom et al. 2002).

    Parameters
    ----------
    compton_y : float
        Line-of-sight Compton-:math:`y` parameter (:math:`y \\ge 0`).
    freq_ghz : float
        Observing frequency [GHz], strictly positive.
    t_cmb0_k : float, optional
        Present-day CMB monopole temperature [K] (default ``2.72548``).

    Returns
    -------
    float
        Thermal SZ thermodynamic temperature shift [uK].
    """
    y = _validate_non_negative(compton_y, "compton_y")
    t0 = _validate_positive(t_cmb0_k, "t_cmb0_k")
    g_val = tsz_spectral_function_g(freq_ghz, t_cmb0_k=t0)
    if y == 0.0 or g_val == 0.0:
        return 0.0
    return t0 * g_val * y * K_TO_UK


def ksz_delta_t_uk(
    optical_depth_tau: float,
    v_los_kms: float,
    *,
    t_cmb0_k: float = T_CMB0_K_DEFAULT,
) -> float:
    """Return the kinetic SZ thermodynamic temperature shift [uK].

    Computes the first-order Doppler shift of CMB photons Thomson-scattered by
    free electrons with bulk line-of-sight peculiar velocity :math:`v_{\\mathrm{los}}`
    (Sunyaev & Zel'dovich 1972; Birkinshaw 1999; Carlstrom et al. 2002):

    .. math::

        \\Delta T_{\\mathrm{kSZ}} = -T_0 \\, \\tau_e \\, \\frac{v_{\\mathrm{los}}}{c}
        \\times 10^6\\,\\mu\\mathrm{K}.

    Sign convention: positive ``v_los_kms`` denotes gas receding from the
    observer, producing a negative temperature shift (:math:`\\Delta T_{\\mathrm{kSZ}} < 0`).
    The kSZ signal is frequency-independent in thermodynamic temperature units.

    Parameters
    ----------
    optical_depth_tau : float
        Thomson electron optical depth :math:`\\tau_e \\ge 0`.
    v_los_kms : float
        Line-of-sight peculiar velocity [km s^-1] with :math:`|v_{\\mathrm{los}}| < c`.
        Positive for receding gas, negative for approaching gas.
    t_cmb0_k : float, optional
        Present-day CMB monopole temperature [K] (default ``2.72548``).

    Returns
    -------
    float
        Kinetic SZ thermodynamic temperature shift [uK].
    """
    tau = _validate_non_negative(optical_depth_tau, "optical_depth_tau")
    v_los = _validate_subluminal_velocity(v_los_kms, "v_los_kms")
    t0 = _validate_positive(t_cmb0_k, "t_cmb0_k")
    if tau == 0.0 or v_los == 0.0:
        return 0.0
    return -t0 * tau * (v_los / C_KMS) * K_TO_UK


def evaluate_cmb_radiation_state(
    redshift: float = 0.0,
    *,
    t_cmb0_k: float = T_CMB0_K_DEFAULT,
) -> CmbRadiationState:
    """Evaluate all CMB blackbody radiation properties at redshift *z*.

    Parameters
    ----------
    redshift : float, optional
        Cosmological redshift :math:`z \\ge 0` (default ``0.0``).
    t_cmb0_k : float, optional
        Present-day CMB monopole temperature [K] (default ``2.72548``).

    Returns
    -------
    CmbRadiationState
        Frozen dataclass containing temperature, energy density, equivalent
        magnetic field, and photon number density at ``redshift``.
    """
    z = _validate_non_negative(redshift, "redshift")
    t0 = _validate_positive(t_cmb0_k, "t_cmb0_k")
    return CmbRadiationState(
        redshift=z,
        t_cmb0_k=t0,
        temperature_k=cmb_temperature_k(z, t_cmb0_k=t0),
        energy_density_erg_cm3=cmb_energy_density_erg_cm3(z, t_cmb0_k=t0),
        equivalent_bfield_ug=cmb_equivalent_bfield_ug(z, t_cmb0_k=t0),
        photon_number_density_cm3=cmb_photon_number_density_cm3(z, t_cmb0_k=t0),
    )


def evaluate_sz_distortion(
    freq_ghz: float,
    *,
    compton_y: float = 0.0,
    optical_depth_tau: float = 0.0,
    v_los_kms: float = 0.0,
    t_cmb0_k: float = T_CMB0_K_DEFAULT,
) -> SzDistortionState:
    """Evaluate combined non-relativistic tSZ and kSZ thermodynamic distortions.

    Parameters
    ----------
    freq_ghz : float
        Observing frequency [GHz], strictly positive.
    compton_y : float, optional
        Line-of-sight Compton-:math:`y` parameter (:math:`y \\ge 0`, default ``0.0``).
    optical_depth_tau : float, optional
        Thomson electron optical depth (:math:`\\tau_e \\ge 0`, default ``0.0``).
    v_los_kms : float, optional
        Peculiar line-of-sight velocity [km s^-1] with :math:`|v_{\\mathrm{los}}| < c`
        (default ``0.0``).
    t_cmb0_k : float, optional
        Present-day CMB monopole temperature [K] (default ``2.72548``).

    Returns
    -------
    SzDistortionState
        Frozen dataclass containing dimensionless frequency, spectral function
        :math:`g(x)`, individual tSZ and kSZ shifts, and their sum [uK].
    """
    nu_ghz = _validate_positive(freq_ghz, "freq_ghz")
    y = _validate_non_negative(compton_y, "compton_y")
    tau = _validate_non_negative(optical_depth_tau, "optical_depth_tau")
    v_los = _validate_subluminal_velocity(v_los_kms, "v_los_kms")
    t0 = _validate_positive(t_cmb0_k, "t_cmb0_k")

    x = tsz_dimensionless_x(nu_ghz, t_cmb0_k=t0)
    g_val = tsz_spectral_function_g(nu_ghz, t_cmb0_k=t0)
    dt_tsz = tsz_delta_t_uk(y, nu_ghz, t_cmb0_k=t0)
    dt_ksz = ksz_delta_t_uk(tau, v_los, t_cmb0_k=t0)
    total = dt_tsz + dt_ksz
    if total == 0.0:
        total = 0.0
    return SzDistortionState(
        freq_ghz=nu_ghz,
        t_cmb0_k=t0,
        dimensionless_x=x,
        spectral_function_g=g_val,
        compton_y=y,
        optical_depth_tau=tau,
        v_los_kms=v_los,
        tsz_delta_t_uk=dt_tsz,
        ksz_delta_t_uk=dt_ksz,
        total_delta_t_uk=total,
    )
