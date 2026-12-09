"""Pure-Python galaxy X-ray binary (XRB) population scaling relations & AGN excess.

Zero-dependency, offline utilities implementing canonical extragalactic X-ray
binary scaling relations, redshift evolution, metallicity-dependent HMXB/ULX
enhancement, the HMXB X-ray luminosity function (XLF), and AGN X-ray excess
classification:

- Lehmer et al. (2010) local 2–10 keV combined LMXB + HMXB galaxy X-ray
  luminosity scaling with stellar mass and star-formation rate (SFR).
- Lehmer et al. (2016) redshift-evolving 2–10 keV LMXB + HMXB galaxy X-ray
  luminosity scaling across :math:`z \\ge 0`.
- Mineo, Gilfanov & Sunyaev (2012) 0.5–8 keV collective HMXB luminosity–SFR
  calibration and power-law HMXB X-ray luminosity function (XLF) cumulative
  source counts.
- Empirical low-metallicity HMXB / ultraluminous X-ray source (ULX) luminosity
  boost factor :math:`(Z / Z_\\odot)^{\\gamma}` (Basu-Zych et al. 2013;
  Douna et al. 2015; Lehmer et al. 2021).
- Hard X-ray AGN excess diagnostic comparing observed :math:`L_{X,\\mathrm{obs}}`
  against the expected XRB contribution :math:`L_{X,\\mathrm{XRB}}` with the
  canonical :math:`L_{X,\\mathrm{obs}} / L_{X,\\mathrm{XRB}} \\ge 3` threshold
  (Lehmer et al. 2010; Luo et al. 2017).

References
----------
- Grimm, H.-J., Gilfanov, M., & Sunyaev, R. (2003), MNRAS, 339, 793
  (universal HMXB X-ray luminosity function and SFR scaling).
- Lehmer, B. D., Alexander, D. M., Bauer, F. E., et al. (2010), ApJ, 724, 559,
  Eq. 3 & Table 4 (2–10 keV LMXB + HMXB galaxy X-ray scaling and AGN excess).
- Mineo, S., Gilfanov, M., & Sunyaev, R. (2012), MNRAS, 419, 2095, Eq. 18,
  Table 3 & Eq. 22 (0.5–8 keV HMXB XLF and collective luminosity–SFR relation).
- Basu-Zych, A. R., Lehmer, B. D., Hornschemeier, A. E., et al. (2013),
  ApJ, 774, 152 (metallicity dependence of HMXB :math:`L_X / \\mathrm{SFR}`).
- Douna, V. M., Pellizza, L. J., Mirabel, I. F., & Pedrosa, S. E. (2015),
  A&A, 579, A44 (low-metallicity enhancement of HMXB populations).
- Lehmer, B. D., Basu-Zych, A. R., Mineo, S., et al. (2016), ApJ, 825, 7,
  Table 4 (redshift evolution of 2–10 keV LMXB and HMXB scaling relations).
- Luo, B., Brandt, W. N., Xue, Y. Q., et al. (2017), ApJS, 228, 2
  (Chandra Deep Field-South AGN X-ray excess selection criteria).
- Lehmer, B. D., Eufrasio, R. T., Tzanavaris, P., et al. (2019), ApJS, 243, 3
  (subgalactic XRB XLF modeling across stellar mass and SFR).
- Lehmer, B. D., Eufrasio, R. T., Basu-Zych, A., et al. (2021), ApJ, 907, 17
  (metallicity dependence of the HMXB XLF and ULX population).
"""

from __future__ import annotations

from dataclasses import dataclass
import math
from typing import Any

__all__ = [
    "AGN_XRAY_EXCESS_THRESHOLD",
    "HMXB_METALLICITY_SLOPE_GAMMA",
    "LEHMER10_ALPHA_LMXB_ERG_S_PER_MSUN",
    "LEHMER10_BETA_HMXB_ERG_S_PER_SFR",
    "LEHMER16_ALPHA0_ERG_S_PER_MSUN",
    "LEHMER16_BETA0_ERG_S_PER_SFR",
    "LEHMER16_DELTA_Z",
    "LEHMER16_GAMMA_Z",
    "MINEO12_HMXB_LX_PER_SFR_ERG_S",
    "MINEO12_XLF_L_CUT_ERG_S",
    "MINEO12_XLF_L_PIVOT_ERG_S",
    "MINEO12_XLF_NORM_A",
    "MINEO12_XLF_SLOPE_GAMMA",
    "AGNXRayExcess",
    "GalaxyXRBBudget",
    "agn_xray_excess_ratio",
    "classify_agn_xray_excess",
    "galaxy_xrb_budget",
    "hmxb_metallicity_boost_factor",
    "hmxb_xlf_cumulative_count",
    "lehmer10_galaxy_lx_erg_s",
    "lehmer16_xrb_lx_z_erg_s",
    "mineo12_hmxb_lx_erg_s",
]

#: Lehmer et al. (2010, Table 4) LMXB 2–10 keV scaling coefficient
#: :math:`\alpha` in :math:`\mathrm{erg\,s^{-1}}\,M_\odot^{-1}`.
LEHMER10_ALPHA_LMXB_ERG_S_PER_MSUN: float = 9.05e28

#: Lehmer et al. (2010, Table 4) HMXB 2–10 keV scaling coefficient
#: :math:`\beta` in :math:`\mathrm{erg\,s^{-1}}\,(M_\odot\,\mathrm{yr}^{-1})^{-1}`.
LEHMER10_BETA_HMXB_ERG_S_PER_SFR: float = 1.62e39

#: Lehmer et al. (2016, Table 4) :math:`z = 0` LMXB 2–10 keV normalization
#: :math:`\alpha_0 = 10^{29.37}\,\mathrm{erg\,s^{-1}}\,M_\odot^{-1}`.
LEHMER16_ALPHA0_ERG_S_PER_MSUN: float = 10.0**29.37

#: Lehmer et al. (2016, Table 4) LMXB redshift evolution exponent :math:`\gamma`.
LEHMER16_GAMMA_Z: float = 2.03

#: Lehmer et al. (2016, Table 4) :math:`z = 0` HMXB 2–10 keV normalization
#: :math:`\beta_0 = 10^{39.28}\,\mathrm{erg\,s^{-1}}\,(M_\odot\,\mathrm{yr}^{-1})^{-1}`.
LEHMER16_BETA0_ERG_S_PER_SFR: float = 10.0**39.28

#: Lehmer et al. (2016, Table 4) HMXB redshift evolution exponent :math:`\delta`.
LEHMER16_DELTA_Z: float = 1.31

#: Mineo, Gilfanov & Sunyaev (2012, Eq. 22) HMXB 0.5–8 keV luminosity per unit
#: SFR in :math:`\mathrm{erg\,s^{-1}}\,(M_\odot\,\mathrm{yr}^{-1})^{-1}`.
MINEO12_HMXB_LX_PER_SFR_ERG_S: float = 2.61e39

#: Empirical low-metallicity HMXB/ULX boost power-law slope :math:`\gamma`
#: in :math:`(Z / Z_\odot)^\gamma` (Basu-Zych et al. 2013; Douna et al. 2015).
HMXB_METALLICITY_SLOPE_GAMMA: float = -0.6

#: Mineo et al. (2012, Table 3) HMXB XLF normalization :math:`A`
#: in :math:`(M_\odot\,\mathrm{yr}^{-1})^{-1}`.
MINEO12_XLF_NORM_A: float = 1.49

#: Mineo et al. (2012, Table 3) HMXB XLF differential power-law slope :math:`\gamma`.
MINEO12_XLF_SLOPE_GAMMA: float = 1.58

#: Mineo et al. (2012, Table 3) HMXB XLF high-luminosity cutoff
#: :math:`L_{\mathrm{cut}}` in :math:`\mathrm{erg\,s^{-1}}`.
MINEO12_XLF_L_CUT_ERG_S: float = 1.0e40

#: Mineo et al. (2012, Eq. 18) HMXB XLF pivot luminosity :math:`L_0`
#: in :math:`\mathrm{erg\,s^{-1}}`.
MINEO12_XLF_L_PIVOT_ERG_S: float = 1.0e38

#: Canonical AGN X-ray excess threshold :math:`L_{X,\mathrm{obs}} / L_{X,\mathrm{XRB}}`
#: (Lehmer et al. 2010; Luo et al. 2017).
AGN_XRAY_EXCESS_THRESHOLD: float = 3.0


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
        raise ValueError(f"{name} must be strictly positive, got {value!r}")
    return out


def _validate_non_negative(value: Any, name: str) -> float:
    out = _require_finite_float(value, name)
    if out < 0.0:
        raise ValueError(f"{name} must be non-negative, got {value!r}")
    return out


def _pow_checked(base: float, exponent: float, quantity: str) -> float:
    try:
        out = math.pow(base, exponent)
    except (OverflowError, ValueError) as exc:
        raise ValueError(f"{quantity} failed for base={base!r}, exponent={exponent!r}") from exc
    if not math.isfinite(out):
        raise ValueError(f"{quantity} is non-finite for base={base!r}, exponent={exponent!r}")
    return out


@dataclass(frozen=True)
class GalaxyXRBBudget:
    """Decomposed galaxy X-ray binary luminosity budget (LMXB + HMXB).

    Attributes
    ----------
    m_star_msun : float
        Galaxy stellar mass in :math:`M_\\odot`.
    sfr_msun_yr : float
        Galaxy star-formation rate in :math:`M_\\odot\\,\\mathrm{yr}^{-1}`.
    redshift : float
        Galaxy cosmological redshift :math:`z \\ge 0`.
    z_solar : float
        Gas-phase or stellar metallicity relative to solar :math:`Z / Z_\\odot > 0`.
    lx_lmxb_erg_s : float
        2–10 keV low-mass X-ray binary (LMXB) luminosity in :math:`\\mathrm{erg\\,s^{-1}}`.
    lx_hmxb_erg_s : float
        2–10 keV high-mass X-ray binary (HMXB) luminosity in :math:`\\mathrm{erg\\,s^{-1}}`.
    lx_total_erg_s : float
        Total 2–10 keV XRB luminosity :math:`L_{X,\\mathrm{LMXB}} + L_{X,\\mathrm{HMXB}}`
        in :math:`\\mathrm{erg\\,s^{-1}}`.
    hmxb_fraction : float
        Fractional HMXB contribution :math:`L_{X,\\mathrm{HMXB}} / L_{X,\\mathrm{total}}`
        in :math:`[0, 1]`.
    metallicity_boost : float
        Dimensionless metallicity boost factor applied to the HMXB component.
    """

    m_star_msun: float
    sfr_msun_yr: float
    redshift: float
    z_solar: float
    lx_lmxb_erg_s: float
    lx_hmxb_erg_s: float
    lx_total_erg_s: float
    hmxb_fraction: float
    metallicity_boost: float

    def __post_init__(self) -> None:
        m_star = _validate_non_negative(self.m_star_msun, "m_star_msun")
        sfr = _validate_non_negative(self.sfr_msun_yr, "sfr_msun_yr")
        if m_star == 0.0 and sfr == 0.0:
            raise ValueError("at least one of m_star_msun or sfr_msun_yr must be strictly positive")
        _validate_non_negative(self.redshift, "redshift")
        _validate_positive(self.z_solar, "z_solar")
        _validate_non_negative(self.lx_lmxb_erg_s, "lx_lmxb_erg_s")
        _validate_non_negative(self.lx_hmxb_erg_s, "lx_hmxb_erg_s")
        _validate_positive(self.lx_total_erg_s, "lx_total_erg_s")
        frac = _require_finite_float(self.hmxb_fraction, "hmxb_fraction")
        if frac < 0.0 or frac > 1.0:
            raise ValueError(f"hmxb_fraction must lie in [0, 1], got {self.hmxb_fraction!r}")
        _validate_positive(self.metallicity_boost, "metallicity_boost")


@dataclass(frozen=True)
class AGNXRayExcess:
    """Structured AGN X-ray excess classification relative to XRB emission.

    Attributes
    ----------
    l_x_obs_erg_s : float
        Observed galaxy X-ray luminosity in :math:`\\mathrm{erg\\,s^{-1}}`.
    l_x_xrb_expected_erg_s : float
        Expected stellar X-ray binary luminosity in :math:`\\mathrm{erg\\,s^{-1}}`.
    excess_ratio : float
        Dimensionless ratio :math:`L_{X,\\mathrm{obs}} / L_{X,\\mathrm{XRB}}`.
    agn_threshold : float
        Ratio threshold above which the source is classified as AGN-dominated
        (default ``3.0`` per Lehmer et al. 2010 and Luo et al. 2017).
    is_agn_dominated : bool
        ``True`` if ``excess_ratio >= agn_threshold``, else ``False``.
    lx_agn_excess_erg_s : float
        Non-negative X-ray luminosity excess above the expected XRB level,
        :math:`\\max(0, L_{X,\\mathrm{obs}} - L_{X,\\mathrm{XRB}})` in
        :math:`\\mathrm{erg\\,s^{-1}}`.
    """

    l_x_obs_erg_s: float
    l_x_xrb_expected_erg_s: float
    excess_ratio: float
    agn_threshold: float
    is_agn_dominated: bool
    lx_agn_excess_erg_s: float

    def __post_init__(self) -> None:
        _validate_positive(self.l_x_obs_erg_s, "l_x_obs_erg_s")
        _validate_positive(self.l_x_xrb_expected_erg_s, "l_x_xrb_expected_erg_s")
        _validate_positive(self.excess_ratio, "excess_ratio")
        _validate_positive(self.agn_threshold, "agn_threshold")
        if not isinstance(self.is_agn_dominated, bool):
            raise ValueError(f"is_agn_dominated must be a bool, got {type(self.is_agn_dominated).__name__}")
        _validate_non_negative(self.lx_agn_excess_erg_s, "lx_agn_excess_erg_s")


def lehmer10_galaxy_lx_erg_s(
    m_star_msun: float,
    sfr_msun_yr: float,
    *,
    alpha_lmxb: float = LEHMER10_ALPHA_LMXB_ERG_S_PER_MSUN,
    beta_hmxb: float = LEHMER10_BETA_HMXB_ERG_S_PER_SFR,
) -> float:
    """Compute local 2–10 keV galaxy XRB luminosity (Lehmer et al. 2010).

    Evaluates Lehmer et al. (2010, ApJ, 724, 559, Eq. 3 & Table 4):

    .. math::

        L_{2\\text{--}10}^{\\mathrm{gal}}
        = \\alpha M_\\star + \\beta\\,\\mathrm{SFR}

    where :math:`\\alpha = 9.05 \\times 10^{28}\\,\\mathrm{erg\\,s^{-1}}\\,M_\\odot^{-1}`
    traces low-mass X-ray binaries (LMXBs) and
    :math:`\\beta = 1.62 \\times 10^{39}\\,\\mathrm{erg\\,s^{-1}}\\,
    (M_\\odot\\,\\mathrm{yr}^{-1})^{-1}` traces high-mass X-ray binaries (HMXBs).

    Parameters
    ----------
    m_star_msun : float
        Galaxy stellar mass in :math:`M_\\odot` (finite, non-negative).
    sfr_msun_yr : float
        Galaxy star-formation rate in :math:`M_\\odot\\,\\mathrm{yr}^{-1}`
        (finite, non-negative). At least one of ``m_star_msun`` or
        ``sfr_msun_yr`` must be strictly positive.
    alpha_lmxb : float, optional
        LMXB 2–10 keV scaling coefficient in
        :math:`\\mathrm{erg\\,s^{-1}}\\,M_\\odot^{-1}` (default ``9.05e28``).
    beta_hmxb : float, optional
        HMXB 2–10 keV scaling coefficient in
        :math:`\\mathrm{erg\\,s^{-1}}\\,(M_\\odot\\,\\mathrm{yr}^{-1})^{-1}`
        (default ``1.62e39``).

    Returns
    -------
    float
        Combined 2–10 keV LMXB + HMXB galaxy luminosity in
        :math:`\\mathrm{erg\\,s^{-1}}`.
    """
    m_star = _validate_non_negative(m_star_msun, "m_star_msun")
    sfr = _validate_non_negative(sfr_msun_yr, "sfr_msun_yr")
    if m_star == 0.0 and sfr == 0.0:
        raise ValueError("at least one of m_star_msun or sfr_msun_yr must be strictly positive")
    alpha = _validate_positive(alpha_lmxb, "alpha_lmxb")
    beta = _validate_positive(beta_hmxb, "beta_hmxb")

    out = (alpha * m_star) + (beta * sfr)
    if not math.isfinite(out):
        raise ValueError(
            f"Lehmer (2010) XRB luminosity overflowed for m_star_msun={m_star_msun!r}, sfr_msun_yr={sfr_msun_yr!r}"
        )
    return out


def lehmer16_xrb_lx_z_erg_s(
    m_star_msun: float,
    sfr_msun_yr: float,
    redshift: float = 0.0,
    *,
    alpha0: float = LEHMER16_ALPHA0_ERG_S_PER_MSUN,
    gamma_z: float = LEHMER16_GAMMA_Z,
    beta0: float = LEHMER16_BETA0_ERG_S_PER_SFR,
    delta_z: float = LEHMER16_DELTA_Z,
) -> float:
    """Compute redshift-evolving 2–10 keV XRB luminosity (Lehmer et al. 2016).

    Evaluates Lehmer et al. (2016, ApJ, 825, 7, Table 4):

    .. math::

        L_{2\\text{--}10}^{\\mathrm{XRB}}(z)
        = \\alpha_0 (1 + z)^{\\gamma} M_\\star
        + \\beta_0 (1 + z)^{\\delta} \\mathrm{SFR}

    with default parameters
    :math:`\\alpha_0 = 10^{29.37}\\,\\mathrm{erg\\,s^{-1}}\\,M_\\odot^{-1}`,
    :math:`\\gamma = 2.03`,
    :math:`\\beta_0 = 10^{39.28}\\,\\mathrm{erg\\,s^{-1}}\\,
    (M_\\odot\\,\\mathrm{yr}^{-1})^{-1}`, and :math:`\\delta = 1.31`.

    Parameters
    ----------
    m_star_msun : float
        Galaxy stellar mass in :math:`M_\\odot` (finite, non-negative).
    sfr_msun_yr : float
        Galaxy star-formation rate in :math:`M_\\odot\\,\\mathrm{yr}^{-1}`
        (finite, non-negative). At least one of ``m_star_msun`` or
        ``sfr_msun_yr`` must be strictly positive.
    redshift : float, optional
        Cosmological redshift :math:`z \\ge 0` (default ``0.0``).
    alpha0 : float, optional
        :math:`z = 0` LMXB normalization in
        :math:`\\mathrm{erg\\,s^{-1}}\\,M_\\odot^{-1}` (default ``10**29.37``).
    gamma_z : float, optional
        LMXB redshift evolution power-law exponent (default ``2.03``).
    beta0 : float, optional
        :math:`z = 0` HMXB normalization in
        :math:`\\mathrm{erg\\,s^{-1}}\\,(M_\\odot\\,\\mathrm{yr}^{-1})^{-1}`
        (default ``10**39.28``).
    delta_z : float, optional
        HMXB redshift evolution power-law exponent (default ``1.31``).

    Returns
    -------
    float
        Total 2–10 keV XRB luminosity at redshift :math:`z` in
        :math:`\\mathrm{erg\\,s^{-1}}`.
    """
    m_star = _validate_non_negative(m_star_msun, "m_star_msun")
    sfr = _validate_non_negative(sfr_msun_yr, "sfr_msun_yr")
    if m_star == 0.0 and sfr == 0.0:
        raise ValueError("at least one of m_star_msun or sfr_msun_yr must be strictly positive")
    z = _validate_non_negative(redshift, "redshift")
    a0 = _validate_positive(alpha0, "alpha0")
    g_z = _require_finite_float(gamma_z, "gamma_z")
    b0 = _validate_positive(beta0, "beta0")
    d_z = _require_finite_float(delta_z, "delta_z")

    one_plus_z = 1.0 + z
    lmxb_z_factor = _pow_checked(one_plus_z, g_z, "(1 + z)**gamma_z")
    hmxb_z_factor = _pow_checked(one_plus_z, d_z, "(1 + z)**delta_z")

    lx_lmxb = a0 * lmxb_z_factor * m_star
    lx_hmxb = b0 * hmxb_z_factor * sfr
    out = lx_lmxb + lx_hmxb
    if not math.isfinite(out):
        raise ValueError(
            "Lehmer (2016) XRB luminosity overflowed for "
            f"m_star_msun={m_star_msun!r}, sfr_msun_yr={sfr_msun_yr!r}, "
            f"redshift={redshift!r}"
        )
    return out


def mineo12_hmxb_lx_erg_s(
    sfr_msun_yr: float,
    *,
    coeff_erg_s_per_sfr: float = MINEO12_HMXB_LX_PER_SFR_ERG_S,
) -> float:
    """Compute 0.5–8 keV HMXB luminosity from SFR (Mineo et al. 2012).

    Evaluates Mineo, Gilfanov & Sunyaev (2012, MNRAS, 419, 2095, Eq. 22;
    see also Grimm, Gilfanov & Sunyaev 2003):

    .. math::

        L_{0.5\\text{--}8}^{\\mathrm{HMXB}}
        = 2.61 \\times 10^{39}
          \\left(\\frac{\\mathrm{SFR}}{M_\\odot\\,\\mathrm{yr}^{-1}}\\right)
          \\,\\mathrm{erg\\,s^{-1}}

    Parameters
    ----------
    sfr_msun_yr : float
        Galaxy star-formation rate in :math:`M_\\odot\\,\\mathrm{yr}^{-1}`
        (finite, non-negative).
    coeff_erg_s_per_sfr : float, optional
        HMXB 0.5–8 keV luminosity per unit SFR in
        :math:`\\mathrm{erg\\,s^{-1}}\\,(M_\\odot\\,\\mathrm{yr}^{-1})^{-1}`
        (default ``2.61e39``).

    Returns
    -------
    float
        Collective 0.5–8 keV HMXB luminosity in :math:`\\mathrm{erg\\,s^{-1}}`.
    """
    sfr = _validate_non_negative(sfr_msun_yr, "sfr_msun_yr")
    coeff = _validate_positive(coeff_erg_s_per_sfr, "coeff_erg_s_per_sfr")

    out = coeff * sfr
    if not math.isfinite(out):
        raise ValueError(f"Mineo (2012) HMXB luminosity overflowed for sfr_msun_yr={sfr_msun_yr!r}")
    return out


def hmxb_metallicity_boost_factor(
    z_solar: float,
    *,
    slope_gamma: float = HMXB_METALLICITY_SLOPE_GAMMA,
) -> float:
    """Compute empirical low-metallicity HMXB/ULX luminosity boost factor.

    Evaluates the power-law metallicity scaling of :math:`L_X / \\mathrm{SFR}`:

    .. math::

        f_Z = \\left(\\frac{Z}{Z_\\odot}\\right)^{\\gamma}

    motivated by Basu-Zych et al. (2013), Douna et al. (2015), and
    Lehmer et al. (2021). With the default negative slope
    :math:`\\gamma = -0.6`, the boost factor equals ``1.0`` identically at
    solar metallicity (:math:`Z / Z_\\odot = 1`) and increases toward low
    metallicities due to weaker stellar winds and heavier compact remnants.

    Parameters
    ----------
    z_solar : float
        Metallicity relative to solar :math:`Z / Z_\\odot` (strictly positive).
    slope_gamma : float, optional
        Power-law metallicity slope :math:`\\gamma` (default ``-0.6``).

    Returns
    -------
    float
        Dimensionless HMXB/ULX luminosity boost factor.
    """
    z_rel = _validate_positive(z_solar, "z_solar")
    gamma = _require_finite_float(slope_gamma, "slope_gamma")
    return _pow_checked(z_rel, gamma, "hmxb_metallicity_boost_factor")


def hmxb_xlf_cumulative_count(
    l_min_erg_s: float,
    sfr_msun_yr: float,
    *,
    norm_a: float = MINEO12_XLF_NORM_A,
    slope_gamma: float = MINEO12_XLF_SLOPE_GAMMA,
    l_cut_erg_s: float = MINEO12_XLF_L_CUT_ERG_S,
    l_pivot_erg_s: float = MINEO12_XLF_L_PIVOT_ERG_S,
) -> float:
    """Compute cumulative HMXB XLF source count :math:`N(> L_{\\min})`.

    Integrates the Mineo, Gilfanov & Sunyaev (2012, MNRAS, 419, 2095, Eq. 18 &
    Table 3; see also Grimm et al. 2003; Lehmer et al. 2019) differential HMXB
    X-ray luminosity function
    :math:`dN / d(L / L_0) = A\\,\\mathrm{SFR}\\,(L / L_0)^{-\\gamma}`
    from :math:`L_{\\min}` to the high-luminosity cutoff :math:`L_{\\mathrm{cut}}`:

    .. math::

        N(> L_{\\min})
        = \\mathrm{SFR} \\frac{A}{\\gamma - 1}
          \\left[
              \\left(\\frac{L_{\\min}}{L_0}\\right)^{1 - \\gamma}
              - \\left(\\frac{L_{\\mathrm{cut}}}{L_0}\\right)^{1 - \\gamma}
          \\right]

    for :math:`0 < L_{\\min} < L_{\\mathrm{cut}}`, and ``0.0`` for
    :math:`L_{\\min} \\ge L_{\\mathrm{cut}}`.

    Parameters
    ----------
    l_min_erg_s : float
        Minimum X-ray luminosity threshold :math:`L_{\\min}` in
        :math:`\\mathrm{erg\\,s^{-1}}` (strictly positive).
    sfr_msun_yr : float
        Galaxy star-formation rate in :math:`M_\\odot\\,\\mathrm{yr}^{-1}`
        (finite, non-negative).
    norm_a : float, optional
        XLF normalization :math:`A` in :math:`(M_\\odot\\,\\mathrm{yr}^{-1})^{-1}`
        (default ``1.49``).
    slope_gamma : float, optional
        Differential XLF power-law slope :math:`\\gamma > 1` (default ``1.58``).
    l_cut_erg_s : float, optional
        High-luminosity cutoff :math:`L_{\\mathrm{cut}}` in
        :math:`\\mathrm{erg\\,s^{-1}}` (default ``1.0e40``).
    l_pivot_erg_s : float, optional
        Pivot luminosity :math:`L_0` in :math:`\\mathrm{erg\\,s^{-1}}`
        (default ``1.0e38``).

    Returns
    -------
    float
        Expected number of HMXBs with luminosity exceeding ``l_min_erg_s``.
    """
    l_min = _validate_positive(l_min_erg_s, "l_min_erg_s")
    sfr = _validate_non_negative(sfr_msun_yr, "sfr_msun_yr")
    a_val = _validate_positive(norm_a, "norm_a")
    gamma = _require_finite_float(slope_gamma, "slope_gamma")
    if gamma <= 1.0:
        raise ValueError(f"slope_gamma must be strictly greater than 1.0, got {slope_gamma!r}")
    l_cut = _validate_positive(l_cut_erg_s, "l_cut_erg_s")
    l_pivot = _validate_positive(l_pivot_erg_s, "l_pivot_erg_s")

    if l_min >= l_cut or sfr == 0.0:
        return 0.0

    exponent = 1.0 - gamma
    term_min = _pow_checked(l_min / l_pivot, exponent, "(l_min / l_pivot)**(1 - gamma)")
    term_cut = _pow_checked(l_cut / l_pivot, exponent, "(l_cut / l_pivot)**(1 - gamma)")
    out = sfr * (a_val / (gamma - 1.0)) * (term_min - term_cut)
    if not math.isfinite(out):
        raise ValueError(
            f"HMXB XLF cumulative count overflowed for l_min_erg_s={l_min_erg_s!r}, sfr_msun_yr={sfr_msun_yr!r}"
        )
    return out


def agn_xray_excess_ratio(
    l_x_obs_erg_s: float,
    l_x_xrb_expected_erg_s: float,
    *,
    agn_threshold: float = AGN_XRAY_EXCESS_THRESHOLD,
) -> tuple[float, bool]:
    """Evaluate observed-to-expected XRB luminosity ratio and AGN dominance flag.

    Compares an observed galaxy X-ray luminosity :math:`L_{X,\\mathrm{obs}}`
    against the expected stellar XRB contribution :math:`L_{X,\\mathrm{XRB}}`.
    Sources with :math:`L_{X,\\mathrm{obs}} / L_{X,\\mathrm{XRB}} \\ge 3.0`
    are flagged as AGN-dominated following Lehmer et al. (2010) and
    Luo et al. (2017).

    Parameters
    ----------
    l_x_obs_erg_s : float
        Observed X-ray luminosity in :math:`\\mathrm{erg\\,s^{-1}}`
        (strictly positive).
    l_x_xrb_expected_erg_s : float
        Expected stellar XRB luminosity in :math:`\\mathrm{erg\\,s^{-1}}`
        (strictly positive).
    agn_threshold : float, optional
        Ratio threshold for AGN dominance (default ``3.0``, strictly positive).

    Returns
    -------
    tuple[float, bool]
        ``(excess_ratio, is_agn_dominated)`` where
        ``excess_ratio = l_x_obs_erg_s / l_x_xrb_expected_erg_s`` and
        ``is_agn_dominated = excess_ratio >= agn_threshold``.
    """
    l_obs = _validate_positive(l_x_obs_erg_s, "l_x_obs_erg_s")
    l_xrb = _validate_positive(l_x_xrb_expected_erg_s, "l_x_xrb_expected_erg_s")
    threshold = _validate_positive(agn_threshold, "agn_threshold")

    ratio = l_obs / l_xrb
    if not math.isfinite(ratio):
        raise ValueError(
            "AGN X-ray excess ratio overflowed for "
            f"l_x_obs_erg_s={l_x_obs_erg_s!r}, "
            f"l_x_xrb_expected_erg_s={l_x_xrb_expected_erg_s!r}"
        )
    return ratio, ratio >= threshold


def classify_agn_xray_excess(
    l_x_obs_erg_s: float,
    l_x_xrb_expected_erg_s: float,
    *,
    agn_threshold: float = AGN_XRAY_EXCESS_THRESHOLD,
) -> AGNXRayExcess:
    """Return a structured :class:`AGNXRayExcess` diagnostic for a galaxy.

    Parameters
    ----------
    l_x_obs_erg_s : float
        Observed X-ray luminosity in :math:`\\mathrm{erg\\,s^{-1}}`.
    l_x_xrb_expected_erg_s : float
        Expected XRB luminosity in :math:`\\mathrm{erg\\,s^{-1}}`.
    agn_threshold : float, optional
        Ratio threshold for AGN dominance (default ``3.0``).

    Returns
    -------
    AGNXRayExcess
        Frozen dataclass containing the ratio, AGN flag, and excess luminosity.
    """
    ratio, is_agn = agn_xray_excess_ratio(
        l_x_obs_erg_s,
        l_x_xrb_expected_erg_s,
        agn_threshold=agn_threshold,
    )
    l_obs = float(l_x_obs_erg_s)
    l_xrb = float(l_x_xrb_expected_erg_s)
    return AGNXRayExcess(
        l_x_obs_erg_s=l_obs,
        l_x_xrb_expected_erg_s=l_xrb,
        excess_ratio=ratio,
        agn_threshold=float(agn_threshold),
        is_agn_dominated=is_agn,
        lx_agn_excess_erg_s=max(0.0, l_obs - l_xrb),
    )


def galaxy_xrb_budget(
    m_star_msun: float,
    sfr_msun_yr: float,
    redshift: float = 0.0,
    z_solar: float = 1.0,
    *,
    alpha0: float = LEHMER16_ALPHA0_ERG_S_PER_MSUN,
    gamma_z: float = LEHMER16_GAMMA_Z,
    beta0: float = LEHMER16_BETA0_ERG_S_PER_SFR,
    delta_z: float = LEHMER16_DELTA_Z,
    metallicity_slope: float = HMXB_METALLICITY_SLOPE_GAMMA,
) -> GalaxyXRBBudget:
    """Compute a decomposed LMXB + metallicity-boosted HMXB 2–10 keV budget.

    Combines the Lehmer et al. (2016) redshift-evolving 2–10 keV XRB scaling
    with the empirical low-metallicity HMXB boost factor
    :math:`(Z / Z_\\odot)^{\\gamma_Z}` (Basu-Zych et al. 2013; Douna et al.
    2015; Lehmer et al. 2021). At solar metallicity (``z_solar = 1.0``),
    ``lx_total_erg_s`` matches :func:`lehmer16_xrb_lx_z_erg_s` exactly.

    Parameters
    ----------
    m_star_msun : float
        Galaxy stellar mass in :math:`M_\\odot` (finite, non-negative).
    sfr_msun_yr : float
        Galaxy star-formation rate in :math:`M_\\odot\\,\\mathrm{yr}^{-1}`
        (finite, non-negative). At least one of ``m_star_msun`` or
        ``sfr_msun_yr`` must be strictly positive.
    redshift : float, optional
        Cosmological redshift :math:`z \\ge 0` (default ``0.0``).
    z_solar : float, optional
        Metallicity relative to solar :math:`Z / Z_\\odot > 0` (default ``1.0``).
    alpha0 : float, optional
        :math:`z = 0` LMXB normalization (default ``10**29.37``).
    gamma_z : float, optional
        LMXB redshift evolution exponent (default ``2.03``).
    beta0 : float, optional
        :math:`z = 0` HMXB normalization (default ``10**39.28``).
    delta_z : float, optional
        HMXB redshift evolution exponent (default ``1.31``).
    metallicity_slope : float, optional
        HMXB metallicity boost power-law slope (default ``-0.6``).

    Returns
    -------
    GalaxyXRBBudget
        Frozen dataclass with decomposed LMXB, HMXB, and total luminosities.
    """
    m_star = _validate_non_negative(m_star_msun, "m_star_msun")
    sfr = _validate_non_negative(sfr_msun_yr, "sfr_msun_yr")
    if m_star == 0.0 and sfr == 0.0:
        raise ValueError("at least one of m_star_msun or sfr_msun_yr must be strictly positive")
    z = _validate_non_negative(redshift, "redshift")
    z_rel = _validate_positive(z_solar, "z_solar")
    a0 = _validate_positive(alpha0, "alpha0")
    g_z = _require_finite_float(gamma_z, "gamma_z")
    b0 = _validate_positive(beta0, "beta0")
    d_z = _require_finite_float(delta_z, "delta_z")

    boost = hmxb_metallicity_boost_factor(z_rel, slope_gamma=metallicity_slope)
    one_plus_z = 1.0 + z
    lx_lmxb = a0 * _pow_checked(one_plus_z, g_z, "(1 + z)**gamma_z") * m_star
    lx_hmxb = b0 * _pow_checked(one_plus_z, d_z, "(1 + z)**delta_z") * sfr * boost
    lx_total = lx_lmxb + lx_hmxb
    if not math.isfinite(lx_total):
        raise ValueError(
            "Galaxy XRB budget overflowed for "
            f"m_star_msun={m_star_msun!r}, sfr_msun_yr={sfr_msun_yr!r}, "
            f"redshift={redshift!r}, z_solar={z_solar!r}"
        )
    hmxb_frac = lx_hmxb / lx_total
    return GalaxyXRBBudget(
        m_star_msun=m_star,
        sfr_msun_yr=sfr,
        redshift=z,
        z_solar=z_rel,
        lx_lmxb_erg_s=lx_lmxb,
        lx_hmxb_erg_s=lx_hmxb,
        lx_total_erg_s=lx_total,
        hmxb_fraction=hmxb_frac,
        metallicity_boost=boost,
    )
