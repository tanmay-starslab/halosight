"""Pure-Python high-z Lyman-continuum (LyC) escape diagnostics.

Zero-dependency, offline utilities for interpreting rest-frame UV continuum
observations of Lyman-continuum leaking galaxies from the local universe to the
Epoch of Reionization without requiring ``astropy`` or ``scipy``:

- Picket-fence (partial-covering) ISM escape fraction model with dust
  attenuation at 912 A (Heckman et al. 2011; Chisholm et al. 2018;
  Gazagnes et al. 2020).
- Relative-to-absolute LyC escape fraction conversion and flux-ratio estimator
  from rest-frame 1500 A / 900 A flux ratios with IGM transmission correction
  (Steidel et al. 2001, 2018).
- Empirical UV continuum slope (:math:`\\beta_{\\mathrm{obs}}`) to LyC escape
  fraction calibration from the Low-z Lyman Continuum Survey (LzLCS;
  Chisholm et al. 2022, Eq. 11; Flury et al. 2022).
- Ionizing photon production efficiency :math:`\\xi_{\\mathrm{ion}}` from
  intrinsic :math:`\\mathrm{H}\\alpha` and non-ionizing UV continuum
  luminosities (Bouwens et al. 2016).
- Hydrogen Lyman-limit (912 A) photoionization optical depth
  :math:`\\tau_{912} = N_{\\mathrm{HI}}\\sigma_{912}` and ionizing emissivity
  product :math:`f_{\\mathrm{esc}}\\xi_{\\mathrm{ion}}`.

References
----------
- Steidel, C. C., Pettini, M., & Adelberger, K. L. (2001), ApJ, 546, 665
  (definition of relative and absolute LyC escape fractions from observed
  :math:`F_{1500}/F_{900}` ratios).
- Heckman, T. M., Borthakur, S., Overzier, R., et al. (2011), ApJ, 730, 5
  (picket-fence partial-covering ISM geometry for LyC escape).
- Bouwens, R. J., Smit, R., Labbe, I., et al. (2016), ApJ, 831, 176
  (ionizing photon production efficiency :math:`\\xi_{\\mathrm{ion}}` from
  :math:`\\mathrm{H}\\alpha` and UV continuum luminosity).
- Chisholm, J., Gazagnes, S., Schaerer, D., et al. (2018), A&A, 616, A30
  (H I covering fraction and dust attenuation in LyC leakers).
- Steidel, C. C., Bogosavljevic, M., Shapley, A. E., et al. (2018), ApJ, 869,
  123 (Keck Lyman Continuum Spectroscopic Survey at :math:`z \\sim 3`).
- Gazagnes, S., Chisholm, J., Schaerer, D., Verhamme, A., & Izotov, Y. (2020),
  A&A, 639, A85 (picket-fence radiative transfer with uniform dust screen).
- Flury, S. R., Jaskot, A. E., Ferguson, H. C., et al. (2022), ApJ, 930, 126
  (LzLCS strong LyC leaker classification threshold
  :math:`f_{\\mathrm{esc}} \\ge 0.05`).
- Chisholm, J., Saldana-Lopez, A., Flury, S., et al. (2022), MNRAS, 517, 5104,
  Eq. 11 (empirical :math:`\\beta_{\\mathrm{obs}}`--:math:`f_{\\mathrm{esc}}`
  relation).
"""

from __future__ import annotations

import math
from dataclasses import dataclass
from typing import Any

__all__ = [
    "CHISHOLM22_FESC_BETA_SLOPE",
    "CHISHOLM22_FESC_COEFF",
    "DEFAULT_C_HA_ERG_PER_PHOTON",
    "DEFAULT_F1500_OVER_F900_INT",
    "FLURY22_STRONG_LEAKER_FESC",
    "LLS_NHI_THRESHOLD_CM2",
    "LYMAN_LIMIT_WAVELENGTH_ANGSTROM",
    "SIGMA_HI_912_CM2",
    "LyCEscapeSummary",
    "PicketFenceResult",
    "chisholm22_lyc_fesc_from_beta",
    "f_esc_rel_from_flux_ratio",
    "ionizing_emissivity_product",
    "lyman_limit_tau_from_nhi",
    "picket_fence_diagnostics",
    "picket_fence_lyc_escape",
    "relative_to_absolute_lyc_fesc",
    "summarize_lyc_escape",
    "xi_ion_from_halpha_and_uv",
]

#: Rest-frame hydrogen Lyman-limit wavelength [Angstrom].
LYMAN_LIMIT_WAVELENGTH_ANGSTROM: float = 911.75

#: Hydrogen photoionization cross-section at the 912 A Lyman limit [cm^2]
#: (Osterbrock & Ferland 2006).
SIGMA_HI_912_CM2: float = 6.304e-18

#: Neutral hydrogen column density at tau_912 = 1 (Lyman Limit System threshold) [cm^-2].
LLS_NHI_THRESHOLD_CM2: float = 1.0 / SIGMA_HI_912_CM2

#: Canonical intrinsic non-ionizing to Lyman-continuum flux density ratio
#: (F_1500 / F_900)_int in f_nu units (Steidel et al. 2001).
DEFAULT_F1500_OVER_F900_INT: float = 3.0

#: Case B recombination H-alpha luminosity per ionizing photon [erg photon^-1]
#: at T_e = 10^4 K, n_e = 10^2 cm^-3 (Bouwens et al. 2016).
DEFAULT_C_HA_ERG_PER_PHOTON: float = 1.37e-12

#: Prefactor of the Chisholm et al. (2022, MNRAS, 517, 5104, Eq. 11)
#: UV slope to LyC escape fraction relation.
CHISHOLM22_FESC_COEFF: float = 1.3e-4

#: Exponential slope of the Chisholm et al. (2022, Eq. 11) beta-f_esc relation.
CHISHOLM22_FESC_BETA_SLOPE: float = -1.22

#: Strong LyC leaker threshold from the LzLCS (Flury et al. 2022, ApJ, 930, 126).
FLURY22_STRONG_LEAKER_FESC: float = 0.05

# Smallest normal positive IEEE-754 float64 value (~2.225e-308) without importing sys.
_MIN_POSITIVE_NORMAL_FLOAT: float = math.ldexp(1.0, -1022)


@dataclass(frozen=True)
class PicketFenceResult:
    """Breakdown of picket-fence Lyman-continuum radiative transfer.

    Attributes
    ----------
    covering_fraction : float
        Neutral-gas covering fraction :math:`C_f \\in [0, 1]`.
    tau_lyc : float
        Lyman-continuum optical depth :math:`\\tau_{\\mathrm{LyC}} \\ge 0`
        through the covered gas clouds.
    dust_attenuation_912_mag : float
        Dust attenuation :math:`A_{912} \\ge 0` in magnitudes at 912 A.
    hi_transmission : float
        Dust-free H I picket-fence transmission
        :math:`(1 - C_f) + C_f e^{-\\tau_{\\mathrm{LyC}}} \\in [0, 1]`.
    dust_transmission : float
        Uniform-screen dust transmission :math:`10^{-0.4 A_{912}} \\in [0, 1]`.
    f_esc_lyc : float
        Total absolute LyC escape fraction
        :math:`f_{\\mathrm{esc}} = 10^{-0.4 A_{912}} [(1 - C_f) + C_f e^{-\\tau_{\\mathrm{LyC}}}]`.
    """

    covering_fraction: float
    tau_lyc: float
    dust_attenuation_912_mag: float
    hi_transmission: float
    dust_transmission: float
    f_esc_lyc: float


@dataclass(frozen=True)
class LyCEscapeSummary:
    """Summary of high-redshift Lyman-continuum escape diagnostics.

    Attributes
    ----------
    f_esc_lyc : float
        Adopted absolute LyC escape fraction :math:`f_{\\mathrm{esc}} \\in [0, 1]`.
    is_strong_leaker : bool
        ``True`` if :math:`f_{\\mathrm{esc}} \\ge 0.05` (Flury et al. 2022).
    xi_ion_hz_per_erg : float | None
        Ionizing photon production efficiency :math:`\\xi_{\\mathrm{ion}}` in
        :math:`\\mathrm{Hz\\,erg^{-1}}`, or ``None`` if not computed.
    log10_xi_ion : float | None
        :math:`\\log_{10}(\\xi_{\\mathrm{ion}} / [\\mathrm{Hz\\,erg^{-1}}])`,
        or ``None`` if :math:`\\xi_{\\mathrm{ion}}` was not computed.
    f_esc_xi_ion_hz_per_erg : float | None
        Ionizing emissivity product :math:`f_{\\mathrm{esc}} \\xi_{\\mathrm{ion}}`
        in :math:`\\mathrm{Hz\\,erg^{-1}}`, or ``None`` if :math:`\\xi_{\\mathrm{ion}}`
        was not computed.
    log10_f_esc_xi_ion : float | None
        :math:`\\log_{10}(f_{\\mathrm{esc}} \\xi_{\\mathrm{ion}} / [\\mathrm{Hz\\,erg^{-1}}])`,
        or ``None`` if :math:`f_{\\mathrm{esc}} \\xi_{\\mathrm{ion}}` is unavailable
        or zero.
    uv_slope_beta : float | None
        Observed UV continuum slope :math:`\\beta_{\\mathrm{obs}}`, if supplied.
    f_esc_chisholm22 : float | None
        Empirical LyC escape fraction predicted from :math:`\\beta_{\\mathrm{obs}}`
        via Chisholm et al. (2022, Eq. 11), if :math:`\\beta_{\\mathrm{obs}}`
        was supplied.
    """

    f_esc_lyc: float
    is_strong_leaker: bool
    xi_ion_hz_per_erg: float | None = None
    log10_xi_ion: float | None = None
    f_esc_xi_ion_hz_per_erg: float | None = None
    log10_f_esc_xi_ion: float | None = None
    uv_slope_beta: float | None = None
    f_esc_chisholm22: float | None = None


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


def _validate_unit_interval(value: float, name: str) -> float:
    out = _require_finite_float(value, name)
    if out < 0.0 or out > 1.0:
        raise ValueError(f"{name} must lie in [0, 1], got {value!r}")
    return out


def _validate_half_open_unit_interval(value: float, name: str) -> float:
    out = _require_finite_float(value, name)
    if out < 0.0 or out >= 1.0:
        raise ValueError(f"{name} must lie in [0, 1), got {value!r}")
    return out


def _validate_open_closed_unit_interval(value: float, name: str) -> float:
    out = _require_finite_float(value, name)
    if out <= 0.0 or out > 1.0:
        raise ValueError(f"{name} must lie in (0, 1], got {value!r}")
    return out


def _ensure_finite_positive_result(value: float, label: str) -> float:
    if not math.isfinite(value) or value <= 0.0:
        raise ValueError(f"Computed {label} overflowed or underflowed to {value!r}")
    return value


def _dust_transmission_from_mag(a_mag: float) -> float:
    if a_mag == 0.0:
        return 1.0
    exponent = -0.4 * a_mag
    if exponent < -324.0:
        return 0.0
    return float(10.0**exponent)


def picket_fence_lyc_escape(
    covering_fraction: float,
    tau_lyc: float,
    *,
    dust_attenuation_912_mag: float = 0.0,
) -> float:
    """Compute the absolute LyC escape fraction for a picket-fence ISM geometry.

    Implements the uniform-dust-screen picket-fence radiative transfer model
    (Heckman et al. 2011; Chisholm et al. 2018; Gazagnes et al. 2020):

    .. math::
        f_{\\mathrm{esc}} = 10^{-0.4 A_{912}}
        \\left[(1 - C_f) + C_f e^{-\\tau_{\\mathrm{LyC}}}\\right]

    Parameters
    ----------
    covering_fraction : float
        Neutral hydrogen covering fraction :math:`C_f \\in [0, 1]`.
    tau_lyc : float
        Lyman-continuum optical depth :math:`\\tau_{\\mathrm{LyC}} \\ge 0`
        through the covered neutral clouds.
    dust_attenuation_912_mag : float, optional
        Dust attenuation :math:`A_{912} \\ge 0` in magnitudes at 912 A
        (default ``0.0``).

    Returns
    -------
    float
        Absolute LyC escape fraction :math:`f_{\\mathrm{esc}} \\in [0, 1]`.
        Returns exact ``1.0`` when ``covering_fraction == 0`` and
        ``dust_attenuation_912_mag == 0``, exact ``1 - covering_fraction`` for
        optically thick clouds (:math:`\\tau_{\\mathrm{LyC}} \\gg 1`) with zero
        dust, and exact ``math.exp(-tau_lyc)`` for a uniform shell
        (``covering_fraction == 1``) with zero dust.
    """
    c_f = _validate_unit_interval(covering_fraction, "covering_fraction")
    tau = _validate_non_negative(tau_lyc, "tau_lyc")
    a_912 = _validate_non_negative(dust_attenuation_912_mag, "dust_attenuation_912_mag")

    if c_f == 0.0:
        hi_trans = 1.0
    elif c_f == 1.0:
        hi_trans = math.exp(-tau)
    else:
        hi_trans = (1.0 - c_f) + c_f * math.exp(-tau)

    dust_trans = _dust_transmission_from_mag(a_912)
    f_esc = dust_trans * hi_trans
    return min(1.0, max(0.0, f_esc))


def picket_fence_diagnostics(
    covering_fraction: float,
    tau_lyc: float,
    *,
    dust_attenuation_912_mag: float = 0.0,
) -> PicketFenceResult:
    """Compute a full picket-fence LyC escape breakdown.

    Parameters
    ----------
    covering_fraction : float
        Neutral hydrogen covering fraction :math:`C_f \\in [0, 1]`.
    tau_lyc : float
        Lyman-continuum optical depth :math:`\\tau_{\\mathrm{LyC}} \\ge 0`.
    dust_attenuation_912_mag : float, optional
        Dust attenuation :math:`A_{912} \\ge 0` in magnitudes at 912 A
        (default ``0.0``).

    Returns
    -------
    PicketFenceResult
        Frozen dataclass containing the H I transmission, dust transmission,
        and combined absolute escape fraction.
    """
    c_f = _validate_unit_interval(covering_fraction, "covering_fraction")
    tau = _validate_non_negative(tau_lyc, "tau_lyc")
    a_912 = _validate_non_negative(dust_attenuation_912_mag, "dust_attenuation_912_mag")

    if c_f == 0.0:
        hi_trans = 1.0
    elif c_f == 1.0:
        hi_trans = math.exp(-tau)
    else:
        hi_trans = (1.0 - c_f) + c_f * math.exp(-tau)

    hi_trans = min(1.0, max(0.0, hi_trans))
    dust_trans = _dust_transmission_from_mag(a_912)
    f_esc = min(1.0, max(0.0, dust_trans * hi_trans))

    return PicketFenceResult(
        covering_fraction=c_f,
        tau_lyc=tau,
        dust_attenuation_912_mag=a_912,
        hi_transmission=hi_trans,
        dust_transmission=dust_trans,
        f_esc_lyc=f_esc,
    )


def relative_to_absolute_lyc_fesc(f_esc_rel: float, a_1500_mag: float) -> float:
    """Convert relative LyC escape fraction to absolute escape fraction.

    Implements the Steidel et al. (2001, ApJ, 546, 665) conversion:

    .. math::
        f_{\\mathrm{esc,abs}} = f_{\\mathrm{esc,rel}} \\cdot 10^{-0.4 A_{1500}}

    Parameters
    ----------
    f_esc_rel : float
        Relative LyC escape fraction :math:`f_{\\mathrm{esc,rel}} \\ge 0`.
    a_1500_mag : float
        Dust attenuation :math:`A_{1500} \\ge 0` at 1500 A in magnitudes.

    Returns
    -------
    float
        Absolute LyC escape fraction :math:`f_{\\mathrm{esc,abs}} \\ge 0`.
        Returns exact ``f_esc_rel`` when ``a_1500_mag == 0.0``.
    """
    f_rel = _validate_non_negative(f_esc_rel, "f_esc_rel")
    a_1500 = _validate_non_negative(a_1500_mag, "a_1500_mag")

    if a_1500 == 0.0:
        return f_rel
    if f_rel == 0.0:
        return 0.0

    dust_trans = _dust_transmission_from_mag(a_1500)
    return f_rel * dust_trans


def f_esc_rel_from_flux_ratio(
    f1500_over_f900_obs: float,
    *,
    f1500_over_f900_int: float = DEFAULT_F1500_OVER_F900_INT,
    igm_transmission_900: float = 1.0,
) -> float:
    """Compute relative LyC escape fraction from observed 1500 A / 900 A flux ratio.

    Implements Steidel et al. (2001, ApJ, 546, 665; see also Steidel et al.
    2018, ApJ, 869, 123):

    .. math::
        f_{\\mathrm{esc,rel}} =
        \\frac{(F_{1500}/F_{900})_{\\mathrm{int}}}
              {(F_{1500}/F_{900})_{\\mathrm{obs}} \\cdot T_{\\mathrm{IGM}}(900\\,\\text{\\AA})}

    Parameters
    ----------
    f1500_over_f900_obs : float
        Observed non-ionizing to Lyman-continuum flux density ratio
        :math:`(F_{1500}/F_{900})_{\\mathrm{obs}} > 0` (in :math:`f_\\nu` units).
    f1500_over_f900_int : float, optional
        Intrinsic stellar population flux density ratio
        :math:`(F_{1500}/F_{900})_{\\mathrm{int}} > 0` (default ``3.0``,
        Steidel et al. 2001).
    igm_transmission_900 : float, optional
        Mean or sightline IGM transmission at 900 A,
        :math:`T_{\\mathrm{IGM}}(900\\,\\text{\\AA}) \\in (0, 1]`
        (default ``1.0``).

    Returns
    -------
    float
        Relative LyC escape fraction :math:`f_{\\mathrm{esc,rel}} > 0`.
    """
    obs_ratio = _validate_positive(f1500_over_f900_obs, "f1500_over_f900_obs")
    int_ratio = _validate_positive(f1500_over_f900_int, "f1500_over_f900_int")
    t_igm = _validate_open_closed_unit_interval(igm_transmission_900, "igm_transmission_900")

    denom = obs_ratio * t_igm
    if not math.isfinite(denom) or denom <= 0.0:
        raise ValueError("Product f1500_over_f900_obs * igm_transmission_900 overflowed or underflowed")

    result = int_ratio / denom
    return _ensure_finite_positive_result(result, "f_esc_rel")


def chisholm22_lyc_fesc_from_beta(
    uv_slope_beta: float,
    *,
    clamp: bool = True,
) -> float:
    """Predict absolute LyC escape fraction from observed UV continuum slope.

    Implements the empirical Low-z Lyman Continuum Survey (LzLCS) calibration
    of Chisholm et al. (2022, MNRAS, 517, 5104, Eq. 11):

    .. math::
        f_{\\mathrm{esc}}^{\\mathrm{LyC}} = 1.3 \\times 10^{-4} \\cdot
        10^{-1.22\\,\\beta_{\\mathrm{obs}}}

    Bluer galaxies (:math:`\\beta_{\\mathrm{obs}} \\approx -2.5`) yield
    :math:`f_{\\mathrm{esc}} \\approx 15\\%`, whereas redder galaxies
    (:math:`\\beta_{\\mathrm{obs}} \\approx -1.5`) yield
    :math:`f_{\\mathrm{esc}} < 1\\%`.

    Parameters
    ----------
    uv_slope_beta : float
        Observed rest-frame UV continuum power-law slope
        :math:`\\beta_{\\mathrm{obs}}` where :math:`f_\\lambda \\propto \\lambda^\\beta`.
    clamp : bool, optional
        If ``True`` (default), clamp the returned escape fraction cleanly to
        ``(0, 1.0]`` (specifically ``[2.225e-308, 1.0]``). If ``False``,
        return the raw unclamped exponential value.

    Returns
    -------
    float
        Predicted LyC escape fraction :math:`f_{\\mathrm{esc}}^{\\mathrm{LyC}}`.
    """
    beta = _require_finite_float(uv_slope_beta, "uv_slope_beta")
    if not isinstance(clamp, bool):
        raise ValueError(f"clamp must be a bool, got {type(clamp).__name__}")

    log10_fesc = math.log10(CHISHOLM22_FESC_COEFF) + CHISHOLM22_FESC_BETA_SLOPE * beta

    if clamp:
        if log10_fesc >= 0.0:
            return 1.0
        if log10_fesc < -308.0:
            return _MIN_POSITIVE_NORMAL_FLOAT
        raw = float(CHISHOLM22_FESC_COEFF * (10.0 ** (CHISHOLM22_FESC_BETA_SLOPE * beta)))
        return min(1.0, max(_MIN_POSITIVE_NORMAL_FLOAT, raw))

    if log10_fesc > 308.0 or log10_fesc < -308.0:
        raise ValueError(
            f"Unclamped Chisholm+22 f_esc overflowed or underflowed for uv_slope_beta={uv_slope_beta!r}"
        )

    raw = float(CHISHOLM22_FESC_COEFF * (10.0 ** (CHISHOLM22_FESC_BETA_SLOPE * beta)))
    return _ensure_finite_positive_result(raw, "chisholm22_lyc_fesc")


def xi_ion_from_halpha_and_uv(
    l_ha_intrinsic_erg_s: float,
    l_nu_1500_erg_s_hz: float,
    *,
    f_esc_lyc: float = 0.0,
    c_ha_erg_per_photon: float = DEFAULT_C_HA_ERG_PER_PHOTON,
) -> float:
    """Compute ionizing photon production efficiency :math:`\\xi_{\\mathrm{ion}}`.

    Implements the Case B recombination estimator of Bouwens et al. (2016,
    ApJ, 831, 176):

    .. math::
        \\xi_{\\mathrm{ion}} =
        \\frac{\\dot{N}_{\\mathrm{ion}}}{L_{\\nu,1500}} =
        \\frac{L_{\\mathrm{H}\\alpha} / \\left[c_{\\mathrm{H}\\alpha}(1 - f_{\\mathrm{esc}})\\right]}
             {L_{\\nu,1500}}
        \\quad [\\mathrm{Hz\\,erg^{-1}}]

    Typical star-forming galaxies at :math:`z \\sim 2\\text{--}6` exhibit
    :math:`\\log_{10}(\\xi_{\\mathrm{ion}} / [\\mathrm{Hz\\,erg^{-1}}]) \\approx 25.2\\text{--}25.5`.

    Parameters
    ----------
    l_ha_intrinsic_erg_s : float
        Dust-corrected (intrinsic) :math:`\\mathrm{H}\\alpha` luminosity
        :math:`L_{\\mathrm{H}\\alpha} > 0` in :math:`\\mathrm{erg\\,s^{-1}}`.
    l_nu_1500_erg_s_hz : float
        Dust-corrected non-ionizing UV continuum luminosity density at 1500 A,
        :math:`L_{\\nu,1500} > 0` in :math:`\\mathrm{erg\\,s^{-1}\\,Hz^{-1}}`.
    f_esc_lyc : float, optional
        Absolute LyC escape fraction :math:`f_{\\mathrm{esc}} \\in [0, 1)`
        (default ``0.0``). Must be strictly less than ``1.0`` because no
        recombination lines are produced if 100% of ionizing photons escape.
    c_ha_erg_per_photon : float, optional
        Case B :math:`\\mathrm{H}\\alpha` luminosity produced per absorbed
        ionizing photon in :math:`\\mathrm{erg\\,photon^{-1}}` (:math:`> 0`;
        default ``1.37e-12``, Bouwens et al. 2016).

    Returns
    -------
    float
        Ionizing photon production efficiency :math:`\\xi_{\\mathrm{ion}}` in
        :math:`\\mathrm{Hz\\,erg^{-1}}`.
    """
    l_ha = _validate_positive(l_ha_intrinsic_erg_s, "l_ha_intrinsic_erg_s")
    l_nu = _validate_positive(l_nu_1500_erg_s_hz, "l_nu_1500_erg_s_hz")
    f_esc = _validate_half_open_unit_interval(f_esc_lyc, "f_esc_lyc")
    c_ha = _validate_positive(c_ha_erg_per_photon, "c_ha_erg_per_photon")

    # Compute in log-space guard or direct ratio to avoid intermediate overflow
    # when L_ha ~ 1e42 and c_ha ~ 1e-12 (N_dot_ion ~ 1e54 is well within float64).
    denom_ha = c_ha * (1.0 - f_esc)
    if not math.isfinite(denom_ha) or denom_ha <= 0.0:
        raise ValueError("Denominator c_ha_erg_per_photon * (1 - f_esc_lyc) underflowed")

    n_dot_ion = l_ha / denom_ha
    if not math.isfinite(n_dot_ion) or n_dot_ion <= 0.0:
        # Fallback via log10 to avoid unnecessary intermediate overflow
        log10_xi = (
            math.log10(l_ha) - math.log10(c_ha) - math.log10(1.0 - f_esc) - math.log10(l_nu)
        )
        if log10_xi > 308.0 or log10_xi < -308.0:
            raise ValueError("Computed xi_ion overflowed or underflowed")
        return _ensure_finite_positive_result(float(10.0**log10_xi), "xi_ion")

    xi_ion = n_dot_ion / l_nu
    return _ensure_finite_positive_result(xi_ion, "xi_ion")


def lyman_limit_tau_from_nhi(
    n_hi_cm2: float,
    *,
    sigma_912_cm2: float = SIGMA_HI_912_CM2,
) -> float:
    """Compute hydrogen Lyman-limit (912 A) photoionization optical depth.

    .. math::
        \\tau_{912} = N_{\\mathrm{HI}} \\, \\sigma_{912}

    Evaluates to exact ``1.0`` at the classic Lyman Limit System (LLS) column
    density threshold :math:`N_{\\mathrm{HI}} = 1 / \\sigma_{912} \\approx
    1.586 \\times 10^{17}\\,\\mathrm{cm}^{-2}`.

    Parameters
    ----------
    n_hi_cm2 : float
        Neutral hydrogen column density :math:`N_{\\mathrm{HI}} \\ge 0` in
        :math:`\\mathrm{cm}^{-2}`.
    sigma_912_cm2 : float, optional
        Hydrogen photoionization cross-section at 912 A in :math:`\\mathrm{cm}^2`
        (:math:`> 0`; default ``6.304e-18``).

    Returns
    -------
    float
        Dimensionless optical depth :math:`\\tau_{912} \\ge 0`.
    """
    n_hi = _validate_non_negative(n_hi_cm2, "n_hi_cm2")
    sigma = _validate_positive(sigma_912_cm2, "sigma_912_cm2")

    tau = n_hi * sigma
    if not math.isfinite(tau):
        raise ValueError(f"Computed tau_912 overflowed to {tau!r}")
    return tau


def ionizing_emissivity_product(
    f_esc_lyc: float,
    xi_ion_hz_per_erg: float,
) -> float:
    """Compute the reionization ionizing emissivity product :math:`f_{\\mathrm{esc}} \\xi_{\\mathrm{ion}}`.

    Parameters
    ----------
    f_esc_lyc : float
        Absolute LyC escape fraction :math:`f_{\\mathrm{esc}} \\in [0, 1]`.
    xi_ion_hz_per_erg : float
        Ionizing photon production efficiency :math:`\\xi_{\\mathrm{ion}} > 0`
        in :math:`\\mathrm{Hz\\,erg^{-1}}`.

    Returns
    -------
    float
        Product :math:`f_{\\mathrm{esc}} \\xi_{\\mathrm{ion}} \\ge 0` in
        :math:`\\mathrm{Hz\\,erg^{-1}}`.
    """
    f_esc = _validate_unit_interval(f_esc_lyc, "f_esc_lyc")
    xi_ion = _validate_positive(xi_ion_hz_per_erg, "xi_ion_hz_per_erg")

    product = f_esc * xi_ion
    if not math.isfinite(product):
        raise ValueError(f"Computed f_esc * xi_ion overflowed to {product!r}")
    return product


def summarize_lyc_escape(
    f_esc_lyc: float,
    *,
    l_ha_intrinsic_erg_s: float | None = None,
    l_nu_1500_erg_s_hz: float | None = None,
    uv_slope_beta: float | None = None,
    c_ha_erg_per_photon: float = DEFAULT_C_HA_ERG_PER_PHOTON,
) -> LyCEscapeSummary:
    """Assemble a diagnostic summary of Lyman-continuum escape properties.

    Parameters
    ----------
    f_esc_lyc : float
        Adopted absolute LyC escape fraction :math:`f_{\\mathrm{esc}} \\in [0, 1]`.
    l_ha_intrinsic_erg_s : float | None, optional
        Dust-corrected :math:`\\mathrm{H}\\alpha` luminosity in
        :math:`\\mathrm{erg\\,s^{-1}}`. Must be provided together with
        ``l_nu_1500_erg_s_hz`` to compute :math:`\\xi_{\\mathrm{ion}}`.
    l_nu_1500_erg_s_hz : float | None, optional
        Dust-corrected UV continuum luminosity density at 1500 A in
        :math:`\\mathrm{erg\\,s^{-1}\\,Hz^{-1}}`.
    uv_slope_beta : float | None, optional
        Observed UV continuum slope :math:`\\beta_{\\mathrm{obs}}` for computing
        the Chisholm et al. (2022) empirical comparison estimate.
    c_ha_erg_per_photon : float, optional
        Case B :math:`\\mathrm{H}\\alpha` conversion factor in
        :math:`\\mathrm{erg\\,photon^{-1}}` (default ``1.37e-12``).

    Returns
    -------
    LyCEscapeSummary
        Frozen dataclass containing the escape fraction, Flury et al. (2022)
        strong-leaker classification, and optional :math:`\\xi_{\\mathrm{ion}}`
        and Chisholm et al. (2022) diagnostics.
    """
    f_esc = _validate_unit_interval(f_esc_lyc, "f_esc_lyc")

    if (l_ha_intrinsic_erg_s is None) != (l_nu_1500_erg_s_hz is None):
        raise ValueError(
            "l_ha_intrinsic_erg_s and l_nu_1500_erg_s_hz must either both be provided or both be None"
        )

    xi_ion: float | None = None
    log10_xi: float | None = None
    prod: float | None = None
    log10_prod: float | None = None
    if l_ha_intrinsic_erg_s is not None and l_nu_1500_erg_s_hz is not None:
        xi_ion = xi_ion_from_halpha_and_uv(
            l_ha_intrinsic_erg_s,
            l_nu_1500_erg_s_hz,
            f_esc_lyc=f_esc,
            c_ha_erg_per_photon=c_ha_erg_per_photon,
        )
        log10_xi = math.log10(xi_ion)
        prod = ionizing_emissivity_product(f_esc, xi_ion)
        log10_prod = math.log10(prod) if prod > 0.0 else None

    beta_val: float | None = None
    f_esc_c22: float | None = None
    if uv_slope_beta is not None:
        beta_val = _require_finite_float(uv_slope_beta, "uv_slope_beta")
        f_esc_c22 = chisholm22_lyc_fesc_from_beta(beta_val, clamp=True)

    return LyCEscapeSummary(
        f_esc_lyc=f_esc,
        is_strong_leaker=f_esc >= FLURY22_STRONG_LEAKER_FESC,
        xi_ion_hz_per_erg=xi_ion,
        log10_xi_ion=log10_xi,
        f_esc_xi_ion_hz_per_erg=prod,
        log10_f_esc_xi_ion=log10_prod,
        uv_slope_beta=beta_val,
        f_esc_chisholm22=f_esc_c22,
    )
