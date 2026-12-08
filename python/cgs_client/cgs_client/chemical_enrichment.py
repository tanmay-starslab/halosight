"""Pure-Python galactic chemical evolution and spectroscopic abundance-ratio utilities.

Zero-dependency, offline utilities for analytical galactic chemical evolution
models (closed-box and outflow-modified leaky-box), observational effective
yield diagnostics, spectroscopic bracket abundance conversions, Asplund et al.
(2009) solar oxygen metallicity scaling, and baryonic gas fractions without
requiring ``astropy`` or ``scipy``.

References
----------
- Talbot, R. J., & Arnett, W. D. (1971), ApJ, 170, 409; Searle, L., &
  Sargent, W. L. W. (1972), ApJ, 173, 25 (closed-box chemical evolution).
- Hartwick, F. D. A. (1976), ApJ, 209, 418 (outflow-modified leaky-box
  chemical evolution).
- Tinsley, B. M. (1980), Fundam. Cosm. Phys., 5, 287 (instantaneous recycling
  approximation and stellar return fraction).
- Tremonti, C. A., Heckman, T. M., Kauffmann, G., et al. (2004), ApJ, 613,
  898; Dalcanton, J. J. (2007), ApJ, 658, 941 (effective yield diagnostic of
  galactic outflows).
- Pagel, B. E. J. (2009), *Nucleosynthesis and Chemical Evolution of
  Galaxies*, 2nd ed., Cambridge University Press.
- Asplund, M., Grevesse, N., Sauval, A. J., & Scott, P. (2009), ARA&A, 47,
  481, Table 1 (solar photospheric oxygen abundance
  :math:`12 + \\log_{10}(\\mathrm{O/H})_\\odot = 8.69`).
"""

from __future__ import annotations

import math
import numbers
from typing import Any

__all__ = [
    "ASPLUND09_SOLAR_TWELVE_PLUS_LOG_OH",
    "DEFAULT_RETURN_FRACTION_R",
    "bracket_abundance_dex",
    "closed_box_metallicity",
    "effective_yield_from_obs",
    "gas_fraction",
    "leaky_box_metallicity",
    "linear_ratio_from_bracket_dex",
    "log_oh_from_metallicity_zsun",
    "metallicity_zsun_from_log_oh",
]

#: Asplund et al. (2009, Table 1) solar photospheric oxygen abundance 12 + log10(O/H)_sun.
ASPLUND09_SOLAR_TWELVE_PLUS_LOG_OH: float = 8.69

#: Default instantaneous stellar mass return fraction R (Chabrier IMF; Pagel 2009).
DEFAULT_RETURN_FRACTION_R: float = 0.4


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


def _validate_unit_interval(
    value: float,
    name: str,
    *,
    allow_zero: bool = False,
    allow_one: bool = True,
) -> float:
    out = _require_finite_float(value, name)
    low_ok = out >= 0.0 if allow_zero else out > 0.0
    high_ok = out <= 1.0 if allow_one else out < 1.0
    if not (low_ok and high_ok):
        low_br = "[" if allow_zero else "("
        high_br = "]" if allow_one else ")"
        raise ValueError(f"{name} must be in {low_br}0, 1{high_br}, got {value!r}")
    return out


def closed_box_metallicity(gas_fraction: float, true_yield_y: float) -> float:
    """Closed-box chemical evolution metallicity (Searle & Sargent 1972; Talbot & Arnett 1971).

    Under the instantaneous recycling approximation with zero inflows or
    outflows and primordial initial gas (:math:`Z_0 = 0`), the gas-phase metal
    mass fraction is

    .. math::
        Z = -y \\ln f_{\\mathrm{gas}},

    giving :math:`Z = 0` at :math:`f_{\\mathrm{gas}} = 1` and :math:`Z = y` at
    :math:`f_{\\mathrm{gas}} = e^{-1}`.

    Parameters
    ----------
    gas_fraction : float
        Baryonic gas fraction :math:`f_{\\mathrm{gas}} = M_{\\mathrm{gas}} /
        (M_{\\mathrm{gas}} + M_*) \\in (0, 1]`.
    true_yield_y : float
        True nucleosynthetic metal yield :math:`y > 0` (dimensionless mass
        fraction).

    Returns
    -------
    float
        Gas-phase metallicity :math:`Z \\ge 0` (same units as ``true_yield_y``).
    """
    f_gas = _validate_unit_interval(gas_fraction, "gas_fraction", allow_zero=False, allow_one=True)
    y_val = _validate_positive(true_yield_y, "true_yield_y")
    if f_gas == 1.0:
        return 0.0
    return -y_val * math.log(f_gas)


def leaky_box_metallicity(
    gas_fraction: float,
    true_yield_y: float,
    mass_loading_eta: float,
    *,
    return_fraction_r: float = DEFAULT_RETURN_FRACTION_R,
) -> float:
    """Outflow-modified leaky-box metallicity (Hartwick 1976; Pagel 2009).

    With galactic outflows carrying gas at the ISM metallicity at rate
    :math:`\\dot{M}_{\\mathrm{out}} = \\eta \\, \\mathrm{SFR}` and stellar
    return fraction :math:`R \\in [0, 1)`, the gas-phase metallicity is

    .. math::
        Z = -\\frac{y}{1 + \\eta / (1 - R)} \\ln f_{\\mathrm{gas}}.

    Reduces identically to :func:`closed_box_metallicity` when
    :math:`\\eta = 0`.

    Parameters
    ----------
    gas_fraction : float
        Remaining gas mass fraction relative to the initial gas reservoir,
        :math:`\\mu = M_{\\mathrm{gas}} / M_{\\mathrm{gas},0} \\in (0, 1]`
        (Hartwick 1976; Pagel 2009). Note that for :math:`\\eta > 0`, the
        retained baryonic fraction :math:`M_{\\mathrm{gas}} / (M_{\\mathrm{gas}} + M_*)`
        differs from :math:`\\mu` because outflowing gas is lost from the
        system.
    true_yield_y : float
        True nucleosynthetic metal yield :math:`y > 0`.
    mass_loading_eta : float
        Outflow mass-loading factor :math:`\\eta = \\dot{M}_{\\mathrm{out}} /
        \\mathrm{SFR} \\ge 0`.
    return_fraction_r : float, optional
        Instantaneous stellar mass return fraction :math:`R \\in [0, 1)`
        (default ``0.4``).

    Returns
    -------
    float
        Gas-phase metallicity :math:`Z \\ge 0`.
    """
    f_gas = _validate_unit_interval(gas_fraction, "gas_fraction", allow_zero=False, allow_one=True)
    y_val = _validate_positive(true_yield_y, "true_yield_y")
    eta = _validate_non_negative(mass_loading_eta, "mass_loading_eta")
    r_val = _validate_unit_interval(return_fraction_r, "return_fraction_r", allow_zero=True, allow_one=False)
    if f_gas == 1.0:
        return 0.0
    y_eff = y_val / (1.0 + eta / (1.0 - r_val))
    return -y_eff * math.log(f_gas)


def effective_yield_from_obs(metallicity_z: float, gas_fraction: float) -> float:
    """Observational effective yield diagnostic (Tremonti et al. 2004; Dalcanton 2007).

    Inverts the closed-box relation to obtain

    .. math::
        y_{\\mathrm{eff}} = \\frac{Z}{-\\ln f_{\\mathrm{gas}}}.

    For a true closed box :math:`y_{\\mathrm{eff}} = y`; metal-enriched
    outflows or pristine inflows suppress :math:`y_{\\mathrm{eff}} < y`.

    Parameters
    ----------
    metallicity_z : float
        Observed gas-phase metallicity :math:`Z \\ge 0`.
    gas_fraction : float
        Observed baryonic gas fraction :math:`f_{\\mathrm{gas}} \\in (0, 1)`.

    Returns
    -------
    float
        Effective yield :math:`y_{\\mathrm{eff}} \\ge 0` (same units as
        ``metallicity_z``).
    """
    z_val = _validate_non_negative(metallicity_z, "metallicity_z")
    f_gas = _validate_unit_interval(gas_fraction, "gas_fraction", allow_zero=False, allow_one=False)
    return z_val / (-math.log(f_gas))


def bracket_abundance_dex(ratio_obs: float, ratio_solar: float) -> float:
    """Spectroscopic bracket abundance :math:`[\\mathrm{X/Y}]` in dex.

    Evaluates the standard logarithmic abundance ratio relative to solar:

    .. math::
        [\\mathrm{X/Y}] = \\log_{10}\\!\\left(
            \\frac{(\\mathrm{X/Y})_{\\mathrm{obs}}}{(\\mathrm{X/Y})_\\odot}
        \\right).

    Parameters
    ----------
    ratio_obs : float
        Observed linear abundance ratio :math:`(\\mathrm{X/Y})_{\\mathrm{obs}} > 0`.
    ratio_solar : float
        Solar reference abundance ratio :math:`(\\mathrm{X/Y})_\\odot > 0`.

    Returns
    -------
    float
        Bracket abundance :math:`[\\mathrm{X/Y}]` in dex.
    """
    r_obs = _validate_positive(ratio_obs, "ratio_obs")
    r_sun = _validate_positive(ratio_solar, "ratio_solar")
    quotient = r_obs / r_sun
    if quotient == 0.0 or not math.isfinite(quotient):
        return math.log10(r_obs) - math.log10(r_sun)
    return math.log10(quotient)


def linear_ratio_from_bracket_dex(bracket_dex: float, ratio_solar: float) -> float:
    """Invert spectroscopic bracket abundance :math:`[\\mathrm{X/Y}]` to a linear ratio.

    Evaluates

    .. math::
        (\\mathrm{X/Y})_{\\mathrm{obs}} = (\\mathrm{X/Y})_\\odot \\times 10^{[\\mathrm{X/Y}]}.

    Parameters
    ----------
    bracket_dex : float
        Bracket abundance :math:`[\\mathrm{X/Y}]` in dex (finite real).
    ratio_solar : float
        Solar reference abundance ratio :math:`(\\mathrm{X/Y})_\\odot > 0`.

    Returns
    -------
    float
        Linear abundance ratio :math:`(\\mathrm{X/Y})_{\\mathrm{obs}} > 0`.
    """
    dex = _require_finite_float(bracket_dex, "bracket_dex")
    r_sun = _validate_positive(ratio_solar, "ratio_solar")
    if dex == 0.0:
        return r_sun
    if -300.0 <= dex <= 300.0:
        out = r_sun * math.pow(10.0, dex)
        if out > 0.0 and math.isfinite(out):
            return out
    return math.pow(10.0, dex + math.log10(r_sun))


def metallicity_zsun_from_log_oh(
    twelve_plus_log_oh: float,
    *,
    solar_twelve_plus_log_oh: float = ASPLUND09_SOLAR_TWELVE_PLUS_LOG_OH,
) -> float:
    """Convert nebular oxygen abundance :math:`12 + \\log_{10}(\\mathrm{O/H})` to :math:`Z / Z_\\odot`.

    Uses the Asplund et al. (2009) solar oxygen abundance
    :math:`12 + \\log_{10}(\\mathrm{O/H})_\\odot = 8.69` by default:

    .. math::
        Z / Z_\\odot = 10^{(12 + \\log_{10}(\\mathrm{O/H})) - (12 + \\log_{10}(\\mathrm{O/H})_\\odot)}.

    Parameters
    ----------
    twelve_plus_log_oh : float
        Gas-phase oxygen abundance :math:`12 + \\log_{10}(\\mathrm{O/H})`
        (finite real).
    solar_twelve_plus_log_oh : float, optional
        Solar reference :math:`12 + \\log_{10}(\\mathrm{O/H})_\\odot`
        (default ``8.69``, Asplund et al. 2009).

    Returns
    -------
    float
        Linear metallicity relative to solar, :math:`Z / Z_\\odot > 0`.
    """
    oh = _require_finite_float(twelve_plus_log_oh, "twelve_plus_log_oh")
    oh_sun = _require_finite_float(solar_twelve_plus_log_oh, "solar_twelve_plus_log_oh")
    return math.pow(10.0, oh - oh_sun)


def log_oh_from_metallicity_zsun(
    z_zsun: float,
    *,
    solar_twelve_plus_log_oh: float = ASPLUND09_SOLAR_TWELVE_PLUS_LOG_OH,
) -> float:
    """Convert linear metallicity :math:`Z / Z_\\odot` to :math:`12 + \\log_{10}(\\mathrm{O/H})`.

    Exact inverse of :func:`metallicity_zsun_from_log_oh`:

    .. math::
        12 + \\log_{10}(\\mathrm{O/H})
        = (12 + \\log_{10}(\\mathrm{O/H})_\\odot) + \\log_{10}(Z / Z_\\odot).

    Parameters
    ----------
    z_zsun : float
        Linear metallicity relative to solar, :math:`Z / Z_\\odot > 0`.
    solar_twelve_plus_log_oh : float, optional
        Solar reference :math:`12 + \\log_{10}(\\mathrm{O/H})_\\odot`
        (default ``8.69``, Asplund et al. 2009).

    Returns
    -------
    float
        Gas-phase oxygen abundance :math:`12 + \\log_{10}(\\mathrm{O/H})`.
    """
    z_val = _validate_positive(z_zsun, "z_zsun")
    oh_sun = _require_finite_float(solar_twelve_plus_log_oh, "solar_twelve_plus_log_oh")
    return oh_sun + math.log10(z_val)


def gas_fraction(m_gas_msun: float, m_star_msun: float) -> float:
    """Baryonic gas fraction :math:`f_{\\mathrm{gas}} = M_{\\mathrm{gas}} / (M_{\\mathrm{gas}} + M_*)`.

    Parameters
    ----------
    m_gas_msun : float
        Gas mass :math:`M_{\\mathrm{gas}}` in :math:`M_\\odot` (:math:`\\ge 0`).
    m_star_msun : float
        Stellar mass :math:`M_*` in :math:`M_\\odot` (:math:`\\ge 0`).

    Returns
    -------
    float
        Dimensionless baryonic gas fraction :math:`f_{\\mathrm{gas}} \\in [0, 1]`.

    Raises
    ------
    ValueError
        If either mass is negative, non-finite, or boolean, or if total
        baryonic mass :math:`M_{\\mathrm{gas}} + M_* = 0`.
    """
    m_gas = _validate_non_negative(m_gas_msun, "m_gas_msun")
    m_star = _validate_non_negative(m_star_msun, "m_star_msun")
    scale = max(m_gas, m_star)
    if scale == 0.0:
        raise ValueError("m_gas_msun + m_star_msun must be strictly positive, got both 0.0")
    g_scaled = m_gas / scale
    s_scaled = m_star / scale
    return g_scaled / (g_scaled + s_scaled)
