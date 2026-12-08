"""Pure-Python Epoch-of-Reionization (EoR) photon budget and mean-free-path physics.

Zero-dependency, offline utilities for the Madau, Haardt & Rees (1999)
volume-averaged IGM H II recombination time and critical ionizing emissivity,
the Robertson et al. (2015) canonical EoR ionizing photon emissivity equation,
the Worseck et al. (2014) empirical Lyman-continuum mean free path, and the
local-source approximation for the UV background H I photoionization rate
without requiring ``astropy`` or ``scipy``.

All physical constants follow SI 2019 / CODATA 2018 / IAU 2012–2015
definitions, Planck 2018 cosmological defaults (:math:`\\Omega_b h^2 = 0.02242`,
:math:`X_H = 0.76`, :math:`Y_{\\mathrm{He}} = 0.24`), and Osterbrock & Ferland
(2006) H I atomic data (:math:`\\alpha_B(10^4\\,\\mathrm{K}) = 2.59 \\times
10^{-13}\\,\\mathrm{cm^3\\,s^{-1}}`,
:math:`\\sigma_{\\mathrm{LL}} = 6.304 \\times 10^{-18}\\,\\mathrm{cm}^2`).

References
----------
- Madau, P., Haardt, F., & Rees, M. J. (1999), ApJ, 514, 648
  (IGM H II recombination time and critical ionizing photon emissivity).
- Osterbrock, D. E., & Ferland, G. J. (2006), *Astrophysics of Gaseous Nebulae
  and Active Galactic Nuclei*, 2nd ed. (Case-B H II recombination coefficient
  and H I Lyman-limit photoionization cross-section).
- Kuhlen, M., & Faucher-Giguère, C.-A. (2012), MNRAS, 423, 862
  (local-source approximation relating :math:`\\Gamma_{\\mathrm{HI}}` to
  :math:`\\dot{n}_{\\mathrm{ion}}` and :math:`\\lambda_{\\mathrm{mfp}}`).
- Becker, G. D., & Bolton, J. S. (2013), MNRAS, 436, 1023
  (IGM-filtered UV background spectral slope and photoionization rate).
- Worseck, G., et al. (2014), MNRAS, 445, 1745, Eq. (11)
  (empirical Lyman-continuum mean free path over :math:`2.3 \\le z \\le 5.5`).
- Robertson, B. E., Ellis, R. S., Furlanetto, S. R., & Dunlop, J. S. (2015),
  ApJ, 802, L19 (canonical EoR ionizing photon budget
  :math:`\\dot{n}_{\\mathrm{ion}} = f_{\\mathrm{esc}} \\xi_{\\mathrm{ion}} \\rho_{\\mathrm{UV}}`).
- Planck Collaboration (2020), A&A, 641, A6
  (Planck 2018 physical baryon density :math:`\\Omega_b h^2 = 0.02242`).
"""

from __future__ import annotations

import math
import numbers
from typing import Any

__all__ = [
    "ALPHA_B_HI_1E4K_CM3_S",
    "ALPHA_S_DEFAULT",
    "BETA_NHI_DEFAULT",
    "CLUMPING_FACTOR_DEFAULT",
    "G_CGS",
    "GYR_S",
    "H100_S_INV",
    "IGM_TEMP_K_DEFAULT",
    "LYMAN_LIMIT_CROSS_SECTION_CM2",
    "MPC_CM",
    "M_P_G",
    "OMEGA_B_H2_DEFAULT",
    "PC_CM",
    "RHO_CRIT_H2_G_CM3",
    "WORSECK14_GAMMA_Z",
    "WORSECK14_MFP_REF_PMPC",
    "WORSECK14_Z_MAX",
    "WORSECK14_Z_MIN",
    "WORSECK14_Z_REF",
    "X_H_DEFAULT",
    "Y_HE_DEFAULT",
    "igm_recombination_time_gyr",
    "ionizing_emissivity_from_uv_s_mpc3",
    "madau99_critical_emissivity_s_mpc3",
    "uvb_gamma_from_emissivity_and_mfp_s",
    "worseck14_ionizing_mfp_pmpc",
]

#: Proton mass [g] (CODATA 2018).
M_P_G: float = 1.672_621_923_69e-24

#: Newtonian gravitational constant [cm^3 g^-1 s^-2] (CODATA 2018).
G_CGS: float = 6.674_30e-8

#: Exact astronomical unit [cm] (IAU 2012 Resolution B2).
_AU_CM: float = 1.495_978_707e13

#: Parsec [cm] defined as (648000 / pi) au (IAU 2015 Resolution B2).
PC_CM: float = (648_000.0 / math.pi) * _AU_CM

#: Megaparsec [cm] (10^6 pc).
MPC_CM: float = 1.0e6 * PC_CM

#: Julian gigayear [s] (10^9 * 365.25 * 86400 s, exact IAU Julian year).
GYR_S: float = 1.0e9 * 365.25 * 86_400.0

#: Hubble parameter for h = 1, i.e. 100 km s^-1 Mpc^-1 [s^-1].
H100_S_INV: float = 1.0e7 / MPC_CM

#: Present-day critical density divided by h^2: 3 H_100^2 / (8 pi G) [g cm^-3].
RHO_CRIT_H2_G_CM3: float = 3.0 * H100_S_INV * H100_S_INV / (8.0 * math.pi * G_CGS)

#: Case-B H II recombination coefficient at T = 10^4 K [cm^3 s^-1]
#: (Osterbrock & Ferland 2006).
ALPHA_B_HI_1E4K_CM3_S: float = 2.59e-13

#: H I photoionization cross-section at the Lyman limit (912 A / 13.6 eV) [cm^2]
#: (Osterbrock & Ferland 2006).
LYMAN_LIMIT_CROSS_SECTION_CM2: float = 6.304e-18

#: Default Planck 2018 physical baryon density parameter Omega_b h^2.
OMEGA_B_H2_DEFAULT: float = 0.02242

#: Default primordial hydrogen mass fraction X_H.
X_H_DEFAULT: float = 0.76

#: Default primordial helium mass fraction Y_He.
Y_HE_DEFAULT: float = 0.24

#: Default IGM H II clumping factor C_HII (Robertson et al. 2015).
CLUMPING_FACTOR_DEFAULT: float = 3.0

#: Default photoionized IGM gas temperature [K] during reionization.
IGM_TEMP_K_DEFAULT: float = 2.0e4

#: Worseck et al. (2014, MNRAS, 445, 1745, Eq. 11) reference mean free path
#: at z = 4.0 [pMpc].
WORSECK14_MFP_REF_PMPC: float = 37.0

#: Worseck et al. (2014, Eq. 11) reference redshift.
WORSECK14_Z_REF: float = 4.0

#: Worseck et al. (2014, Eq. 11) redshift power-law exponent.
WORSECK14_GAMMA_Z: float = -5.4

#: Lower redshift bound of the Worseck et al. (2014) empirical calibration.
WORSECK14_Z_MIN: float = 2.3

#: Upper redshift bound of the Worseck et al. (2014) empirical calibration.
WORSECK14_Z_MAX: float = 5.5

#: Default ionizing source extreme-UV spectral index alpha_s (epsilon_nu ~ nu^-alpha_s).
ALPHA_S_DEFAULT: float = 2.0

#: Default H I column-density distribution slope beta_NHI (Becker & Bolton 2013).
BETA_NHI_DEFAULT: float = 1.3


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


def _validate_unit_interval_closed(value: float, name: str) -> float:
    out = _require_finite_float(value, name)
    if out < 0.0 or out > 1.0:
        raise ValueError(f"{name} must lie in [0, 1], got {value!r}")
    return out


def _validate_composition(x_h: float, y_he: float) -> tuple[float, float]:
    x = _validate_positive(x_h, "x_h")
    y = _validate_non_negative(y_he, "y_he")
    if x + y > 1.0:
        raise ValueError(f"x_h + y_he must not exceed 1.0, got {x!r} + {y!r} = {x + y!r}")
    return x, y


def _present_day_mean_nh_cm3(omega_b_h2: float, x_h: float) -> float:
    """Return present-day cosmic mean hydrogen number density :math:`\\bar{n}_H(0)` [cm^-3]."""
    return x_h * omega_b_h2 * RHO_CRIT_H2_G_CM3 / M_P_G


def igm_recombination_time_gyr(
    redshift: float,
    *,
    clumping_factor_c: float = CLUMPING_FACTOR_DEFAULT,
    temp_k: float = IGM_TEMP_K_DEFAULT,
    omega_b_h2: float = OMEGA_B_H2_DEFAULT,
    x_h: float = X_H_DEFAULT,
    y_he: float = Y_HE_DEFAULT,
) -> float:
    """Return the Madau, Haardt & Rees (1999) volume-averaged IGM H II recombination time.

    Computes the Case-B volume-averaged hydrogen recombination timescale in a
    clumpy, photoionized IGM with singly ionized helium
    (:math:`\\chi_e = n_e / n_H = 1 + Y_{\\mathrm{He}} / (4 X_H)`):

    .. math::

        t_{\\mathrm{rec}}(z)
        = \\left[
            C_{\\mathrm{HII}} \\, \\alpha_B(T) \\,
            \\left(1 + \\frac{Y_{\\mathrm{He}}}{4 X_H}\\right) \\,
            \\bar{n}_H(0) \\, (1 + z)^3
          \\right]^{-1}

    using the Case-B scaling
    :math:`\\alpha_B(T) = 2.59 \\times 10^{-13} (T / 10^4\\,\\mathrm{K})^{-0.7}`
    :math:`\\mathrm{cm^3\\,s^{-1}}` (Osterbrock & Ferland 2006). At :math:`z = 6`, :math:`C_{\\mathrm{HII}} = 3`,
    and :math:`T = 2 \\times 10^4\\,\\mathrm{K}`, this yields
    :math:`t_{\\mathrm{rec}} \\approx 0.94\\,\\mathrm{Gyr}`.

    Parameters
    ----------
    redshift:
        Cosmological redshift :math:`z \\ge 0`.
    clumping_factor_c:
        Volume-averaged IGM H II clumping factor
        :math:`C_{\\mathrm{HII}} = \\langle n^2 \\rangle / \\langle n \\rangle^2 > 0`.
        Default is ``3.0``.
    temp_k:
        Photoionized IGM gas temperature :math:`T > 0` in Kelvin.
        Default is ``2.0e4``.
    omega_b_h2:
        Physical baryon density parameter :math:`\\Omega_b h^2 > 0`.
        Default is ``0.02242`` (Planck 2018).
    x_h:
        Primordial hydrogen mass fraction :math:`X_H > 0`. Default is ``0.76``.
    y_he:
        Primordial helium mass fraction :math:`Y_{\\mathrm{He}} \\ge 0` with
        :math:`X_H + Y_{\\mathrm{He}} \\le 1`. Default is ``0.24``.

    Returns
    -------
    float
        Volume-averaged IGM H II recombination time :math:`t_{\\mathrm{rec}}(z)`
        in Gyr.
    """
    z = _validate_non_negative(redshift, "redshift")
    clumping = _validate_positive(clumping_factor_c, "clumping_factor_c")
    temp = _validate_positive(temp_k, "temp_k")
    ob_h2 = _validate_positive(omega_b_h2, "omega_b_h2")
    x, y = _validate_composition(x_h, y_he)

    n_h0 = _present_day_mean_nh_cm3(ob_h2, x)
    chi_e = 1.0 + y / (4.0 * x)
    alpha_b = ALPHA_B_HI_1E4K_CM3_S * math.pow(temp / 1.0e4, -0.7)
    one_plus_z = 1.0 + z
    recomb_rate_s_inv = clumping * alpha_b * chi_e * n_h0 * (one_plus_z * one_plus_z * one_plus_z)
    t_rec_s = 1.0 / recomb_rate_s_inv
    return t_rec_s / GYR_S


def madau99_critical_emissivity_s_mpc3(
    redshift: float,
    *,
    clumping_factor_c: float = CLUMPING_FACTOR_DEFAULT,
    temp_k: float = IGM_TEMP_K_DEFAULT,
    omega_b_h2: float = OMEGA_B_H2_DEFAULT,
    x_h: float = X_H_DEFAULT,
    y_he: float = Y_HE_DEFAULT,
) -> float:
    """Return the Madau, Haardt & Rees (1999) critical comoving ionizing emissivity.

    Computes the minimum comoving ionizing photon emissivity required to balance
    IGM hydrogen recombinations and maintain an ionized universe:

    .. math::

        \\dot{n}_{\\mathrm{ion,crit}}(z)
        = \\frac{\\bar{n}_{H,\\mathrm{comov}}}{t_{\\mathrm{rec}}(z)}
        \\propto C_{\\mathrm{HII}} \\, (1 + z)^3 \\, T^{-0.7}

    where :math:`\\bar{n}_{H,\\mathrm{comov}} = \\bar{n}_H(0) \\, (\\mathrm{Mpc}/\\mathrm{cm})^3`
    is the comoving mean hydrogen number density in :math:`\\mathrm{Mpc}^{-3}`.
    At :math:`z = 6`, :math:`C_{\\mathrm{HII}} = 3`, and
    :math:`T = 2 \\times 10^4\\,\\mathrm{K}`, this gives
    :math:`\\dot{n}_{\\mathrm{ion,crit}} \\approx 1.9 \\times 10^{50}\\,\\mathrm{s^{-1}\\,Mpc^{-3}}`
    (:math:`\\approx 10^{50.3}\\,\\mathrm{s^{-1}\\,Mpc^{-3}}`).

    Parameters
    ----------
    redshift:
        Cosmological redshift :math:`z \\ge 0`.
    clumping_factor_c:
        Volume-averaged IGM H II clumping factor :math:`C_{\\mathrm{HII}} > 0`.
        Default is ``3.0``.
    temp_k:
        Photoionized IGM gas temperature :math:`T > 0` in Kelvin.
        Default is ``2.0e4``.
    omega_b_h2:
        Physical baryon density parameter :math:`\\Omega_b h^2 > 0`.
        Default is ``0.02242`` (Planck 2018).
    x_h:
        Primordial hydrogen mass fraction :math:`X_H > 0`. Default is ``0.76``.
    y_he:
        Primordial helium mass fraction :math:`Y_{\\mathrm{He}} \\ge 0` with
        :math:`X_H + Y_{\\mathrm{He}} \\le 1`. Default is ``0.24``.

    Returns
    -------
    float
        Critical comoving ionizing photon emissivity
        :math:`\\dot{n}_{\\mathrm{ion,crit}}(z)` in :math:`\\mathrm{s^{-1}\\,Mpc^{-3}}`.
    """
    t_rec_gyr = igm_recombination_time_gyr(
        redshift,
        clumping_factor_c=clumping_factor_c,
        temp_k=temp_k,
        omega_b_h2=omega_b_h2,
        x_h=x_h,
        y_he=y_he,
    )
    ob_h2 = float(omega_b_h2)
    x = float(x_h)
    n_h_comov_mpc3 = _present_day_mean_nh_cm3(ob_h2, x) * (MPC_CM * MPC_CM * MPC_CM)
    return n_h_comov_mpc3 / (t_rec_gyr * GYR_S)


def ionizing_emissivity_from_uv_s_mpc3(
    rho_uv_erg_s_hz_mpc3: float,
    log10_xi_ion_hz_erg: float,
    f_esc: float,
) -> float:
    """Return the Robertson et al. (2015) comoving ionizing photon emissivity.

    Evaluates the canonical Epoch-of-Reionization photon budget equation
    (Robertson et al. 2015, ApJ, 802, L19):

    .. math::

        \\dot{n}_{\\mathrm{ion}}
        = f_{\\mathrm{esc}} \\, \\xi_{\\mathrm{ion}} \\, \\rho_{\\mathrm{UV}}
        = f_{\\mathrm{esc}} \\, 10^{\\log_{10} \\xi_{\\mathrm{ion}}} \\, \\rho_{\\mathrm{UV}}

    Parameters
    ----------
    rho_uv_erg_s_hz_mpc3:
        Comoving non-ionizing UV luminosity density :math:`\\rho_{\\mathrm{UV}} \\ge 0`
        in :math:`\\mathrm{erg\\,s^{-1}\\,Hz^{-1}\\,Mpc^{-3}}`.
    log10_xi_ion_hz_erg:
        Base-10 logarithm of the ionizing photon production efficiency
        :math:`\\log_{10}(\\xi_{\\mathrm{ion}} / [\\mathrm{Hz\\,erg^{-1}}])`
        (typically :math:`\\approx 25.2\\text{--}25.5` for high-redshift galaxies).
    f_esc:
        Lyman-continuum escape fraction :math:`f_{\\mathrm{esc}} \\in [0, 1]`.

    Returns
    -------
    float
        Comoving ionizing photon emissivity :math:`\\dot{n}_{\\mathrm{ion}}`
        in :math:`\\mathrm{s^{-1}\\,Mpc^{-3}}`.
    """
    rho_uv = _validate_non_negative(rho_uv_erg_s_hz_mpc3, "rho_uv_erg_s_hz_mpc3")
    log10_xi = _require_finite_float(log10_xi_ion_hz_erg, "log10_xi_ion_hz_erg")
    escape = _validate_unit_interval_closed(f_esc, "f_esc")

    try:
        xi_ion = math.pow(10.0, log10_xi)
    except OverflowError as exc:
        raise ValueError(
            f"log10_xi_ion_hz_erg={log10_xi_ion_hz_erg!r} overflows float64"
        ) from exc

    result = escape * xi_ion * rho_uv
    if not math.isfinite(result):
        raise ValueError("Computed ionizing emissivity is not finite")
    return result


def worseck14_ionizing_mfp_pmpc(redshift: float) -> float:
    """Return the Worseck et al. (2014) empirical Lyman-continuum mean free path.

    Evaluates Eq. (11) of Worseck et al. (2014, MNRAS, 445, 1745):

    .. math::

        \\lambda_{\\mathrm{mfp}}(z)
        = 37 \\left(\\frac{1 + z}{5}\\right)^{-5.4}\\,\\mathrm{pMpc}

    calibrated from stacked quasar spectra over :math:`z \\in [2.3, 5.5]`.
    Evaluates to exactly ``37.0 pMpc`` at :math:`z = 4.0` and declines steeply
    toward :math:`z = 5.5`.

    Parameters
    ----------
    redshift:
        Cosmological redshift :math:`z \\in [2.3, 5.5]`.

    Returns
    -------
    float
        Proper Lyman-continuum mean free path :math:`\\lambda_{\\mathrm{mfp}}(z)`
        in proper Mpc (pMpc).
    """
    z = _require_finite_float(redshift, "redshift")
    if z < WORSECK14_Z_MIN or z > WORSECK14_Z_MAX:
        raise ValueError(
            f"redshift must lie within the Worseck et al. (2014) calibration range "
            f"[{WORSECK14_Z_MIN}, {WORSECK14_Z_MAX}], got {redshift!r}"
        )
    return WORSECK14_MFP_REF_PMPC * math.pow(
        (1.0 + z) / (1.0 + WORSECK14_Z_REF),
        WORSECK14_GAMMA_Z,
    )


def uvb_gamma_from_emissivity_and_mfp_s(
    n_dot_ion_s_mpc3: float,
    mfp_pmpc: float,
    redshift: float,
    *,
    alpha_s: float = ALPHA_S_DEFAULT,
    beta_nhi: float = BETA_NHI_DEFAULT,
) -> float:
    """Return the UV background H I photoionization rate in the local-source limit.

    Uses the local-source approximation (Kuhlen & Faucher-Giguère 2012;
    Becker & Bolton 2013, MNRAS, 436, 1023, Eq. 5) relating the comoving
    ionizing photon emissivity :math:`\\dot{n}_{\\mathrm{ion}}` and proper
    Lyman-continuum mean free path :math:`\\lambda_{\\mathrm{mfp}}` to the
    volume-averaged H I photoionization rate:

    .. math::

        \\Gamma_{\\mathrm{HI}}(z)
        = \\sigma_{\\mathrm{LL}} \\,
          \\frac{\\alpha_s}{\\alpha_{\\mathrm{bg}} + 3} \\,
          (1 + z)^3 \\, \\dot{n}_{\\mathrm{ion}} \\, \\lambda_{\\mathrm{mfp}}

    where :math:`\\alpha_{\\mathrm{bg}} = \\alpha_s - 3(\\beta_{\\mathrm{HI}} - 1)`
    accounts for IGM spectral hardening by an H I column-density distribution
    :math:`f(N_{\\mathrm{HI}}) \\propto N_{\\mathrm{HI}}^{-\\beta_{\\mathrm{HI}}}`.
    When :math:`\\beta_{\\mathrm{HI}} = 1`, :math:`\\alpha_{\\mathrm{bg}} = \\alpha_s`
    and the spectral factor reduces to :math:`\\alpha_s / (\\alpha_s + 3)`.
    For fixed spectral parameters, :math:`\\Gamma_{\\mathrm{HI}}` is strictly
    proportional to :math:`\\dot{n}_{\\mathrm{ion}} \\, \\lambda_{\\mathrm{mfp}} \\, (1 + z)^3`.

    Parameters
    ----------
    n_dot_ion_s_mpc3:
        Comoving ionizing photon emissivity :math:`\\dot{n}_{\\mathrm{ion}} \\ge 0`
        in :math:`\\mathrm{s^{-1}\\,Mpc^{-3}}`.
    mfp_pmpc:
        Proper Lyman-continuum mean free path :math:`\\lambda_{\\mathrm{mfp}} \\ge 0`
        in proper Mpc (pMpc).
    redshift:
        Cosmological redshift :math:`z \\ge 0`.
    alpha_s:
        Intrinsic ionizing-source extreme-UV spectral index
        :math:`\\alpha_s > 0` (:math:`\\epsilon_\\nu \\propto \\nu^{-\\alpha_s}`).
        Default is ``2.0``.
    beta_nhi:
        Power-law slope :math:`\\beta_{\\mathrm{HI}} > 0` of the IGM H I
        column-density distribution, subject to
        :math:`\\alpha_{\\mathrm{bg}} + 3 = \\alpha_s - 3(\\beta_{\\mathrm{HI}} - 1) + 3 > 0`.
        Default is ``1.3``.

    Returns
    -------
    float
        UV background H I photoionization rate :math:`\\Gamma_{\\mathrm{HI}}`
        in :math:`\\mathrm{s}^{-1}`.
    """
    n_dot_ion = _validate_non_negative(n_dot_ion_s_mpc3, "n_dot_ion_s_mpc3")
    mfp = _validate_non_negative(mfp_pmpc, "mfp_pmpc")
    z = _validate_non_negative(redshift, "redshift")
    a_s = _validate_positive(alpha_s, "alpha_s")
    b_nhi = _validate_positive(beta_nhi, "beta_nhi")

    alpha_bg = a_s - 3.0 * (b_nhi - 1.0)
    denom = alpha_bg + 3.0
    if denom <= 0.0:
        raise ValueError(
            f"alpha_s - 3*(beta_nhi - 1) + 3 must be strictly positive, "
            f"got {denom!r} (alpha_s={alpha_s!r}, beta_nhi={beta_nhi!r})"
        )

    spectral_factor = a_s / denom
    one_plus_z = 1.0 + z
    n_dot_proper_cm3_s = (
        n_dot_ion * (one_plus_z * one_plus_z * one_plus_z) / (MPC_CM * MPC_CM * MPC_CM)
    )
    mfp_cm = mfp * MPC_CM
    return LYMAN_LIMIT_CROSS_SECTION_CM2 * spectral_factor * n_dot_proper_cm3_s * mfp_cm
