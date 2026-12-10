"""Pure-Python stellar mass-to-light color relations and solar band magnitudes.

Zero-dependency, offline utilities implementing canonical extragalactic
optical/near-infrared color-based stellar mass-to-light (:math:`M_\\star / L`)
relations, solar AB absolute magnitudes, and luminosity-to-stellar-mass
conversions:

- Willmer (2018) Table 3 solar AB absolute magnitudes :math:`M_{\\odot,b}` for
  SDSS :math:`u, g, r, i, z` and 2MASS :math:`J, H, K` passbands.
- Exact conversion between band absolute magnitude :math:`M_b` and solar
  luminosity :math:`L_b / L_{\\odot,b}` with exact round-trip inversion.
- Bell & de Jong (2001) and Bell et al. (2003, Table 7) optical
  :math:`(g - r)` color–:math:`M_\\star / L_b` relations for SDSS
  :math:`g, r, i, z` bands with configurable IMF zero-point offset (default
  :math:`-0.10\\,\\mathrm{dex}` converting diet-Salpeter to Chabrier/Kroupa).
- Zibetti, Charlot & Rix (2009, Table B1) Chabrier-IMF :math:`(g - i)`
  color–:math:`M_\\star / L_b` relations for :math:`i, r, H` bands.
- Taylor et al. (2011, Eq. 8) GAMA Chabrier-IMF empirical stellar mass
  estimator from rest-frame :math:`M_i` and :math:`(g - i)` color.
- Direct stellar mass evaluation :math:`M_\\star = (M/L)_b \\, L_b` and
  structured frozen-dataclass summary evaluators.

References
----------
- Bell, E. F., & de Jong, R. S. (2001), ApJ, 550, 212
  ("Stellar Mass-to-Light Ratios and the Tully-Fisher Relation").
- Bell, E. F., McIntosh, D. H., Katz, N., & Weinberg, M. D. (2003), ApJS,
  149, 289, Table 7 ("The Optical and Near-Infrared Properties of Galaxies. I.
  Luminosity and Stellar Mass Functions").
- Zibetti, S., Charlot, S., & Rix, H.-W. (2009), MNRAS, 400, 1181, Table B1
  ("Resolved stellar populations of galaxies from optical/near-infrared
  photometry").
- Taylor, E. N., Hopkins, A. M., Baldry, I. K., et al. (2011), MNRAS, 418,
  1587, Eq. 8 ("Galaxy And Mass Assembly (GAMA): stellar mass estimates").
- Willmer, C. N. A. (2018), ApJS, 236, 47, Table 3 ("The Absolute Magnitude
  of the Sun in Several Filters").
"""

from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass
import math
from types import MappingProxyType
from typing import Literal

__all__ = [
    "BELL03_CHABRIER_IMF_OFFSET_DEX",
    "BELL03_GR_COEFFICIENTS",
    "DEFAULT_SOLAR_R_AB_MAG",
    "SOLAR_AB_ABS_MAG",
    "TAYLOR11_COLOR_SLOPE",
    "TAYLOR11_MAG_SLOPE",
    "TAYLOR11_ZERO_POINT",
    "ZIBETTI09_GI_COEFFICIENTS",
    "Bell03Band",
    "ColorMLRelation",
    "SolarBand",
    "StellarMassEstimate",
    "Zibetti09Band",
    "abs_mag_from_luminosity_solar",
    "bell03_ml_ratio_from_gr",
    "evaluate_bell03_stellar_mass",
    "evaluate_taylor11_stellar_mass",
    "evaluate_zibetti09_stellar_mass",
    "get_bell03_relation",
    "get_zibetti09_relation",
    "luminosity_solar_from_abs_mag",
    "solar_ab_abs_mag",
    "stellar_mass_from_mag_and_ml_msun",
    "taylor11_gama_stellar_mass_msun",
    "zibetti09_ml_ratio_from_gi",
]

SolarBand = Literal["u", "g", "r", "i", "z", "J", "H", "K"]
Bell03Band = Literal["g", "r", "i", "z"]
Zibetti09Band = Literal["i", "r", "H"]

# ---------------------------------------------------------------------------
# Published literature constants
# ---------------------------------------------------------------------------

# Willmer (2018, ApJS, 236, 47, Table 3) solar AB absolute magnitudes
# for SDSS (u, g, r, i, z) and 2MASS (J, H, Ks denoted "K") passbands.
SOLAR_AB_ABS_MAG: Mapping[SolarBand, float] = MappingProxyType(
    {
        "u": 6.39,
        "g": 5.11,
        "r": 4.65,
        "i": 4.53,
        "z": 4.50,
        "J": 4.54,
        "H": 4.66,
        "K": 5.14,
    }
)

DEFAULT_SOLAR_R_AB_MAG: float = 4.65

# Bell et al. (2003, ApJS, 149, 289, Table 7): log10(M*/L_b) = a_b + b_b (g - r)
# for a "diet Salpeter" IMF. Subtracting 0.10 dex converts to Chabrier/Kroupa.
BELL03_CHABRIER_IMF_OFFSET_DEX: float = -0.10
BELL03_GR_COEFFICIENTS: Mapping[Bell03Band, tuple[float, float]] = MappingProxyType(
    {
        "g": (-0.499, 1.519),
        "r": (-0.306, 1.097),
        "i": (-0.222, 0.864),
        "z": (-0.223, 0.689),
    }
)

# Zibetti, Charlot & Rix (2009, MNRAS, 400, 1181, Table B1):
# log10(M*/L_b) = a_b + b_b (g - i) for a Chabrier (2003) IMF.
ZIBETTI09_GI_COEFFICIENTS: Mapping[Zibetti09Band, tuple[float, float]] = MappingProxyType(
    {
        "i": (-0.963, 1.032),
        "r": (-1.077, 1.157),
        "H": (-1.135, 0.567),
    }
)

# Taylor et al. (2011, MNRAS, 418, 1587, Eq. 8):
# log10(M*/M_sun) = 1.15 + 0.70 (g - i) - 0.40 M_i (Chabrier IMF, GAMA).
TAYLOR11_ZERO_POINT: float = 1.15
TAYLOR11_COLOR_SLOPE: float = 0.70
TAYLOR11_MAG_SLOPE: float = -0.40


# ---------------------------------------------------------------------------
# Input validation helpers
# ---------------------------------------------------------------------------


def _validate_finite_float(value: object, name: str) -> float:
    """Validate that ``value`` is a finite real number (rejecting booleans)."""
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        raise TypeError(f"{name} must be a real number, got {type(value).__name__}")
    result = float(value)
    if not math.isfinite(result):
        raise ValueError(f"{name} must be finite, got {value!r}")
    return result


def _validate_positive_float(value: object, name: str) -> float:
    """Validate that ``value`` is a finite strictly positive real number."""
    result = _validate_finite_float(value, name)
    if result <= 0.0:
        raise ValueError(f"{name} must be > 0, got {result!r}")
    return result


def _pow10_checked(exponent: float, label: str) -> float:
    """Compute ``10.0 ** exponent`` with overflow and underflow-to-zero checks."""
    try:
        result = math.pow(10.0, exponent)
    except OverflowError as exc:
        raise ValueError(f"{label} overflowed for log10 value {exponent!r}") from exc
    if not math.isfinite(result) or result <= 0.0:
        raise ValueError(
            f"{label} underflowed or is non-finite for log10 value {exponent!r}"
        )
    return result


def _clean_zero(value: float) -> float:
    """Normalize negative zero ``-0.0`` to ``0.0``."""
    return 0.0 if value == 0.0 else value


# ---------------------------------------------------------------------------
# Frozen result dataclasses
# ---------------------------------------------------------------------------


@dataclass(frozen=True)
class ColorMLRelation:
    """Linear optical/NIR color–mass-to-light relation parameters.

    Represents :math:`\\log_{10}(M_\\star / L_b) = a_b + b_b \\, C + \\Delta_{\\mathrm{IMF}}`.

    Attributes
    ----------
    band:
        Luminosity passband (e.g. ``"r"``, ``"i"``, ``"H"``).
    color_name:
        Rest-frame color name (e.g. ``"g - r"``, ``"g - i"``).
    intercept:
        Linear intercept :math:`a_b` in dex.
    slope:
        Linear color slope :math:`b_b` in dex per magnitude.
    imf_offset_dex:
        Additive IMF zero-point shift :math:`\\Delta_{\\mathrm{IMF}}` in dex.
    reference:
        Literature citation string.
    """

    band: str
    color_name: str
    intercept: float
    slope: float
    imf_offset_dex: float
    reference: str


@dataclass(frozen=True)
class StellarMassEstimate:
    """Structured result of a color-based photometric stellar mass estimate.

    Attributes
    ----------
    method:
        Calibration identifier (``"bell03"``, ``"zibetti09"``, or ``"taylor11"``).
    band:
        Luminosity passband used for the estimate.
    abs_mag:
        Rest-frame AB absolute magnitude :math:`M_b` in ``band``.
    m_sun_band:
        Solar AB absolute magnitude :math:`M_{\\odot,b}` adopted for ``band``.
    luminosity_lsun:
        Band luminosity :math:`L_b / L_{\\odot,b}` in solar units.
    ml_ratio:
        Effective stellar mass-to-light ratio :math:`M_\\star / L_b` in
        :math:`M_\\odot / L_{\\odot,b}`.
    log10_ml_ratio:
        Base-10 logarithm :math:`\\log_{10}(M_\\star / L_b)`.
    stellar_mass_msun:
        Estimated stellar mass :math:`M_\\star` in solar masses :math:`M_\\odot`.
    log10_stellar_mass_msun:
        Base-10 logarithm :math:`\\log_{10}(M_\\star / M_\\odot)`.
    """

    method: str
    band: str
    abs_mag: float
    m_sun_band: float
    luminosity_lsun: float
    ml_ratio: float
    log10_ml_ratio: float
    stellar_mass_msun: float
    log10_stellar_mass_msun: float


# ---------------------------------------------------------------------------
# Solar magnitudes and luminosity conversions
# ---------------------------------------------------------------------------


def solar_ab_abs_mag(band: SolarBand) -> float:
    """Return the Willmer (2018) solar AB absolute magnitude for ``band``.

    Parameters
    ----------
    band:
        Passband key in :data:`SOLAR_AB_ABS_MAG`: one of SDSS
        ``"u"``, ``"g"``, ``"r"``, ``"i"``, ``"z"`` or 2MASS
        ``"J"``, ``"H"``, ``"K"``.

    Returns
    -------
    float
        Solar AB absolute magnitude :math:`M_{\\odot,b}` from Willmer (2018,
        ApJS, 236, 47, Table 3).
    """
    if not isinstance(band, str):
        raise TypeError(f"band must be a str, got {type(band).__name__}")
    if band not in SOLAR_AB_ABS_MAG:
        valid = ", ".join(repr(k) for k in SOLAR_AB_ABS_MAG)
        raise ValueError(f"band must be one of {valid}, got {band!r}")
    return SOLAR_AB_ABS_MAG[band]


def luminosity_solar_from_abs_mag(
    abs_mag: float,
    *,
    m_sun_band: float = DEFAULT_SOLAR_R_AB_MAG,
) -> float:
    """Convert an absolute magnitude to solar luminosity in the same band.

    Computes:

    .. math::

        \\frac{L}{L_\\odot} = 10^{-0.4 (M - M_\\odot)}

    Parameters
    ----------
    abs_mag:
        Rest-frame absolute magnitude :math:`M` in the target passband.
    m_sun_band:
        Solar absolute magnitude :math:`M_\\odot` in the same passband and
        magnitude system. Defaults to ``4.65`` (SDSS :math:`r`-band AB,
        Willmer 2018, Table 3).

    Returns
    -------
    float
        Band luminosity :math:`L / L_\\odot` in solar units.
    """
    m = _validate_finite_float(abs_mag, "abs_mag")
    m_sun = _validate_finite_float(m_sun_band, "m_sun_band")
    log10_l = -0.4 * (m - m_sun)
    return _pow10_checked(log10_l, "luminosity_lsun")


def abs_mag_from_luminosity_solar(
    luminosity_lsun: float,
    *,
    m_sun_band: float = DEFAULT_SOLAR_R_AB_MAG,
) -> float:
    """Convert a band luminosity in solar units back to absolute magnitude.

    Exact round-trip inverse of :func:`luminosity_solar_from_abs_mag`:

    .. math::

        M = M_\\odot - 2.5 \\log_{10}(L / L_\\odot)

    Parameters
    ----------
    luminosity_lsun:
        Strictly positive band luminosity :math:`L / L_\\odot` in solar units.
    m_sun_band:
        Solar absolute magnitude :math:`M_\\odot` in the same passband and
        magnitude system. Defaults to ``4.65`` (SDSS :math:`r`-band AB,
        Willmer 2018, Table 3).

    Returns
    -------
    float
        Absolute magnitude :math:`M` in the target passband.
    """
    lum = _validate_positive_float(luminosity_lsun, "luminosity_lsun")
    m_sun = _validate_finite_float(m_sun_band, "m_sun_band")
    return _clean_zero(m_sun - 2.5 * math.log10(lum))


# ---------------------------------------------------------------------------
# Color-based stellar mass-to-light ratio relations
# ---------------------------------------------------------------------------


def get_bell03_relation(
    band: Bell03Band = "r",
    *,
    imf_offset_dex: float = BELL03_CHABRIER_IMF_OFFSET_DEX,
) -> ColorMLRelation:
    """Return the Bell et al. (2003, Table 7) :math:`(g - r)` relation metadata.

    Parameters
    ----------
    band:
        Target SDSS passband: ``"g"``, ``"r"``, ``"i"``, or ``"z"``.
    imf_offset_dex:
        Additive IMF shift in dex relative to the Bell et al. (2003)
        diet-Salpeter IMF. Defaults to ``-0.10`` (Chabrier/Kroupa IMF).

    Returns
    -------
    ColorMLRelation
        Frozen relation descriptor with intercept, slope, IMF offset, and citation.
    """
    if not isinstance(band, str):
        raise TypeError(f"band must be a str, got {type(band).__name__}")
    if band not in BELL03_GR_COEFFICIENTS:
        valid = ", ".join(repr(k) for k in BELL03_GR_COEFFICIENTS)
        raise ValueError(f"band must be one of {valid}, got {band!r}")
    offset = _validate_finite_float(imf_offset_dex, "imf_offset_dex")
    a_b, b_b = BELL03_GR_COEFFICIENTS[band]
    return ColorMLRelation(
        band=band,
        color_name="g - r",
        intercept=a_b,
        slope=b_b,
        imf_offset_dex=_clean_zero(offset),
        reference="Bell et al. (2003, ApJS, 149, 289, Table 7)",
    )


def bell03_ml_ratio_from_gr(
    g_minus_r: float,
    *,
    band: Bell03Band = "r",
    imf_offset_dex: float = BELL03_CHABRIER_IMF_OFFSET_DEX,
) -> float:
    """Compute the Bell et al. (2003) optical :math:`M_\\star / L_b` from :math:`(g - r)`.

    Implements Bell et al. (2003, ApJS, 149, 289, Table 7), extending
    Bell & de Jong (2001):

    .. math::

        \\log_{10}(M_\\star / L_b) = a_b + b_b (g - r) + \\Delta_{\\mathrm{IMF}}

    with coefficients :math:`(a_b, b_b)`:

    - ``"g"``: ``(-0.499, 1.519)``
    - ``"r"``: ``(-0.306, 1.097)``
    - ``"i"``: ``(-0.222, 0.864)``
    - ``"z"``: ``(-0.223, 0.689)``

    Parameters
    ----------
    g_minus_r:
        Rest-frame SDSS :math:`(g - r)` color in AB magnitudes.
    band:
        Luminosity passband: ``"g"``, ``"r"``, ``"i"``, or ``"z"``.
        Defaults to ``"r"``.
    imf_offset_dex:
        Additive IMF zero-point offset in dex relative to the Bell et al.
        (2003) diet-Salpeter IMF. Defaults to ``-0.10`` dex, converting to a
        Chabrier (2003) / Kroupa (2001) IMF. Pass ``0.0`` to recover the
        unshifted diet-Salpeter relation.

    Returns
    -------
    float
        Linear stellar mass-to-light ratio :math:`M_\\star / L_b` in
        :math:`M_\\odot / L_{\\odot,b}`.
    """
    color = _validate_finite_float(g_minus_r, "g_minus_r")
    rel = get_bell03_relation(band, imf_offset_dex=imf_offset_dex)
    log10_ml = rel.intercept + rel.slope * color + rel.imf_offset_dex
    return _pow10_checked(log10_ml, "bell03_ml_ratio")


def get_zibetti09_relation(band: Zibetti09Band = "i") -> ColorMLRelation:
    """Return the Zibetti, Charlot & Rix (2009, Table B1) :math:`(g - i)` metadata.

    Parameters
    ----------
    band:
        Target passband: ``"i"``, ``"r"``, or ``"H"``.

    Returns
    -------
    ColorMLRelation
        Frozen relation descriptor with intercept, slope, and citation.
    """
    if not isinstance(band, str):
        raise TypeError(f"band must be a str, got {type(band).__name__}")
    if band not in ZIBETTI09_GI_COEFFICIENTS:
        valid = ", ".join(repr(k) for k in ZIBETTI09_GI_COEFFICIENTS)
        raise ValueError(f"band must be one of {valid}, got {band!r}")
    a_b, b_b = ZIBETTI09_GI_COEFFICIENTS[band]
    return ColorMLRelation(
        band=band,
        color_name="g - i",
        intercept=a_b,
        slope=b_b,
        imf_offset_dex=0.0,
        reference="Zibetti, Charlot & Rix (2009, MNRAS, 400, 1181, Table B1)",
    )


def zibetti09_ml_ratio_from_gi(
    g_minus_i: float,
    *,
    band: Zibetti09Band = "i",
) -> float:
    """Compute the Zibetti et al. (2009) Chabrier-IMF :math:`M_\\star / L_b` from :math:`(g - i)`.

    Implements Zibetti, Charlot & Rix (2009, MNRAS, 400, 1181, Table B1):

    .. math::

        \\log_{10}(M_\\star / L_b) = a_b + b_b (g - i)

    with Chabrier-IMF coefficients :math:`(a_b, b_b)`:

    - ``"i"``: ``(-0.963, 1.032)``
    - ``"r"``: ``(-1.077, 1.157)``
    - ``"H"``: ``(-1.135, 0.567)``

    Parameters
    ----------
    g_minus_i:
        Rest-frame SDSS :math:`(g - i)` color in AB magnitudes.
    band:
        Luminosity passband: ``"i"``, ``"r"``, or ``"H"``. Defaults to ``"i"``.

    Returns
    -------
    float
        Linear stellar mass-to-light ratio :math:`M_\\star / L_b` in
        :math:`M_\\odot / L_{\\odot,b}`.
    """
    color = _validate_finite_float(g_minus_i, "g_minus_i")
    rel = get_zibetti09_relation(band)
    log10_ml = rel.intercept + rel.slope * color
    return _pow10_checked(log10_ml, "zibetti09_ml_ratio")


# ---------------------------------------------------------------------------
# Direct stellar mass estimators
# ---------------------------------------------------------------------------


def taylor11_gama_stellar_mass_msun(
    m_i_abs: float,
    g_minus_i: float,
) -> float:
    """Estimate galaxy stellar mass via the Taylor et al. (2011) GAMA relation.

    Implements Taylor et al. (2011, MNRAS, 418, 1587, Eq. 8) for a
    Chabrier (2003) IMF:

    .. math::

        \\log_{10}(M_\\star / M_\\odot) = 1.15 + 0.70 (g - i) - 0.40 M_i

    Brighter (more negative :math:`M_i`) and redder (larger :math:`g - i`)
    galaxies yield higher stellar masses. For example, at
    :math:`M_i = -21.0` and :math:`(g - i) = 1.0`,
    :math:`\\log_{10}(M_\\star / M_\\odot) = 10.25`.

    Parameters
    ----------
    m_i_abs:
        Rest-frame SDSS :math:`i`-band AB absolute magnitude :math:`M_i`.
    g_minus_i:
        Rest-frame SDSS :math:`(g - i)` color in AB magnitudes.

    Returns
    -------
    float
        Estimated stellar mass :math:`M_\\star` in solar masses :math:`M_\\odot`.
    """
    m_i = _validate_finite_float(m_i_abs, "m_i_abs")
    color = _validate_finite_float(g_minus_i, "g_minus_i")
    log10_mstar = (
        TAYLOR11_ZERO_POINT
        + TAYLOR11_COLOR_SLOPE * color
        + TAYLOR11_MAG_SLOPE * m_i
    )
    return _pow10_checked(log10_mstar, "taylor11_stellar_mass_msun")


def stellar_mass_from_mag_and_ml_msun(
    abs_mag: float,
    ml_ratio: float,
    *,
    m_sun_band: float = DEFAULT_SOLAR_R_AB_MAG,
) -> float:
    """Compute stellar mass from absolute magnitude and mass-to-light ratio.

    Computes:

    .. math::

        M_\\star = (M / L) \\cdot 10^{-0.4 (M - M_\\odot)}

    Parameters
    ----------
    abs_mag:
        Rest-frame absolute magnitude :math:`M` in the target passband.
    ml_ratio:
        Strictly positive stellar mass-to-light ratio :math:`M_\\star / L`
        in :math:`M_\\odot / L_\\odot`.
    m_sun_band:
        Solar absolute magnitude :math:`M_\\odot` in the same passband.
        Defaults to ``4.65`` (SDSS :math:`r`-band AB, Willmer 2018, Table 3).

    Returns
    -------
    float
        Stellar mass :math:`M_\\star` in solar masses :math:`M_\\odot`.
    """
    m = _validate_finite_float(abs_mag, "abs_mag")
    ml = _validate_positive_float(ml_ratio, "ml_ratio")
    m_sun = _validate_finite_float(m_sun_band, "m_sun_band")
    log10_mstar = math.log10(ml) - 0.4 * (m - m_sun)
    return _pow10_checked(log10_mstar, "stellar_mass_msun")


# ---------------------------------------------------------------------------
# Structured summary evaluators
# ---------------------------------------------------------------------------


def evaluate_bell03_stellar_mass(
    abs_mag: float,
    g_minus_r: float,
    *,
    band: Bell03Band = "r",
    imf_offset_dex: float = BELL03_CHABRIER_IMF_OFFSET_DEX,
    m_sun_band: float | None = None,
) -> StellarMassEstimate:
    """Evaluate a complete Bell et al. (2003) stellar mass estimate.

    Parameters
    ----------
    abs_mag:
        Rest-frame AB absolute magnitude :math:`M_b` in ``band``.
    g_minus_r:
        Rest-frame SDSS :math:`(g - r)` color in AB magnitudes.
    band:
        Target SDSS passband: ``"g"``, ``"r"``, ``"i"``, or ``"z"``.
    imf_offset_dex:
        Additive IMF shift in dex (default ``-0.10`` for Chabrier/Kroupa).
    m_sun_band:
        Optional override for the solar AB absolute magnitude in ``band``.
        Defaults to ``SOLAR_AB_ABS_MAG[band]`` (Willmer 2018, Table 3).

    Returns
    -------
    StellarMassEstimate
        Frozen summary containing luminosity, :math:`M/L`, and stellar mass.
    """
    m = _validate_finite_float(abs_mag, "abs_mag")
    ml = bell03_ml_ratio_from_gr(
        g_minus_r,
        band=band,
        imf_offset_dex=imf_offset_dex,
    )
    m_sun = (
        solar_ab_abs_mag(band)
        if m_sun_band is None
        else _validate_finite_float(m_sun_band, "m_sun_band")
    )
    lum = luminosity_solar_from_abs_mag(m, m_sun_band=m_sun)
    mstar = stellar_mass_from_mag_and_ml_msun(m, ml, m_sun_band=m_sun)
    return StellarMassEstimate(
        method="bell03",
        band=band,
        abs_mag=_clean_zero(m),
        m_sun_band=_clean_zero(m_sun),
        luminosity_lsun=lum,
        ml_ratio=ml,
        log10_ml_ratio=_clean_zero(math.log10(ml)),
        stellar_mass_msun=mstar,
        log10_stellar_mass_msun=_clean_zero(math.log10(mstar)),
    )


def evaluate_zibetti09_stellar_mass(
    abs_mag: float,
    g_minus_i: float,
    *,
    band: Zibetti09Band = "i",
    m_sun_band: float | None = None,
) -> StellarMassEstimate:
    """Evaluate a complete Zibetti, Charlot & Rix (2009) stellar mass estimate.

    Parameters
    ----------
    abs_mag:
        Rest-frame AB absolute magnitude :math:`M_b` in ``band``.
    g_minus_i:
        Rest-frame SDSS :math:`(g - i)` color in AB magnitudes.
    band:
        Target passband: ``"i"``, ``"r"``, or ``"H"``. Defaults to ``"i"``.
    m_sun_band:
        Optional override for the solar AB absolute magnitude in ``band``.
        Defaults to ``SOLAR_AB_ABS_MAG[band]`` (Willmer 2018, Table 3).

    Returns
    -------
    StellarMassEstimate
        Frozen summary containing luminosity, :math:`M/L`, and stellar mass.
    """
    m = _validate_finite_float(abs_mag, "abs_mag")
    ml = zibetti09_ml_ratio_from_gi(g_minus_i, band=band)
    m_sun = (
        solar_ab_abs_mag(band)
        if m_sun_band is None
        else _validate_finite_float(m_sun_band, "m_sun_band")
    )
    lum = luminosity_solar_from_abs_mag(m, m_sun_band=m_sun)
    mstar = stellar_mass_from_mag_and_ml_msun(m, ml, m_sun_band=m_sun)
    return StellarMassEstimate(
        method="zibetti09",
        band=band,
        abs_mag=_clean_zero(m),
        m_sun_band=_clean_zero(m_sun),
        luminosity_lsun=lum,
        ml_ratio=ml,
        log10_ml_ratio=_clean_zero(math.log10(ml)),
        stellar_mass_msun=mstar,
        log10_stellar_mass_msun=_clean_zero(math.log10(mstar)),
    )


def evaluate_taylor11_stellar_mass(
    m_i_abs: float,
    g_minus_i: float,
    *,
    m_sun_i: float = SOLAR_AB_ABS_MAG["i"],
) -> StellarMassEstimate:
    """Evaluate a complete Taylor et al. (2011) GAMA stellar mass estimate.

    Parameters
    ----------
    m_i_abs:
        Rest-frame SDSS :math:`i`-band AB absolute magnitude :math:`M_i`.
    g_minus_i:
        Rest-frame SDSS :math:`(g - i)` color in AB magnitudes.
    m_sun_i:
        Solar :math:`i`-band AB absolute magnitude used to report the
        implied :math:`L_i / L_{\\odot,i}` and effective :math:`M_\\star / L_i`.
        Defaults to ``SOLAR_AB_ABS_MAG["i"]`` (``4.53``, Willmer 2018).

    Returns
    -------
    StellarMassEstimate
        Frozen summary containing :math:`i`-band luminosity, implied
        :math:`M_\\star / L_i`, and Taylor et al. (2011) stellar mass.
    """
    m_i = _validate_finite_float(m_i_abs, "m_i_abs")
    m_sun = _validate_finite_float(m_sun_i, "m_sun_i")
    mstar = taylor11_gama_stellar_mass_msun(m_i, g_minus_i)
    lum = luminosity_solar_from_abs_mag(m_i, m_sun_band=m_sun)
    log10_mstar = math.log10(mstar)
    log10_ml = log10_mstar - math.log10(lum)
    ml = _pow10_checked(log10_ml, "taylor11_effective_ml_ratio")
    return StellarMassEstimate(
        method="taylor11",
        band="i",
        abs_mag=_clean_zero(m_i),
        m_sun_band=_clean_zero(m_sun),
        luminosity_lsun=lum,
        ml_ratio=ml,
        log10_ml_ratio=_clean_zero(log10_ml),
        stellar_mass_msun=mstar,
        log10_stellar_mass_msun=_clean_zero(log10_mstar),
    )
