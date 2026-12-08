"""Pure-Python galaxy cluster ICM entropy profiles and cooling-flow diagnostics.

Zero-dependency, offline utilities implementing canonical intracluster medium
(ICM) entropy profile parameterizations, cool-core classifications,
non-radiative gravitational baseline scalings, and classical isobaric
cooling-flow mass deposition rates without requiring ``astropy`` or ``scipy``:

- **Cavagnolo et al. (2009) ACCEPT entropy profile** (ApJS 182, 12):
  :math:`K(r) = K_0 + K_{100} (r / 100\\,\\mathrm{kpc})^\\alpha` in
  :math:`\\mathrm{keV\\,cm^2}`, capturing the central entropy floor
  :math:`K_0` and outer power-law rise.
- **Cavagnolo et al. (2009) / Hudson et al. (2010) cool-core classification**
  (ApJS 182, 12; A&A 513, A37) based on central entropy :math:`K_0`
  (strong cool core :math:`K_0 \\le 30`, weak cool core
  :math:`30 < K_0 \\le 110`, non-cool core
  :math:`K_0 > 110\\,\\mathrm{keV\\,cm^2}`).
- **Voit, Kay & Bryan (2005) / Pratt et al. (2010) self-similar characteristic
  entropy** :math:`K_{500}` (MNRAS 364, 909; A&A 511, A85, Eq. 3):
  :math:`K_{500} = 106\\,\\mathrm{keV\\,cm^2}
  (M_{500} / 10^{14}\\,M_\\odot)^{2/3} (f_b / 0.175)^{-2/3}
  E(z)^{-2/3} (h / 0.7)^{-4/3}`.
- **Voit, Kay & Bryan (2005) non-radiative gravity-only baseline**
  (MNRAS 364, 909): :math:`K(r) / K_{500} = 1.42 (r / R_{500})^{1.1}`.
- **Fabian (1994) classical isobaric cooling-flow mass deposition rate**
  (ARA&A 32, 277, Eq. 2):
  :math:`\\dot{M}_{\\rm cool} = (2 \\mu m_p L_{\\rm cool}) / (5 k_B T)`.
- **Non-gravitational feedback entropy excess**
  :math:`\\Delta K = K_{\\rm obs} - K_{\\rm baseline}` quantifying departures
  from purely gravitational shock heating.

All physical constants follow CODATA 2018 / SI 2019 exact CGS values and
IAU 2015 astronomical definitions.

References
----------
- Fabian, A. C. (1994), ARA&A, 32, 277
  (cooling flows in clusters of galaxies; classical isobaric mass deposition
  rate :math:`\\dot{M}_{\\rm cool} = 2 \\mu m_p L_{\\rm cool} / (5 k_B T)`).
- Voit, G. M., Kay, S. T., & Bryan, G. L. (2005), MNRAS, 364, 909
  (baseline intracluster entropy profile from non-radiative cosmological
  hydrodynamic simulations: :math:`K(r) / K_{500} = 1.42 (r / R_{500})^{1.1}`).
- Cavagnolo, K. W., Donahue, M., Voit, G. M., & Sun, M. (2009), ApJS, 182, 12
  (ACCEPT Chandra archive of 239 galaxy cluster entropy profiles,
  :math:`K(r) = K_0 + K_{100} (r / 100\\,\\mathrm{kpc})^\\alpha`, and the
  :math:`K_0 \\approx 30\\,\\mathrm{keV\\,cm^2}` cool-core bimodality).
- Hudson, D. S., Mittal, R., Reiprich, T. H., Nulsen, P. E. J., Andernach, H.,
  & Sarazin, C. L. (2010), A&A, 513, A37
  (HIFLUGCS cool-core diagnostics separating strong cool-core, weak cool-core,
  and non-cool-core clusters by central entropy :math:`K_0`).
- Pratt, G. W., Arnaud, M., Piffaretti, R., Böhringer, H., Ponman, T. J.,
  Croston, J. H., Voit, G. M., Borgani, S., & Bower, R. G. (2010),
  A&A, 511, A85, Eq. 3
  (REXCESS cluster entropy distributions and self-similar :math:`K_{500}`
  normalization :math:`106\\,\\mathrm{keV\\,cm^2}`).
"""

from __future__ import annotations

import math
from dataclasses import dataclass
from typing import Any

__all__ = [
    "CAVAGNOLO09_DEFAULT_ALPHA",
    "CAVAGNOLO09_R_PIVOT_KPC",
    "DAY_S",
    "DEFAULT_F_BARYON",
    "DEFAULT_H0_KMS_MPC",
    "DEFAULT_MU_ICM",
    "DEFAULT_OMEGA_LAMBDA",
    "DEFAULT_OMEGA_M",
    "EV_ERG",
    "GM_SUN_CGS",
    "G_CGS",
    "JULIAN_YEAR_S",
    "KEV_ERG",
    "MP_G",
    "M_SUN_G",
    "PRATT10_F_BARYON_REF",
    "PRATT10_H_REF",
    "PRATT10_K500_NORM_KEV_CM2",
    "PRATT10_M500_PIVOT_MSUN",
    "STRONG_COOL_CORE_K0_MAX_KEV_CM2",
    "VOIT05_BASELINE_NORM",
    "VOIT05_BASELINE_SLOPE",
    "WEAK_COOL_CORE_K0_MAX_KEV_CM2",
    "Cavagnolo09EntropyProfile",
    "ClusterEntropyProfileSample",
    "ClusterEntropySummary",
    "cavagnolo09_entropy_profile_kev_cm2",
    "classical_cooling_flow_mdot_msun_yr",
    "classify_cluster_cool_core",
    "entropy_excess_kev_cm2",
    "evaluate_entropy_profile_sample",
    "summarize_cluster_entropy",
    "voit05_baseline_entropy_k500_kev_cm2",
    "voit05_gravity_only_profile_kev_cm2",
]

# ---------------------------------------------------------------------------
# Fundamental & astronomical constants (CODATA 2018 / SI 2019 / IAU 2015)
# ---------------------------------------------------------------------------

#: Exact electron-volt [erg] (SI 2019 / CODATA 2018).
EV_ERG: float = 1.602_176_634e-12

#: Exact kiloelectron-volt [erg] (10^3 eV).
KEV_ERG: float = 1.0e3 * EV_ERG

#: Proton mass [g] (CODATA 2018).
MP_G: float = 1.672_621_923_69e-24

#: Newtonian constant of gravitation [cm^3 g^-1 s^-2] (CODATA 2018).
G_CGS: float = 6.674_30e-8

#: Nominal solar mass parameter :math:`(GM)_\\odot^{\\rm N}` [cm^3 s^-2]
#: (IAU 2015 Resolution B3).
GM_SUN_CGS: float = 1.327_124_4e26

#: Solar mass :math:`M_\\odot = (GM)_\\odot^{\\rm N} / G` [g].
M_SUN_G: float = GM_SUN_CGS / G_CGS

#: Exact Julian day [s].
DAY_S: float = 86_400.0

#: Exact Julian year (365.25 d) [s].
JULIAN_YEAR_S: float = 365.25 * DAY_S

# ---------------------------------------------------------------------------
# Default cosmological & ICM parameters (Planck 2018 baseline)
# ---------------------------------------------------------------------------

#: Default cosmic baryon fraction :math:`f_b = \\Omega_b / \\Omega_m` (Planck 2018).
DEFAULT_F_BARYON: float = 0.1574

#: Default Hubble constant :math:`H_0` [km s^-1 Mpc^-1] (Planck 2018).
DEFAULT_H0_KMS_MPC: float = 67.66

#: Default flat-:math:`\\Lambda`CDM matter density parameter (Planck 2018).
DEFAULT_OMEGA_M: float = 0.3111

#: Default flat-:math:`\\Lambda`CDM dark-energy density parameter (Planck 2018).
DEFAULT_OMEGA_LAMBDA: float = 0.6889

#: Default mean molecular weight :math:`\\mu` for fully ionized ICM plasma.
DEFAULT_MU_ICM: float = 0.59

# ---------------------------------------------------------------------------
# Literature calibration constants
# ---------------------------------------------------------------------------

#: Cavagnolo et al. (2009, ApJS 182, 12) ACCEPT pivot radius [kpc].
CAVAGNOLO09_R_PIVOT_KPC: float = 100.0

#: Cavagnolo et al. (2009, ApJS 182, 12) canonical outer entropy slope.
CAVAGNOLO09_DEFAULT_ALPHA: float = 1.1

#: Upper :math:`K_0` threshold [keV cm^2] for strong cool-core clusters
#: (Cavagnolo et al. 2009; Hudson et al. 2010).
STRONG_COOL_CORE_K0_MAX_KEV_CM2: float = 30.0

#: Upper :math:`K_0` threshold [keV cm^2] for weak cool-core clusters
#: (Hudson et al. 2010).
WEAK_COOL_CORE_K0_MAX_KEV_CM2: float = 110.0

#: Pratt et al. (2010, A&A 511, A85, Eq. 3) self-similar :math:`K_{500}`
#: normalization [keV cm^2] at :math:`M_{500} = 10^{14}\\,M_\\odot`,
#: :math:`f_b = 0.175`, :math:`h = 0.7`, :math:`z = 0`.
PRATT10_K500_NORM_KEV_CM2: float = 106.0

#: Pratt et al. (2010, Eq. 3) pivot cluster mass :math:`M_{500}` [M_sun].
PRATT10_M500_PIVOT_MSUN: float = 1.0e14

#: Pratt et al. (2010, Eq. 3) reference cosmic baryon fraction :math:`f_{b,\\rm ref}`.
PRATT10_F_BARYON_REF: float = 0.175

#: Pratt et al. (2010, Eq. 3) reference dimensionless Hubble parameter
#: :math:`h_{\\rm ref}`.
PRATT10_H_REF: float = 0.7

#: Voit, Kay & Bryan (2005, MNRAS 364, 909) non-radiative baseline normalization
#: :math:`K(R_{500}) / K_{500}`.
VOIT05_BASELINE_NORM: float = 1.42

#: Voit, Kay & Bryan (2005, MNRAS 364, 909) non-radiative baseline power-law slope.
VOIT05_BASELINE_SLOPE: float = 1.1

_VALID_CORE_CLASSES: frozenset[str] = frozenset(
    {"strong_cool_core", "weak_cool_core", "non_cool_core"}
)


# ---------------------------------------------------------------------------
# Strict input validators
# ---------------------------------------------------------------------------


def _is_bool_like(value: Any) -> bool:
    """Return True if *value* is a Python ``bool`` or NumPy-like ``bool_``."""
    return isinstance(value, bool) or type(value).__name__ == "bool_"


def _require_finite_float(value: Any, name: str) -> float:
    """Coerce *value* to a finite ``float``, rejecting booleans and non-reals."""
    if _is_bool_like(value) or not isinstance(value, (int, float)):
        raise ValueError(
            f"{name} must be a finite real number, got {type(value).__name__}"
        )
    out = float(value)
    if not math.isfinite(out):
        raise ValueError(f"{name} must be finite, got {value!r}")
    return out


def _validate_positive(value: Any, name: str) -> float:
    """Validate that *value* is a finite strictly positive real number."""
    out = _require_finite_float(value, name)
    if out <= 0.0:
        raise ValueError(f"{name} must be strictly positive, got {value!r}")
    return out


def _validate_non_negative(value: Any, name: str) -> float:
    """Validate that *value* is a finite non-negative real number."""
    out = _require_finite_float(value, name)
    if out < 0.0:
        raise ValueError(f"{name} must be non-negative, got {value!r}")
    return 0.0 if out == 0.0 else out


def _validate_baryon_fraction(value: Any, name: str = "f_baryon") -> float:
    """Validate cosmic baryon fraction :math:`0 < f_b \\le 1`."""
    out = _validate_positive(value, name)
    if out > 1.0:
        raise ValueError(f"{name} must lie in (0, 1], got {value!r}")
    return out


def _pow_checked(base: float, exponent: float, quantity: str) -> float:
    """Compute ``math.pow(base, exponent)`` and verify finite positive output."""
    try:
        out = math.pow(base, exponent)
    except (OverflowError, ValueError) as exc:
        raise ValueError(
            f"{quantity} failed for base={base!r}, exponent={exponent!r}"
        ) from exc
    if not math.isfinite(out) or out <= 0.0:
        raise ValueError(
            f"{quantity} produced non-positive or non-finite value: {out!r}"
        )
    return out


def _ez_flat_lcdm(redshift: float, omega_m: float, omega_lambda: float) -> float:
    """Compute dimensionless Hubble expansion factor :math:`E(z) = H(z)/H_0`."""
    z = _validate_non_negative(redshift, "redshift")
    om = _validate_positive(omega_m, "omega_m")
    ol = _validate_non_negative(omega_lambda, "omega_lambda")
    one_plus_z = 1.0 + z
    e2 = om * (one_plus_z * one_plus_z * one_plus_z) + ol
    if not math.isfinite(e2) or e2 <= 0.0:
        raise ValueError(
            f"E(z)^2 must be finite and strictly positive, got {e2!r}"
        )
    ez = math.sqrt(e2)
    if not math.isfinite(ez) or ez <= 0.0:
        raise ValueError(f"E(z) must be finite and strictly positive, got {ez!r}")
    return ez


# ---------------------------------------------------------------------------
# Physical functions
# ---------------------------------------------------------------------------


def cavagnolo09_entropy_profile_kev_cm2(
    r_kpc: float,
    k0_kev_cm2: float,
    k100_kev_cm2: float,
    *,
    alpha: float = CAVAGNOLO09_DEFAULT_ALPHA,
) -> float:
    """Evaluate the Cavagnolo et al. (2009) ACCEPT ICM radial entropy profile.

    Computes the power-law-plus-constant entropy profile (Cavagnolo et al.
    2009, ApJS 182, 12, Eq. 1):

    .. math::

        K(r) = K_0 + K_{100} \\left(\\frac{r}{100\\,\\mathrm{kpc}}\\right)^{\\alpha}

    Parameters
    ----------
    r_kpc : float
        Clustercentric radius :math:`r` [kpc] (:math:`r \\ge 0`).
    k0_kev_cm2 : float
        Central excess entropy floor :math:`K_0` [keV cm^2] (:math:`K_0 \\ge 0`).
    k100_kev_cm2 : float
        Power-law entropy normalization :math:`K_{100}` at
        :math:`r = 100\\,\\mathrm{kpc}` [keV cm^2] (:math:`K_{100} > 0`).
    alpha : float, optional
        Outer radial power-law slope :math:`\\alpha > 0` (default ``1.1``).

    Returns
    -------
    float
        ICM entropy :math:`K(r)` [keV cm^2]. Returns exact ``k0_kev_cm2`` at
        ``r_kpc == 0.0`` and exact ``k0_kev_cm2 + k100_kev_cm2`` at
        ``r_kpc == 100.0``.

    Raises
    ------
    ValueError
        If any input is non-finite, boolean, or outside its valid physical
        domain, or if the result overflows.
    """
    r = _validate_non_negative(r_kpc, "r_kpc")
    k0 = _validate_non_negative(k0_kev_cm2, "k0_kev_cm2")
    k100 = _validate_positive(k100_kev_cm2, "k100_kev_cm2")
    a = _validate_positive(alpha, "alpha")

    if r == 0.0:
        return k0

    scaled_r = r / CAVAGNOLO09_R_PIVOT_KPC
    power_term = 1.0 if scaled_r == 1.0 else _pow_checked(
        scaled_r, a, "(r / 100 kpc)^alpha"
    )
    k_val = k0 + k100 * power_term
    if not math.isfinite(k_val):
        raise ValueError(f"Cavagnolo+09 entropy profile overflowed: {k_val!r}")
    return k_val


def classify_cluster_cool_core(k0_kev_cm2: float) -> str:
    """Classify a galaxy cluster core state by central entropy :math:`K_0`.

    Follows the Cavagnolo et al. (2009, ApJS 182, 12) and Hudson et al.
    (2010, A&A 513, A37) central entropy thresholds:

    - ``"strong_cool_core"``: :math:`K_0 \\le 30\\,\\mathrm{keV\\,cm^2}`
    - ``"weak_cool_core"``: :math:`30 < K_0 \\le 110\\,\\mathrm{keV\\,cm^2}`
    - ``"non_cool_core"``: :math:`K_0 > 110\\,\\mathrm{keV\\,cm^2}`

    Parameters
    ----------
    k0_kev_cm2 : float
        Central entropy floor :math:`K_0` [keV cm^2] (:math:`K_0 \\ge 0`).

    Returns
    -------
    str
        One of ``"strong_cool_core"``, ``"weak_cool_core"``, or
        ``"non_cool_core"``.

    Raises
    ------
    ValueError
        If ``k0_kev_cm2`` is negative, non-finite, or boolean.
    """
    k0 = _validate_non_negative(k0_kev_cm2, "k0_kev_cm2")
    if k0 <= STRONG_COOL_CORE_K0_MAX_KEV_CM2:
        return "strong_cool_core"
    if k0 <= WEAK_COOL_CORE_K0_MAX_KEV_CM2:
        return "weak_cool_core"
    return "non_cool_core"


def voit05_baseline_entropy_k500_kev_cm2(
    m500_msun: float,
    redshift: float = 0.0,
    *,
    f_baryon: float = DEFAULT_F_BARYON,
    h0_kms_mpc: float = DEFAULT_H0_KMS_MPC,
    omega_m: float = DEFAULT_OMEGA_M,
    omega_lambda: float = DEFAULT_OMEGA_LAMBDA,
) -> float:
    """Compute the self-similar characteristic cluster entropy :math:`K_{500}`.

    Implements the Voit, Kay & Bryan (2005, MNRAS 364, 909) and Pratt et al.
    (2010, A&A 511, A85, Eq. 3) self-similar characteristic entropy scale:

    .. math::

        K_{500} = 106\\,\\mathrm{keV\\,cm^2}
        \\left(\\frac{M_{500}}{10^{14}\\,M_\\odot}\\right)^{2/3}
        \\left(\\frac{f_b}{0.175}\\right)^{-2/3}
        E(z)^{-2/3}
        \\left(\\frac{h}{0.7}\\right)^{-4/3}

    where :math:`h = H_0 / (100\\,\\mathrm{km\\,s^{-1}\\,Mpc^{-1}})` and
    :math:`E(z) = \\sqrt{\\Omega_m (1+z)^3 + \\Omega_\\Lambda}`.

    Parameters
    ----------
    m500_msun : float
        Total cluster mass within :math:`R_{500}` [M_sun] (:math:`M_{500} > 0`).
    redshift : float, optional
        Cluster redshift :math:`z \\ge 0` (default ``0.0``).
    f_baryon : float, optional
        Cosmic baryon fraction :math:`f_b \\in (0, 1]`
        (default ``0.1574``, Planck 2018).
    h0_kms_mpc : float, optional
        Hubble constant :math:`H_0` [km s^-1 Mpc^-1] (:math:`H_0 > 0`,
        default ``67.66``, Planck 2018).
    omega_m : float, optional
        Present-day matter density parameter :math:`\\Omega_m > 0`
        (default ``0.3111``).
    omega_lambda : float, optional
        Present-day dark-energy density parameter :math:`\\Omega_\\Lambda \\ge 0`
        (default ``0.6889``).

    Returns
    -------
    float
        Characteristic self-similar entropy :math:`K_{500}` [keV cm^2].
        Evaluates to exactly ``106.0`` at ``m500_msun=1e14``, ``redshift=0.0``,
        ``f_baryon=0.175``, ``h0_kms_mpc=70.0``, ``omega_m=0.3``,
        ``omega_lambda=0.7``.

    Raises
    ------
    ValueError
        If any parameter is non-finite, boolean, or outside its valid domain,
        or if the computation overflows.
    """
    m500 = _validate_positive(m500_msun, "m500_msun")
    fb = _validate_baryon_fraction(f_baryon, "f_baryon")
    h0 = _validate_positive(h0_kms_mpc, "h0_kms_mpc")
    ez = _ez_flat_lcdm(redshift, omega_m=omega_m, omega_lambda=omega_lambda)

    h = h0 / 100.0
    m_ratio = m500 / PRATT10_M500_PIVOT_MSUN
    fb_ratio = fb / PRATT10_F_BARYON_REF
    h_ratio = h / PRATT10_H_REF

    m_factor = 1.0 if m_ratio == 1.0 else _pow_checked(
        m_ratio, 2.0 / 3.0, "(M500 / 1e14)^(2/3)"
    )
    fb_factor = 1.0 if fb_ratio == 1.0 else _pow_checked(
        fb_ratio, -2.0 / 3.0, "(f_b / 0.175)^(-2/3)"
    )
    ez_factor = 1.0 if ez == 1.0 else _pow_checked(
        ez, -2.0 / 3.0, "E(z)^(-2/3)"
    )
    h_factor = 1.0 if h_ratio == 1.0 else _pow_checked(
        h_ratio, -4.0 / 3.0, "(h / 0.7)^(-4/3)"
    )

    k500 = PRATT10_K500_NORM_KEV_CM2 * m_factor * fb_factor * ez_factor * h_factor
    if not math.isfinite(k500) or k500 <= 0.0:
        raise ValueError(f"K_500 computation produced invalid value: {k500!r}")
    return k500


def voit05_gravity_only_profile_kev_cm2(
    r_over_r500: float,
    k500_kev_cm2: float,
    *,
    norm: float = VOIT05_BASELINE_NORM,
    slope: float = VOIT05_BASELINE_SLOPE,
) -> float:
    """Evaluate the Voit, Kay & Bryan (2005) non-radiative entropy baseline.

    Computes the baseline entropy profile predicted by non-radiative
    cosmological hydrodynamic simulations (Voit, Kay & Bryan 2005,
    MNRAS 364, 909; Pratt et al. 2010, A&A 511, A85):

    .. math::

        K_{\\rm baseline}(r) = \\mathrm{norm} \\cdot K_{500}
        \\left(\\frac{r}{R_{500}}\\right)^{\\mathrm{slope}}
        = 1.42\\,K_{500} \\left(\\frac{r}{R_{500}}\\right)^{1.1}

    Parameters
    ----------
    r_over_r500 : float
        Dimensionless radius :math:`r / R_{500} > 0`.
    k500_kev_cm2 : float
        Self-similar characteristic entropy :math:`K_{500}` [keV cm^2]
        (:math:`K_{500} > 0`).
    norm : float, optional
        Baseline normalization :math:`K(R_{500}) / K_{500} > 0`
        (default ``1.42``).
    slope : float, optional
        Power-law radial slope :math:`> 0` (default ``1.1``).

    Returns
    -------
    float
        Non-radiative baseline entropy :math:`K_{\\rm baseline}(r)` [keV cm^2].

    Raises
    ------
    ValueError
        If any parameter is non-positive, non-finite, or boolean, or if the
        computation overflows.
    """
    x = _validate_positive(r_over_r500, "r_over_r500")
    k500 = _validate_positive(k500_kev_cm2, "k500_kev_cm2")
    n = _validate_positive(norm, "norm")
    s = _validate_positive(slope, "slope")

    radial_factor = 1.0 if x == 1.0 else _pow_checked(
        x, s, "(r / R_500)^slope"
    )
    k_base = n * k500 * radial_factor
    if not math.isfinite(k_base) or k_base <= 0.0:
        raise ValueError(
            f"Voit+05 baseline entropy produced invalid value: {k_base!r}"
        )
    return k_base


def classical_cooling_flow_mdot_msun_yr(
    l_cool_erg_s: float,
    temp_kev: float,
    *,
    mu: float = DEFAULT_MU_ICM,
) -> float:
    """Compute the Fabian (1994) classical isobaric cooling-flow mass deposition rate.

    For steady, isobaric radiative cooling of an ideal monatomic gas
    (enthalpy per particle :math:`\\frac{5}{2} k_B T`), the classical mass
    deposition rate within the cooling radius is (Fabian 1994, ARA&A 32, 277,
    Eq. 2):

    .. math::

        \\dot{M}_{\\rm cool} = \\frac{2 \\mu m_p L_{\\rm cool}}{5 k_B T}

    converted from :math:`\\mathrm{g\\,s^{-1}}` to
    :math:`M_\\odot\\,\\mathrm{yr}^{-1}`.

    Parameters
    ----------
    l_cool_erg_s : float
        Bolometric X-ray luminosity radiated inside the cooling radius
        :math:`L_{\\rm cool}` [erg s^-1] (:math:`L_{\\rm cool} > 0`).
    temp_kev : float
        Ambient ICM temperature :math:`k_B T` [keV] (:math:`T > 0`).
    mu : float, optional
        Mean molecular weight per particle :math:`\\mu > 0`
        (default ``0.59`` for fully ionized ICM plasma).

    Returns
    -------
    float
        Classical cooling-flow mass deposition rate
        :math:`\\dot{M}_{\\rm cool}` [M_sun yr^-1].

    Raises
    ------
    ValueError
        If any parameter is non-positive, non-finite, or boolean, or if the
        computation overflows.
    """
    l_cool = _validate_positive(l_cool_erg_s, "l_cool_erg_s")
    t_kev = _validate_positive(temp_kev, "temp_kev")
    mu_val = _validate_positive(mu, "mu")

    kt_erg = t_kev * KEV_ERG
    mdot_g_s = (2.0 * mu_val * MP_G * l_cool) / (5.0 * kt_erg)
    mdot_msun_yr = mdot_g_s * (JULIAN_YEAR_S / M_SUN_G)
    if not math.isfinite(mdot_msun_yr) or mdot_msun_yr <= 0.0:
        raise ValueError(
            f"Classical cooling-flow rate produced invalid value: {mdot_msun_yr!r}"
        )
    return mdot_msun_yr


def entropy_excess_kev_cm2(
    k_obs_kev_cm2: float,
    k_baseline_kev_cm2: float,
) -> float:
    """Compute the non-gravitational feedback entropy excess :math:`\\Delta K`.

    .. math::

        \\Delta K = K_{\\rm obs} - K_{\\rm baseline}

    Positive values indicate net entropy injection above the non-radiative
    gravitational baseline (e.g., AGN feedback, preheating, or merger shocks);
    negative values indicate net radiative cooling below the baseline.

    Parameters
    ----------
    k_obs_kev_cm2 : float
        Observed ICM entropy :math:`K_{\\rm obs}` [keV cm^2]
        (:math:`K_{\\rm obs} > 0`).
    k_baseline_kev_cm2 : float
        Non-radiative baseline entropy :math:`K_{\\rm baseline}` [keV cm^2]
        (:math:`K_{\\rm baseline} > 0`).

    Returns
    -------
    float
        Entropy excess :math:`\\Delta K = K_{\\rm obs} - K_{\\rm baseline}`
        [keV cm^2].

    Raises
    ------
    ValueError
        If either input is non-positive, non-finite, or boolean.
    """
    k_obs = _validate_positive(k_obs_kev_cm2, "k_obs_kev_cm2")
    k_base = _validate_positive(k_baseline_kev_cm2, "k_baseline_kev_cm2")
    delta_k = k_obs - k_base
    if not math.isfinite(delta_k):
        raise ValueError(f"Entropy excess produced non-finite value: {delta_k!r}")
    return delta_k


# ---------------------------------------------------------------------------
# Frozen dataclasses & composite builders
# ---------------------------------------------------------------------------


@dataclass(frozen=True)
class Cavagnolo09EntropyProfile:
    """Immutable Cavagnolo et al. (2009) ACCEPT cluster entropy profile model.

    Attributes
    ----------
    k0_kev_cm2 : float
        Central entropy floor :math:`K_0` [keV cm^2] (:math:`K_0 \\ge 0`).
    k100_kev_cm2 : float
        Power-law entropy normalization :math:`K_{100}` at 100 kpc [keV cm^2]
        (:math:`K_{100} > 0`).
    alpha : float
        Outer radial power-law slope :math:`\\alpha > 0` (default ``1.1``).
    """

    k0_kev_cm2: float
    k100_kev_cm2: float
    alpha: float = CAVAGNOLO09_DEFAULT_ALPHA

    def __post_init__(self) -> None:
        object.__setattr__(
            self, "k0_kev_cm2", _validate_non_negative(self.k0_kev_cm2, "k0_kev_cm2")
        )
        object.__setattr__(
            self, "k100_kev_cm2", _validate_positive(self.k100_kev_cm2, "k100_kev_cm2")
        )
        object.__setattr__(self, "alpha", _validate_positive(self.alpha, "alpha"))

    def entropy_at_kpc(self, r_kpc: float) -> float:
        """Evaluate :math:`K(r)` [keV cm^2] at clustercentric radius *r_kpc*."""
        return cavagnolo09_entropy_profile_kev_cm2(
            r_kpc,
            self.k0_kev_cm2,
            self.k100_kev_cm2,
            alpha=self.alpha,
        )

    def core_class(self) -> str:
        """Return Cavagnolo+09 / Hudson+10 cool-core classification."""
        return classify_cluster_cool_core(self.k0_kev_cm2)


@dataclass(frozen=True)
class ClusterEntropyProfileSample:
    """Evaluated radial comparison between observed and baseline ICM entropy.

    Attributes
    ----------
    r_kpc : float
        Physical clustercentric radius :math:`r` [kpc] (:math:`r > 0`).
    r_over_r500 : float
        Dimensionless radius :math:`r / R_{500} > 0`.
    k_obs_kev_cm2 : float
        Observed ICM entropy :math:`K_{\\rm obs}(r)` [keV cm^2].
    k_baseline_kev_cm2 : float
        Voit+05 non-radiative baseline entropy :math:`K_{\\rm baseline}(r)`
        [keV cm^2].
    entropy_excess_kev_cm2 : float
        Non-gravitational entropy excess
        :math:`\\Delta K = K_{\\rm obs} - K_{\\rm baseline}` [keV cm^2].
    entropy_ratio : float
        Dimensionless ratio :math:`K_{\\rm obs} / K_{\\rm baseline}`.
    """

    r_kpc: float
    r_over_r500: float
    k_obs_kev_cm2: float
    k_baseline_kev_cm2: float
    entropy_excess_kev_cm2: float
    entropy_ratio: float

    def __post_init__(self) -> None:
        r = _validate_positive(self.r_kpc, "r_kpc")
        x = _validate_positive(self.r_over_r500, "r_over_r500")
        k_obs = _validate_positive(self.k_obs_kev_cm2, "k_obs_kev_cm2")
        k_base = _validate_positive(self.k_baseline_kev_cm2, "k_baseline_kev_cm2")
        delta_k = _require_finite_float(
            self.entropy_excess_kev_cm2, "entropy_excess_kev_cm2"
        )
        ratio = _validate_positive(self.entropy_ratio, "entropy_ratio")
        object.__setattr__(self, "r_kpc", r)
        object.__setattr__(self, "r_over_r500", x)
        object.__setattr__(self, "k_obs_kev_cm2", k_obs)
        object.__setattr__(self, "k_baseline_kev_cm2", k_base)
        object.__setattr__(self, "entropy_excess_kev_cm2", delta_k)
        object.__setattr__(self, "entropy_ratio", ratio)


@dataclass(frozen=True)
class ClusterEntropySummary:
    """Comprehensive ICM entropy and cooling-flow diagnostic summary.

    Attributes
    ----------
    m500_msun : float
        Cluster total mass :math:`M_{500}` [M_sun].
    redshift : float
        Cluster redshift :math:`z \\ge 0`.
    k0_kev_cm2 : float
        Central entropy floor :math:`K_0` [keV cm^2].
    k100_kev_cm2 : float
        ACCEPT normalization :math:`K_{100}` at 100 kpc [keV cm^2].
    alpha : float
        Outer power-law entropy slope :math:`\\alpha`.
    core_class : str
        Cool-core state (``"strong_cool_core"``, ``"weak_cool_core"``, or
        ``"non_cool_core"``).
    k500_kev_cm2 : float
        Self-similar characteristic entropy :math:`K_{500}` [keV cm^2].
    r500_kpc : float
        Cluster characteristic radius :math:`R_{500}` [kpc].
    sample_at_r_ref : ClusterEntropyProfileSample
        Observed vs. Voit+05 baseline entropy comparison at the reference
        radius.
    l_cool_erg_s : float | None
        Optional cooling-region X-ray luminosity :math:`L_{\\rm cool}`
        [erg s^-1].
    temp_kev : float | None
        Optional ambient ICM temperature :math:`k_B T` [keV].
    classical_mdot_msun_yr : float | None
        Optional Fabian (1994) classical isobaric cooling-flow mass deposition
        rate :math:`\\dot{M}_{\\rm cool}` [M_sun yr^-1].
    """

    m500_msun: float
    redshift: float
    k0_kev_cm2: float
    k100_kev_cm2: float
    alpha: float
    core_class: str
    k500_kev_cm2: float
    r500_kpc: float
    sample_at_r_ref: ClusterEntropyProfileSample
    l_cool_erg_s: float | None = None
    temp_kev: float | None = None
    classical_mdot_msun_yr: float | None = None

    def __post_init__(self) -> None:
        object.__setattr__(
            self, "m500_msun", _validate_positive(self.m500_msun, "m500_msun")
        )
        object.__setattr__(
            self, "redshift", _validate_non_negative(self.redshift, "redshift")
        )
        object.__setattr__(
            self, "k0_kev_cm2", _validate_non_negative(self.k0_kev_cm2, "k0_kev_cm2")
        )
        object.__setattr__(
            self, "k100_kev_cm2", _validate_positive(self.k100_kev_cm2, "k100_kev_cm2")
        )
        object.__setattr__(self, "alpha", _validate_positive(self.alpha, "alpha"))
        if self.core_class not in _VALID_CORE_CLASSES:
            raise ValueError(
                f"core_class must be one of {sorted(_VALID_CORE_CLASSES)}, "
                f"got {self.core_class!r}"
            )
        object.__setattr__(
            self, "k500_kev_cm2", _validate_positive(self.k500_kev_cm2, "k500_kev_cm2")
        )
        object.__setattr__(
            self, "r500_kpc", _validate_positive(self.r500_kpc, "r500_kpc")
        )
        if not isinstance(self.sample_at_r_ref, ClusterEntropyProfileSample):
            raise ValueError(
                "sample_at_r_ref must be a ClusterEntropyProfileSample instance"
            )
        if self.l_cool_erg_s is not None:
            object.__setattr__(
                self,
                "l_cool_erg_s",
                _validate_positive(self.l_cool_erg_s, "l_cool_erg_s"),
            )
        if self.temp_kev is not None:
            object.__setattr__(
                self, "temp_kev", _validate_positive(self.temp_kev, "temp_kev")
            )
        if self.classical_mdot_msun_yr is not None:
            object.__setattr__(
                self,
                "classical_mdot_msun_yr",
                _validate_positive(
                    self.classical_mdot_msun_yr, "classical_mdot_msun_yr"
                ),
            )


def evaluate_entropy_profile_sample(
    r_kpc: float,
    r500_kpc: float,
    k0_kev_cm2: float,
    k100_kev_cm2: float,
    k500_kev_cm2: float,
    *,
    alpha: float = CAVAGNOLO09_DEFAULT_ALPHA,
    baseline_norm: float = VOIT05_BASELINE_NORM,
    baseline_slope: float = VOIT05_BASELINE_SLOPE,
) -> ClusterEntropyProfileSample:
    """Compare Cavagnolo+09 observed entropy against Voit+05 baseline at *r_kpc*.

    Parameters
    ----------
    r_kpc : float
        Physical clustercentric radius :math:`r > 0` [kpc].
    r500_kpc : float
        Cluster radius :math:`R_{500} > 0` [kpc].
    k0_kev_cm2 : float
        Central entropy floor :math:`K_0 \\ge 0` [keV cm^2].
    k100_kev_cm2 : float
        ACCEPT entropy normalization :math:`K_{100} > 0` [keV cm^2].
    k500_kev_cm2 : float
        Self-similar characteristic entropy :math:`K_{500} > 0` [keV cm^2].
    alpha : float, optional
        Cavagnolo+09 outer power-law slope (default ``1.1``).
    baseline_norm : float, optional
        Voit+05 baseline normalization (default ``1.42``).
    baseline_slope : float, optional
        Voit+05 baseline slope (default ``1.1``).

    Returns
    -------
    ClusterEntropyProfileSample
        Frozen dataclass containing observed entropy, baseline entropy,
        entropy excess :math:`\\Delta K`, and ratio
        :math:`K_{\\rm obs} / K_{\\rm baseline}`.
    """
    r = _validate_positive(r_kpc, "r_kpc")
    r500 = _validate_positive(r500_kpc, "r500_kpc")
    r_over_r500 = r / r500

    k_obs = cavagnolo09_entropy_profile_kev_cm2(
        r, k0_kev_cm2, k100_kev_cm2, alpha=alpha
    )
    k_base = voit05_gravity_only_profile_kev_cm2(
        r_over_r500, k500_kev_cm2, norm=baseline_norm, slope=baseline_slope
    )
    delta_k = entropy_excess_kev_cm2(k_obs, k_base)
    ratio = k_obs / k_base
    return ClusterEntropyProfileSample(
        r_kpc=r,
        r_over_r500=r_over_r500,
        k_obs_kev_cm2=k_obs,
        k_baseline_kev_cm2=k_base,
        entropy_excess_kev_cm2=delta_k,
        entropy_ratio=ratio,
    )


def summarize_cluster_entropy(
    m500_msun: float,
    r500_kpc: float,
    k0_kev_cm2: float,
    k100_kev_cm2: float,
    *,
    redshift: float = 0.0,
    r_ref_kpc: float = CAVAGNOLO09_R_PIVOT_KPC,
    alpha: float = CAVAGNOLO09_DEFAULT_ALPHA,
    l_cool_erg_s: float | None = None,
    temp_kev: float | None = None,
    mu: float = DEFAULT_MU_ICM,
    f_baryon: float = DEFAULT_F_BARYON,
    h0_kms_mpc: float = DEFAULT_H0_KMS_MPC,
    omega_m: float = DEFAULT_OMEGA_M,
    omega_lambda: float = DEFAULT_OMEGA_LAMBDA,
) -> ClusterEntropySummary:
    """Build a complete :class:`ClusterEntropySummary` for a galaxy cluster.

    Parameters
    ----------
    m500_msun : float
        Cluster mass :math:`M_{500}` [M_sun].
    r500_kpc : float
        Cluster radius :math:`R_{500}` [kpc].
    k0_kev_cm2 : float
        Central entropy floor :math:`K_0` [keV cm^2].
    k100_kev_cm2 : float
        ACCEPT normalization :math:`K_{100}` at 100 kpc [keV cm^2].
    redshift : float, optional
        Cluster redshift :math:`z \\ge 0` (default ``0.0``).
    r_ref_kpc : float, optional
        Reference radius :math:`r_{\\rm ref} > 0` [kpc] for comparing observed
        entropy against the Voit+05 baseline (default ``100.0``).
    alpha : float, optional
        Cavagnolo+09 outer entropy slope (default ``1.1``).
    l_cool_erg_s : float | None, optional
        Cooling-region luminosity :math:`L_{\\rm cool}` [erg s^-1]. Must be
        provided together with ``temp_kev`` to compute
        ``classical_mdot_msun_yr``.
    temp_kev : float | None, optional
        Ambient ICM temperature :math:`k_B T` [keV]. Must be provided together
        with ``l_cool_erg_s``.
    mu : float, optional
        Mean molecular weight :math:`\\mu` (default ``0.59``).
    f_baryon : float, optional
        Cosmic baryon fraction (default ``0.1574``).
    h0_kms_mpc : float, optional
        Hubble constant [km s^-1 Mpc^-1] (default ``67.66``).
    omega_m : float, optional
        Matter density parameter (default ``0.3111``).
    omega_lambda : float, optional
        Dark-energy density parameter (default ``0.6889``).

    Returns
    -------
    ClusterEntropySummary
        Frozen summary dataclass containing all derived entropy diagnostics.

    Raises
    ------
    ValueError
        If only one of ``l_cool_erg_s`` or ``temp_kev`` is provided, or if any
        parameter fails validation.
    """
    if (l_cool_erg_s is None) != (temp_kev is None):
        raise ValueError(
            "l_cool_erg_s and temp_kev must either both be provided or both be None"
        )

    k500 = voit05_baseline_entropy_k500_kev_cm2(
        m500_msun,
        redshift=redshift,
        f_baryon=f_baryon,
        h0_kms_mpc=h0_kms_mpc,
        omega_m=omega_m,
        omega_lambda=omega_lambda,
    )
    sample = evaluate_entropy_profile_sample(
        r_ref_kpc,
        r500_kpc,
        k0_kev_cm2,
        k100_kev_cm2,
        k500,
        alpha=alpha,
    )
    core_class = classify_cluster_cool_core(k0_kev_cm2)

    mdot: float | None = None
    if l_cool_erg_s is not None and temp_kev is not None:
        mdot = classical_cooling_flow_mdot_msun_yr(
            l_cool_erg_s, temp_kev, mu=mu
        )

    return ClusterEntropySummary(
        m500_msun=m500_msun,
        redshift=redshift,
        k0_kev_cm2=k0_kev_cm2,
        k100_kev_cm2=k100_kev_cm2,
        alpha=alpha,
        core_class=core_class,
        k500_kev_cm2=k500,
        r500_kpc=r500_kpc,
        sample_at_r_ref=sample,
        l_cool_erg_s=l_cool_erg_s,
        temp_kev=temp_kev,
        classical_mdot_msun_yr=mdot,
    )
