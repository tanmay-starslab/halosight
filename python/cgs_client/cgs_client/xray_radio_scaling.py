"""Pure-Python X-ray/radio galaxy scaling relations & Black Hole Fundamental Plane.

Zero-dependency, offline utilities implementing canonical extragalactic X-ray
and radio star-formation-rate (SFR) calibrations, the Fundamental Plane of
black hole activity, and the hard X-ray AGN bolometric correction:

- Mineo, Gilfanov & Sunyaev (2012) high-mass X-ray binary (HMXB) 0.5–8 keV
  luminosity–SFR relation.
- Lehmer et al. (2010) combined 2–10 keV low-mass + high-mass X-ray binary
  (LMXB + HMXB) luminosity scaling with stellar mass and SFR.
- Bell (2003) 1.4 GHz radio continuum SFR calibration with low-luminosity
  non-thermal radio suppression correction, continuous at
  :math:`L_c = 6.4 \\times 10^{21}\\,\\mathrm{W\\,Hz^{-1}}`.
- Merloni, Heinz & di Matteo (2003) Fundamental Plane of black hole activity
  relating 5 GHz core radio luminosity, 2–10 keV X-ray luminosity, and black
  hole mass.
- Marconi et al. (2004) luminosity-dependent hard X-ray (2–10 keV) AGN
  bolometric correction.

References
----------
- Mineo, S., Gilfanov, M., & Sunyaev, R. (2012), MNRAS, 419, 2095, Eq. 39
  (HMXB 0.5–8 keV luminosity per unit SFR).
- Lehmer, B. D., Alexander, D. M., Bauer, F. E., et al. (2010), ApJ, 724, 559,
  Eq. 3 & Table 4 (2–10 keV LMXB + HMXB galaxy X-ray scaling).
- Bell, E. F. (2003), ApJ, 586, 794, Eq. 6
  (1.4 GHz radio luminosity SFR calibration).
- Merloni, A., Heinz, S., & di Matteo, T. (2003), MNRAS, 345, 1057, Eq. 15
  (Fundamental Plane of black hole activity).
- Marconi, A., Risaliti, G., Gilli, R., et al. (2004), MNRAS, 351, 169, Eq. 21
  (2–10 keV AGN bolometric correction).
"""

from __future__ import annotations

import math
import numbers
from typing import Any

__all__ = [
    "BELL03_LC_W_HZ",
    "BELL03_LINEAR_COEFF_MSUN_YR_PER_W_HZ",
    "BELL03_LOW_L_EXPONENT",
    "BELL03_LOW_L_FLOOR",
    "BELL03_LOW_L_SLOPE_WEIGHT",
    "LEHMER10_ALPHA_ERG_S_PER_MSUN",
    "LEHMER10_BETA_ERG_S_PER_SFR",
    "MARCONI04_C0",
    "MARCONI04_C1",
    "MARCONI04_C2",
    "MARCONI04_C3",
    "MARCONI04_LOG10_L_PIVOT_LSUN",
    "MERLONI03_FP_INTERCEPT",
    "MERLONI03_FP_XI_M",
    "MERLONI03_FP_XI_X",
    "MINEO12_HMXB_LX_PER_SFR_ERG_S",
    "bell03_radio_1p4ghz_sfr_msun_yr",
    "lehmer10_xrb_lx_erg_s",
    "marconi04_xray_bolometric_correction",
    "merloni03_bh_fundamental_plane_l5ghz_erg_s",
    "mineo12_hmxb_lx_erg_s",
]

#: Mineo, Gilfanov & Sunyaev (2012) HMXB 0.5–8 keV luminosity per unit SFR
#: [erg s^-1 (M_sun yr^-1)^-1].
MINEO12_HMXB_LX_PER_SFR_ERG_S: float = 2.61e39

#: Lehmer et al. (2010) LMXB 2–10 keV coefficient alpha [erg s^-1 M_sun^-1].
LEHMER10_ALPHA_ERG_S_PER_MSUN: float = 9.05e28

#: Lehmer et al. (2010) HMXB 2–10 keV coefficient beta
#: [erg s^-1 (M_sun yr^-1)^-1].
LEHMER10_BETA_ERG_S_PER_SFR: float = 1.62e39

#: Bell (2003, Eq. 6) critical 1.4 GHz radio spectral luminosity L_c [W Hz^-1].
BELL03_LC_W_HZ: float = 6.4e21

#: Bell (2003, Eq. 6) linear-regime 1.4 GHz SFR coefficient
#: [M_sun yr^-1 (W Hz^-1)^-1].
BELL03_LINEAR_COEFF_MSUN_YR_PER_W_HZ: float = 5.52e-22

#: Bell (2003, Eq. 6) low-luminosity denominator floor constant.
BELL03_LOW_L_FLOOR: float = 0.1

#: Bell (2003, Eq. 6) low-luminosity denominator power-law weight.
BELL03_LOW_L_SLOPE_WEIGHT: float = 0.9

#: Bell (2003, Eq. 6) low-luminosity denominator power-law exponent.
BELL03_LOW_L_EXPONENT: float = 0.3

#: Merloni, Heinz & di Matteo (2003, Eq. 15) X-ray luminosity slope xi_X.
MERLONI03_FP_XI_X: float = 0.60

#: Merloni, Heinz & di Matteo (2003, Eq. 15) black hole mass slope xi_M.
MERLONI03_FP_XI_M: float = 0.78

#: Merloni, Heinz & di Matteo (2003, Eq. 15) Fundamental Plane zero-point.
MERLONI03_FP_INTERCEPT: float = 7.33

#: Marconi et al. (2004, Eq. 21) pivot log10(L_bol / L_sun).
MARCONI04_LOG10_L_PIVOT_LSUN: float = 12.0

#: Marconi et al. (2004, Eq. 21) polynomial coefficients for log10(L_bol / L_2-10).
MARCONI04_C0: float = 1.54
MARCONI04_C1: float = 0.24
MARCONI04_C2: float = 0.012
MARCONI04_C3: float = -0.0015


def _is_bool_like(value: Any) -> bool:
    return isinstance(value, bool) or type(value).__name__ == "bool_"


def _require_finite_float(value: Any, name: str) -> float:
    if _is_bool_like(value) or not isinstance(value, numbers.Real):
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


def _pow10_checked(log10_value: float, quantity: str) -> float:
    try:
        out = math.pow(10.0, log10_value)
    except OverflowError as exc:
        raise ValueError(
            f"{quantity} overflows IEEE-754 float64 (log10={log10_value!r})"
        ) from exc
    if not math.isfinite(out):
        raise ValueError(f"{quantity} is non-finite (log10={log10_value!r})")
    return out


def mineo12_hmxb_lx_erg_s(sfr_msun_yr: float) -> float:
    """Compute 0.5–8 keV HMXB X-ray luminosity from SFR (Mineo et al. 2012).

    Evaluates Mineo, Gilfanov & Sunyaev (2012, MNRAS, 419, 2095, Eq. 39):

    .. math::

        L_{0.5\\text{--}8\\,\\mathrm{keV}}^{\\mathrm{HMXB}}
        = 2.61 \\times 10^{39}
          \\left(\\frac{\\mathrm{SFR}}{M_\\odot\\,\\mathrm{yr}^{-1}}\\right)
          \\,\\mathrm{erg\\,s^{-1}}

    Parameters
    ----------
    sfr_msun_yr : float
        Galaxy star formation rate in :math:`M_\\odot\\,\\mathrm{yr}^{-1}`
        (must be finite and non-negative).

    Returns
    -------
    float
        Collective HMXB 0.5–8 keV luminosity in :math:`\\mathrm{erg\\,s^{-1}}`.
    """
    sfr = _validate_non_negative(sfr_msun_yr, "sfr_msun_yr")
    out = MINEO12_HMXB_LX_PER_SFR_ERG_S * sfr
    if not math.isfinite(out):
        raise ValueError(f"HMXB luminosity overflowed for sfr_msun_yr={sfr_msun_yr!r}")
    return out


def lehmer10_xrb_lx_erg_s(m_star_msun: float, sfr_msun_yr: float) -> float:
    """Compute combined 2–10 keV LMXB + HMXB X-ray luminosity (Lehmer et al. 2010).

    Evaluates Lehmer et al. (2010, ApJ, 724, 559, Eq. 3 & Table 4):

    .. math::

        L_{2\\text{--}10\\,\\mathrm{keV}}^{\\mathrm{gal}}
        = \\alpha M_* + \\beta\\,\\mathrm{SFR}

    with :math:`\\alpha = 9.05 \\times 10^{28}\\,\\mathrm{erg\\,s^{-1}}\\,M_\\odot^{-1}`
    and :math:`\\beta = 1.62 \\times 10^{39}\\,\\mathrm{erg\\,s^{-1}}\\,
    (M_\\odot\\,\\mathrm{yr}^{-1})^{-1}`.

    Parameters
    ----------
    m_star_msun : float
        Galaxy stellar mass in :math:`M_\\odot` (must be finite and non-negative).
    sfr_msun_yr : float
        Galaxy star formation rate in :math:`M_\\odot\\,\\mathrm{yr}^{-1}`
        (must be finite and non-negative).

    Returns
    -------
    float
        Total 2–10 keV X-ray binary luminosity in :math:`\\mathrm{erg\\,s^{-1}}`.
    """
    m_star = _validate_non_negative(m_star_msun, "m_star_msun")
    sfr = _validate_non_negative(sfr_msun_yr, "sfr_msun_yr")
    out = (LEHMER10_ALPHA_ERG_S_PER_MSUN * m_star) + (LEHMER10_BETA_ERG_S_PER_SFR * sfr)
    if not math.isfinite(out):
        raise ValueError(
            "XRB luminosity overflowed for "
            f"m_star_msun={m_star_msun!r}, sfr_msun_yr={sfr_msun_yr!r}"
        )
    return out


def bell03_radio_1p4ghz_sfr_msun_yr(l_1p4ghz_w_hz: float) -> float:
    """Estimate SFR from 1.4 GHz radio spectral luminosity (Bell 2003, Eq. 6).

    Evaluates the two-regime calibration of Bell (2003, ApJ, 586, 794, Eq. 6):

    .. math::

        \\mathrm{SFR} =
        \\begin{cases}
            5.52 \\times 10^{-22}\\,L_{1.4\\,\\mathrm{GHz}},
                & L_{1.4\\,\\mathrm{GHz}} > L_c, \\\\
            \\dfrac{5.52 \\times 10^{-22}\\,L_{1.4\\,\\mathrm{GHz}}}
                   {0.1 + 0.9\\,(L_{1.4\\,\\mathrm{GHz}} / L_c)^{0.3}},
                & L_{1.4\\,\\mathrm{GHz}} \\le L_c,
        \\end{cases}

    where :math:`L_c = 6.4 \\times 10^{21}\\,\\mathrm{W\\,Hz^{-1}}`. Both
    branches evaluate identically to :math:`5.52 \\times 10^{-22} L_c` at
    :math:`L_{1.4\\,\\mathrm{GHz}} = L_c`, ensuring exact continuity.

    Parameters
    ----------
    l_1p4ghz_w_hz : float
        Monochromatic 1.4 GHz radio luminosity in :math:`\\mathrm{W\\,Hz^{-1}}`
        (must be finite and non-negative).

    Returns
    -------
    float
        Estimated star formation rate in :math:`M_\\odot\\,\\mathrm{yr}^{-1}`.
    """
    l_radio = _validate_non_negative(l_1p4ghz_w_hz, "l_1p4ghz_w_hz")
    if l_radio == 0.0:
        return 0.0
    linear_sfr = BELL03_LINEAR_COEFF_MSUN_YR_PER_W_HZ * l_radio
    if l_radio > BELL03_LC_W_HZ:
        return linear_sfr
    suppression = BELL03_LOW_L_FLOOR + BELL03_LOW_L_SLOPE_WEIGHT * math.pow(
        l_radio / BELL03_LC_W_HZ, BELL03_LOW_L_EXPONENT
    )
    return linear_sfr / suppression


def merloni03_bh_fundamental_plane_l5ghz_erg_s(
    l_2_10kev_erg_s: float,
    m_bh_msun: float,
) -> float:
    """Compute 5 GHz core radio luminosity on the BH Fundamental Plane (Merloni et al. 2003).

    Evaluates Merloni, Heinz & di Matteo (2003, MNRAS, 345, 1057, Eq. 15):

    .. math::

        \\log_{10} L_R = 0.60 \\log_{10} L_X + 0.78 \\log_{10} M_{\\mathrm{BH}} + 7.33

    where :math:`L_R = \\nu L_\\nu(5\\,\\mathrm{GHz})` and
    :math:`L_X = L_{2\\text{--}10\\,\\mathrm{keV}}` are in
    :math:`\\mathrm{erg\\,s^{-1}}` and :math:`M_{\\mathrm{BH}}` is in
    :math:`M_\\odot`.

    Parameters
    ----------
    l_2_10kev_erg_s : float
        Hard X-ray (2–10 keV) luminosity in :math:`\\mathrm{erg\\,s^{-1}}`
        (must be finite and strictly positive).
    m_bh_msun : float
        Black hole mass in :math:`M_\\odot` (must be finite and strictly
        positive).

    Returns
    -------
    float
        Predicted 5 GHz core radio luminosity :math:`\\nu L_\\nu(5\\,\\mathrm{GHz})`
        in :math:`\\mathrm{erg\\,s^{-1}}`.
    """
    lx = _validate_positive(l_2_10kev_erg_s, "l_2_10kev_erg_s")
    m_bh = _validate_positive(m_bh_msun, "m_bh_msun")
    log10_lr = (
        MERLONI03_FP_XI_X * math.log10(lx)
        + MERLONI03_FP_XI_M * math.log10(m_bh)
        + MERLONI03_FP_INTERCEPT
    )
    return _pow10_checked(log10_lr, "5 GHz radio luminosity")


def marconi04_xray_bolometric_correction(l_bol_lsun: float) -> float:
    """Compute the 2–10 keV AGN bolometric correction (Marconi et al. 2004, Eq. 21).

    Evaluates Marconi et al. (2004, MNRAS, 351, 169, Eq. 21):

    .. math::

        \\log_{10}\\left(\\frac{L_{\\mathrm{bol}}}{L_{2\\text{--}10\\,\\mathrm{keV}}}\\right)
        = 1.54 + 0.24\\,\\mathcal{L} + 0.012\\,\\mathcal{L}^2 - 0.0015\\,\\mathcal{L}^3

    where :math:`\\mathcal{L} = \\log_{10}(L_{\\mathrm{bol}} / L_\\odot) - 12`.
    At :math:`L_{\\mathrm{bol}} = 10^{12}\\,L_\\odot` (:math:`\\mathcal{L} = 0`),
    this returns :math:`10^{1.54} \\approx 34.674`.

    Parameters
    ----------
    l_bol_lsun : float
        AGN bolometric luminosity in solar luminosities :math:`L_\\odot`
        (must be finite and strictly positive).

    Returns
    -------
    float
        Dimensionless hard X-ray bolometric correction factor
        :math:`L_{\\mathrm{bol}} / L_{2\\text{--}10\\,\\mathrm{keV}}`.
    """
    l_bol = _validate_positive(l_bol_lsun, "l_bol_lsun")
    ell = math.log10(l_bol) - MARCONI04_LOG10_L_PIVOT_LSUN
    log10_k_x = (
        MARCONI04_C0
        + MARCONI04_C1 * ell
        + MARCONI04_C2 * ell * ell
        + MARCONI04_C3 * ell * ell * ell
    )
    return _pow10_checked(log10_k_x, "X-ray bolometric correction")
