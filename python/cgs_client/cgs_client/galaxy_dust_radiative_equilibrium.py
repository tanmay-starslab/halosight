"""Pure-Python interstellar dust radiative equilibrium and submm ISM mass scaling utilities.

Zero-dependency, offline utilities for computing equilibrium dust temperatures
as a function of the Mathis, Mezger & Panagia (1983) interstellar radiation
field (ISRF) intensity :math:`U`, dust-mass-normalized total infrared
luminosities (Draine & Li 2007; Draine 2011), Scoville et al. (2016)
Rayleigh-Jeans :math:`850\\,\\mu\\mathrm{m}` empirical ISM gas mass calibrations
and Planck-to-Rayleigh-Jeans departure corrections :math:`\\Gamma_{\\mathrm{RJ}}`,
and Schreiber et al. (2018) redshift- and starburst-dependent main-sequence
dust temperatures without requiring ``astropy`` or ``scipy``.

All physical constants follow CODATA 2018 / SI 2019 exact CGS values.

References
----------
- Mathis, J. S., Mezger, P. G., & Panagia, N. (1983), A&A, 128, 212
  (solar-neighborhood interstellar radiation field energy density
  :math:`u_{\\mathrm{MMP83}} \\approx 8.65 \\times 10^{-13}\\,\\mathrm{erg\\,cm^{-3}}`).
- Draine, B. T., & Li, A. (2007), ApJ, 657, 810 (infrared emission from
  interstellar dust heated by starlight; equilibrium dust temperature scaling
  :math:`T_d \\propto U^{1/(4+\\beta)}` and dust-mass-normalized total IR
  power :math:`\\langle L_{\\mathrm{IR}} / M_{\\mathrm{dust}} \\rangle = P_0 U`).
- Draine, B. T. (2011), *Physics of the Interstellar and Intergalactic Medium*,
  Princeton University Press (grain radiative equilibrium and modified
  blackbody dust temperatures).
- Scoville, N., et al. (2016), ApJ, 820, 83 (Eq. 8 Rayleigh-Jeans correction
  factor :math:`\\Gamma_{\\mathrm{RJ}}` and Eq. 12 empirical
  :math:`850\\,\\mu\\mathrm{m}` ISM gas mass calibration
  :math:`\\alpha_{850} = 6.7 \\times 10^{19}\\,\\mathrm{erg\\,s^{-1}\\,Hz^{-1}\\,M_\\odot^{-1}}`).
- Schreiber, C., et al. (2018), A&A, 609, A30 (Eq. 15 redshift- and
  starburst-offset-dependent main-sequence dust temperature
  :math:`T_d(z, \\Delta\\mathrm{MS})`).
"""

from __future__ import annotations

import math
from dataclasses import dataclass
from typing import Any

__all__ = [
    "DEFAULT_ALPHA_850_ERG_S_HZ_MSUN",
    "DEFAULT_BETA",
    "DEFAULT_P0_LSUN_MSUN",
    "DEFAULT_SCOVILLE16_TDUST_K",
    "DEFAULT_T0_K",
    "GHZ_HZ",
    "H_ERG_S",
    "K_B_ERG_K",
    "RAYLEIGH_JEANS_OVERFLOW_THRESHOLD",
    "RAYLEIGH_JEANS_TAYLOR_THRESHOLD",
    "SCHREIBER18_DELTA_MS_SLOPE_K",
    "SCHREIBER18_T0_Z2_K",
    "SCHREIBER18_Z_SLOPE_K",
    "U_MMP83_ERG_CM3",
    "DustRadiativeEquilibriumSummary",
    "Scoville16IsmMassEstimate",
    "dust_ir_luminosity_per_mass_lsun_msun",
    "dust_radiative_equilibrium_summary",
    "dust_temp_from_isrf_u_k",
    "isrf_u_from_dust_temp",
    "isrf_u_from_energy_density",
    "rayleigh_jeans_correction_gamma_rj",
    "schreiber18_main_sequence_tdust_k",
    "scoville16_ism_mass_from_l850_msun",
    "scoville16_ism_mass_summary",
]

#: Exact Planck constant in CGS [erg s] (SI 2019 / CODATA 2018).
H_ERG_S: float = 6.626_070_15e-27

#: Exact Boltzmann constant in CGS [erg K^-1] (SI 2019 / CODATA 2018).
K_B_ERG_K: float = 1.380_649e-16

#: Gigahertz to Hertz conversion factor [Hz GHz^-1].
GHZ_HZ: float = 1.0e9

#: Solar-neighborhood interstellar radiation field (ISRF) energy density
#: [erg cm^-3] (Mathis, Mezger & Panagia 1983, A&A 128, 212).
U_MMP83_ERG_CM3: float = 8.65e-13

#: Reference equilibrium dust temperature at U = 1 [K] (Draine & Li 2007; Draine 2011).
DEFAULT_T0_K: float = 18.0

#: Canonical far-infrared dust emissivity spectral index (beta = 2.0 => T_d ~ U^(1/6)).
DEFAULT_BETA: float = 2.0

#: Milky Way dust-mass-normalized total IR luminosity at U = 1 [L_sun M_sun^-1]
#: (Draine & Li 2007, ApJ 657, 810).
DEFAULT_P0_LSUN_MSUN: float = 125.0

#: Scoville et al. (2016, ApJ 820, 83, Eq. 12) empirical rest-frame 850 um
#: specific luminosity per unit ISM gas mass [erg s^-1 Hz^-1 M_sun^-1].
DEFAULT_ALPHA_850_ERG_S_HZ_MSUN: float = 6.7e19

#: Scoville et al. (2016) canonical mass-weighted cold dust temperature [K].
DEFAULT_SCOVILLE16_TDUST_K: float = 25.0

#: Schreiber et al. (2018, A&A 609, A30, Eq. 15) main-sequence dust temperature
#: at z = 2 and Delta_MS = 0 [K].
SCHREIBER18_T0_Z2_K: float = 32.9

#: Schreiber et al. (2018, Eq. 15) linear redshift slope dT_d / dz [K].
SCHREIBER18_Z_SLOPE_K: float = 4.60

#: Schreiber et al. (2018, Eq. 15) starburst-offset slope dT_d / d(Delta_MS) [K dex^-1].
SCHREIBER18_DELTA_MS_SLOPE_K: float = 5.7

#: Dimensionless frequency threshold x = h*nu / (k_B*T_d) below which the exact
#: small-x Taylor expansion 1 - x/2 + x^2/12 is used for Gamma_RJ.
RAYLEIGH_JEANS_TAYLOR_THRESHOLD: float = 1.0e-5

#: Dimensionless frequency threshold x = h*nu / (k_B*T_d) above which Gamma_RJ
#: underflows cleanly to 0.0 without invoking exp(x).
RAYLEIGH_JEANS_OVERFLOW_THRESHOLD: float = 700.0


@dataclass(frozen=True)
class DustRadiativeEquilibriumSummary:
    """Bundled dust radiative equilibrium quantities at a given ISRF intensity :math:`U`.

    Attributes
    ----------
    u_isrf : float
        Dimensionless interstellar radiation field intensity :math:`U` relative
        to the Mathis, Mezger & Panagia (1983) solar-neighborhood field.
    u_rad_erg_cm3 : float
        Radiation energy density :math:`u_{\\mathrm{rad}} = U \\, u_{\\mathrm{MMP83}}`
        in :math:`\\mathrm{erg\\,cm^{-3}}`.
    temp_dust_k : float
        Equilibrium dust temperature :math:`T_d = T_0 \\, U^{1/(4+\\beta)}` in
        :math:`\\mathrm{K}`.
    beta : float
        Far-infrared dust emissivity spectral index :math:`\\beta`.
    l_ir_per_m_dust_lsun_msun : float
        Dust-mass-normalized total IR luminosity
        :math:`\\langle L_{\\mathrm{IR}} / M_{\\mathrm{dust}} \\rangle = P_0 \\, U`
        in :math:`L_\\odot / M_\\odot`.
    """

    u_isrf: float
    u_rad_erg_cm3: float
    temp_dust_k: float
    beta: float
    l_ir_per_m_dust_lsun_msun: float


@dataclass(frozen=True)
class Scoville16IsmMassEstimate:
    """Scoville et al. (2016) Rayleigh-Jeans ISM gas mass and Planck departure summary.

    Attributes
    ----------
    m_ism_msun : float
        Total ISM gas mass :math:`M_{\\mathrm{ISM}} = L_{\\nu,850} / \\alpha_{850}`
        in :math:`M_\\odot`.
    l_nu_850_erg_s_hz : float
        Rest-frame :math:`850\\,\\mu\\mathrm{m}` monochromatic luminosity
        :math:`L_{\\nu,850}` in :math:`\\mathrm{erg\\,s^{-1}\\,Hz^{-1}}`.
    alpha_850_erg_s_hz_msun : float
        Empirical :math:`850\\,\\mu\\mathrm{m}` luminosity-to-ISM-mass ratio
        :math:`\\alpha_{850}` in :math:`\\mathrm{erg\\,s^{-1}\\,Hz^{-1}\\,M_\\odot^{-1}}`.
    gamma_rj : float
        Planck-to-Rayleigh-Jeans departure factor :math:`\\Gamma_{\\mathrm{RJ}} \\in [0, 1]`
        evaluated at :math:`\\nu_{\\mathrm{rest}} = \\nu_{\\mathrm{obs}}(1 + z)`.
    temp_dust_k : float
        Mass-weighted dust temperature :math:`T_d` in :math:`\\mathrm{K}`.
    freq_obs_ghz : float
        Observed-frame frequency :math:`\\nu_{\\mathrm{obs}}` in :math:`\\mathrm{GHz}`.
    freq_rest_ghz : float
        Rest-frame frequency :math:`\\nu_{\\mathrm{rest}} = \\nu_{\\mathrm{obs}}(1 + z)`
        in :math:`\\mathrm{GHz}`.
    redshift : float
        Cosmological redshift :math:`z \\ge 0`.
    """

    m_ism_msun: float
    l_nu_850_erg_s_hz: float
    alpha_850_erg_s_hz_msun: float
    gamma_rj: float
    temp_dust_k: float
    freq_obs_ghz: float
    freq_rest_ghz: float
    redshift: float


def _is_bool_like(value: Any) -> bool:
    return isinstance(value, bool) or type(value).__name__ == "bool_"


def _require_finite_float(value: Any, name: str) -> float:
    if _is_bool_like(value) or not isinstance(value, (int, float)):
        raise ValueError(f"{name} must be a finite real number, got {type(value).__name__}")
    out = float(value)
    if not math.isfinite(out):
        raise ValueError(f"{name} must be finite, got {value!r}")
    return out


def _validate_positive(value: Any, name: str) -> float:
    out = _require_finite_float(value, name)
    if out <= 0.0:
        raise ValueError(f"{name} must be > 0, got {out!r}")
    return out


def _validate_non_negative(value: Any, name: str) -> float:
    out = _require_finite_float(value, name)
    if out < 0.0:
        raise ValueError(f"{name} must be >= 0, got {out!r}")
    return out


def dust_temp_from_isrf_u_k(
    u_isrf: float,
    *,
    t0_k: float = DEFAULT_T0_K,
    beta: float = DEFAULT_BETA,
) -> float:
    """Compute equilibrium dust temperature :math:`T_d(U)` from ISRF intensity :math:`U`.

    Implements the Draine & Li (2007) / Draine (2011) radiative equilibrium
    scaling for modified-blackbody dust grains with opacity
    :math:`\\kappa_\\nu \\propto \\nu^\\beta`:

    .. math::

        T_d = T_0 \\, U^{1 / (4 + \\beta)}

    For the default Milky Way calibration (:math:`T_0 = 18.0\\,\\mathrm{K}`,
    :math:`\\beta = 2.0`), :math:`T_d = 18.0\\,U^{1/6}\\,\\mathrm{K}`.

    Parameters
    ----------
    u_isrf : float
        Dimensionless ISRF intensity :math:`U > 0` relative to the
        Mathis, Mezger & Panagia (1983) field.
    t0_k : float, optional
        Reference equilibrium dust temperature :math:`T_0 > 0` at :math:`U = 1`
        in Kelvin (default ``18.0``).
    beta : float, optional
        Far-infrared dust emissivity spectral index :math:`\\beta \\ge 0`
        (default ``2.0``).

    Returns
    -------
    float
        Equilibrium dust temperature :math:`T_d` in Kelvin. Returns ``t0_k``
        exactly when ``u_isrf == 1.0``.

    Raises
    ------
    ValueError
        If ``u_isrf <= 0``, ``t0_k <= 0``, ``beta < 0``, or any input is
        boolean or non-finite.
    """
    u = _validate_positive(u_isrf, "u_isrf")
    t0 = _validate_positive(t0_k, "t0_k")
    b = _validate_non_negative(beta, "beta")

    if u == 1.0:
        return t0

    result = t0 * math.pow(u, 1.0 / (4.0 + b))
    if not math.isfinite(result):
        raise ValueError(f"dust_temp_from_isrf_u_k overflowed for u_isrf={u!r}, t0_k={t0!r}, beta={b!r}")
    return result


def isrf_u_from_dust_temp(
    temp_dust_k: float,
    *,
    t0_k: float = DEFAULT_T0_K,
    beta: float = DEFAULT_BETA,
) -> float:
    """Invert equilibrium dust temperature :math:`T_d` to dimensionless ISRF intensity :math:`U`.

    Exact analytic inverse of :func:`dust_temp_from_isrf_u_k`:

    .. math::

        U = \\left(\\frac{T_d}{T_0}\\right)^{4 + \\beta}

    Parameters
    ----------
    temp_dust_k : float
        Equilibrium dust temperature :math:`T_d > 0` in Kelvin.
    t0_k : float, optional
        Reference equilibrium dust temperature :math:`T_0 > 0` at :math:`U = 1`
        in Kelvin (default ``18.0``).
    beta : float, optional
        Far-infrared dust emissivity spectral index :math:`\\beta \\ge 0`
        (default ``2.0``).

    Returns
    -------
    float
        Dimensionless ISRF intensity :math:`U`. Returns ``1.0`` exactly when
        ``temp_dust_k == t0_k``.

    Raises
    ------
    ValueError
        If ``temp_dust_k <= 0``, ``t0_k <= 0``, ``beta < 0``, any input is
        boolean or non-finite, or the power overflows IEEE-754 float64.
    """
    td = _validate_positive(temp_dust_k, "temp_dust_k")
    t0 = _validate_positive(t0_k, "t0_k")
    b = _validate_non_negative(beta, "beta")

    if td == t0:
        return 1.0

    exponent = 4.0 + b
    try:
        result = math.pow(td / t0, exponent)
    except OverflowError as exc:
        raise ValueError(f"isrf_u_from_dust_temp overflowed for temp_dust_k={td!r}, t0_k={t0!r}, beta={b!r}") from exc
    if not math.isfinite(result):
        raise ValueError(f"isrf_u_from_dust_temp overflowed for temp_dust_k={td!r}, t0_k={t0!r}, beta={b!r}")
    return result


def dust_ir_luminosity_per_mass_lsun_msun(
    u_isrf: float,
    *,
    p0_lsun_msun: float = DEFAULT_P0_LSUN_MSUN,
) -> float:
    """Compute dust-mass-normalized total infrared luminosity :math:`\\langle L_{\\mathrm{IR}} / M_{\\mathrm{dust}} \\rangle`.

    Implements the Draine & Li (2007, ApJ 657, 810) radiative-equilibrium
    proportionality between starlight intensity :math:`U` and total dust-emitted
    power per unit dust mass:

    .. math::

        \\left\\langle \\frac{L_{\\mathrm{IR}}}{M_{\\mathrm{dust}}} \\right\\rangle = P_0 \\, U

    with default :math:`P_0 = 125.0\\,L_\\odot / M_\\odot` for Milky Way dust at
    :math:`U = 1`.

    Parameters
    ----------
    u_isrf : float
        Dimensionless ISRF intensity :math:`U > 0`.
    p0_lsun_msun : float, optional
        Reference IR power per unit dust mass at :math:`U = 1` in
        :math:`L_\\odot / M_\\odot` (default ``125.0``).

    Returns
    -------
    float
        Dust-mass-normalized total IR luminosity in :math:`L_\\odot / M_\\odot`.
        Returns ``p0_lsun_msun`` exactly when ``u_isrf == 1.0``.

    Raises
    ------
    ValueError
        If ``u_isrf <= 0``, ``p0_lsun_msun <= 0``, any input is boolean or
        non-finite, or the product overflows float64.
    """
    u = _validate_positive(u_isrf, "u_isrf")
    p0 = _validate_positive(p0_lsun_msun, "p0_lsun_msun")

    if u == 1.0:
        return p0

    result = p0 * u
    if not math.isfinite(result):
        raise ValueError(f"dust_ir_luminosity_per_mass_lsun_msun overflowed for u_isrf={u!r}, p0_lsun_msun={p0!r}")
    return result


def scoville16_ism_mass_from_l850_msun(
    l_nu_850_erg_s_hz: float,
    *,
    alpha_850_erg_s_hz_msun: float = DEFAULT_ALPHA_850_ERG_S_HZ_MSUN,
) -> float:
    """Estimate total ISM gas mass from rest-frame :math:`850\\,\\mu\\mathrm{m}` luminosity.

    Implements the Scoville et al. (2016, ApJ 820, 83, Eq. 12) empirical
    Rayleigh-Jeans long-wavelength dust continuum calibration:

    .. math::

        M_{\\mathrm{ISM}} = \\frac{L_{\\nu,850}}{\\alpha_{850}}

    with :math:`\\alpha_{850} = 6.7 \\times 10^{19}\\,\\mathrm{erg\\,s^{-1}\\,Hz^{-1}\\,M_\\odot^{-1}}`
    calibrated against CO(1-0)-derived molecular+atomic ISM masses of local
    star-forming galaxies, ULIRGs, and high-redshift submillimeter galaxies.

    Parameters
    ----------
    l_nu_850_erg_s_hz : float
        Rest-frame :math:`850\\,\\mu\\mathrm{m}` specific luminosity
        :math:`L_{\\nu,850} > 0` in :math:`\\mathrm{erg\\,s^{-1}\\,Hz^{-1}}`.
    alpha_850_erg_s_hz_msun : float, optional
        Empirical luminosity-to-ISM-mass conversion factor :math:`\\alpha_{850} > 0`
        in :math:`\\mathrm{erg\\,s^{-1}\\,Hz^{-1}\\,M_\\odot^{-1}}`
        (default ``6.7e19``).

    Returns
    -------
    float
        Total ISM gas mass :math:`M_{\\mathrm{ISM}}` in solar masses (:math:`M_\\odot`).

    Raises
    ------
    ValueError
        If ``l_nu_850_erg_s_hz <= 0``, ``alpha_850_erg_s_hz_msun <= 0``, any
        input is boolean or non-finite, or the quotient overflows float64.
    """
    l850 = _validate_positive(l_nu_850_erg_s_hz, "l_nu_850_erg_s_hz")
    alpha = _validate_positive(alpha_850_erg_s_hz_msun, "alpha_850_erg_s_hz_msun")

    result = l850 / alpha
    if not math.isfinite(result):
        raise ValueError(
            f"scoville16_ism_mass_from_l850_msun overflowed for "
            f"l_nu_850_erg_s_hz={l850!r}, alpha_850_erg_s_hz_msun={alpha!r}"
        )
    return result


def rayleigh_jeans_correction_gamma_rj(
    freq_obs_ghz: float,
    redshift: float,
    *,
    temp_dust_k: float = DEFAULT_SCOVILLE16_TDUST_K,
) -> float:
    """Compute the Scoville et al. (2016) Planck-to-Rayleigh-Jeans departure factor :math:`\\Gamma_{\\mathrm{RJ}}`.

    Implements Scoville et al. (2016, ApJ 820, 83, Eq. 8):

    .. math::

        \\Gamma_{\\mathrm{RJ}} = \\frac{x}{e^x - 1}, \\qquad
        x = \\frac{h \\, \\nu_{\\mathrm{obs}} (1 + z)}{k_B \\, T_d}

    Uses a cancellation-free formulation:

    - For :math:`x < 10^{-5}`, evaluates the exact small-:math:`x` Taylor series
      :math:`1 - x/2 + x^2/12` (truncation error :math:`< 10^{-22}`).
    - For :math:`x > 700`, returns ``0.0`` cleanly without overflow.
    - Otherwise evaluates ``x / math.expm1(x)``.

    Parameters
    ----------
    freq_obs_ghz : float
        Observed-frame frequency :math:`\\nu_{\\mathrm{obs}} > 0` in GHz.
    redshift : float
        Cosmological redshift :math:`z \\ge 0`.
    temp_dust_k : float, optional
        Mass-weighted dust temperature :math:`T_d > 0` in Kelvin
        (default ``25.0``).

    Returns
    -------
    float
        Dimensionless Planck departure factor :math:`\\Gamma_{\\mathrm{RJ}} \\in [0, 1]`.

    Raises
    ------
    ValueError
        If ``freq_obs_ghz <= 0``, ``redshift < 0``, ``temp_dust_k <= 0``, or
        any input is boolean or non-finite.
    """
    nu_obs = _validate_positive(freq_obs_ghz, "freq_obs_ghz")
    z = _validate_non_negative(redshift, "redshift")
    td = _validate_positive(temp_dust_k, "temp_dust_k")

    nu_rest_hz = nu_obs * GHZ_HZ * (1.0 + z)
    x = (H_ERG_S * nu_rest_hz) / (K_B_ERG_K * td)

    if not math.isfinite(x) or x > RAYLEIGH_JEANS_OVERFLOW_THRESHOLD:
        return 0.0
    if x < RAYLEIGH_JEANS_TAYLOR_THRESHOLD:
        return 1.0 - 0.5 * x + (x * x) / 12.0
    return x / math.expm1(x)


def schreiber18_main_sequence_tdust_k(
    redshift: float,
    *,
    delta_ms_dex: float = 0.0,
) -> float:
    """Compute Schreiber et al. (2018) redshift-dependent main-sequence dust temperature.

    Implements Schreiber et al. (2018, A&A 609, A30, Eq. 15):

    .. math::

        T_d(z, \\Delta\\mathrm{MS}) = 32.9 + 4.60\\,(z - 2.0) + 5.7\\,\\Delta\\mathrm{MS}

    where :math:`\\Delta\\mathrm{MS} = \\log_{10}(\\mathrm{SFR} / \\mathrm{SFR}_{\\mathrm{MS}})`
    is the logarithmic offset from the star-forming main sequence in dex.

    Parameters
    ----------
    redshift : float
        Cosmological redshift :math:`z \\ge 0`.
    delta_ms_dex : float, optional
        Logarithmic offset from the star-forming main sequence in dex
        (default ``0.0``).

    Returns
    -------
    float
        Main-sequence dust temperature :math:`T_d` in Kelvin. Returns ``32.9``
        exactly at ``redshift == 2.0`` and ``delta_ms_dex == 0.0``.

    Raises
    ------
    ValueError
        If ``redshift < 0``, any input is boolean or non-finite, or the linear
        relation yields a non-positive temperature :math:`T_d \\le 0`.
    """
    z = _validate_non_negative(redshift, "redshift")
    delta_ms = _require_finite_float(delta_ms_dex, "delta_ms_dex")

    t_d = SCHREIBER18_T0_Z2_K + SCHREIBER18_Z_SLOPE_K * (z - 2.0) + SCHREIBER18_DELTA_MS_SLOPE_K * delta_ms
    if not math.isfinite(t_d) or t_d <= 0.0:
        raise ValueError(
            f"schreiber18_main_sequence_tdust_k yields non-positive temperature "
            f"{t_d!r} K for redshift={z!r}, delta_ms_dex={delta_ms!r}"
        )
    return t_d


def isrf_u_from_energy_density(
    u_rad_erg_cm3: float,
    *,
    u_mmp83_erg_cm3: float = U_MMP83_ERG_CM3,
) -> float:
    """Convert radiation energy density :math:`u_{\\mathrm{rad}}` to dimensionless ISRF intensity :math:`U`.

    Normalizes the local starlight radiation energy density to the Mathis,
    Mezger & Panagia (1983, A&A 128, 212) solar-neighborhood value
    :math:`u_{\\mathrm{MMP83}} = 8.65 \\times 10^{-13}\\,\\mathrm{erg\\,cm^{-3}}`:

    .. math::

        U = \\frac{u_{\\mathrm{rad}}}{u_{\\mathrm{MMP83}}}

    Parameters
    ----------
    u_rad_erg_cm3 : float
        Radiation energy density :math:`u_{\\mathrm{rad}} > 0` in
        :math:`\\mathrm{erg\\,cm^{-3}}`.
    u_mmp83_erg_cm3 : float, optional
        Reference solar-neighborhood ISRF energy density :math:`> 0` in
        :math:`\\mathrm{erg\\,cm^{-3}}` (default ``8.65e-13``).

    Returns
    -------
    float
        Dimensionless ISRF intensity :math:`U`. Returns ``1.0`` exactly when
        ``u_rad_erg_cm3 == u_mmp83_erg_cm3``.

    Raises
    ------
    ValueError
        If ``u_rad_erg_cm3 <= 0``, ``u_mmp83_erg_cm3 <= 0``, any input is
        boolean or non-finite, or the quotient overflows float64.
    """
    u_rad = _validate_positive(u_rad_erg_cm3, "u_rad_erg_cm3")
    u_ref = _validate_positive(u_mmp83_erg_cm3, "u_mmp83_erg_cm3")

    if u_rad == u_ref:
        return 1.0

    result = u_rad / u_ref
    if not math.isfinite(result):
        raise ValueError(
            f"isrf_u_from_energy_density overflowed for u_rad_erg_cm3={u_rad!r}, u_mmp83_erg_cm3={u_ref!r}"
        )
    return result


def dust_radiative_equilibrium_summary(
    u_isrf: float,
    *,
    t0_k: float = DEFAULT_T0_K,
    beta: float = DEFAULT_BETA,
    p0_lsun_msun: float = DEFAULT_P0_LSUN_MSUN,
    u_mmp83_erg_cm3: float = U_MMP83_ERG_CM3,
) -> DustRadiativeEquilibriumSummary:
    """Compute a frozen summary of dust radiative equilibrium properties at ISRF :math:`U`.

    Parameters
    ----------
    u_isrf : float
        Dimensionless ISRF intensity :math:`U > 0`.
    t0_k : float, optional
        Reference dust temperature at :math:`U = 1` in Kelvin (default ``18.0``).
    beta : float, optional
        Dust emissivity spectral index :math:`\\beta \\ge 0` (default ``2.0``).
    p0_lsun_msun : float, optional
        Dust-mass-normalized IR luminosity at :math:`U = 1` in
        :math:`L_\\odot / M_\\odot` (default ``125.0``).
    u_mmp83_erg_cm3 : float, optional
        Reference MMP83 radiation energy density in :math:`\\mathrm{erg\\,cm^{-3}}`
        (default ``8.65e-13``).

    Returns
    -------
    DustRadiativeEquilibriumSummary
        Immutable summary dataclass with radiation density, equilibrium dust
        temperature, and IR luminosity per unit dust mass.
    """
    u = _validate_positive(u_isrf, "u_isrf")
    u_ref = _validate_positive(u_mmp83_erg_cm3, "u_mmp83_erg_cm3")
    b = _validate_non_negative(beta, "beta")

    temp_k = dust_temp_from_isrf_u_k(u, t0_k=t0_k, beta=b)
    l_ir_per_m = dust_ir_luminosity_per_mass_lsun_msun(u, p0_lsun_msun=p0_lsun_msun)
    u_rad = u * u_ref
    if not math.isfinite(u_rad):
        raise ValueError(f"u_rad_erg_cm3 overflowed for u_isrf={u!r}, u_mmp83_erg_cm3={u_ref!r}")

    return DustRadiativeEquilibriumSummary(
        u_isrf=u,
        u_rad_erg_cm3=u_rad,
        temp_dust_k=temp_k,
        beta=b,
        l_ir_per_m_dust_lsun_msun=l_ir_per_m,
    )


def scoville16_ism_mass_summary(
    l_nu_850_erg_s_hz: float,
    *,
    freq_obs_ghz: float,
    redshift: float,
    temp_dust_k: float = DEFAULT_SCOVILLE16_TDUST_K,
    alpha_850_erg_s_hz_msun: float = DEFAULT_ALPHA_850_ERG_S_HZ_MSUN,
) -> Scoville16IsmMassEstimate:
    """Compute a frozen Scoville et al. (2016) ISM mass and :math:`\\Gamma_{\\mathrm{RJ}}` summary.

    Parameters
    ----------
    l_nu_850_erg_s_hz : float
        Rest-frame :math:`850\\,\\mu\\mathrm{m}` luminosity :math:`L_{\\nu,850} > 0`
        in :math:`\\mathrm{erg\\,s^{-1}\\,Hz^{-1}}`.
    freq_obs_ghz : float
        Observed-frame frequency :math:`\\nu_{\\mathrm{obs}} > 0` in GHz.
    redshift : float
        Cosmological redshift :math:`z \\ge 0`.
    temp_dust_k : float, optional
        Mass-weighted dust temperature :math:`T_d > 0` in Kelvin
        (default ``25.0``).
    alpha_850_erg_s_hz_msun : float, optional
        Empirical :math:`850\\,\\mu\\mathrm{m}` conversion factor :math:`> 0`
        in :math:`\\mathrm{erg\\,s^{-1}\\,Hz^{-1}\\,M_\\odot^{-1}}`
        (default ``6.7e19``).

    Returns
    -------
    Scoville16IsmMassEstimate
        Immutable summary dataclass with ISM mass, Rayleigh-Jeans departure
        factor, and observing-frame/rest-frame frequencies.
    """
    l850 = _validate_positive(l_nu_850_erg_s_hz, "l_nu_850_erg_s_hz")
    nu_obs = _validate_positive(freq_obs_ghz, "freq_obs_ghz")
    z = _validate_non_negative(redshift, "redshift")
    td = _validate_positive(temp_dust_k, "temp_dust_k")
    alpha = _validate_positive(alpha_850_erg_s_hz_msun, "alpha_850_erg_s_hz_msun")

    m_ism = scoville16_ism_mass_from_l850_msun(l850, alpha_850_erg_s_hz_msun=alpha)
    gamma_rj = rayleigh_jeans_correction_gamma_rj(nu_obs, z, temp_dust_k=td)
    nu_rest = nu_obs * (1.0 + z)
    if not math.isfinite(nu_rest):
        raise ValueError(f"freq_rest_ghz overflowed for freq_obs_ghz={nu_obs!r}, redshift={z!r}")

    return Scoville16IsmMassEstimate(
        m_ism_msun=m_ism,
        l_nu_850_erg_s_hz=l850,
        alpha_850_erg_s_hz_msun=alpha,
        gamma_rj=gamma_rj,
        temp_dust_k=td,
        freq_obs_ghz=nu_obs,
        freq_rest_ghz=nu_rest,
        redshift=z,
    )
