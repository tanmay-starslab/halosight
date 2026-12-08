"""Pure-Python Type Ia supernova cosmology and standardization utilities.

Zero-dependency, offline utilities for Type Ia supernova (SN Ia) distance-ladder
cosmology, Hubble-diagram error budgets, and radioactive light-curve modeling
without requiring ``astropy`` or ``scipy``:

- Tripp (1998) stretch- and color-standardized SN Ia distance modulus with the
  Kelly et al. (2010) / Brout et al. (2022) host-galaxy stellar-mass step
  :math:`\\delta_{\\mathrm{host}}` and Pantheon+ / SH0ES fiducial nuisance
  parameters (:math:`M_B = -19.253`, :math:`\\alpha = 0.148`,
  :math:`\\beta = 3.112`, :math:`\\gamma_{\\mathrm{step}} = 0.053`).
- Low-redshift peculiar-velocity distance-modulus scatter
  :math:`\\sigma_{\\mu,\\mathrm{pec}} = (5 / \\ln 10)\\,(\\sigma_v / (c z))`.
- Line-of-sight weak-lensing magnification scatter
  :math:`\\sigma_{\\mu,\\mathrm{lens}} = 0.055\\,z` (Jönsson et al. 2010;
  Scolnic et al. 2018).
- Quadrature total Hubble-diagram distance-modulus uncertainty and component
  error budget combining measurement, intrinsic, peculiar-velocity, and lensing
  terms.
- SH0ES Hubble-flow intercept relation
  :math:`\\log_{10} H_0 = (M_B + 5 a_B + 25) / 5` (Riess et al. 2022, Eq. 9).
- Arnett (1982) rule estimating synthesized :math:`^{56}\\mathrm{Ni}` mass from
  peak bolometric luminosity and rise time (Stritzinger & Leibundgut 2005).

References
----------
- Arnett, W. D. (1982), ApJ, 253, 785 (Type I supernovae: analytic solutions
  for the early part of the light curve and :math:`^{56}\\mathrm{Ni}` heating).
- Phillips, M. M. (1993), ApJ, 413, L105 (the absolute magnitudes of Type Ia
  supernovae and the width-luminosity relation).
- Tripp, R. (1998), A&A, 331, 815 (a two-parameter luminosity correction for
  Type Ia supernovae).
- Stritzinger, M., & Leibundgut, B. (2005), A&A, 431, 423, Eq. 6 (bolometric
  light curves and :math:`^{56}\\mathrm{Ni}` masses of Type Ia supernovae via
  Arnett's rule).
- Kelly, P. L., Hicken, M., Burke, D. L., Mandel, K. S., & Kirshner, R. P.
  (2010), ApJ, 715, 743 (Hubble residuals of nearby Type Ia supernovae are
  correlated with host galaxy masses).
- Jönsson, J., Sullivan, M., Hook, I., et al. (2010), MNRAS, 405, 535
  (constraining dark matter halo properties and weak-lensing scatter using
  Type Ia supernovae: :math:`\\sigma_{\\mu,\\mathrm{lens}} \\approx 0.055\\,z`).
- Scolnic, D. M., Jones, D. O., Rest, A., et al. (2018), ApJ, 859, 101
  (the complete light-curve sample of spectroscopically confirmed SNe Ia from
  Pan-STARRS1 — Pantheon).
- Brout, D., Scolnic, D., Popovic, B., et al. (2022), ApJ, 938, 110
  (the Pantheon+ analysis: cosmological constraints, SALT2 standardization, and
  host-mass step).
- Riess, A. G., Yuan, W., Macri, L. M., et al. (2022), ApJ, 934, L7, Eq. 9
  (a comprehensive measurement of the local value of the Hubble constant with
  SH0ES: :math:`a_B = 0.714158`, :math:`M_B = -19.253`,
  :math:`H_0 \\approx 73.04\\,\\mathrm{km\\,s^{-1}\\,Mpc^{-1}}`).
"""

from __future__ import annotations

import math
from dataclasses import dataclass
from typing import Any

__all__ = [
    "ARNETT82_CO56_COEFF_ERG_S_MSUN",
    "ARNETT82_CO56_E_FOLD_DAYS",
    "ARNETT82_NI56_COEFF_ERG_S_MSUN",
    "ARNETT82_NI56_E_FOLD_DAYS",
    "C_KMS",
    "DEFAULT_HOST_STEP_MASS_DEX",
    "DEFAULT_LENSING_COEFF_MAG_PER_Z",
    "DEFAULT_SIGMA_INT_MAG",
    "DEFAULT_SIGMA_V_PEC_KMS",
    "DEFAULT_SNIA_RISE_TIME_DAYS",
    "PANTHEON_PLUS_ALPHA",
    "PANTHEON_PLUS_BETA",
    "PANTHEON_PLUS_GAMMA_STEP",
    "PANTHEON_PLUS_MB_ABS",
    "SHOES22_A_B_INTERCEPT",
    "SnIaErrorBudget",
    "Tripp98StandardizationResult",
    "arnett82_nickel56_mass_msun",
    "hubble_constant_from_snia_intercept",
    "snia_error_budget",
    "snia_lensing_sigma_mu",
    "snia_peculiar_velocity_sigma_mu",
    "snia_total_distance_modulus_err",
    "tripp98_distance_modulus",
    "tripp98_standardize",
]

#: Exact SI speed of light in vacuum [km s^-1].
C_KMS: float = 299_792.458

#: Fiducial SH0ES / Pantheon+ standardized SN Ia B-band absolute magnitude [mag].
PANTHEON_PLUS_MB_ABS: float = -19.253

#: Fiducial Pantheon+ SALT2 stretch-luminosity nuisance parameter alpha [mag].
PANTHEON_PLUS_ALPHA: float = 0.148

#: Fiducial Pantheon+ SALT2 color-luminosity nuisance parameter beta [mag].
PANTHEON_PLUS_BETA: float = 3.112

#: Fiducial Pantheon+ host-galaxy stellar-mass step amplitude gamma_step [mag].
PANTHEON_PLUS_GAMMA_STEP: float = 0.053

#: Canonical host-galaxy stellar-mass step threshold log10(M_host / M_sun) [dex].
DEFAULT_HOST_STEP_MASS_DEX: float = 10.0

#: Canonical peculiar-velocity dispersion sigma_{v,pec} [km s^-1].
DEFAULT_SIGMA_V_PEC_KMS: float = 250.0

#: Canonical weak-lensing magnification scatter coefficient [mag per unit z].
DEFAULT_LENSING_COEFF_MAG_PER_Z: float = 0.055

#: Canonical SN Ia intrinsic scatter floor sigma_int [mag].
DEFAULT_SIGMA_INT_MAG: float = 0.10

#: Riess et al. (2022, ApJ, 934, L7, Eq. 9) SH0ES Hubble-flow intercept a_B.
SHOES22_A_B_INTERCEPT: float = 0.714158

#: Arnett (1982) / Stritzinger & Leibundgut (2005) 56Ni heating coefficient [erg s^-1 M_sun^-1].
ARNETT82_NI56_COEFF_ERG_S_MSUN: float = 6.45e43

#: Arnett (1982) / Stritzinger & Leibundgut (2005) 56Co heating coefficient [erg s^-1 M_sun^-1].
ARNETT82_CO56_COEFF_ERG_S_MSUN: float = 1.45e43

#: 56Ni radioactive decay e-folding timescale tau_Ni [days].
ARNETT82_NI56_E_FOLD_DAYS: float = 8.8

#: 56Co radioactive decay e-folding timescale tau_Co [days].
ARNETT82_CO56_E_FOLD_DAYS: float = 111.3

#: Typical Type Ia supernova bolometric rise time to peak [days].
DEFAULT_SNIA_RISE_TIME_DAYS: float = 19.0

#: Factor 5 / ln(10) converting fractional distance error to magnitude uncertainty.
_FIVE_OVER_LN10: float = 5.0 / math.log(10.0)


@dataclass(frozen=True)
class Tripp98StandardizationResult:
    """Result of Tripp (1998) SN Ia distance-modulus standardization.

    Attributes
    ----------
    m_b : float
        Rest-frame B-band peak apparent magnitude :math:`m_B` [mag].
    x1_stretch : float
        SALT2 light-curve stretch parameter :math:`x_1`.
    c_color : float
        SALT2 light-curve color parameter :math:`c` [mag].
    m_b_abs : float
        Fiducial standardized absolute magnitude :math:`M_B` [mag].
    alpha : float
        Stretch-luminosity nuisance parameter :math:`\\alpha` [mag].
    beta : float
        Color-luminosity nuisance parameter :math:`\\beta` [mag].
    log10_m_host : float | None
        Host-galaxy stellar mass :math:`\\log_{10}(M_{\\mathrm{host}}/M_\\odot)`
        in dex, or ``None`` if no host-mass step correction was applied.
    gamma_step : float
        Host-galaxy stellar-mass step amplitude :math:`\\gamma_{\\mathrm{step}}`
        [mag].
    step_mass_dex : float
        Host-mass step threshold :math:`\\log_{10}(M_{\\mathrm{step}}/M_\\odot)`
        [dex].
    delta_host_mag : float
        Applied host-mass step correction :math:`\\delta_{\\mathrm{host}}` [mag]:
        ``+gamma_step / 2`` for :math:`\\log_{10} M_{\\mathrm{host}} \\ge`
        ``step_mass_dex``, ``-gamma_step / 2`` for
        :math:`\\log_{10} M_{\\mathrm{host}} <` ``step_mass_dex``, and ``0.0``
        when ``log10_m_host is None``.
    mu_mag : float
        Standardized distance modulus :math:`\\mu` [mag].
    luminosity_distance_mpc : float
        Implied luminosity distance
        :math:`d_L = 10^{(\\mu - 25)/5}` [Mpc].
    """

    m_b: float
    x1_stretch: float
    c_color: float
    m_b_abs: float
    alpha: float
    beta: float
    log10_m_host: float | None
    gamma_step: float
    step_mass_dex: float
    delta_host_mag: float
    mu_mag: float
    luminosity_distance_mpc: float


@dataclass(frozen=True)
class SnIaErrorBudget:
    """Component-wise SN Ia Hubble-diagram distance-modulus error budget.

    Attributes
    ----------
    redshift : float
        Cosmological redshift :math:`z > 0`.
    sigma_meas_mag : float
        Photometric / light-curve fit measurement uncertainty
        :math:`\\sigma_{\\mathrm{meas}}` [mag].
    sigma_int_mag : float
        Intrinsic SN Ia scatter floor :math:`\\sigma_{\\mathrm{int}}` [mag].
    sigma_pec_mag : float
        Peculiar-velocity induced uncertainty
        :math:`\\sigma_{\\mu,\\mathrm{pec}}` [mag].
    sigma_lens_mag : float
        Weak-lensing magnification scatter
        :math:`\\sigma_{\\mu,\\mathrm{lens}}` [mag].
    sigma_total_mag : float
        Quadrature total distance-modulus uncertainty
        :math:`\\sigma_{\\mu,\\mathrm{tot}}` [mag].
    dominant_component : str
        Name of the largest single uncertainty contributor: one of
        ``"measurement"``, ``"intrinsic"``, ``"peculiar_velocity"``, or
        ``"lensing"``.
    """

    redshift: float
    sigma_meas_mag: float
    sigma_int_mag: float
    sigma_pec_mag: float
    sigma_lens_mag: float
    sigma_total_mag: float
    dominant_component: str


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


def _ensure_finite_positive_result(value: float, label: str) -> float:
    if not math.isfinite(value) or value <= 0.0:
        raise ValueError(f"Computed {label} overflowed or underflowed to {value!r}")
    return value


def _ensure_finite_result(value: float, label: str) -> float:
    if not math.isfinite(value):
        raise ValueError(f"Computed {label} overflowed to {value!r}")
    return value


def _pow10_checked(exponent: float, label: str) -> float:
    if exponent > 308.0:
        raise ValueError(f"Computed {label} overflowed (log10 exponent={exponent!r})")
    if exponent < -308.0:
        raise ValueError(f"Computed {label} underflowed (log10 exponent={exponent!r})")
    try:
        result = math.pow(10.0, exponent)
    except OverflowError as exc:
        raise ValueError(f"Computed {label} overflowed (log10 exponent={exponent!r})") from exc
    return _ensure_finite_positive_result(result, label)


def _host_mass_step_mag(
    log10_m_host: float | None,
    gamma_step: float,
    step_mass_dex: float,
) -> float:
    if log10_m_host is None:
        return 0.0
    m_host = _require_finite_float(log10_m_host, "log10_m_host")
    if m_host >= step_mass_dex:
        return 0.5 * gamma_step
    return -0.5 * gamma_step


def tripp98_distance_modulus(
    m_b: float,
    x1_stretch: float,
    c_color: float,
    *,
    m_b_abs: float = PANTHEON_PLUS_MB_ABS,
    alpha: float = PANTHEON_PLUS_ALPHA,
    beta: float = PANTHEON_PLUS_BETA,
    log10_m_host: float | None = None,
    gamma_step: float = PANTHEON_PLUS_GAMMA_STEP,
    step_mass_dex: float = DEFAULT_HOST_STEP_MASS_DEX,
) -> float:
    """Compute the Tripp (1998) standardized SN Ia distance modulus.

    Implements the Tripp (1998, A&A, 331, 815) two-parameter width- and
    color-luminosity standardization (building on Phillips 1993) with the
    Kelly et al. (2010) / Scolnic et al. (2018) / Brout et al. (2022)
    host-galaxy stellar-mass step:

    .. math::

        \\mu = m_B - M_B + \\alpha x_1 - \\beta c + \\delta_{\\mathrm{host}}

    where

    .. math::

        \\delta_{\\mathrm{host}} = \\begin{cases}
            +\\gamma_{\\mathrm{step}} / 2 & \\log_{10} M_{\\mathrm{host}} \\ge \\mathrm{step\\_mass\\_dex} \\\\
            -\\gamma_{\\mathrm{step}} / 2 & \\log_{10} M_{\\mathrm{host}} < \\mathrm{step\\_mass\\_dex} \\\\
            0 & \\log_{10} M_{\\mathrm{host}}\\text{ is None}
        \\end{cases}

    Parameters
    ----------
    m_b : float
        Rest-frame B-band peak apparent magnitude :math:`m_B` [mag].
    x1_stretch : float
        SALT2 light-curve stretch parameter :math:`x_1`. Broader, brighter SNe
        Ia have positive :math:`x_1`.
    c_color : float
        SALT2 light-curve color parameter :math:`c` [mag]. Redder, fainter SNe
        Ia have positive :math:`c`.
    m_b_abs : float, optional
        Fiducial standardized B-band absolute magnitude :math:`M_B` [mag].
        Default is ``-19.253`` (Riess et al. 2022 / Brout et al. 2022).
    alpha : float, optional
        Stretch-luminosity nuisance parameter :math:`\\alpha` [mag].
        Default is ``0.148`` (Brout et al. 2022, Pantheon+).
    beta : float, optional
        Color-luminosity nuisance parameter :math:`\\beta` [mag].
        Default is ``3.112`` (Brout et al. 2022, Pantheon+).
    log10_m_host : float | None, optional
        Host-galaxy stellar mass :math:`\\log_{10}(M_{\\mathrm{host}}/M_\\odot)`
        in dex. When ``None`` (default), no host-mass step correction is applied.
    gamma_step : float, optional
        Host-galaxy stellar-mass step amplitude :math:`\\gamma_{\\mathrm{step}}`
        [mag]. Default is ``0.053`` (Brout et al. 2022).
    step_mass_dex : float, optional
        Host-mass step threshold :math:`\\log_{10}(M_{\\mathrm{step}}/M_\\odot)`
        in dex. Default is ``10.0`` (Kelly et al. 2010; Brout et al. 2022).

    Returns
    -------
    float
        Standardized SN Ia distance modulus :math:`\\mu` [mag].

    Raises
    ------
    ValueError
        If any numeric input is non-finite or boolean, or if the result
        overflows.
    """
    m_b_val = _require_finite_float(m_b, "m_b")
    x1_val = _require_finite_float(x1_stretch, "x1_stretch")
    c_val = _require_finite_float(c_color, "c_color")
    mb_abs_val = _require_finite_float(m_b_abs, "m_b_abs")
    alpha_val = _require_finite_float(alpha, "alpha")
    beta_val = _require_finite_float(beta, "beta")
    gamma_val = _require_finite_float(gamma_step, "gamma_step")
    step_dex_val = _require_finite_float(step_mass_dex, "step_mass_dex")
    delta_host = _host_mass_step_mag(log10_m_host, gamma_val, step_dex_val)

    mu = m_b_val - mb_abs_val + alpha_val * x1_val - beta_val * c_val + delta_host
    return _ensure_finite_result(mu, "tripp98_distance_modulus")


def tripp98_standardize(
    m_b: float,
    x1_stretch: float,
    c_color: float,
    *,
    m_b_abs: float = PANTHEON_PLUS_MB_ABS,
    alpha: float = PANTHEON_PLUS_ALPHA,
    beta: float = PANTHEON_PLUS_BETA,
    log10_m_host: float | None = None,
    gamma_step: float = PANTHEON_PLUS_GAMMA_STEP,
    step_mass_dex: float = DEFAULT_HOST_STEP_MASS_DEX,
) -> Tripp98StandardizationResult:
    """Return a full Tripp (1998) standardization record including :math:`d_L`.

    Parameters
    ----------
    m_b : float
        Rest-frame B-band peak apparent magnitude :math:`m_B` [mag].
    x1_stretch : float
        SALT2 light-curve stretch parameter :math:`x_1`.
    c_color : float
        SALT2 light-curve color parameter :math:`c` [mag].
    m_b_abs : float, optional
        Fiducial standardized B-band absolute magnitude :math:`M_B` [mag].
    alpha : float, optional
        Stretch-luminosity nuisance parameter :math:`\\alpha` [mag].
    beta : float, optional
        Color-luminosity nuisance parameter :math:`\\beta` [mag].
    log10_m_host : float | None, optional
        Host-galaxy stellar mass :math:`\\log_{10}(M_{\\mathrm{host}}/M_\\odot)`
        in dex, or ``None`` for no host-mass step.
    gamma_step : float, optional
        Host-galaxy stellar-mass step amplitude :math:`\\gamma_{\\mathrm{step}}`
        [mag].
    step_mass_dex : float, optional
        Host-mass step threshold in dex.

    Returns
    -------
    Tripp98StandardizationResult
        Frozen dataclass containing inputs, host-mass step correction
        :math:`\\delta_{\\mathrm{host}}`, standardized distance modulus
        :math:`\\mu`, and implied luminosity distance :math:`d_L` [Mpc].

    Raises
    ------
    ValueError
        If any input is invalid or if :math:`d_L = 10^{(\\mu - 25)/5}` overflows
        or underflows.
    """
    m_b_val = _require_finite_float(m_b, "m_b")
    x1_val = _require_finite_float(x1_stretch, "x1_stretch")
    c_val = _require_finite_float(c_color, "c_color")
    mb_abs_val = _require_finite_float(m_b_abs, "m_b_abs")
    alpha_val = _require_finite_float(alpha, "alpha")
    beta_val = _require_finite_float(beta, "beta")
    gamma_val = _require_finite_float(gamma_step, "gamma_step")
    step_dex_val = _require_finite_float(step_mass_dex, "step_mass_dex")
    m_host_val: float | None = (
        None if log10_m_host is None else _require_finite_float(log10_m_host, "log10_m_host")
    )
    delta_host = _host_mass_step_mag(m_host_val, gamma_val, step_dex_val)
    mu = _ensure_finite_result(
        m_b_val - mb_abs_val + alpha_val * x1_val - beta_val * c_val + delta_host,
        "tripp98_distance_modulus",
    )
    d_l_mpc = _pow10_checked(0.2 * (mu - 25.0), "luminosity_distance_mpc")
    return Tripp98StandardizationResult(
        m_b=m_b_val,
        x1_stretch=x1_val,
        c_color=c_val,
        m_b_abs=mb_abs_val,
        alpha=alpha_val,
        beta=beta_val,
        log10_m_host=m_host_val,
        gamma_step=gamma_val,
        step_mass_dex=step_dex_val,
        delta_host_mag=delta_host,
        mu_mag=mu,
        luminosity_distance_mpc=d_l_mpc,
    )


def snia_peculiar_velocity_sigma_mu(
    redshift: float,
    *,
    sigma_v_pec_kms: float = DEFAULT_SIGMA_V_PEC_KMS,
) -> float:
    """Compute Hubble-diagram distance-modulus scatter from peculiar velocities.

    In the low-redshift Hubble flow (:math:`d_L \\propto c z / H_0`), an
    uncorrected line-of-sight peculiar velocity dispersion
    :math:`\\sigma_{v,\\mathrm{pec}}` induces a distance-modulus uncertainty
    (Scolnic et al. 2018; Brout et al. 2022):

    .. math::

        \\sigma_{\\mu,\\mathrm{pec}} = \\frac{5}{\\ln 10} \\frac{\\sigma_{v,\\mathrm{pec}}}{c\\,z}

    For :math:`\\sigma_{v,\\mathrm{pec}} = 250\\,\\mathrm{km\\,s^{-1}}`, this
    gives :math:`\\approx 0.181\\,\\mathrm{mag}` at :math:`z = 0.01`, falling to
    :math:`\\approx 0.0181\\,\\mathrm{mag}` at :math:`z = 0.10`.

    Parameters
    ----------
    redshift : float
        Cosmological redshift :math:`z > 0`.
    sigma_v_pec_kms : float, optional
        Line-of-sight peculiar-velocity dispersion :math:`\\sigma_{v,\\mathrm{pec}}`
        in :math:`\\mathrm{km\\,s^{-1}}`. Must be non-negative. Default is
        ``250.0``.

    Returns
    -------
    float
        Peculiar-velocity induced distance-modulus uncertainty
        :math:`\\sigma_{\\mu,\\mathrm{pec}}` [mag].

    Raises
    ------
    ValueError
        If ``redshift <= 0``, ``sigma_v_pec_kms < 0``, any input is non-finite
        or boolean, or if the result overflows.
    """
    z = _validate_positive(redshift, "redshift")
    sigma_v = _validate_non_negative(sigma_v_pec_kms, "sigma_v_pec_kms")
    sigma_mu = _FIVE_OVER_LN10 * (sigma_v / (C_KMS * z))
    return _ensure_finite_result(sigma_mu, "snia_peculiar_velocity_sigma_mu")


def snia_lensing_sigma_mu(
    redshift: float,
    *,
    coeff_mag_per_z: float = DEFAULT_LENSING_COEFF_MAG_PER_Z,
) -> float:
    """Compute weak-lensing magnification scatter along the line of sight.

    Uses the standard linear redshift parameterization of Jönsson et al. (2010,
    MNRAS, 405, 535) and Scolnic et al. (2018, ApJ, 859, 101):

    .. math::

        \\sigma_{\\mu,\\mathrm{lens}} = \\mathrm{coeff\\_mag\\_per\\_z} \\times z

    with fiducial slope ``0.055 mag`` per unit redshift.

    Parameters
    ----------
    redshift : float
        Cosmological redshift :math:`z > 0`.
    coeff_mag_per_z : float, optional
        Weak-lensing scatter coefficient in mag per unit redshift. Must be
        non-negative. Default is ``0.055``.

    Returns
    -------
    float
        Weak-lensing distance-modulus scatter
        :math:`\\sigma_{\\mu,\\mathrm{lens}}` [mag].

    Raises
    ------
    ValueError
        If ``redshift <= 0``, ``coeff_mag_per_z < 0``, any input is non-finite
        or boolean, or if the result overflows.
    """
    z = _validate_positive(redshift, "redshift")
    coeff = _validate_non_negative(coeff_mag_per_z, "coeff_mag_per_z")
    sigma_lens = coeff * z
    return _ensure_finite_result(sigma_lens, "snia_lensing_sigma_mu")


def snia_total_distance_modulus_err(
    sigma_meas: float,
    redshift: float,
    *,
    sigma_int: float = DEFAULT_SIGMA_INT_MAG,
    sigma_v_pec_kms: float = DEFAULT_SIGMA_V_PEC_KMS,
    lensing_coeff: float = DEFAULT_LENSING_COEFF_MAG_PER_Z,
) -> float:
    """Compute total quadrature SN Ia distance-modulus uncertainty.

    Combines photometric/light-curve measurement error, intrinsic scatter,
    peculiar-velocity scatter, and weak-lensing magnification scatter in
    quadrature (Scolnic et al. 2018; Brout et al. 2022):

    .. math::

        \\sigma_{\\mu,\\mathrm{tot}} = \\sqrt{
            \\sigma_{\\mathrm{meas}}^2
            + \\sigma_{\\mathrm{int}}^2
            + \\sigma_{\\mu,\\mathrm{pec}}^2(z)
            + \\sigma_{\\mu,\\mathrm{lens}}^2(z)
        }

    Parameters
    ----------
    sigma_meas : float
        Measurement uncertainty :math:`\\sigma_{\\mathrm{meas}}` [mag]. Must be
        non-negative.
    redshift : float
        Cosmological redshift :math:`z > 0`.
    sigma_int : float, optional
        Intrinsic SN Ia scatter floor :math:`\\sigma_{\\mathrm{int}}` [mag].
        Must be non-negative. Default is ``0.10``.
    sigma_v_pec_kms : float, optional
        Peculiar-velocity dispersion :math:`\\sigma_{v,\\mathrm{pec}}`
        [:math:`\\mathrm{km\\,s^{-1}}`]. Must be non-negative. Default is
        ``250.0``.
    lensing_coeff : float, optional
        Weak-lensing magnification scatter slope [mag per unit :math:`z`]. Must
        be non-negative. Default is ``0.055``.

    Returns
    -------
    float
        Total quadrature distance-modulus uncertainty
        :math:`\\sigma_{\\mu,\\mathrm{tot}}` [mag].

    Raises
    ------
    ValueError
        If ``redshift <= 0``, any sigma/coefficient is negative, any input is
        non-finite or boolean, or if the result overflows.
    """
    s_meas = _validate_non_negative(sigma_meas, "sigma_meas")
    s_int = _validate_non_negative(sigma_int, "sigma_int")
    s_pec = snia_peculiar_velocity_sigma_mu(redshift, sigma_v_pec_kms=sigma_v_pec_kms)
    s_lens = snia_lensing_sigma_mu(redshift, coeff_mag_per_z=lensing_coeff)
    total = math.hypot(s_meas, s_int, s_pec, s_lens)
    return _ensure_finite_result(total, "snia_total_distance_modulus_err")


def snia_error_budget(
    sigma_meas: float,
    redshift: float,
    *,
    sigma_int: float = DEFAULT_SIGMA_INT_MAG,
    sigma_v_pec_kms: float = DEFAULT_SIGMA_V_PEC_KMS,
    lensing_coeff: float = DEFAULT_LENSING_COEFF_MAG_PER_Z,
) -> SnIaErrorBudget:
    """Return a full component breakdown of the SN Ia distance-modulus error.

    Parameters
    ----------
    sigma_meas : float
        Measurement uncertainty :math:`\\sigma_{\\mathrm{meas}}` [mag].
    redshift : float
        Cosmological redshift :math:`z > 0`.
    sigma_int : float, optional
        Intrinsic scatter floor :math:`\\sigma_{\\mathrm{int}}` [mag].
    sigma_v_pec_kms : float, optional
        Peculiar-velocity dispersion :math:`\\sigma_{v,\\mathrm{pec}}`
        [:math:`\\mathrm{km\\,s^{-1}}`].
    lensing_coeff : float, optional
        Weak-lensing magnification scatter slope [mag per unit :math:`z`].

    Returns
    -------
    SnIaErrorBudget
        Frozen dataclass containing each uncertainty term, the quadrature total,
        and the name of the dominant contributor.
    """
    z = _validate_positive(redshift, "redshift")
    s_meas = _validate_non_negative(sigma_meas, "sigma_meas")
    s_int = _validate_non_negative(sigma_int, "sigma_int")
    s_pec = snia_peculiar_velocity_sigma_mu(z, sigma_v_pec_kms=sigma_v_pec_kms)
    s_lens = snia_lensing_sigma_mu(z, coeff_mag_per_z=lensing_coeff)
    total = _ensure_finite_result(
        math.hypot(s_meas, s_int, s_pec, s_lens),
        "snia_total_distance_modulus_err",
    )
    components = (
        ("measurement", s_meas),
        ("intrinsic", s_int),
        ("peculiar_velocity", s_pec),
        ("lensing", s_lens),
    )
    dominant = max(components, key=lambda item: item[1])[0]
    return SnIaErrorBudget(
        redshift=z,
        sigma_meas_mag=s_meas,
        sigma_int_mag=s_int,
        sigma_pec_mag=s_pec,
        sigma_lens_mag=s_lens,
        sigma_total_mag=total,
        dominant_component=dominant,
    )


def hubble_constant_from_snia_intercept(
    a_b_intercept: float,
    m_b_abs: float = PANTHEON_PLUS_MB_ABS,
) -> float:
    """Compute :math:`H_0` from the SH0ES SN Ia Hubble-flow intercept :math:`a_B`.

    Implements Riess et al. (2022, ApJ, 934, L7, Eq. 9):

    .. math::

        \\log_{10} H_0 = \\frac{M_B + 5 a_B + 25}{5}
        \\implies H_0 = 10^{0.2 (M_B + 5 a_B + 25)}

    For the SH0ES baseline values :math:`a_B = 0.714158` and
    :math:`M_B = -19.253`, this yields
    :math:`H_0 \\approx 73.04\\,\\mathrm{km\\,s^{-1}\\,Mpc^{-1}}`.

    Parameters
    ----------
    a_b_intercept : float
        Intercept :math:`a_B` of the SN Ia magnitude-redshift Hubble diagram.
    m_b_abs : float, optional
        Calibrated fiducial SN Ia B-band absolute magnitude :math:`M_B` [mag].
        Default is ``-19.253`` (Riess et al. 2022).

    Returns
    -------
    float
        Hubble constant :math:`H_0` in :math:`\\mathrm{km\\,s^{-1}\\,Mpc^{-1}}`.

    Raises
    ------
    ValueError
        If any input is non-finite or boolean, or if :math:`10^{\\log_{10} H_0}`
        overflows or underflows.
    """
    a_b = _require_finite_float(a_b_intercept, "a_b_intercept")
    mb_abs = _require_finite_float(m_b_abs, "m_b_abs")
    log10_h0 = 0.2 * (mb_abs + 5.0 * a_b + 25.0)
    return _pow10_checked(log10_h0, "hubble_constant_from_snia_intercept")


def arnett82_nickel56_mass_msun(
    l_peak_erg_s: float,
    t_rise_days: float = DEFAULT_SNIA_RISE_TIME_DAYS,
    *,
    alpha_arnett: float = 1.0,
) -> float:
    """Estimate synthesized :math:`^{56}\\mathrm{Ni}` mass via Arnett's (1982) rule.

    At bolometric maximum, Arnett's (1982, ApJ, 253, 785) rule equates peak
    luminosity to the instantaneous radioactive decay heating rate of the
    :math:`^{56}\\mathrm{Ni} \\to {}^{56}\\mathrm{Co} \\to {}^{56}\\mathrm{Fe}`
    chain up to an order-unity radiation-transport factor :math:`\\alpha`:

    .. math::

        L_{\\mathrm{peak}} = \\alpha\\,M_{\\mathrm{Ni}}\\,\\epsilon_{\\mathrm{Ni}}(t_{\\mathrm{rise}})

    with the specific heating rate (Stritzinger & Leibundgut 2005, A&A, 431,
    423, Eq. 6):

    .. math::

        \\epsilon_{\\mathrm{Ni}}(t) =
            6.45 \\times 10^{43} e^{-t / 8.8\\,\\mathrm{d}}
            + 1.45 \\times 10^{43} e^{-t / 111.3\\,\\mathrm{d}}
            \\quad [\\mathrm{erg\\,s^{-1}\\,M_\\odot^{-1}}]

    For a canonical normal SN Ia with
    :math:`L_{\\mathrm{peak}} = 1.2 \\times 10^{43}\\,\\mathrm{erg\\,s^{-1}}`,
    :math:`t_{\\mathrm{rise}} = 19\\,\\mathrm{d}`, and :math:`\\alpha = 1.0`,
    this yields :math:`M_{\\mathrm{Ni}} \\approx 0.61\\,M_\\odot`.

    Parameters
    ----------
    l_peak_erg_s : float
        Peak bolometric luminosity :math:`L_{\\mathrm{peak}}`
        [:math:`\\mathrm{erg\\,s^{-1}}`]. Must be strictly positive.
    t_rise_days : float, optional
        Bolometric rise time from explosion to peak :math:`t_{\\mathrm{rise}}`
        [days]. Must be strictly positive. Default is ``19.0``.
    alpha_arnett : float, optional
        Dimensionless Arnett radiation-transport factor :math:`\\alpha`
        (typically :math:`\\sim 0.8\\text{--}1.2`). Must be strictly positive.
        Default is ``1.0``.

    Returns
    -------
    float
        Estimated :math:`^{56}\\mathrm{Ni}` mass :math:`M_{\\mathrm{Ni}}` in
        :math:`M_\\odot`.

    Raises
    ------
    ValueError
        If any input is non-positive, non-finite, or boolean, or if the
        radioactive heating rate underflows or the resulting mass overflows.
    """
    l_peak = _validate_positive(l_peak_erg_s, "l_peak_erg_s")
    t_rise = _validate_positive(t_rise_days, "t_rise_days")
    alpha = _validate_positive(alpha_arnett, "alpha_arnett")

    eps_ni = (
        ARNETT82_NI56_COEFF_ERG_S_MSUN * math.exp(-t_rise / ARNETT82_NI56_E_FOLD_DAYS)
        + ARNETT82_CO56_COEFF_ERG_S_MSUN * math.exp(-t_rise / ARNETT82_CO56_E_FOLD_DAYS)
    )
    if not math.isfinite(eps_ni) or eps_ni <= 0.0:
        raise ValueError(
            f"Radioactive heating rate underflowed for t_rise_days={t_rise_days!r}"
        )

    denom = alpha * eps_ni
    if not math.isfinite(denom) or denom <= 0.0:
        raise ValueError(f"Arnett denominator overflowed or underflowed: {denom!r}")

    m_ni = l_peak / denom
    return _ensure_finite_positive_result(m_ni, "arnett82_nickel56_mass_msun")
