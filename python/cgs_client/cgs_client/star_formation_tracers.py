"""Pure-Python multi-wavelength SFR calibrations and star-forming main sequence utilities.

Zero-dependency, offline utilities implementing canonical extragalactic star
formation rate (SFR) tracers, composite UV/optical + infrared dust-corrected
luminosities, specific SFR and mass-doubling timescales, and the cosmic
time-dependent Star-Forming Main Sequence (SFMS) without requiring ``astropy``
or ``scipy``:

- **Single-Band SFR Calibrations** — Kennicutt & Evans (2012, ARA&A, 50, 531,
  Table 1; Kroupa IMF, synthesizing Murphy et al. 2011 and Hao et al. 2011):
  :math:`\\log_{10}(\\mathrm{SFR}/M_\\odot\\,\\mathrm{yr}^{-1})
  = \\log_{10}(L_x / \\mathrm{erg\\,s^{-1}}) - \\log_{10} C_x`
  for Hα (``"ha"``), FUV (``"fuv"``), NUV (``"nuv"``), total IR (``"tir"``),
  24 μm (``"24um"``), and 70 μm (``"70um"``), plus the exact inverse.
- **Composite Dust-Corrected Luminosities** — Kennicutt et al. (2009, ApJ, 703,
  1672), Hao et al. (2011, ApJ, 741, 124), and Kennicutt & Evans (2012, ARA&A,
  50, 531, Table 2):
  :math:`L_{\\mathrm{corr}} = L_{\\mathrm{obs}} + a_\\lambda L_{\\mathrm{IR}}`
  for ``"ha_24um"``, ``"ha_tir"``, ``"fuv_24um"``, and ``"fuv_tir"``.
- **Specific SFR and Mass-Doubling Time**:
  :math:`\\mathrm{sSFR} = \\mathrm{SFR} / M_\\star\\,[\\mathrm{yr}^{-1}]` and
  :math:`t_{\\mathrm{double}} = 1 / (\\mathrm{sSFR} \\times 10^9)\\,[\\mathrm{Gyr}]`.
- **Star-Forming Main Sequence (SFMS) & Offset Classification** — Speagle et al.
  (2014, ApJS, 214, 15, Eq. 28):
  :math:`\\log_{10}(\\mathrm{SFR}/M_\\odot\\,\\mathrm{yr}^{-1})
  = (0.84 - 0.026\\,t)\\log_{10}(M_\\star/M_\\odot) - (6.51 - 0.11\\,t)`
  with offset :math:`\\Delta\\mathrm{MS} = \\log_{10}(\\mathrm{SFR}/\\mathrm{SFR}_{\\mathrm{MS}})`
  and standard population classes (``"starburst"``, ``"main_sequence"``,
  ``"green_valley"``, ``"quiescent"``).

References
----------
- Kennicutt, R. C., Jr., & Evans, N. J., II (2012), ARA&A, 50, 531, Tables 1–2
  (Star Formation in the Milky Way and Nearby Galaxies; Kroupa IMF).
- Murphy, E. J., Condon, J. J., Schinnerer, E., et al. (2011), ApJ, 737, 67
  (Calibrating Extinction-Free Star Formation Rate Diagnostics).
- Hao, C.-N., Kennicutt, R. C., Jr., Johnson, B. D., et al. (2011), ApJ, 741,
  124 (Dust-Corrected Star Formation Rates of Galaxies: FUV + IR).
- Kennicutt, R. C., Jr., Hao, C.-N., Calzetti, D., et al. (2009), ApJ, 703,
  1672 (Dust-Corrected Star Formation Rates of Galaxies: Hα + IR).
- Speagle, J. S., Steinhardt, C. L., Capak, P. L., & Silverman, J. D. (2014),
  ApJS, 214, 15, Eq. 28 (A Highly Consistent Framework for the Evolution of the
  Star-Forming "Main Sequence" from z ~ 0–6).
"""

from __future__ import annotations

from dataclasses import dataclass
import math
from typing import Any

__all__ = [
    "COMPOSITE_A_FUV_24UM",
    "COMPOSITE_A_FUV_TIR",
    "COMPOSITE_A_HA_24UM",
    "COMPOSITE_A_HA_TIR",
    "KE12_LOG10_C_24UM",
    "KE12_LOG10_C_70UM",
    "KE12_LOG10_C_FUV",
    "KE12_LOG10_C_HA",
    "KE12_LOG10_C_NUV",
    "KE12_LOG10_C_TIR",
    "MS_LOWER_BOUND_DEX",
    "MS_QUIESCENT_THRESHOLD_DEX",
    "MS_STARBURST_THRESHOLD_DEX",
    "SPEAGLE14_INTERCEPT_CONST",
    "SPEAGLE14_INTERCEPT_T_COEFF",
    "SPEAGLE14_SLOPE_CONST",
    "SPEAGLE14_SLOPE_T_COEFF",
    "YR_PER_GYR",
    "CompositeSFRSummary",
    "KE12Calibration",
    "MainSequenceSummary",
    "composite_dust_corrected_luminosity_erg_s",
    "delta_main_sequence_dex",
    "evaluate_composite_sfr",
    "evaluate_main_sequence",
    "get_ke12_calibration",
    "ke12_luminosity_from_sfr_erg_s",
    "ke12_sfr_from_luminosity_msun_yr",
    "mass_doubling_time_gyr",
    "speagle14_main_sequence_sfr_msun_yr",
    "specific_sfr_yr_inv",
    "supported_composite_modes",
    "supported_ke12_tracers",
]

#: Number of years in one gigayear.
YR_PER_GYR: float = 1.0e9

#: Kennicutt & Evans (2012, Table 1, Kroupa IMF) :math:`\\log_{10} C_x` for Hα [erg s^-1 / (Msun yr^-1)].
KE12_LOG10_C_HA: float = 41.27

#: Kennicutt & Evans (2012, Table 1, Kroupa IMF) :math:`\\log_{10} C_x` for GALEX FUV [erg s^-1 / (Msun yr^-1)].
KE12_LOG10_C_FUV: float = 43.35

#: Kennicutt & Evans (2012, Table 1, Kroupa IMF) :math:`\\log_{10} C_x` for GALEX NUV [erg s^-1 / (Msun yr^-1)].
KE12_LOG10_C_NUV: float = 43.17

#: Kennicutt & Evans (2012, Table 1, Kroupa IMF) :math:`\\log_{10} C_x` for total IR (3–1100 μm).
KE12_LOG10_C_TIR: float = 43.41

#: Kennicutt & Evans (2012, Table 1, Kroupa IMF) :math:`\\log_{10} C_x` for Spitzer/MIPS 24 μm.
KE12_LOG10_C_24UM: float = 42.69

#: Kennicutt & Evans (2012, Table 1, Kroupa IMF) :math:`\\log_{10} C_x` for Spitzer/MIPS 70 μm.
KE12_LOG10_C_70UM: float = 43.23

#: Kennicutt et al. (2009) / Kennicutt & Evans (2012, Table 2) IR weight for Hα + 24 μm.
COMPOSITE_A_HA_24UM: float = 0.020

#: Kennicutt et al. (2009) / Kennicutt & Evans (2012, Table 2) IR weight for Hα + TIR.
COMPOSITE_A_HA_TIR: float = 0.0024

#: Hao et al. (2011) / Kennicutt & Evans (2012, Table 2) IR weight for FUV + 24 μm.
COMPOSITE_A_FUV_24UM: float = 3.89

#: Hao et al. (2011) / Kennicutt & Evans (2012, Table 2) IR weight for FUV + TIR.
COMPOSITE_A_FUV_TIR: float = 0.46

#: Speagle et al. (2014, ApJS, 214, 15, Eq. 28) SFMS slope constant term.
SPEAGLE14_SLOPE_CONST: float = 0.84

#: Speagle et al. (2014, ApJS, 214, 15, Eq. 28) SFMS slope cosmic-age coefficient [Gyr^-1].
SPEAGLE14_SLOPE_T_COEFF: float = 0.026

#: Speagle et al. (2014, ApJS, 214, 15, Eq. 28) SFMS intercept constant term.
SPEAGLE14_INTERCEPT_CONST: float = 6.51

#: Speagle et al. (2014, ApJS, 214, 15, Eq. 28) SFMS intercept cosmic-age coefficient [Gyr^-1].
SPEAGLE14_INTERCEPT_T_COEFF: float = 0.11

#: Upper :math:`\\Delta\\mathrm{MS}` threshold [dex] for starburst classification (:math:`\\ge 0.6`).
MS_STARBURST_THRESHOLD_DEX: float = 0.6

#: Lower :math:`\\Delta\\mathrm{MS}` bound [dex] of the main sequence (:math:`-0.6 < \\Delta\\mathrm{MS} < 0.6`).
MS_LOWER_BOUND_DEX: float = -0.6

#: Upper :math:`\\Delta\\mathrm{MS}` threshold [dex] for quiescent classification (:math:`\\le -1.2`).
MS_QUIESCENT_THRESHOLD_DEX: float = -1.2


@dataclass(frozen=True)
class KE12Calibration:
    """Single-band SFR calibration metadata from Kennicutt & Evans (2012, Table 1).

    Attributes
    ----------
    tracer:
        Canonical tracer identifier (e.g. ``"ha"``, ``"fuv"``, ``"tir"``).
    log10_c_x:
        Calibration zero-point :math:`\\log_{10} C_x` in
        :math:`\\log_{10}(\\mathrm{SFR}/M_\\odot\\,\\mathrm{yr}^{-1})
        = \\log_{10}(L_x/\\mathrm{erg\\,s^{-1}}) - \\log_{10} C_x`
        for a Kroupa IMF.
    wavelength_band:
        Human-readable band or line specification.
    timescale_myr:
        Characteristic mean stellar age traced by the indicator [Myr].
    reference:
        Primary literature source adopted in Kennicutt & Evans (2012, Table 1).
    """

    tracer: str
    log10_c_x: float
    wavelength_band: str
    timescale_myr: float
    reference: str


@dataclass(frozen=True)
class CompositeSFRSummary:
    """Bundled output of a composite UV/optical + IR dust-corrected SFR calculation.

    Attributes
    ----------
    mode:
        Composite dust-correction mode (``"ha_24um"``, ``"ha_tir"``,
        ``"fuv_24um"``, or ``"fuv_tir"``).
    base_tracer:
        Unobscured base tracer calibrated by Kennicutt & Evans (2012)
        (``"ha"`` or ``"fuv"``).
    a_lambda:
        Dimensionless IR weighting coefficient :math:`a_\\lambda`.
    l_obs_erg_s:
        Observed (attenuated) UV or Hα luminosity [:math:`\\mathrm{erg\\,s^{-1}}`].
    l_ir_erg_s:
        Observed 24 μm or total IR luminosity [:math:`\\mathrm{erg\\,s^{-1}}`].
    l_corr_erg_s:
        Dust-corrected luminosity :math:`L_{\\mathrm{obs}} + a_\\lambda L_{\\mathrm{IR}}`
        [:math:`\\mathrm{erg\\,s^{-1}}`].
    sfr_uncorrected_msun_yr:
        SFR inferred from ``l_obs_erg_s`` alone [:math:`M_\\odot\\,\\mathrm{yr}^{-1}`].
    sfr_corrected_msun_yr:
        Dust-corrected SFR inferred from ``l_corr_erg_s`` [:math:`M_\\odot\\,\\mathrm{yr}^{-1}`].
    obscured_fraction:
        Fraction of total star formation traced by reprocessed IR emission,
        :math:`a_\\lambda L_{\\mathrm{IR}} / L_{\\mathrm{corr}} \\in [0, 1)`.
    attenuation_mag:
        Implied dust attenuation :math:`A_\\lambda = 2.5 \\log_{10}(L_{\\mathrm{corr}}/L_{\\mathrm{obs}})` [mag].
    """

    mode: str
    base_tracer: str
    a_lambda: float
    l_obs_erg_s: float
    l_ir_erg_s: float
    l_corr_erg_s: float
    sfr_uncorrected_msun_yr: float
    sfr_corrected_msun_yr: float
    obscured_fraction: float
    attenuation_mag: float


@dataclass(frozen=True)
class MainSequenceSummary:
    """Bundled Star-Forming Main Sequence (Speagle+14) diagnostic state.

    Attributes
    ----------
    sfr_msun_yr:
        Galaxy star formation rate [:math:`M_\\odot\\,\\mathrm{yr}^{-1}`].
    m_star_msun:
        Galaxy stellar mass [:math:`M_\\odot`].
    cosmic_age_gyr:
        Age of the Universe at the galaxy's epoch [Gyr].
    sfr_ms_msun_yr:
        Speagle et al. (2014) main-sequence SFR at ``(m_star_msun, cosmic_age_gyr)``
        [:math:`M_\\odot\\,\\mathrm{yr}^{-1}`].
    delta_ms_dex:
        Logarithmic main-sequence offset
        :math:`\\Delta\\mathrm{MS} = \\log_{10}(\\mathrm{SFR}/\\mathrm{SFR}_{\\mathrm{MS}})` [dex].
    classification:
        Population class: ``"starburst"``, ``"main_sequence"``, ``"green_valley"``,
        or ``"quiescent"``.
    ssfr_yr_inv:
        Specific star formation rate :math:`\\mathrm{SFR}/M_\\star` [:math:`\\mathrm{yr}^{-1}`].
    mass_doubling_time_gyr:
        Stellar mass doubling timescale :math:`1/(\\mathrm{sSFR} \\times 10^9)` [Gyr].
    """

    sfr_msun_yr: float
    m_star_msun: float
    cosmic_age_gyr: float
    sfr_ms_msun_yr: float
    delta_ms_dex: float
    classification: str
    ssfr_yr_inv: float
    mass_doubling_time_gyr: float


_KE12_CALIBRATIONS: dict[str, KE12Calibration] = {
    "ha": KE12Calibration(
        tracer="ha",
        log10_c_x=KE12_LOG10_C_HA,
        wavelength_band="H-alpha (6563 A)",
        timescale_myr=3.0,
        reference="Murphy et al. (2011); Hao et al. (2011); Kennicutt & Evans (2012, Table 1)",
    ),
    "fuv": KE12Calibration(
        tracer="fuv",
        log10_c_x=KE12_LOG10_C_FUV,
        wavelength_band="GALEX FUV (155 nm)",
        timescale_myr=10.0,
        reference="Murphy et al. (2011); Hao et al. (2011); Kennicutt & Evans (2012, Table 1)",
    ),
    "nuv": KE12Calibration(
        tracer="nuv",
        log10_c_x=KE12_LOG10_C_NUV,
        wavelength_band="GALEX NUV (230 nm)",
        timescale_myr=10.0,
        reference="Murphy et al. (2011); Hao et al. (2011); Kennicutt & Evans (2012, Table 1)",
    ),
    "tir": KE12Calibration(
        tracer="tir",
        log10_c_x=KE12_LOG10_C_TIR,
        wavelength_band="Total IR (3-1100 um)",
        timescale_myr=5.0,
        reference="Murphy et al. (2011); Hao et al. (2011); Kennicutt & Evans (2012, Table 1)",
    ),
    "24um": KE12Calibration(
        tracer="24um",
        log10_c_x=KE12_LOG10_C_24UM,
        wavelength_band="Spitzer/MIPS 24 um",
        timescale_myr=5.0,
        reference="Rieke et al. (2009); Kennicutt & Evans (2012, Table 1)",
    ),
    "70um": KE12Calibration(
        tracer="70um",
        log10_c_x=KE12_LOG10_C_70UM,
        wavelength_band="Spitzer/MIPS 70 um",
        timescale_myr=5.0,
        reference="Calzetti et al. (2010); Kennicutt & Evans (2012, Table 1)",
    ),
}

_COMPOSITE_MODES: dict[str, tuple[float, str]] = {
    "ha_24um": (COMPOSITE_A_HA_24UM, "ha"),
    "ha_tir": (COMPOSITE_A_HA_TIR, "ha"),
    "fuv_24um": (COMPOSITE_A_FUV_24UM, "fuv"),
    "fuv_tir": (COMPOSITE_A_FUV_TIR, "fuv"),
}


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


def _validate_tracer(tracer: Any) -> str:
    if not isinstance(tracer, str):
        raise ValueError(f"tracer must be a string, got {type(tracer).__name__}")
    key = tracer.strip().lower()
    if key not in _KE12_CALIBRATIONS:
        allowed = ", ".join(sorted(_KE12_CALIBRATIONS))
        raise ValueError(f"Unsupported tracer {tracer!r}; expected one of: {allowed}")
    return key


def _validate_composite_mode(mode: Any) -> str:
    if not isinstance(mode, str):
        raise ValueError(f"mode must be a string, got {type(mode).__name__}")
    key = mode.strip().lower()
    if key not in _COMPOSITE_MODES:
        allowed = ", ".join(sorted(_COMPOSITE_MODES))
        raise ValueError(f"Unsupported composite mode {mode!r}; expected one of: {allowed}")
    return key


def _safe_pow10_positive(exponent: float, context: str) -> float:
    try:
        out = math.pow(10.0, exponent)
    except OverflowError as exc:
        raise ValueError(f"{context} overflowed floating-point range (log10={exponent!r})") from exc
    if not math.isfinite(out) or out <= 0.0:
        raise ValueError(f"{context} is out of representable positive float range (log10={exponent!r})")
    return out


def supported_ke12_tracers() -> tuple[str, ...]:
    """Return the tuple of supported Kennicutt & Evans (2012) tracer identifiers."""
    return tuple(_KE12_CALIBRATIONS.keys())


def supported_composite_modes() -> tuple[str, ...]:
    """Return the tuple of supported composite dust-correction mode identifiers."""
    return tuple(_COMPOSITE_MODES.keys())


def get_ke12_calibration(tracer: str) -> KE12Calibration:
    """Return the frozen :class:`KE12Calibration` record for a single-band tracer.

    Parameters
    ----------
    tracer:
        One of ``"ha"``, ``"fuv"``, ``"nuv"``, ``"tir"``, ``"24um"``, or ``"70um"``
        (case-insensitive).

    Returns
    -------
    KE12Calibration
        Calibration metadata from Kennicutt & Evans (2012, Table 1).
    """
    key = _validate_tracer(tracer)
    return _KE12_CALIBRATIONS[key]


def ke12_sfr_from_luminosity_msun_yr(luminosity_erg_s: float, tracer: str) -> float:
    """Single-band SFR calibration from Kennicutt & Evans (2012, Table 1).

    Computes the star formation rate assuming a Kroupa (2001) IMF and solar
    metallicity via:

    .. math::
        \\log_{10}\\left(\\frac{\\mathrm{SFR}}{M_\\odot\\,\\mathrm{yr}^{-1}}\\right)
        = \\log_{10}\\left(\\frac{L_x}{\\mathrm{erg\\,s^{-1}}}\\right) - \\log_{10} C_x

    where :math:`\\log_{10} C_x` is ``41.27`` (``"ha"``), ``43.35`` (``"fuv"``),
    ``43.17`` (``"nuv"``), ``43.41`` (``"tir"``), ``42.69`` (``"24um"``), or
    ``43.23`` (``"70um"``).

    Parameters
    ----------
    luminosity_erg_s:
        Band or line luminosity :math:`L_x` [:math:`\\mathrm{erg\\,s^{-1}}`]
        (strictly positive, finite). For broadbands (FUV, NUV, 24 μm, 70 μm),
        this is :math:`\\nu L_\\nu`.
    tracer:
        Canonical tracer name: ``"ha"``, ``"fuv"``, ``"nuv"``, ``"tir"``,
        ``"24um"``, or ``"70um"`` (case-insensitive).

    Returns
    -------
    float
        Star formation rate [:math:`M_\\odot\\,\\mathrm{yr}^{-1}`].

    References
    ----------
    Kennicutt & Evans (2012, ARA&A, 50, 531, Table 1); Murphy et al. (2011, ApJ,
    737, 67); Hao et al. (2011, ApJ, 741, 124).
    """
    lum = _validate_positive(luminosity_erg_s, "luminosity_erg_s")
    cal = get_ke12_calibration(tracer)
    log10_sfr = math.log10(lum) - cal.log10_c_x
    return _safe_pow10_positive(log10_sfr, f"KE12 SFR ({cal.tracer})")


def ke12_luminosity_from_sfr_erg_s(sfr_msun_yr: float, tracer: str) -> float:
    """Exact inverse of :func:`ke12_sfr_from_luminosity_msun_yr`.

    Computes the band or line luminosity corresponding to a given SFR under the
    Kennicutt & Evans (2012, Table 1, Kroupa IMF) calibration:

    .. math::
        \\log_{10}\\left(\\frac{L_x}{\\mathrm{erg\\,s^{-1}}}\\right)
        = \\log_{10}\\left(\\frac{\\mathrm{SFR}}{M_\\odot\\,\\mathrm{yr}^{-1}}\\right)
        + \\log_{10} C_x.

    Parameters
    ----------
    sfr_msun_yr:
        Star formation rate [:math:`M_\\odot\\,\\mathrm{yr}^{-1}`] (strictly
        positive, finite).
    tracer:
        Canonical tracer name: ``"ha"``, ``"fuv"``, ``"nuv"``, ``"tir"``,
        ``"24um"``, or ``"70um"`` (case-insensitive).

    Returns
    -------
    float
        Expected luminosity :math:`L_x` [:math:`\\mathrm{erg\\,s^{-1}}`].
    """
    sfr = _validate_positive(sfr_msun_yr, "sfr_msun_yr")
    cal = get_ke12_calibration(tracer)
    log10_lum = math.log10(sfr) + cal.log10_c_x
    return _safe_pow10_positive(log10_lum, f"KE12 luminosity ({cal.tracer})")


def composite_dust_corrected_luminosity_erg_s(
    l_obs_erg_s: float,
    l_ir_erg_s: float,
    *,
    mode: str = "ha_24um",
) -> float:
    """Composite UV/optical + IR dust-corrected luminosity (Kennicutt+09; Hao+11).

    Combines an observed (dust-attenuated) Hα or FUV luminosity with a
    reprocessed infrared luminosity following Kennicutt et al. (2009, ApJ, 703,
    1672), Hao et al. (2011, ApJ, 741, 124), and Kennicutt & Evans (2012,
    ARA&A, 50, 531, Table 2):

    .. math::
        L_{\\mathrm{corr}} = L_{\\mathrm{obs}} + a_\\lambda L_{\\mathrm{IR}}

    with empirical coefficients:

    - ``"ha_24um"``: :math:`a = 0.020` (Kennicutt et al. 2009)
    - ``"ha_tir"``: :math:`a = 0.0024` (Kennicutt et al. 2009)
    - ``"fuv_24um"``: :math:`a = 3.89` (Hao et al. 2011)
    - ``"fuv_tir"``: :math:`a = 0.46` (Hao et al. 2011)

    When ``l_ir_erg_s == 0.0`` (dust-free limit), returns ``l_obs_erg_s`` exactly.

    Parameters
    ----------
    l_obs_erg_s:
        Observed Hα or FUV luminosity [:math:`\\mathrm{erg\\,s^{-1}}`] (strictly
        positive, finite).
    l_ir_erg_s:
        Observed 24 μm (:math:`\\nu L_\\nu`) or total IR luminosity
        [:math:`\\mathrm{erg\\,s^{-1}}`] (non-negative, finite).
    mode:
        Composite calibration key: ``"ha_24um"`` (default), ``"ha_tir"``,
        ``"fuv_24um"``, or ``"fuv_tir"`` (case-insensitive).

    Returns
    -------
    float
        Dust-corrected luminosity :math:`L_{\\mathrm{corr}}` [:math:`\\mathrm{erg\\,s^{-1}}`].
    """
    l_obs = _validate_positive(l_obs_erg_s, "l_obs_erg_s")
    l_ir = _validate_non_negative(l_ir_erg_s, "l_ir_erg_s")
    key = _validate_composite_mode(mode)
    a_lambda, _ = _COMPOSITE_MODES[key]
    if l_ir == 0.0:
        return l_obs
    l_corr = l_obs + a_lambda * l_ir
    if not math.isfinite(l_corr):
        raise ValueError("composite dust-corrected luminosity overflowed floating-point range")
    return l_corr


def evaluate_composite_sfr(
    l_obs_erg_s: float,
    l_ir_erg_s: float,
    *,
    mode: str = "ha_24um",
) -> CompositeSFRSummary:
    """Evaluate dust-corrected luminosity, SFR, obscured fraction, and attenuation.

    Parameters
    ----------
    l_obs_erg_s:
        Observed Hα or FUV luminosity [:math:`\\mathrm{erg\\,s^{-1}}`] (strictly
        positive, finite).
    l_ir_erg_s:
        Observed 24 μm or total IR luminosity [:math:`\\mathrm{erg\\,s^{-1}}`]
        (non-negative, finite).
    mode:
        Composite calibration key: ``"ha_24um"`` (default), ``"ha_tir"``,
        ``"fuv_24um"``, or ``"fuv_tir"`` (case-insensitive).

    Returns
    -------
    CompositeSFRSummary
        Frozen dataclass summarizing uncorrected and dust-corrected SFRs,
        obscured fraction, and implied attenuation in magnitudes.
    """
    l_obs = _validate_positive(l_obs_erg_s, "l_obs_erg_s")
    l_ir = _validate_non_negative(l_ir_erg_s, "l_ir_erg_s")
    key = _validate_composite_mode(mode)
    a_lambda, base_tracer = _COMPOSITE_MODES[key]

    l_corr = composite_dust_corrected_luminosity_erg_s(l_obs, l_ir, mode=key)
    sfr_uncorr = ke12_sfr_from_luminosity_msun_yr(l_obs, base_tracer)
    sfr_corr = ke12_sfr_from_luminosity_msun_yr(l_corr, base_tracer)
    obscured_frac = 0.0 if l_ir == 0.0 else (a_lambda * l_ir) / l_corr
    attenuation_mag = 0.0 if l_ir == 0.0 else 2.5 * math.log10(l_corr / l_obs)

    return CompositeSFRSummary(
        mode=key,
        base_tracer=base_tracer,
        a_lambda=a_lambda,
        l_obs_erg_s=l_obs,
        l_ir_erg_s=l_ir,
        l_corr_erg_s=l_corr,
        sfr_uncorrected_msun_yr=sfr_uncorr,
        sfr_corrected_msun_yr=sfr_corr,
        obscured_fraction=obscured_frac,
        attenuation_mag=attenuation_mag,
    )


def specific_sfr_yr_inv(sfr_msun_yr: float, m_star_msun: float) -> float:
    """Specific star formation rate :math:`\\mathrm{sSFR} = \\mathrm{SFR} / M_\\star`.

    Parameters
    ----------
    sfr_msun_yr:
        Star formation rate [:math:`M_\\odot\\,\\mathrm{yr}^{-1}`] (strictly
        positive, finite).
    m_star_msun:
        Stellar mass [:math:`M_\\odot`] (strictly positive, finite).

    Returns
    -------
    float
        Specific star formation rate [:math:`\\mathrm{yr}^{-1}`].
    """
    sfr = _validate_positive(sfr_msun_yr, "sfr_msun_yr")
    m_star = _validate_positive(m_star_msun, "m_star_msun")
    ssfr = sfr / m_star
    if not math.isfinite(ssfr) or ssfr <= 0.0:
        raise ValueError("specific SFR is out of representable positive float range")
    return ssfr


def mass_doubling_time_gyr(sfr_msun_yr: float, m_star_msun: float) -> float:
    """Stellar mass doubling timescale :math:`t_{\\mathrm{double}} = 1 / (\\mathrm{sSFR} \\times 10^9)`.

    Equivalently :math:`t_{\\mathrm{double}} = M_\\star / (\\mathrm{SFR} \\times 10^9\\,\\mathrm{yr\\,Gyr^{-1}})`,
    the time required to double the galaxy's stellar mass at its current
    instantaneous star formation rate.

    Parameters
    ----------
    sfr_msun_yr:
        Star formation rate [:math:`M_\\odot\\,\\mathrm{yr}^{-1}`] (strictly
        positive, finite).
    m_star_msun:
        Stellar mass [:math:`M_\\odot`] (strictly positive, finite).

    Returns
    -------
    float
        Mass-doubling timescale [Gyr].
    """
    sfr = _validate_positive(sfr_msun_yr, "sfr_msun_yr")
    m_star = _validate_positive(m_star_msun, "m_star_msun")
    t_double = (m_star / sfr) / YR_PER_GYR
    if not math.isfinite(t_double) or t_double <= 0.0:
        raise ValueError("mass doubling time is out of representable positive float range")
    return t_double


def _speagle14_log10_sfr(m_star_msun: float, cosmic_age_gyr: float) -> float:
    log10_m = math.log10(m_star_msun)
    slope = SPEAGLE14_SLOPE_CONST - SPEAGLE14_SLOPE_T_COEFF * cosmic_age_gyr
    intercept = SPEAGLE14_INTERCEPT_CONST - SPEAGLE14_INTERCEPT_T_COEFF * cosmic_age_gyr
    return slope * log10_m - intercept


def speagle14_main_sequence_sfr_msun_yr(m_star_msun: float, cosmic_age_gyr: float) -> float:
    """Star-Forming Main Sequence (SFMS) from Speagle et al. (2014, Eq. 28).

    Evaluates the consensus redshift-dependent main sequence (Kroupa IMF) as a
    function of stellar mass and cosmic age :math:`t`:

    .. math::
        \\log_{10}\\left(\\frac{\\mathrm{SFR}}{M_\\odot\\,\\mathrm{yr}^{-1}}\\right)
        = (0.84 - 0.026\\,t)\\log_{10}\\left(\\frac{M_\\star}{M_\\odot}\\right)
        - (6.51 - 0.11\\,t).

    Parameters
    ----------
    m_star_msun:
        Galaxy stellar mass [:math:`M_\\odot`] (strictly positive, finite).
    cosmic_age_gyr:
        Age of the Universe :math:`t` [Gyr] (strictly positive, finite;
        e.g. ``13.8`` at :math:`z = 0`, ``3.3`` at :math:`z \\approx 2`).

    Returns
    -------
    float
        Main-sequence star formation rate [:math:`M_\\odot\\,\\mathrm{yr}^{-1}`].

    References
    ----------
    Speagle, J. S., Steinhardt, C. L., Capak, P. L., & Silverman, J. D. (2014),
    ApJS, 214, 15, Eq. 28.
    """
    m_star = _validate_positive(m_star_msun, "m_star_msun")
    age = _validate_positive(cosmic_age_gyr, "cosmic_age_gyr")
    log10_sfr = _speagle14_log10_sfr(m_star, age)
    return _safe_pow10_positive(log10_sfr, "Speagle+14 main-sequence SFR")


def delta_main_sequence_dex(
    sfr_msun_yr: float,
    m_star_msun: float,
    cosmic_age_gyr: float,
) -> tuple[float, str]:
    """Offset from the Speagle et al. (2014) main sequence and population class.

    Computes :math:`\\Delta\\mathrm{MS} = \\log_{10}(\\mathrm{SFR}/\\mathrm{SFR}_{\\mathrm{MS}})`
    and assigns the standard star-forming population label:

    - ``"starburst"`` if :math:`\\Delta\\mathrm{MS} \\ge 0.6`
    - ``"main_sequence"`` if :math:`-0.6 < \\Delta\\mathrm{MS} < 0.6`
    - ``"green_valley"`` if :math:`-1.2 < \\Delta\\mathrm{MS} \\le -0.6`
    - ``"quiescent"`` if :math:`\\Delta\\mathrm{MS} \\le -1.2`

    Parameters
    ----------
    sfr_msun_yr:
        Galaxy star formation rate [:math:`M_\\odot\\,\\mathrm{yr}^{-1}`]
        (strictly positive, finite).
    m_star_msun:
        Galaxy stellar mass [:math:`M_\\odot`] (strictly positive, finite).
    cosmic_age_gyr:
        Age of the Universe [Gyr] (strictly positive, finite).

    Returns
    -------
    tuple[float, str]
        ``(delta_ms_dex, classification)`` pair.
    """
    sfr = _validate_positive(sfr_msun_yr, "sfr_msun_yr")
    m_star = _validate_positive(m_star_msun, "m_star_msun")
    age = _validate_positive(cosmic_age_gyr, "cosmic_age_gyr")

    log10_sfr_ms = _speagle14_log10_sfr(m_star, age)
    delta = math.log10(sfr) - log10_sfr_ms
    if not math.isfinite(delta):
        raise ValueError("delta main sequence offset is not finite")

    if delta >= MS_STARBURST_THRESHOLD_DEX:
        label = "starburst"
    elif delta > MS_LOWER_BOUND_DEX:
        label = "main_sequence"
    elif delta > MS_QUIESCENT_THRESHOLD_DEX:
        label = "green_valley"
    else:
        label = "quiescent"
    return delta, label


def evaluate_main_sequence(
    sfr_msun_yr: float,
    m_star_msun: float,
    cosmic_age_gyr: float,
) -> MainSequenceSummary:
    """Evaluate a complete Speagle+14 main-sequence and sSFR diagnostic summary.

    Parameters
    ----------
    sfr_msun_yr:
        Galaxy star formation rate [:math:`M_\\odot\\,\\mathrm{yr}^{-1}`]
        (strictly positive, finite).
    m_star_msun:
        Galaxy stellar mass [:math:`M_\\odot`] (strictly positive, finite).
    cosmic_age_gyr:
        Age of the Universe [Gyr] (strictly positive, finite).

    Returns
    -------
    MainSequenceSummary
        Frozen dataclass bundling main-sequence SFR, :math:`\\Delta\\mathrm{MS}`,
        population classification, specific SFR, and mass-doubling time.
    """
    sfr = _validate_positive(sfr_msun_yr, "sfr_msun_yr")
    m_star = _validate_positive(m_star_msun, "m_star_msun")
    age = _validate_positive(cosmic_age_gyr, "cosmic_age_gyr")

    sfr_ms = speagle14_main_sequence_sfr_msun_yr(m_star, age)
    delta_ms, classification = delta_main_sequence_dex(sfr, m_star, age)
    ssfr = specific_sfr_yr_inv(sfr, m_star)
    t_double = mass_doubling_time_gyr(sfr, m_star)

    return MainSequenceSummary(
        sfr_msun_yr=sfr,
        m_star_msun=m_star,
        cosmic_age_gyr=age,
        sfr_ms_msun_yr=sfr_ms,
        delta_ms_dex=delta_ms,
        classification=classification,
        ssfr_yr_inv=ssfr,
        mass_doubling_time_gyr=t_double,
    )
