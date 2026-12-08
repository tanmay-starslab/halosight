"""Pure-Python extragalactic cosmic distance ladder utilities.

Zero-dependency, offline utilities for geometric anchors, primary standard
candles, and secondary extragalactic distance indicators without requiring
``astropy`` or ``scipy``:

- Reddening-free Wesenheit magnitudes :math:`W = m_1 - R (m_2 - m_3)`
  (Madore 1982; Riess et al. 2022).
- SH0ES Cepheid Period-Luminosity-Metallicity (Leavitt-Wesenheit) relation
  :math:`M_W = M_{W,10} + b_W (\\log_{10} P - 1) + \\gamma_W [\\mathrm{O/H}]`
  (Leavitt & Pickering 1912; Riess et al. 2022).
- Tip of the Red Giant Branch (TRGB) distance modulus
  :math:`\\mu = (m_I^{\\mathrm{TRGB}} - A_I) - M_I^{\\mathrm{TRGB}}`
  (Freedman et al. 2019) and exact distance-modulus conversions.
- Exact trigonometric parallax conversions between milliarcseconds and parsecs,
  :math:`d(\\mathrm{pc}) = 1000 / \\varpi(\\mathrm{mas})`.
- Geometric Keplerian water-megamaser centripetal-acceleration distance and
  enclosed supermassive black hole mass (e.g., NGC 4258; Humphreys et al.
  2013).
- Surface Brightness Fluctuations (SBF) distance modulus
  :math:`\\mu = \\bar{m} - \\bar{M}` (Tonry & Schneider 1988).
- Inverse-variance-weighted combination of independent distance-ladder anchors.

References
----------
- Leavitt, H. S., & Pickering, E. C. (1912), Harvard College Observatory
  Circular, 173, 1 (periods of 25 variable stars in the Small Magellanic Cloud;
  discovery of the Cepheid period-luminosity relation).
- Madore, B. F. (1982), ApJ, 253, 575 (the reddening-free Wesenheit function
  for Cepheid period-luminosity-color calibration).
- Tonry, J., & Schneider, D. P. (1988), AJ, 96, 807 (a new technique for
  measuring extragalactic distances via Surface Brightness Fluctuations).
- Humphreys, E. M. L., Reid, M. J., Moran, J. M., Greenhill, L. J., & Argon,
  A. L. (2013), ApJ, 775, 13 (toward a new geometric distance to the active
  galaxy NGC 4258 via Keplerian water-megamaser dynamics).
- Freedman, W. L., Madore, B. F., Hatt, D., Hoyt, T. J., Jang, I. S., Beaton,
  R. L., Burns, C. R., Lee, M. G., Monson, A. J., Neeley, J. R., Phillips,
  M. M., Rich, J. A., & Seibert, M. (2019), ApJ, 882, 34 (the Carnegie-Chicago
  Hubble Program VIII: independent calibration of the TRGB,
  :math:`M_I^{\\mathrm{TRGB}} = -4.047\\,\\mathrm{mag}`).
- Riess, A. G., Yuan, W., Macri, L. M., Scolnic, D., Brout, D., Casertano, S.,
  Jones, D. O., Murakami, Y., Anand, G. S., Breuval, L., Brink, T. G.,
  Filippenko, A. V., Hoffmann, S., Jha, S. W., Kenworthy, W. D., Mackenty, J.,
  Stahl, B. E., & Zheng, W. (2022), ApJL, 934, L7 (SH0ES comprehensive
  measurement of the local Hubble constant: HST/WFC3
  :math:`W_{H,VI} = m_H - 0.386 (m_V - m_I)`,
  :math:`M_{W,10} = -5.894`, :math:`b_W = -3.299`, :math:`\\gamma_W = -0.217`).
"""

from __future__ import annotations

import math
from collections.abc import Sequence
from dataclasses import dataclass
from typing import Any

__all__ = [
    "CCHP_TRGB_MI_ABS_MAG",
    "GM_SUN_M3_S2",
    "JULIAN_YEAR_S",
    "MAS_IN_RAD",
    "MPC_IN_M",
    "PC_IN_M",
    "SHOES_CEPHEID_GAMMA_Z",
    "SHOES_CEPHEID_SLOPE",
    "SHOES_CEPHEID_ZP_10D",
    "SHOES_WFC3_R_HVI",
    "CepheidDistanceResult",
    "DistanceLadderAnchor",
    "MegamaserDistanceResult",
    "cepheid_distance_summary",
    "cepheid_leavitt_abs_mag",
    "distance_modulus_from_mpc",
    "distance_mpc_from_modulus",
    "distance_pc_to_parallax_mas",
    "inverse_variance_weighted_modulus",
    "megamaser_distance_summary",
    "megamaser_keplerian_distance_mpc",
    "parallax_mas_to_distance_pc",
    "sbf_distance_modulus",
    "trgb_distance_modulus",
    "wesenheit_magnitude",
]

#: IAU 2015 Resolution B3 nominal solar mass parameter (G M_sun) [m^3 s^-2].
GM_SUN_M3_S2: float = 1.327_124_4e20

#: One parsec in meters (IAU 2012 exact AU = 149,597,870,700 m; 1 pc = 648000/pi AU).
PC_IN_M: float = 3.085_677_581_491_367_3e16

#: One megaparsec in meters.
MPC_IN_M: float = 3.085_677_581_491_367_3e22

#: Exact IAU Julian year in seconds (365.25 * 86400 s).
JULIAN_YEAR_S: float = 31_557_600.0

#: One milliarcsecond in radians: pi / (180 * 3600 * 1000).
MAS_IN_RAD: float = math.pi / 648_000_000.0

#: SH0ES HST/WFC3 NIR Wesenheit color coefficient R_{H,VI} (Riess et al. 2022).
SHOES_WFC3_R_HVI: float = 0.386

#: SH0ES Cepheid Wesenheit absolute magnitude zero-point at P = 10 d, [O/H] = 0.
SHOES_CEPHEID_ZP_10D: float = -5.894

#: SH0ES Cepheid Wesenheit period-luminosity slope b_W [mag dex^-1].
SHOES_CEPHEID_SLOPE: float = -3.299

#: SH0ES Cepheid Wesenheit metallicity dependence gamma_W [mag dex^-1].
SHOES_CEPHEID_GAMMA_Z: float = -0.217

#: CCHP Tip of the Red Giant Branch absolute I-band magnitude (Freedman et al. 2019).
CCHP_TRGB_MI_ABS_MAG: float = -4.047


@dataclass(frozen=True)
class CepheidDistanceResult:
    """Summary of a Cepheid Leavitt-Wesenheit distance determination.

    Attributes
    ----------
    period_days : float
        Cepheid pulsation period :math:`P` in days.
    m_primary : float
        Apparent magnitude in the primary band (e.g., HST/WFC3 F160W).
    color_mag : float
        Apparent color index :math:`m_2 - m_3` (e.g., F555W - F814W).
    r_coeff : float
        Reddening-law Wesenheit coefficient :math:`R`.
    metallicity_dex : float
        Gas-phase oxygen abundance offset :math:`[\\mathrm{O/H}]` in dex.
    wesenheit_apparent_mag : float
        Apparent reddening-free Wesenheit magnitude :math:`W`.
    wesenheit_abs_mag : float
        Absolute Wesenheit magnitude :math:`M_W` from the PLZ relation.
    distance_modulus_mag : float
        Reddening-free distance modulus :math:`\\mu = W - M_W` in mag.
    distance_mpc : float
        Luminosity distance :math:`D` in Mpc.
    """

    period_days: float
    m_primary: float
    color_mag: float
    r_coeff: float
    metallicity_dex: float
    wesenheit_apparent_mag: float
    wesenheit_abs_mag: float
    distance_modulus_mag: float
    distance_mpc: float


@dataclass(frozen=True)
class MegamaserDistanceResult:
    """Summary of a geometric Keplerian water-megamaser distance measurement.

    Attributes
    ----------
    v_rot_kms : float
        Keplerian orbital velocity :math:`v_{\\mathrm{rot}}` in
        :math:`\\mathrm{km\\,s^{-1}}`.
    accel_kms_yr : float
        Line-of-sight centripetal acceleration :math:`a_{\\mathrm{cent}}` in
        :math:`\\mathrm{km\\,s^{-1}\\,yr^{-1}}`.
    angular_radius_mas : float
        Angular orbital radius :math:`\\theta` on the sky in milliarcseconds.
    disk_radius_pc : float
        Physical orbital radius :math:`r_{\\mathrm{phys}} = v_{\\mathrm{rot}}^2 / a_{\\mathrm{cent}}`
        in parsecs.
    distance_mpc : float
        Geometric angular-diameter distance :math:`D_A = r_{\\mathrm{phys}} / \\theta`
        in Mpc.
    distance_modulus_mag : float
        Corresponding geometric distance modulus :math:`\\mu` in mag.
    bh_mass_msun : float
        Keplerian enclosed black hole mass
        :math:`M_{\\mathrm{BH}} = v_{\\mathrm{rot}}^2 r_{\\mathrm{phys}} / G`
        in :math:`M_\\odot`.
    """

    v_rot_kms: float
    accel_kms_yr: float
    angular_radius_mas: float
    disk_radius_pc: float
    distance_mpc: float
    distance_modulus_mag: float
    bh_mass_msun: float


@dataclass(frozen=True)
class DistanceLadderAnchor:
    """Single distance-ladder anchor or rung measurement with 1-sigma uncertainty.

    Attributes
    ----------
    name : str
        Identifier for the target or anchor (e.g., ``"NGC 4258"``, ``"LMC"``).
    method : str
        Distance indicator method (e.g., ``"megamaser"``, ``"TRGB"``, ``"Cepheid"``).
    distance_modulus_mag : float
        Measured distance modulus :math:`\\mu` in magnitudes.
    distance_mpc : float
        Corresponding distance in Mpc.
    sigma_mu_mag : float
        1-sigma uncertainty :math:`\\sigma_\\mu` in magnitudes (strictly positive).
    """

    name: str
    method: str
    distance_modulus_mag: float
    distance_mpc: float
    sigma_mu_mag: float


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


def _ensure_finite_result(value: float, label: str) -> float:
    if not math.isfinite(value):
        raise ValueError(f"Computed {label} overflowed to {value!r}")
    return value


def _ensure_finite_positive_result(value: float, label: str) -> float:
    if not math.isfinite(value) or value <= 0.0:
        raise ValueError(f"Computed {label} overflowed or underflowed to {value!r}")
    return value


def wesenheit_magnitude(
    m_primary: float,
    color_mag: float,
    *,
    r_coeff: float = SHOES_WFC3_R_HVI,
) -> float:
    """Compute the Madore (1982) reddening-free Wesenheit magnitude.

    Defined as

    .. math::

        W = m_1 - R (m_2 - m_3),

    where :math:`m_1` is the primary-band apparent magnitude,
    :math:`m_2 - m_3` is the observed color index, and :math:`R = A_1 / E(m_2 - m_3)`
    is the total-to-selective extinction ratio. Under dust reddening
    :math:`m_1 \\to m_1 + A_1` and :math:`(m_2 - m_3) \\to (m_2 - m_3) + E_{2-3}`
    with :math:`A_1 = R E_{2-3}`, :math:`W` is strictly invariant.

    Defaults to the SH0ES HST/WFC3 near-infrared Wesenheit index
    :math:`W_{H,VI} = m_{\\mathrm{F160W}} - 0.386 (m_{\\mathrm{F555W}} - m_{\\mathrm{F814W}})`
    (Riess et al. 2022, ApJL, 934, L7).

    Parameters
    ----------
    m_primary : float
        Apparent magnitude :math:`m_1` in the primary band [mag].
    color_mag : float
        Apparent color index :math:`m_2 - m_3` [mag].
    r_coeff : float, optional
        Reddening-law coefficient :math:`R = A_1 / E_{2-3}`. Default is
        ``0.386`` (SH0ES HST/WFC3 :math:`W_{H,VI}`).

    Returns
    -------
    float
        Reddening-free Wesenheit magnitude :math:`W` [mag].

    Raises
    ------
    ValueError
        If any input is boolean, non-numeric, non-finite, or if the computed
        magnitude overflows.
    """
    m1 = _require_finite_float(m_primary, "m_primary")
    col = _require_finite_float(color_mag, "color_mag")
    r = _require_finite_float(r_coeff, "r_coeff")
    return _ensure_finite_result(m1 - r * col, "wesenheit_magnitude")


def cepheid_leavitt_abs_mag(
    period_days: float,
    *,
    zp_10d: float = SHOES_CEPHEID_ZP_10D,
    slope: float = SHOES_CEPHEID_SLOPE,
    gamma_z: float = SHOES_CEPHEID_GAMMA_Z,
    metallicity_dex: float = 0.0,
) -> float:
    """Compute the Cepheid Leavitt-Wesenheit absolute magnitude (PLZ relation).

    Evaluates the Period-Luminosity-Metallicity (PLZ) relation calibrated by
    SH0ES (Riess et al. 2022, ApJL, 934, L7; building on Leavitt & Pickering
    1912 and Madore 1982):

    .. math::

        M_W = M_{W,10} + b_W (\\log_{10} P - 1.0) + \\gamma_W [\\mathrm{O/H}],

    where :math:`P` is the pulsation period in days and :math:`[\\mathrm{O/H}]`
    is the logarithmic oxygen abundance relative to solar. At
    ``period_days == 10.0`` and ``metallicity_dex == 0.0``, this returns
    ``zp_10d`` exactly. Longer periods yield more negative (brighter)
    absolute magnitudes for negative ``slope``.

    Parameters
    ----------
    period_days : float
        Cepheid pulsation period :math:`P` in days (strictly positive).
    zp_10d : float, optional
        Absolute Wesenheit zero-point :math:`M_{W,10}` at :math:`P = 10\\,\\mathrm{d}`
        and solar metallicity [mag]. Default is ``-5.894``.
    slope : float, optional
        Period-luminosity slope :math:`b_W` [mag dex^-1]. Default is ``-3.299``.
    gamma_z : float, optional
        Metallicity dependence :math:`\\gamma_W` [mag dex^-1]. Default is
        ``-0.217``.
    metallicity_dex : float, optional
        Oxygen abundance offset :math:`[\\mathrm{O/H}]` [dex]. Default is ``0.0``.

    Returns
    -------
    float
        Absolute Wesenheit magnitude :math:`M_W` [mag].

    Raises
    ------
    ValueError
        If ``period_days`` is not a strictly positive finite real number, or if
        any other parameter is boolean, non-numeric, or non-finite.
    """
    p = _validate_positive(period_days, "period_days")
    zp = _require_finite_float(zp_10d, "zp_10d")
    b_w = _require_finite_float(slope, "slope")
    g_z = _require_finite_float(gamma_z, "gamma_z")
    z_dex = _require_finite_float(metallicity_dex, "metallicity_dex")
    log_p_shift = math.log10(p) - 1.0
    m_w = zp + b_w * log_p_shift + g_z * z_dex
    return _ensure_finite_result(m_w, "cepheid_leavitt_abs_mag")


def trgb_distance_modulus(
    m_i_trgb: float,
    *,
    a_i_mag: float = 0.0,
    m_i_abs_trgb: float = CCHP_TRGB_MI_ABS_MAG,
) -> float:
    """Compute the Tip of the Red Giant Branch (TRGB) distance modulus.

    Uses the Carnegie-Chicago Hubble Program (CCHP) I-band TRGB calibration
    (Freedman et al. 2019, ApJ, 882, 34):

    .. math::

        \\mu = (m_I^{\\mathrm{TRGB}} - A_I) - M_I^{\\mathrm{TRGB}},

    with default :math:`M_I^{\\mathrm{TRGB}} = -4.047\\,\\mathrm{mag}`.

    Parameters
    ----------
    m_i_trgb : float
        Apparent I-band magnitude of the TRGB discontinuity
        :math:`m_I^{\\mathrm{TRGB}}` [mag].
    a_i_mag : float, optional
        Foreground I-band dust extinction :math:`A_I \\ge 0` [mag]. Default is
        ``0.0``.
    m_i_abs_trgb : float, optional
        Calibrated absolute I-band TRGB magnitude :math:`M_I^{\\mathrm{TRGB}}`
        [mag]. Default is ``-4.047`` (Freedman et al. 2019).

    Returns
    -------
    float
        Distance modulus :math:`\\mu` [mag].

    Raises
    ------
    ValueError
        If ``a_i_mag < 0``, or if any input is boolean, non-numeric, or
        non-finite.
    """
    m_app = _require_finite_float(m_i_trgb, "m_i_trgb")
    a_i = _validate_non_negative(a_i_mag, "a_i_mag")
    m_abs = _require_finite_float(m_i_abs_trgb, "m_i_abs_trgb")
    return _ensure_finite_result((m_app - a_i) - m_abs, "trgb_distance_modulus")


def distance_mpc_from_modulus(mu_mag: float) -> float:
    """Convert a distance modulus :math:`\\mu` [mag] to distance in Mpc.

    Evaluates the exact standard relation:

    .. math::

        D_{\\mathrm{Mpc}} = 10^{(\\mu - 25) / 5}.

    Parameters
    ----------
    mu_mag : float
        Distance modulus :math:`\\mu = m - M` [mag].

    Returns
    -------
    float
        Distance :math:`D` in megaparsecs (Mpc).

    Raises
    ------
    ValueError
        If ``mu_mag`` is boolean, non-numeric, non-finite, or if the resulting
        distance overflows or underflows IEEE-754 float64.
    """
    mu = _require_finite_float(mu_mag, "mu_mag")
    exponent = (mu - 25.0) / 5.0
    try:
        dist_mpc = math.pow(10.0, exponent)
    except OverflowError as exc:
        raise ValueError(f"Computed distance_mpc_from_modulus overflowed for mu_mag={mu!r}") from exc
    return _ensure_finite_positive_result(dist_mpc, "distance_mpc_from_modulus")


def distance_modulus_from_mpc(distance_mpc: float) -> float:
    """Convert a distance in Mpc to distance modulus :math:`\\mu` [mag].

    Exact inverse of :func:`distance_mpc_from_modulus`:

    .. math::

        \\mu = 5 \\log_{10}(D_{\\mathrm{Mpc}}) + 25.

    Parameters
    ----------
    distance_mpc : float
        Distance :math:`D` in megaparsecs (strictly positive).

    Returns
    -------
    float
        Distance modulus :math:`\\mu` [mag].

    Raises
    ------
    ValueError
        If ``distance_mpc`` is not a strictly positive finite real number.
    """
    d_mpc = _validate_positive(distance_mpc, "distance_mpc")
    return _ensure_finite_result(5.0 * math.log10(d_mpc) + 25.0, "distance_modulus_from_mpc")


def parallax_mas_to_distance_pc(parallax_mas: float) -> float:
    """Convert a trigonometric parallax in milliarcseconds to distance in parsecs.

    Evaluates the exact geometric relation

    .. math::

        d(\\mathrm{pc}) = \\frac{1000}{\\varpi(\\mathrm{mas})},

    yielding ``1000.0`` pc at ``parallax_mas == 1.0``.

    Parameters
    ----------
    parallax_mas : float
        Trigonometric parallax :math:`\\varpi` in milliarcseconds (strictly
        positive).

    Returns
    -------
    float
        Distance :math:`d` in parsecs (pc).

    Raises
    ------
    ValueError
        If ``parallax_mas`` is not a strictly positive finite real number, or if
        the division overflows.
    """
    plx = _validate_positive(parallax_mas, "parallax_mas")
    return _ensure_finite_positive_result(1000.0 / plx, "parallax_mas_to_distance_pc")


def distance_pc_to_parallax_mas(distance_pc: float) -> float:
    """Convert a distance in parsecs to trigonometric parallax in milliarcseconds.

    Exact inverse of :func:`parallax_mas_to_distance_pc`:

    .. math::

        \\varpi(\\mathrm{mas}) = \\frac{1000}{d(\\mathrm{pc})},

    yielding ``1.0`` mas at ``distance_pc == 1000.0``.

    Parameters
    ----------
    distance_pc : float
        Distance :math:`d` in parsecs (strictly positive).

    Returns
    -------
    float
        Trigonometric parallax :math:`\\varpi` in milliarcseconds (mas).

    Raises
    ------
    ValueError
        If ``distance_pc`` is not a strictly positive finite real number, or if
        the division overflows/underflows.
    """
    d_pc = _validate_positive(distance_pc, "distance_pc")
    return _ensure_finite_positive_result(1000.0 / d_pc, "distance_pc_to_parallax_mas")


def megamaser_keplerian_distance_mpc(
    v_rot_kms: float,
    accel_kms_yr: float,
    angular_radius_mas: float,
) -> float:
    """Compute geometric distance to a Keplerian water-megamaser disk in Mpc.

    For maser spots in a thin, nearly edge-on Keplerian accretion disk around a
    supermassive black hole (e.g., NGC 4258; Humphreys et al. 2013, ApJ, 775,
    13), the centripetal acceleration of systemic masers along the line of sight
    gives the physical orbital radius directly:

    .. math::

        r_{\\mathrm{phys}} = \\frac{v_{\\mathrm{rot}}^2}{a_{\\mathrm{cent}}},
        \\qquad
        D_A = \\frac{r_{\\mathrm{phys}}}{\\theta_{\\mathrm{rad}}}.

    For NGC 4258-like parameters
    (:math:`v_{\\mathrm{rot}} \\approx 1080\\,\\mathrm{km\\,s^{-1}}`,
    :math:`a_{\\mathrm{cent}} \\approx 8.6\\text{--}9.0\\,\\mathrm{km\\,s^{-1}\\,yr^{-1}}`,
    :math:`\\theta \\approx 3.8\\,\\mathrm{mas}`), this yields
    :math:`D_A \\approx 7.2\\text{--}7.6\\,\\mathrm{Mpc}`.

    Parameters
    ----------
    v_rot_kms : float
        Keplerian rotation velocity :math:`v_{\\mathrm{rot}}` in
        :math:`\\mathrm{km\\,s^{-1}}` (strictly positive).
    accel_kms_yr : float
        Centripetal acceleration :math:`a_{\\mathrm{cent}}` in
        :math:`\\mathrm{km\\,s^{-1}\\,yr^{-1}}` (strictly positive).
    angular_radius_mas : float
        Angular orbital radius :math:`\\theta` in milliarcseconds (strictly
        positive).

    Returns
    -------
    float
        Geometric angular-diameter distance :math:`D_A` in Mpc.

    Raises
    ------
    ValueError
        If any input is not a strictly positive finite real number, or if the
        computed distance overflows/underflows.
    """
    v_kms = _validate_positive(v_rot_kms, "v_rot_kms")
    a_kms_yr = _validate_positive(accel_kms_yr, "accel_kms_yr")
    theta_mas = _validate_positive(angular_radius_mas, "angular_radius_mas")

    # r_phys [m] = (v [m/s])^2 / (a [m/s^2]) = (v_kms^2 * 1e3 * JULIAN_YEAR_S) / a_kms_yr
    r_phys_m = (v_kms * v_kms * 1.0e3 * JULIAN_YEAR_S) / a_kms_yr
    theta_rad = theta_mas * MAS_IN_RAD
    d_mpc = r_phys_m / (theta_rad * MPC_IN_M)
    return _ensure_finite_positive_result(d_mpc, "megamaser_keplerian_distance_mpc")


def sbf_distance_modulus(m_bar_obs: float, m_bar_abs: float) -> float:
    """Compute the Surface Brightness Fluctuations (SBF) distance modulus.

    Following Tonry & Schneider (1988, AJ, 96, 807), the SBF distance modulus
    is the difference between the extinction-corrected apparent fluctuation
    magnitude :math:`\\bar{m}` and the color-calibrated absolute fluctuation
    magnitude :math:`\\bar{M}`:

    .. math::

        \\mu = \\bar{m} - \\bar{M}.

    Parameters
    ----------
    m_bar_obs : float
        Apparent SBF magnitude :math:`\\bar{m}` [mag].
    m_bar_abs : float
        Absolute SBF magnitude :math:`\\bar{M}` [mag].

    Returns
    -------
    float
        SBF distance modulus :math:`\\mu = \\bar{m} - \\bar{M}` [mag].

    Raises
    ------
    ValueError
        If either input is boolean, non-numeric, non-finite, or if the
        difference overflows.
    """
    m_obs = _require_finite_float(m_bar_obs, "m_bar_obs")
    m_abs = _require_finite_float(m_bar_abs, "m_bar_abs")
    return _ensure_finite_result(m_obs - m_abs, "sbf_distance_modulus")


def cepheid_distance_summary(
    period_days: float,
    m_primary: float,
    color_mag: float,
    *,
    r_coeff: float = SHOES_WFC3_R_HVI,
    zp_10d: float = SHOES_CEPHEID_ZP_10D,
    slope: float = SHOES_CEPHEID_SLOPE,
    gamma_z: float = SHOES_CEPHEID_GAMMA_Z,
    metallicity_dex: float = 0.0,
) -> CepheidDistanceResult:
    """Compute a complete Cepheid Leavitt-Wesenheit distance summary.

    Combines :func:`wesenheit_magnitude`, :func:`cepheid_leavitt_abs_mag`, and
    :func:`distance_mpc_from_modulus` into a single frozen
    :class:`CepheidDistanceResult`.

    Parameters
    ----------
    period_days : float
        Cepheid pulsation period :math:`P` [days] (strictly positive).
    m_primary : float
        Apparent primary-band magnitude :math:`m_1` [mag].
    color_mag : float
        Apparent color index :math:`m_2 - m_3` [mag].
    r_coeff : float, optional
        Reddening-law coefficient :math:`R`. Default is ``0.386``.
    zp_10d : float, optional
        Absolute Wesenheit zero-point at 10 days [mag]. Default is ``-5.894``.
    slope : float, optional
        Period-luminosity slope [mag dex^-1]. Default is ``-3.299``.
    gamma_z : float, optional
        Metallicity dependence [mag dex^-1]. Default is ``-0.217``.
    metallicity_dex : float, optional
        Oxygen abundance offset :math:`[\\mathrm{O/H}]` [dex]. Default is ``0.0``.

    Returns
    -------
    CepheidDistanceResult
        Frozen summary of apparent/absolute Wesenheit magnitudes, distance
        modulus, and distance in Mpc.
    """
    p = _validate_positive(period_days, "period_days")
    m1 = _require_finite_float(m_primary, "m_primary")
    col = _require_finite_float(color_mag, "color_mag")
    r = _require_finite_float(r_coeff, "r_coeff")
    z_dex = _require_finite_float(metallicity_dex, "metallicity_dex")

    w_app = wesenheit_magnitude(m1, col, r_coeff=r)
    w_abs = cepheid_leavitt_abs_mag(
        p,
        zp_10d=zp_10d,
        slope=slope,
        gamma_z=gamma_z,
        metallicity_dex=z_dex,
    )
    mu = _ensure_finite_result(w_app - w_abs, "distance_modulus_mag")
    dist_mpc = distance_mpc_from_modulus(mu)
    return CepheidDistanceResult(
        period_days=p,
        m_primary=m1,
        color_mag=col,
        r_coeff=r,
        metallicity_dex=z_dex,
        wesenheit_apparent_mag=w_app,
        wesenheit_abs_mag=w_abs,
        distance_modulus_mag=mu,
        distance_mpc=dist_mpc,
    )


def megamaser_distance_summary(
    v_rot_kms: float,
    accel_kms_yr: float,
    angular_radius_mas: float,
) -> MegamaserDistanceResult:
    """Compute a complete Keplerian water-megamaser geometric distance summary.

    In addition to the geometric distance from
    :func:`megamaser_keplerian_distance_mpc`, computes the physical maser disk
    radius :math:`r_{\\mathrm{phys}}` in parsecs, the corresponding distance
    modulus :math:`\\mu`, and the enclosed Keplerian supermassive black hole
    mass :math:`M_{\\mathrm{BH}} = v_{\\mathrm{rot}}^2 r_{\\mathrm{phys}} / G`
    in :math:`M_\\odot` (Humphreys et al. 2013).

    Parameters
    ----------
    v_rot_kms : float
        Keplerian rotation velocity :math:`v_{\\mathrm{rot}}` [km s^-1] (> 0).
    accel_kms_yr : float
        Centripetal acceleration :math:`a_{\\mathrm{cent}}` [km s^-1 yr^-1] (> 0).
    angular_radius_mas : float
        Angular orbital radius :math:`\\theta` [mas] (> 0).

    Returns
    -------
    MegamaserDistanceResult
        Frozen summary of geometric distance, disk radius, distance modulus,
        and enclosed black hole mass.
    """
    v_kms = _validate_positive(v_rot_kms, "v_rot_kms")
    a_kms_yr = _validate_positive(accel_kms_yr, "accel_kms_yr")
    theta_mas = _validate_positive(angular_radius_mas, "angular_radius_mas")

    d_mpc = megamaser_keplerian_distance_mpc(v_kms, a_kms_yr, theta_mas)
    r_phys_m = _ensure_finite_positive_result(
        (v_kms * v_kms * 1.0e3 * JULIAN_YEAR_S) / a_kms_yr,
        "disk_radius_m",
    )
    disk_radius_pc = _ensure_finite_positive_result(r_phys_m / PC_IN_M, "disk_radius_pc")
    mu = distance_modulus_from_mpc(d_mpc)
    v_m_s = v_kms * 1.0e3
    bh_mass_msun = _ensure_finite_positive_result(
        (v_m_s * v_m_s * r_phys_m) / GM_SUN_M3_S2,
        "bh_mass_msun",
    )
    return MegamaserDistanceResult(
        v_rot_kms=v_kms,
        accel_kms_yr=a_kms_yr,
        angular_radius_mas=theta_mas,
        disk_radius_pc=disk_radius_pc,
        distance_mpc=d_mpc,
        distance_modulus_mag=mu,
        bh_mass_msun=bh_mass_msun,
    )


def inverse_variance_weighted_modulus(
    anchors: Sequence[DistanceLadderAnchor],
) -> tuple[float, float]:
    """Combine independent distance-ladder anchors via inverse-variance weighting.

    Computes the optimal weighted mean distance modulus and its propagated
    1-sigma uncertainty:

    .. math::

        \\bar{\\mu} = \\frac{\\sum_i \\mu_i / \\sigma_i^2}{\\sum_i 1 / \\sigma_i^2},
        \\qquad
        \\sigma_{\\bar{\\mu}} = \\left(\\sum_i \\frac{1}{\\sigma_i^2}\\right)^{-1/2}.

    Parameters
    ----------
    anchors : Sequence[DistanceLadderAnchor]
        Non-empty sequence of :class:`DistanceLadderAnchor` instances with
        finite ``distance_modulus_mag`` and strictly positive finite
        ``sigma_mu_mag``.

    Returns
    -------
    tuple[float, float]
        ``(weighted_mu_mag, sigma_mu_mag)`` pair.

    Raises
    ------
    ValueError
        If ``anchors`` is empty, contains non-anchor items, or any anchor has
        invalid/non-positive uncertainty or non-finite modulus.
    """
    if len(anchors) == 0:
        raise ValueError("anchors must be a non-empty sequence")

    sum_w = 0.0
    sum_w_mu = 0.0
    for idx, anchor in enumerate(anchors):
        if not isinstance(anchor, DistanceLadderAnchor):
            raise ValueError(f"anchors[{idx}] must be a DistanceLadderAnchor, got {type(anchor).__name__}")
        mu = _require_finite_float(anchor.distance_modulus_mag, f"anchors[{idx}].distance_modulus_mag")
        sigma = _validate_positive(anchor.sigma_mu_mag, f"anchors[{idx}].sigma_mu_mag")
        w = _ensure_finite_positive_result(1.0 / (sigma * sigma), f"anchors[{idx}].weight")
        sum_w += w
        sum_w_mu += w * mu

    sum_w = _ensure_finite_positive_result(sum_w, "inverse_variance_weight_sum")
    weighted_mu = _ensure_finite_result(sum_w_mu / sum_w, "weighted_mu_mag")
    sigma_comb = _ensure_finite_positive_result(1.0 / math.sqrt(sum_w), "sigma_mu_mag")
    return weighted_mu, sigma_comb
