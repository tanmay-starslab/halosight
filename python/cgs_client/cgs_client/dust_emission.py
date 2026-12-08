"""Pure-Python modified blackbody dust emission, submm dust mass & high-z CMB heating.

Zero-dependency, offline utilities for modeling optically thin far-infrared and
submillimeter thermal dust emission in galaxies and circumgalactic media:

- Overflow-safe Planck spectral radiance :math:`B_\\nu(T)` in CGS units.
- Power-law dust mass absorption coefficient :math:`\\kappa_\\nu`.
- Optically thin modified blackbody (MBB) flux density :math:`S_{\\nu_{\\mathrm{obs}}}`
  in mJy with optional high-redshift CMB background contrast subtraction.
- Exact dust mass inversion :math:`M_d` in :math:`M_\\odot` from observed submm flux.
- CMB-heated equilibrium dust temperature :math:`T_d(z)` at arbitrary redshift.
- Exact :math:`F_\\nu` peak wavelength :math:`\\lambda_{\\mathrm{peak}}` in microns.

All physical constants follow CODATA 2018 / SI 2019 exact CGS values and IAU
2012/2015 nominal astronomical definitions.

References
----------
- Hildebrand, R. H. (1983), QJRAS, 24, 267 (optically thin modified-blackbody
  thermal dust emission and submillimeter dust mass determination).
- Draine, B. T. (2003), ARA&A, 41, 241 (interstellar dust grain opacity models
  and far-IR/submm mass absorption coefficients :math:`\\kappa_\\nu`).
- Fixsen, D. J. (2009), ApJ, 707, 916 (present-day CMB monopole temperature
  :math:`T_{\\mathrm{CMB},0} = 2.7255 \\pm 0.0006\\,\\mathrm{K}`).
- Casey, C. M. (2012), MNRAS, 425, 3094 (far-IR/submm modified-blackbody SED
  fitting and peak-wavelength relations).
- da Cunha, E., Groves, B., Walter, F., Decarli, R., Weiss, A., Bertoldi, F.,
  Carilli, C., Daddi, E., Elbaz, D., Ivison, R., Maiolino, R., Riechers, D.,
  Rix, H.-W., Sargent, M., & Smail, I. (2013), ApJ, 766, 13, Eqs. 12 & 18
  (high-redshift CMB heating of dust and CMB contrast correction).
"""

from __future__ import annotations

from dataclasses import dataclass
import math
from typing import Any

__all__ = [
    "AU_CM",
    "CM_TO_UM",
    "C_CM_S",
    "DEFAULT_DUST_BETA",
    "DEFAULT_KAPPA0_CM2_G",
    "DEFAULT_NU0_GHZ",
    "DEFAULT_T_CMB0_K",
    "GHZ_TO_HZ",
    "G_CGS",
    "H_PLANCK_ERG_S",
    "KB_ERG_K",
    "MJY_TO_CGS",
    "MPC_CM",
    "MSUN_G",
    "PC_CM",
    "DustEmissionSummary",
    "DustOpacityModel",
    "cmb_heated_dust_temp_k",
    "dust_mass_from_submm_flux_msun",
    "dust_opacity_cm2_g",
    "modified_blackbody_flux_mjy",
    "modified_blackbody_peak_wavelength_um",
    "planck_b_nu_cgs",
    "summarize_dust_emission",
]

#: Exact speed of light in vacuum [cm s^-1] (SI 2019 / CODATA 2018).
C_CM_S: float = 2.997_924_58e10

#: Exact Planck constant [erg s] (SI 2019 / CODATA 2018).
H_PLANCK_ERG_S: float = 6.626_070_15e-27

#: Exact Boltzmann constant [erg K^-1] (SI 2019 / CODATA 2018).
KB_ERG_K: float = 1.380_649e-16

#: Newtonian gravitational constant [cm^3 g^-1 s^-2] (CODATA 2018).
G_CGS: float = 6.674_30e-8

#: Exact astronomical unit [cm] (IAU 2012 Resolution B2).
AU_CM: float = 1.495_978_707e13

#: Parsec [cm] defined as (648000 / pi) au (IAU 2015 Resolution B2).
PC_CM: float = (648_000.0 / math.pi) * AU_CM

#: Megaparsec [cm] (10^6 pc).
MPC_CM: float = 1.0e6 * PC_CM

#: Nominal solar mass [g] from (GM)_sun^N = 1.3271244e26 cm^3 s^-2 (IAU 2015 B3) / G.
MSUN_G: float = 1.327_124_4e26 / G_CGS

#: Conversion factor from GHz to Hz [Hz GHz^-1].
GHZ_TO_HZ: float = 1.0e9

#: Conversion factor from centimeters to micrometers [um cm^-1].
CM_TO_UM: float = 1.0e4

#: Flux density of 1 mJy in CGS [erg s^-1 cm^-2 Hz^-1 mJy^-1] (1 Jy = 10^-23 CGS).
MJY_TO_CGS: float = 1.0e-26

#: Default dust mass absorption coefficient at 850 um [cm^2 g^-1] (Draine 2003; da Cunha+ 2013).
DEFAULT_KAPPA0_CM2_G: float = 0.77

#: Default reference frequency corresponding to 850 um [GHz].
DEFAULT_NU0_GHZ: float = 352.7

#: Default optically thin dust emissivity spectral index beta.
DEFAULT_DUST_BETA: float = 1.8

#: Present-day CMB monopole temperature [K] (Fixsen 2009, ApJ, 707, 916).
DEFAULT_T_CMB0_K: float = 2.7255

#: Dimensionless frequency x = h nu / (k_B T) above which B_nu underflows cleanly to 0.0.
_WIEN_UNDERFLOW_X: float = 700.0

#: Dimensionless frequency x below which the Rayleigh-Jeans expansion avoids underflow.
_RAYLEIGH_JEANS_X: float = 1.0e-12

#: Precomputed factor 2 h / c^2 [erg s^3 cm^-2] for Planck B_nu.
_TWO_H_OVER_C2: float = (2.0 * H_PLANCK_ERG_S) / (C_CM_S * C_CM_S)

#: Precomputed factor 2 k_B / c^2 [erg s^2 cm^-2 K^-1] for Rayleigh-Jeans B_nu.
_TWO_KB_OVER_C2: float = (2.0 * KB_ERG_K) / (C_CM_S * C_CM_S)

#: Precomputed factor h c / k_B in [um K] for peak wavelength evaluation.
_HC_OVER_KB_UM_K: float = (H_PLANCK_ERG_S * C_CM_S * CM_TO_UM) / KB_ERG_K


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


def _validate_bool(value: Any, name: str) -> bool:
    if not isinstance(value, bool):
        raise ValueError(f"{name} must be a bool, got {type(value).__name__}")
    return value


@dataclass(frozen=True)
class DustOpacityModel:
    """Power-law far-IR/submm dust mass absorption model.

    Represents :math:`\\kappa_\\nu = \\kappa_0 (\\nu / \\nu_0)^\\beta` following
    Hildebrand (1983) and Draine (2003).

    Attributes
    ----------
    kappa0_cm2_g : float
        Reference dust mass absorption coefficient :math:`\\kappa_0` in
        :math:`\\mathrm{cm^2\\,g^{-1}}` (default ``0.77`` at 850 um).
    nu0_ghz : float
        Reference frequency :math:`\\nu_0` in GHz (default ``352.7``).
    beta : float
        Dust emissivity spectral index :math:`\\beta \\ge 0` (default ``1.8``).
    """

    kappa0_cm2_g: float = DEFAULT_KAPPA0_CM2_G
    nu0_ghz: float = DEFAULT_NU0_GHZ
    beta: float = DEFAULT_DUST_BETA

    def __post_init__(self) -> None:
        kappa0 = _validate_positive(self.kappa0_cm2_g, "kappa0_cm2_g")
        nu0 = _validate_positive(self.nu0_ghz, "nu0_ghz")
        beta_val = _validate_non_negative(self.beta, "beta")
        object.__setattr__(self, "kappa0_cm2_g", kappa0)
        object.__setattr__(self, "nu0_ghz", nu0)
        object.__setattr__(self, "beta", beta_val)

    def opacity_cm2_g(self, freq_hz: float) -> float:
        """Evaluate :math:`\\kappa_\\nu` in :math:`\\mathrm{cm^2\\,g^{-1}}` at ``freq_hz``."""
        return dust_opacity_cm2_g(
            freq_hz,
            kappa0_cm2_g=self.kappa0_cm2_g,
            nu0_ghz=self.nu0_ghz,
            beta=self.beta,
        )


@dataclass(frozen=True)
class DustEmissionSummary:
    """Frozen summary of optically thin modified-blackbody dust emission observables.

    Attributes
    ----------
    freq_obs_ghz : float
        Observed frequency :math:`\\nu_{\\mathrm{obs}}` in GHz.
    freq_rest_ghz : float
        Rest-frame frequency :math:`\\nu_{\\mathrm{rest}} = \\nu_{\\mathrm{obs}}(1 + z)`
        in GHz.
    redshift : float
        Cosmological redshift :math:`z`.
    temp_dust_k : float
        Dust temperature :math:`T_d` in K.
    temp_cmb_k : float
        CMB temperature :math:`T_{\\mathrm{CMB}}(z) = T_{\\mathrm{CMB},0}(1 + z)` in K.
    kappa_rest_cm2_g : float
        Rest-frame dust opacity :math:`\\kappa_{\\nu_{\\mathrm{rest}}}` in
        :math:`\\mathrm{cm^2\\,g^{-1}}`.
    flux_obs_mjy : float
        Observed flux density :math:`S_{\\nu_{\\mathrm{obs}}}` in mJy.
    dust_mass_msun : float
        Dust mass :math:`M_d` in :math:`M_\\odot`.
    peak_wavelength_rest_um : float
        Rest-frame :math:`F_\\nu` SED peak wavelength in :math:`\\mu\\mathrm{m}`.
    peak_wavelength_obs_um : float
        Observed-frame :math:`F_\\nu` SED peak wavelength in :math:`\\mu\\mathrm{m}`.
    cmb_contrast_factor : float
        CMB contrast factor
        :math:`f_{\\mathrm{CMB}} = 1 - B_{\\nu_{\\mathrm{rest}}}(T_{\\mathrm{CMB}}(z)) / B_{\\nu_{\\mathrm{rest}}}(T_d)`
        (da Cunha et al. 2013, Eq. 18), or ``1.0`` when CMB contrast is disabled.
    """

    freq_obs_ghz: float
    freq_rest_ghz: float
    redshift: float
    temp_dust_k: float
    temp_cmb_k: float
    kappa_rest_cm2_g: float
    flux_obs_mjy: float
    dust_mass_msun: float
    peak_wavelength_rest_um: float
    peak_wavelength_obs_um: float
    cmb_contrast_factor: float


def planck_b_nu_cgs(freq_hz: float, temp_k: float) -> float:
    """Overflow-safe Planck spectral radiance :math:`B_\\nu(T)` in CGS units.

    Evaluates

    .. math::
        B_\\nu(T) = \\frac{2 h \\nu^3}{c^2} \\frac{1}{e^{h \\nu / (k_B T)} - 1}
        \\quad [\\mathrm{erg\\,s^{-1}\\,cm^{-2}\\,Hz^{-1}\\,sr^{-1}}].

    Uses ``math.expm1(x)`` for accuracy at small dimensionless frequency
    :math:`x = h \\nu / (k_B T)`, a second-order Rayleigh-Jeans guard for
    :math:`x < 10^{-12}` to avoid division by zero if :math:`x` underflows,
    and returns ``0.0`` cleanly for :math:`x > 700` to prevent ``OverflowError``.

    Parameters
    ----------
    freq_hz : float
        Frequency :math:`\\nu` in Hz (:math:`> 0`).
    temp_k : float
        Blackbody temperature :math:`T` in Kelvin (:math:`> 0`).

    Returns
    -------
    float
        Planck spectral radiance :math:`B_\\nu(T)` in
        :math:`\\mathrm{erg\\,s^{-1}\\,cm^{-2}\\,Hz^{-1}\\,sr^{-1}}`.
    """
    freq = _validate_positive(freq_hz, "freq_hz")
    temp = _validate_positive(temp_k, "temp_k")
    x = (H_PLANCK_ERG_S * freq) / (KB_ERG_K * temp)
    if x > _WIEN_UNDERFLOW_X:
        return 0.0
    if x < _RAYLEIGH_JEANS_X:
        return (_TWO_KB_OVER_C2 * (freq * temp) * freq) * (1.0 - 0.5 * x)
    return (_TWO_H_OVER_C2 * math.pow(freq, 3.0)) / math.expm1(x)


def dust_opacity_cm2_g(
    freq_hz: float,
    *,
    kappa0_cm2_g: float = DEFAULT_KAPPA0_CM2_G,
    nu0_ghz: float = DEFAULT_NU0_GHZ,
    beta: float = DEFAULT_DUST_BETA,
) -> float:
    """Power-law far-IR/submm dust mass absorption coefficient :math:`\\kappa_\\nu`.

    Evaluates

    .. math::
        \\kappa_\\nu = \\kappa_0 \\left(\\frac{\\nu}{\\nu_0}\\right)^\\beta
        \\quad [\\mathrm{cm^2\\,g^{-1}}].

    Default parameters adopt :math:`\\kappa_{850\\,\\mu\\mathrm{m}} = 0.77\\,\\mathrm{cm^2\\,g^{-1}}`
    at :math:`\\nu_0 = 352.7\\,\\mathrm{GHz}` and :math:`\\beta = 1.8`
    (Draine 2003, ARA&A, 41, 241; da Cunha et al. 2013, ApJ, 766, 13).

    Parameters
    ----------
    freq_hz : float
        Rest-frame frequency :math:`\\nu` in Hz (:math:`> 0`).
    kappa0_cm2_g : float, optional
        Reference opacity :math:`\\kappa_0` in :math:`\\mathrm{cm^2\\,g^{-1}}`
        (:math:`> 0`, default ``0.77``).
    nu0_ghz : float, optional
        Reference frequency :math:`\\nu_0` in GHz (:math:`> 0`, default ``352.7``).
    beta : float, optional
        Dust emissivity spectral index :math:`\\beta` (:math:`\\ge 0`, default ``1.8``).

    Returns
    -------
    float
        Dust mass absorption coefficient :math:`\\kappa_\\nu` in
        :math:`\\mathrm{cm^2\\,g^{-1}}`.
    """
    freq = _validate_positive(freq_hz, "freq_hz")
    kappa0 = _validate_positive(kappa0_cm2_g, "kappa0_cm2_g")
    nu0 = _validate_positive(nu0_ghz, "nu0_ghz")
    beta_val = _validate_non_negative(beta, "beta")
    if beta_val == 0.0:
        return kappa0
    return kappa0 * math.pow(freq / (nu0 * GHZ_TO_HZ), beta_val)


def modified_blackbody_flux_mjy(
    freq_obs_ghz: float,
    dust_mass_msun: float,
    temp_dust_k: float,
    luminosity_distance_mpc: float,
    *,
    redshift: float = 0.0,
    beta: float = DEFAULT_DUST_BETA,
    kappa0_cm2_g: float = DEFAULT_KAPPA0_CM2_G,
    nu0_ghz: float = DEFAULT_NU0_GHZ,
    include_cmb_contrast: bool = True,
    t_cmb0_k: float = DEFAULT_T_CMB0_K,
) -> float:
    """Optically thin modified-blackbody dust flux density in mJy.

    Evaluates Hildebrand (1983, QJRAS, 24, 267) with the high-redshift CMB
    background contrast correction of da Cunha et al. (2013, ApJ, 766, 13, Eq. 18):

    .. math::
        S_{\\nu_{\\mathrm{obs}}} =
        \\frac{(1 + z) \\, M_d \\, \\kappa_{\\nu_{\\mathrm{rest}}}}{D_L^2}
        \\left[ B_{\\nu_{\\mathrm{rest}}}(T_d) - B_{\\nu_{\\mathrm{rest}}}(T_{\\mathrm{CMB}}(z)) \\right],

    where :math:`\\nu_{\\mathrm{rest}} = \\nu_{\\mathrm{obs}}(1 + z)` and
    :math:`T_{\\mathrm{CMB}}(z) = T_{\\mathrm{CMB},0}(1 + z)`. When
    ``include_cmb_contrast=False``, the :math:`B_{\\nu_{\\mathrm{rest}}}(T_{\\mathrm{CMB}}(z))`
    term is omitted. This function is the exact inverse of
    :func:`dust_mass_from_submm_flux_msun`.

    Parameters
    ----------
    freq_obs_ghz : float
        Observed frequency :math:`\\nu_{\\mathrm{obs}}` in GHz (:math:`> 0`).
    dust_mass_msun : float
        Dust mass :math:`M_d` in :math:`M_\\odot` (:math:`> 0`).
    temp_dust_k : float
        Dust temperature :math:`T_d` in Kelvin (:math:`> 0`).
    luminosity_distance_mpc : float
        Luminosity distance :math:`D_L` in Mpc (:math:`> 0`).
    redshift : float, optional
        Cosmological redshift :math:`z` (:math:`\\ge 0`, default ``0.0``).
    beta : float, optional
        Dust emissivity spectral index :math:`\\beta` (:math:`\\ge 0`, default ``1.8``).
    kappa0_cm2_g : float, optional
        Reference opacity :math:`\\kappa_0` in :math:`\\mathrm{cm^2\\,g^{-1}}`
        (:math:`> 0`, default ``0.77``).
    nu0_ghz : float, optional
        Reference frequency :math:`\\nu_0` in GHz (:math:`> 0`, default ``352.7``).
    include_cmb_contrast : bool, optional
        If ``True`` (default), subtract the CMB background intensity
        :math:`B_{\\nu_{\\mathrm{rest}}}(T_{\\mathrm{CMB}}(z))`.
    t_cmb0_k : float, optional
        Present-day CMB temperature :math:`T_{\\mathrm{CMB},0}` in K
        (:math:`> 0`, default ``2.7255``).

    Returns
    -------
    float
        Observed flux density :math:`S_{\\nu_{\\mathrm{obs}}}` in mJy.
    """
    nu_obs = _validate_positive(freq_obs_ghz, "freq_obs_ghz")
    m_dust = _validate_positive(dust_mass_msun, "dust_mass_msun")
    t_dust = _validate_positive(temp_dust_k, "temp_dust_k")
    d_l_mpc = _validate_positive(luminosity_distance_mpc, "luminosity_distance_mpc")
    z = _validate_non_negative(redshift, "redshift")
    beta_val = _validate_non_negative(beta, "beta")
    kappa0 = _validate_positive(kappa0_cm2_g, "kappa0_cm2_g")
    nu0 = _validate_positive(nu0_ghz, "nu0_ghz")
    use_cmb = _validate_bool(include_cmb_contrast, "include_cmb_contrast")
    t_cmb0 = _validate_positive(t_cmb0_k, "t_cmb0_k")

    one_plus_z = 1.0 + z
    nu_rest_hz = nu_obs * one_plus_z * GHZ_TO_HZ
    kappa_rest = dust_opacity_cm2_g(
        nu_rest_hz,
        kappa0_cm2_g=kappa0,
        nu0_ghz=nu0,
        beta=beta_val,
    )
    b_dust = planck_b_nu_cgs(nu_rest_hz, t_dust)
    if use_cmb:
        t_cmb_z = t_cmb0 * one_plus_z
        b_eff = b_dust - planck_b_nu_cgs(nu_rest_hz, t_cmb_z)
    else:
        b_eff = b_dust

    d_l_cm = d_l_mpc * MPC_CM
    flux_cgs = (one_plus_z * (m_dust * MSUN_G) * kappa_rest * b_eff) / (d_l_cm * d_l_cm)
    return flux_cgs / MJY_TO_CGS


def dust_mass_from_submm_flux_msun(
    flux_obs_mjy: float,
    freq_obs_ghz: float,
    temp_dust_k: float,
    luminosity_distance_mpc: float,
    *,
    redshift: float = 0.0,
    beta: float = DEFAULT_DUST_BETA,
    kappa0_cm2_g: float = DEFAULT_KAPPA0_CM2_G,
    nu0_ghz: float = DEFAULT_NU0_GHZ,
    include_cmb_contrast: bool = True,
    t_cmb0_k: float = DEFAULT_T_CMB0_K,
) -> float:
    """Infer dust mass in :math:`M_\\odot` from observed submm flux density.

    Exact round-trip inversion of :func:`modified_blackbody_flux_mjy`
    (Hildebrand 1983; da Cunha et al. 2013, Eq. 18):

    .. math::
        M_d = \\frac{S_{\\nu_{\\mathrm{obs}}} \\, D_L^2}
        {(1 + z) \\, \\kappa_{\\nu_{\\mathrm{rest}}} \\,
         \\left[ B_{\\nu_{\\mathrm{rest}}}(T_d) - B_{\\nu_{\\mathrm{rest}}}(T_{\\mathrm{CMB}}(z)) \\right]}.

    Requires :math:`T_d > T_{\\mathrm{CMB}}(z)` when ``include_cmb_contrast=True``.

    Parameters
    ----------
    flux_obs_mjy : float
        Observed flux density :math:`S_{\\nu_{\\mathrm{obs}}}` in mJy (:math:`> 0`).
    freq_obs_ghz : float
        Observed frequency :math:`\\nu_{\\mathrm{obs}}` in GHz (:math:`> 0`).
    temp_dust_k : float
        Dust temperature :math:`T_d` in Kelvin (:math:`> 0`, and
        :math:`> T_{\\mathrm{CMB}}(z)` when ``include_cmb_contrast=True``).
    luminosity_distance_mpc : float
        Luminosity distance :math:`D_L` in Mpc (:math:`> 0`).
    redshift : float, optional
        Cosmological redshift :math:`z` (:math:`\\ge 0`, default ``0.0``).
    beta : float, optional
        Dust emissivity spectral index :math:`\\beta` (:math:`\\ge 0`, default ``1.8``).
    kappa0_cm2_g : float, optional
        Reference opacity :math:`\\kappa_0` in :math:`\\mathrm{cm^2\\,g^{-1}}`
        (:math:`> 0`, default ``0.77``).
    nu0_ghz : float, optional
        Reference frequency :math:`\\nu_0` in GHz (:math:`> 0`, default ``352.7``).
    include_cmb_contrast : bool, optional
        If ``True`` (default), account for CMB background contrast subtraction.
    t_cmb0_k : float, optional
        Present-day CMB temperature :math:`T_{\\mathrm{CMB},0}` in K
        (:math:`> 0`, default ``2.7255``).

    Returns
    -------
    float
        Inferred dust mass :math:`M_d` in :math:`M_\\odot`.

    Raises
    ------
    ValueError
        If any parameter is invalid, if ``include_cmb_contrast=True`` and
        :math:`T_d \\le T_{\\mathrm{CMB}}(z)`, or if the effective Planck
        intensity underflows to zero in the extreme Wien regime.
    """
    flux_mjy = _validate_positive(flux_obs_mjy, "flux_obs_mjy")
    nu_obs = _validate_positive(freq_obs_ghz, "freq_obs_ghz")
    t_dust = _validate_positive(temp_dust_k, "temp_dust_k")
    d_l_mpc = _validate_positive(luminosity_distance_mpc, "luminosity_distance_mpc")
    z = _validate_non_negative(redshift, "redshift")
    beta_val = _validate_non_negative(beta, "beta")
    kappa0 = _validate_positive(kappa0_cm2_g, "kappa0_cm2_g")
    nu0 = _validate_positive(nu0_ghz, "nu0_ghz")
    use_cmb = _validate_bool(include_cmb_contrast, "include_cmb_contrast")
    t_cmb0 = _validate_positive(t_cmb0_k, "t_cmb0_k")

    one_plus_z = 1.0 + z
    t_cmb_z = t_cmb0 * one_plus_z
    if use_cmb and t_dust <= t_cmb_z:
        raise ValueError(
            f"temp_dust_k ({t_dust!r} K) must exceed T_CMB(z) ({t_cmb_z!r} K) "
            "when include_cmb_contrast=True"
        )

    nu_rest_hz = nu_obs * one_plus_z * GHZ_TO_HZ
    kappa_rest = dust_opacity_cm2_g(
        nu_rest_hz,
        kappa0_cm2_g=kappa0,
        nu0_ghz=nu0,
        beta=beta_val,
    )
    b_dust = planck_b_nu_cgs(nu_rest_hz, t_dust)
    b_eff = b_dust - planck_b_nu_cgs(nu_rest_hz, t_cmb_z) if use_cmb else b_dust
    if b_eff <= 0.0:
        raise ValueError(
            "Effective Planck radiance underflowed to zero; dust mass cannot be "
            "inverted at this frequency and temperature"
        )

    d_l_cm = d_l_mpc * MPC_CM
    flux_cgs = flux_mjy * MJY_TO_CGS
    m_dust_g = (flux_cgs * (d_l_cm * d_l_cm)) / (one_plus_z * kappa_rest * b_eff)
    return m_dust_g / MSUN_G


def cmb_heated_dust_temp_k(
    temp_dust_z0_k: float,
    redshift: float,
    *,
    beta: float = DEFAULT_DUST_BETA,
    t_cmb0_k: float = DEFAULT_T_CMB0_K,
) -> float:
    """CMB-heated equilibrium dust temperature :math:`T_d(z)` in Kelvin.

    Evaluates da Cunha et al. (2013, ApJ, 766, 13, Eq. 12):

    .. math::
        T_d(z) = \\left[
            T_{d,0}^{4 + \\beta} +
            T_{\\mathrm{CMB},0}^{4 + \\beta} \\left( (1 + z)^{4 + \\beta} - 1 \\right)
        \\right]^{1 / (4 + \\beta)}.

    Computed via scale-factored log-sum-exp arithmetic using ``math.log1p`` and
    ``math.expm1`` so that intermediate powers never overflow even at very high
    redshift or large :math:`\\beta`, while preserving exact identity
    :math:`T_d(0) = T_{d,0}` and the thermodynamic floor
    :math:`T_d(z) \\ge T_{\\mathrm{CMB}}(z)` for all :math:`z \\ge 0`.

    Parameters
    ----------
    temp_dust_z0_k : float
        Dust temperature at :math:`z = 0` in Kelvin
        (:math:`\\ge T_{\\mathrm{CMB},0}`).
    redshift : float
        Cosmological redshift :math:`z` (:math:`\\ge 0`).
    beta : float, optional
        Dust emissivity spectral index :math:`\\beta` (:math:`\\ge 0`, default ``1.8``).
    t_cmb0_k : float, optional
        Present-day CMB temperature :math:`T_{\\mathrm{CMB},0}` in K
        (:math:`> 0`, default ``2.7255``).

    Returns
    -------
    float
        CMB-heated dust temperature :math:`T_d(z)` in Kelvin.

    Raises
    ------
    ValueError
        If any parameter is invalid or if :math:`T_{d,0} < T_{\\mathrm{CMB},0}`.
    """
    t0 = _validate_positive(temp_dust_z0_k, "temp_dust_z0_k")
    z = _validate_non_negative(redshift, "redshift")
    beta_val = _validate_non_negative(beta, "beta")
    t_cmb0 = _validate_positive(t_cmb0_k, "t_cmb0_k")

    if t0 < t_cmb0:
        raise ValueError(
            f"temp_dust_z0_k ({t0!r} K) must be >= t_cmb0_k ({t_cmb0!r} K)"
        )
    if z == 0.0:
        return t0

    p = 4.0 + beta_val
    t_cmb_z = t_cmb0 * (1.0 + z)
    t_scale = t0 if t0 >= t_cmb_z else t_cmb_z

    # Factor out t_scale^p so both terms lie in [0, 1] and never overflow.
    # (T_CMB(z)^p - T_CMB,0^p) / t_scale^p = (T_CMB(z)/t_scale)^p * (1 - (1+z)^(-p)).
    term_dust = 1.0 if t0 == t_scale else math.exp(p * math.log(t0 / t_scale))
    cmb_ratio_pow = 1.0 if t_cmb_z == t_scale else math.exp(p * math.log(t_cmb_z / t_scale))
    cmb_delta = -math.expm1(-p * math.log1p(z))
    sum_scaled = term_dust + cmb_ratio_pow * cmb_delta

    return t_scale * math.exp(math.log(sum_scaled) / p)


def _solve_mbb_fnu_peak_x(beta: float) -> float:
    """Solve ``x * exp(x) / (exp(x) - 1) = 3 + beta`` for ``x > 0``.

    Rewritten as ``g(x) = x - a * (1 - exp(-x)) = 0`` with ``a = 3 + beta >= 3``.
    Since ``g`` is strictly increasing and strictly convex on ``(ln a, inf)``
    with ``g(a) > 0``, Newton's method starting from ``x = a`` converges
    monotonically and quadratically to full float64 precision in <= 6 steps.
    """
    a = 3.0 + beta
    if a > _WIEN_UNDERFLOW_X:
        return a
    x = a
    for _ in range(12):
        exp_neg_x = math.exp(-x)
        g = x + a * math.expm1(-x)
        g_prime = 1.0 - a * exp_neg_x
        step = g / g_prime
        x_next = x - step
        if abs(step) <= 1.0e-15 * x:
            return x_next
        x = x_next
    return x


def modified_blackbody_peak_wavelength_um(
    temp_dust_k: float,
    *,
    beta: float = DEFAULT_DUST_BETA,
) -> float:
    """Rest-frame :math:`F_\\nu` peak wavelength of an optically thin MBB in microns.

    Computes the wavelength :math:`\\lambda_{\\mathrm{peak}}` at which the
    frequency-space flux density :math:`F_\\nu \\propto \\nu^\\beta B_\\nu(T_d)`
    attains its maximum (Casey 2012, MNRAS, 425, 3094):

    .. math::
        \\lambda_{\\mathrm{peak}} = \\frac{h c}{x_{\\mathrm{peak}} \\, k_B T_d}
        \\quad [\\mu\\mathrm{m}],

    where :math:`x_{\\mathrm{peak}}` is the unique positive root of

    .. math::
        \\frac{x e^x}{e^x - 1} = 3 + \\beta.

    For :math:`\\beta = 0`, :math:`x_{\\mathrm{peak}} \\approx 2.8214393721220787`,
    reproducing the exact Planck :math:`B_\\nu` Wien displacement peak.

    Parameters
    ----------
    temp_dust_k : float
        Dust temperature :math:`T_d` in Kelvin (:math:`> 0`).
    beta : float, optional
        Dust emissivity spectral index :math:`\\beta` (:math:`\\ge 0`, default ``1.8``).

    Returns
    -------
    float
        Rest-frame :math:`F_\\nu` peak wavelength :math:`\\lambda_{\\mathrm{peak}}`
        in micrometers (:math:`\\mu\\mathrm{m}`).
    """
    t_dust = _validate_positive(temp_dust_k, "temp_dust_k")
    beta_val = _validate_non_negative(beta, "beta")
    x_peak = _solve_mbb_fnu_peak_x(beta_val)
    return _HC_OVER_KB_UM_K / (x_peak * t_dust)


def summarize_dust_emission(
    freq_obs_ghz: float,
    dust_mass_msun: float,
    temp_dust_k: float,
    luminosity_distance_mpc: float,
    *,
    redshift: float = 0.0,
    opacity_model: DustOpacityModel | None = None,
    include_cmb_contrast: bool = True,
    t_cmb0_k: float = DEFAULT_T_CMB0_K,
) -> DustEmissionSummary:
    """Compute a complete :class:`DustEmissionSummary` for an optically thin MBB source.

    Parameters
    ----------
    freq_obs_ghz : float
        Observed frequency :math:`\\nu_{\\mathrm{obs}}` in GHz (:math:`> 0`).
    dust_mass_msun : float
        Dust mass :math:`M_d` in :math:`M_\\odot` (:math:`> 0`).
    temp_dust_k : float
        Dust temperature :math:`T_d` in Kelvin (:math:`> 0`).
    luminosity_distance_mpc : float
        Luminosity distance :math:`D_L` in Mpc (:math:`> 0`).
    redshift : float, optional
        Cosmological redshift :math:`z` (:math:`\\ge 0`, default ``0.0``).
    opacity_model : DustOpacityModel or None, optional
        Power-law dust opacity model. Defaults to ``DustOpacityModel()``.
    include_cmb_contrast : bool, optional
        If ``True`` (default), include CMB background contrast subtraction.
    t_cmb0_k : float, optional
        Present-day CMB temperature :math:`T_{\\mathrm{CMB},0}` in K
        (:math:`> 0`, default ``2.7255``).

    Returns
    -------
    DustEmissionSummary
        Frozen dataclass containing rest/observed frequencies, dust opacity,
        flux density, dust mass, rest/observed :math:`F_\\nu` peak wavelengths,
        and the CMB contrast factor :math:`f_{\\mathrm{CMB}}`.
    """
    model = DustOpacityModel() if opacity_model is None else opacity_model
    if not isinstance(model, DustOpacityModel):
        raise ValueError(
            f"opacity_model must be a DustOpacityModel or None, got {type(model).__name__}"
        )

    nu_obs = _validate_positive(freq_obs_ghz, "freq_obs_ghz")
    m_dust = _validate_positive(dust_mass_msun, "dust_mass_msun")
    t_dust = _validate_positive(temp_dust_k, "temp_dust_k")
    d_l_mpc = _validate_positive(luminosity_distance_mpc, "luminosity_distance_mpc")
    z = _validate_non_negative(redshift, "redshift")
    use_cmb = _validate_bool(include_cmb_contrast, "include_cmb_contrast")
    t_cmb0 = _validate_positive(t_cmb0_k, "t_cmb0_k")

    one_plus_z = 1.0 + z
    nu_rest_ghz = nu_obs * one_plus_z
    nu_rest_hz = nu_rest_ghz * GHZ_TO_HZ
    t_cmb_z = t_cmb0 * one_plus_z
    kappa_rest = model.opacity_cm2_g(nu_rest_hz)

    flux_mjy = modified_blackbody_flux_mjy(
        nu_obs,
        m_dust,
        t_dust,
        d_l_mpc,
        redshift=z,
        beta=model.beta,
        kappa0_cm2_g=model.kappa0_cm2_g,
        nu0_ghz=model.nu0_ghz,
        include_cmb_contrast=use_cmb,
        t_cmb0_k=t_cmb0,
    )

    if use_cmb:
        b_dust = planck_b_nu_cgs(nu_rest_hz, t_dust)
        b_cmb = planck_b_nu_cgs(nu_rest_hz, t_cmb_z)
        cmb_contrast = (b_dust - b_cmb) / b_dust if b_dust > 0.0 else 0.0
    else:
        cmb_contrast = 1.0

    peak_rest_um = modified_blackbody_peak_wavelength_um(t_dust, beta=model.beta)
    peak_obs_um = peak_rest_um * one_plus_z

    return DustEmissionSummary(
        freq_obs_ghz=nu_obs,
        freq_rest_ghz=nu_rest_ghz,
        redshift=z,
        temp_dust_k=t_dust,
        temp_cmb_k=t_cmb_z,
        kappa_rest_cm2_g=kappa_rest,
        flux_obs_mjy=flux_mjy,
        dust_mass_msun=m_dust,
        peak_wavelength_rest_um=peak_rest_um,
        peak_wavelength_obs_um=peak_obs_um,
        cmb_contrast_factor=cmb_contrast,
    )
