"""Pure-Python rest-frame UVJ & NUVrK galaxy color selection, K-corrections & reddening.

Zero-dependency, offline utilities implementing canonical extragalactic
color-color selection criteria, exact power-law K-corrections, dust reddening
color shifts, and distance-modulus photometric conversions:

- Williams et al. (2009) redshift-dependent rest-frame :math:`UVJ` quiescent,
  star-forming, and dusty star-forming classification.
- Whitaker et al. (2011) rest-frame :math:`UVJ` quiescent selection criterion.
- Arnouts et al. (2013) rest-frame :math:`NUVrK` quiescent vs. star-forming
  classification.
- Bell et al. (2004) evolving red-sequence :math:`(U - V)` color-magnitude
  separator.
- Hogg et al. (2002) exact AB-magnitude power-law K-corrections parameterized
  either by frequency spectral index :math:`\\alpha_\\nu`
  (:math:`F_\\nu \\propto \\nu^{\\alpha_\\nu}`) or UV continuum slope
  :math:`\\beta` (:math:`F_\\lambda \\propto \\lambda^\\beta`).
- Dust reddening color shifts and color-color reddening vectors.
- Exact distance-modulus inversion from apparent to absolute magnitude.

References
----------
- Hogg, D. W., Baldry, I. K., Blanton, M. R., & Eisenstein, D. J. (2002),
  arXiv:astro-ph/0210394 ("The K correction", Section 2, Eq. 13).
- Bell, E. F., Wolf, C., Meisenheimer, K., et al. (2004), ApJ, 608, 752,
  Eq. 2 (COMBO-17 evolving red-sequence U-V color-magnitude relation).
- Williams, R. J., Quadri, R. F., Franx, M., van Dokkum, P., & Labbé, I.
  (2009), ApJ, 691, 1879, Eqs. 4–6 (rest-frame UVJ quiescent selection).
- Whitaker, K. E., Labbé, I., van Dokkum, P. G., et al. (2011), ApJ, 735, 86,
  Eq. 14 (NEWFIRM rest-frame UVJ quiescent selection).
- Arnouts, S., Le Floc'h, E., Chevallard, J., et al. (2013), A&A, 558, A67,
  Section 2.1, Eq. 1 (rest-frame NUVrK galaxy classification).
"""

from __future__ import annotations

from dataclasses import dataclass
import math
from typing import Literal

__all__ = [
    "ARNOUTS13_NUV_R_MIN",
    "ARNOUTS13_R_K_MAX",
    "ARNOUTS13_SLOPE",
    "ARNOUTS13_INTERCEPT",
    "BELL04_INTERCEPT",
    "BELL04_LUMINOSITY_SLOPE",
    "BELL04_MAG_PIVOT",
    "BELL04_REDSHIFT_SLOPE",
    "WHITAKER11_INTERCEPT",
    "WHITAKER11_SLOPE",
    "WHITAKER11_U_V_MIN",
    "WHITAKER11_V_J_MAX",
    "WILLIAMS09_OFFSET_HIGH_Z",
    "WILLIAMS09_OFFSET_LOW_Z",
    "WILLIAMS09_OFFSET_MID_Z",
    "WILLIAMS09_SLOPE",
    "WILLIAMS09_U_V_MIN",
    "WILLIAMS09_V_J_MAX",
    "AbsoluteMagnitudeSummary",
    "GalaxyColorClass",
    "NUVrKClassification",
    "ReddeningVector",
    "UVJClassification",
    "absolute_mag_from_apparent",
    "arnouts13_nuvrk_classify",
    "arnouts13_nuvrk_evaluate",
    "arnouts13_nuvrk_quiescent",
    "bell04_red_sequence_u_minus_v",
    "color_reddening_shift",
    "color_reddening_vector",
    "distance_modulus_mag",
    "evaluate_absolute_mag",
    "powerlaw_k_correction_from_beta_mag",
    "powerlaw_k_correction_mag",
    "whitaker11_uvj_quiescent",
    "williams09_uvj_classify",
    "williams09_uvj_diagonal_offset",
    "williams09_uvj_evaluate",
]

GalaxyColorClass = Literal["quiescent", "star_forming", "dusty_star_forming"]

# ---------------------------------------------------------------------------
# Published literature constants
# ---------------------------------------------------------------------------

# Williams et al. (2009, ApJ, 691, 1879, Eqs. 4–6)
WILLIAMS09_U_V_MIN: float = 1.3
WILLIAMS09_V_J_MAX: float = 1.6
WILLIAMS09_SLOPE: float = 0.88
WILLIAMS09_OFFSET_LOW_Z: float = 0.69  # 0.0 <= z < 0.5
WILLIAMS09_OFFSET_MID_Z: float = 0.59  # 0.5 <= z < 1.0
WILLIAMS09_OFFSET_HIGH_Z: float = 0.49  # z >= 1.0

# Whitaker et al. (2011, ApJ, 735, 86, Eq. 14)
WHITAKER11_U_V_MIN: float = 1.3
WHITAKER11_V_J_MAX: float = 1.5
WHITAKER11_SLOPE: float = 0.8
WHITAKER11_INTERCEPT: float = 0.7

# Arnouts et al. (2013, A&A, 558, A67, Section 2.1, Eq. 1)
ARNOUTS13_NUV_R_MIN: float = 3.75
ARNOUTS13_R_K_MAX: float = 1.3
ARNOUTS13_SLOPE: float = 1.37
ARNOUTS13_INTERCEPT: float = 3.2

# Bell et al. (2004, ApJ, 608, 752, Eq. 2)
BELL04_INTERCEPT: float = 1.15
BELL04_REDSHIFT_SLOPE: float = -0.31
BELL04_LUMINOSITY_SLOPE: float = -0.08
BELL04_MAG_PIVOT: float = 20.0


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


def _validate_non_negative_float(value: object, name: str) -> float:
    """Validate that ``value`` is a finite non-negative real number."""
    result = _validate_finite_float(value, name)
    if result < 0.0:
        raise ValueError(f"{name} must be >= 0, got {result!r}")
    return result


def _validate_positive_float(value: object, name: str) -> float:
    """Validate that ``value`` is a finite strictly positive real number."""
    result = _validate_finite_float(value, name)
    if result <= 0.0:
        raise ValueError(f"{name} must be > 0, got {result!r}")
    return result


def _clean_zero(value: float) -> float:
    """Normalize negative zero ``-0.0`` to ``0.0``."""
    return 0.0 if value == 0.0 else value


# ---------------------------------------------------------------------------
# Frozen result dataclasses
# ---------------------------------------------------------------------------


@dataclass(frozen=True)
class UVJClassification:
    """Result of a Williams et al. (2009) rest-frame :math:`UVJ` classification.

    Attributes
    ----------
    category:
        One of ``"quiescent"``, ``"star_forming"``, or ``"dusty_star_forming"``.
    u_minus_v:
        Rest-frame :math:`(U - V)` color in magnitudes.
    v_minus_j:
        Rest-frame :math:`(V - J)` color in magnitudes.
    redshift:
        Galaxy redshift :math:`z \\ge 0`.
    diagonal_offset:
        Redshift-dependent intercept in
        :math:`(U - V) > 0.88 (V - J) + \\mathrm{offset}(z)`.
    diagonal_margin:
        Signed vertical distance above the diagonal separator:
        :math:`(U - V) - [0.88 (V - J) + \\mathrm{offset}(z)]`.
    """

    category: GalaxyColorClass
    u_minus_v: float
    v_minus_j: float
    redshift: float
    diagonal_offset: float
    diagonal_margin: float


@dataclass(frozen=True)
class NUVrKClassification:
    """Result of an Arnouts et al. (2013) rest-frame :math:`NUVrK` classification.

    Attributes
    ----------
    category:
        One of ``"quiescent"``, ``"star_forming"``, or ``"dusty_star_forming"``.
    nuv_minus_r:
        Rest-frame :math:`(NUV - r)` AB color in magnitudes.
    r_minus_k:
        Rest-frame :math:`(r - K)` AB color in magnitudes.
    diagonal_margin:
        Signed vertical distance above the Arnouts et al. (2013) diagonal:
        :math:`(NUV - r) - [1.37 (r - K) + 3.2]`.
    """

    category: GalaxyColorClass
    nuv_minus_r: float
    r_minus_k: float
    diagonal_margin: float


@dataclass(frozen=True)
class ReddeningVector:
    """Dust reddening vector in a two-color diagram.

    Attributes
    ----------
    ebv_mag:
        Color excess :math:`E(B - V)` in magnitudes (:math:`\\ge 0`).
    delta_color_x:
        Reddening shift in the horizontal color :math:`\\Delta(m_3 - m_4)`.
    delta_color_y:
        Reddening shift in the vertical color :math:`\\Delta(m_1 - m_2)`.
    slope_dy_dx:
        Direction slope :math:`\\Delta y / \\Delta x = (k_1 - k_2) / (k_3 - k_4)`
        (``None`` when :math:`k_3 == k_4`).
    """

    ebv_mag: float
    delta_color_x: float
    delta_color_y: float
    slope_dy_dx: float | None


@dataclass(frozen=True)
class AbsoluteMagnitudeSummary:
    """Photometric conversion summary from apparent to absolute magnitude.

    Attributes
    ----------
    apparent_mag:
        Observed apparent magnitude :math:`m`.
    luminosity_distance_mpc:
        Luminosity distance :math:`D_L` in Mpc.
    distance_modulus_mag:
        Distance modulus :math:`\\mu = 5 \\log_{10}(D_L / \\mathrm{Mpc}) + 25`.
    k_corr_mag:
        K-correction :math:`K(z)` in magnitudes.
    a_ext_mag:
        Foreground/internal extinction :math:`A_{\\mathrm{ext}}` in magnitudes.
    absolute_mag:
        Rest-frame absolute magnitude :math:`M = m - \\mu - K(z) - A_{\\mathrm{ext}}`.
    """

    apparent_mag: float
    luminosity_distance_mpc: float
    distance_modulus_mag: float
    k_corr_mag: float
    a_ext_mag: float
    absolute_mag: float


# ---------------------------------------------------------------------------
# UVJ & NUVrK galaxy color selection
# ---------------------------------------------------------------------------


def williams09_uvj_diagonal_offset(redshift: float) -> float:
    """Return the Williams et al. (2009) :math:`UVJ` diagonal intercept for ``redshift``.

    Implements the redshift-dependent diagonal intercept from Williams et al.
    (2009, ApJ, 691, 1879, Eqs. 4–6):

    - ``0.69`` for :math:`0 \\le z < 0.5` (Eq. 4)
    - ``0.59`` for :math:`0.5 \\le z < 1.0` (Eq. 5)
    - ``0.49`` for :math:`z \\ge 1.0` (Eq. 6)

    Parameters
    ----------
    redshift:
        Galaxy redshift :math:`z \\ge 0`.

    Returns
    -------
    float
        Diagonal intercept in magnitudes.
    """
    z = _validate_non_negative_float(redshift, "redshift")
    if z < 0.5:
        return WILLIAMS09_OFFSET_LOW_Z
    if z < 1.0:
        return WILLIAMS09_OFFSET_MID_Z
    return WILLIAMS09_OFFSET_HIGH_Z


def williams09_uvj_evaluate(
    u_minus_v: float,
    v_minus_j: float,
    *,
    redshift: float = 0.5,
) -> UVJClassification:
    """Evaluate the Williams et al. (2009) rest-frame :math:`UVJ` classification.

    A galaxy is classified as ``"quiescent"`` if all three criteria from
    Williams et al. (2009, ApJ, 691, 1879, Eqs. 4–6) hold:

    .. math::

        (U - V) > 1.3, \\quad (V - J) < 1.6, \\quad
        (U - V) > 0.88 (V - J) + \\mathrm{offset}(z)

    Galaxies outside the quiescent box with red optical and near-IR colors
    (:math:`U - V > 1.3` and :math:`V - J \\ge 1.6`) are classified as
    ``"dusty_star_forming"``; all remaining galaxies are classified as
    ``"star_forming"``.

    Parameters
    ----------
    u_minus_v:
        Rest-frame :math:`(U - V)` color in magnitudes.
    v_minus_j:
        Rest-frame :math:`(V - J)` color in magnitudes.
    redshift:
        Galaxy redshift :math:`z \\ge 0` (default ``0.5``).

    Returns
    -------
    UVJClassification
        Frozen dataclass containing the classification label and diagonal margin.
    """
    uv = _validate_finite_float(u_minus_v, "u_minus_v")
    vj = _validate_finite_float(v_minus_j, "v_minus_j")
    z = _validate_non_negative_float(redshift, "redshift")

    offset = williams09_uvj_diagonal_offset(z)
    diagonal_threshold = WILLIAMS09_SLOPE * vj + offset
    margin = uv - diagonal_threshold

    if uv > WILLIAMS09_U_V_MIN and vj < WILLIAMS09_V_J_MAX and margin > 0.0:
        category: GalaxyColorClass = "quiescent"
    elif uv > WILLIAMS09_U_V_MIN and vj >= WILLIAMS09_V_J_MAX:
        category = "dusty_star_forming"
    else:
        category = "star_forming"

    return UVJClassification(
        category=category,
        u_minus_v=uv,
        v_minus_j=vj,
        redshift=z,
        diagonal_offset=offset,
        diagonal_margin=margin,
    )


def williams09_uvj_classify(
    u_minus_v: float,
    v_minus_j: float,
    *,
    redshift: float = 0.5,
) -> GalaxyColorClass:
    """Classify a galaxy in the Williams et al. (2009) rest-frame :math:`UVJ` diagram.

    Convenience wrapper around :func:`williams09_uvj_evaluate` returning the
    classification string directly (``"quiescent"``, ``"dusty_star_forming"``,
    or ``"star_forming"``).

    Parameters
    ----------
    u_minus_v:
        Rest-frame :math:`(U - V)` color in magnitudes.
    v_minus_j:
        Rest-frame :math:`(V - J)` color in magnitudes.
    redshift:
        Galaxy redshift :math:`z \\ge 0` (default ``0.5``).

    Returns
    -------
    Literal["quiescent", "star_forming", "dusty_star_forming"]
        Williams et al. (2009) :math:`UVJ` galaxy class.
    """
    return williams09_uvj_evaluate(u_minus_v, v_minus_j, redshift=redshift).category


def whitaker11_uvj_quiescent(
    u_minus_v: float,
    v_minus_j: float,
    *,
    redshift: float = 1.0,
) -> bool:
    """Test whether a galaxy satisfies the Whitaker et al. (2011) :math:`UVJ` quiescent cut.

    Implements Whitaker et al. (2011, ApJ, 735, 86, Eq. 14) for rest-frame
    :math:`UVJ` selection (calibrated over :math:`0 < z < 3.5` in the NEWFIRM
    Medium-Band Survey):

    .. math::

        (U - V) > 0.8 (V - J) + 0.7, \\quad (U - V) > 1.3, \\quad (V - J) < 1.5

    The redshift argument is validated to be non-negative (:math:`z \\ge 0`)
    for interface consistency with redshift-dependent :math:`UVJ` criteria;
    the Whitaker et al. (2011) Eq. 14 cuts are redshift-independent across
    their calibrated range.

    Parameters
    ----------
    u_minus_v:
        Rest-frame :math:`(U - V)` color in magnitudes.
    v_minus_j:
        Rest-frame :math:`(V - J)` color in magnitudes.
    redshift:
        Galaxy redshift :math:`z \\ge 0` (default ``1.0``).

    Returns
    -------
    bool
        ``True`` if the galaxy lies strictly inside the Whitaker et al. (2011)
        quiescent box, ``False`` otherwise.
    """
    uv = _validate_finite_float(u_minus_v, "u_minus_v")
    vj = _validate_finite_float(v_minus_j, "v_minus_j")
    _validate_non_negative_float(redshift, "redshift")

    return (
        uv > WHITAKER11_U_V_MIN
        and vj < WHITAKER11_V_J_MAX
        and uv > WHITAKER11_SLOPE * vj + WHITAKER11_INTERCEPT
    )


def arnouts13_nuvrk_evaluate(
    nuv_minus_r: float,
    r_minus_k: float,
) -> NUVrKClassification:
    """Evaluate the Arnouts et al. (2013) rest-frame :math:`NUVrK` classification.

    Implements the rest-frame AB color-color quiescent box of Arnouts et al.
    (2013, A&A, 558, A67, Section 2.1, Eq. 1):

    .. math::

        (NUV - r) > 3.75, \\quad (r - K) < 1.3, \\quad
        (NUV - r) > 1.37 (r - K) + 3.2

    Galaxies outside the quiescent box with :math:`(NUV - r) > 3.75` and
    :math:`(r - K) \\ge 1.3` are classified as ``"dusty_star_forming"``; all
    remaining galaxies are classified as ``"star_forming"``.

    Parameters
    ----------
    nuv_minus_r:
        Rest-frame :math:`(NUV - r)` AB color in magnitudes.
    r_minus_k:
        Rest-frame :math:`(r - K)` AB color in magnitudes.

    Returns
    -------
    NUVrKClassification
        Frozen dataclass containing the classification label and diagonal margin.
    """
    nuvr = _validate_finite_float(nuv_minus_r, "nuv_minus_r")
    rk = _validate_finite_float(r_minus_k, "r_minus_k")

    margin = nuvr - (ARNOUTS13_SLOPE * rk + ARNOUTS13_INTERCEPT)

    if nuvr > ARNOUTS13_NUV_R_MIN and rk < ARNOUTS13_R_K_MAX and margin > 0.0:
        category: GalaxyColorClass = "quiescent"
    elif nuvr > ARNOUTS13_NUV_R_MIN and rk >= ARNOUTS13_R_K_MAX:
        category = "dusty_star_forming"
    else:
        category = "star_forming"

    return NUVrKClassification(
        category=category,
        nuv_minus_r=nuvr,
        r_minus_k=rk,
        diagonal_margin=margin,
    )


def arnouts13_nuvrk_classify(
    nuv_minus_r: float,
    r_minus_k: float,
) -> GalaxyColorClass:
    """Classify a galaxy in the Arnouts et al. (2013) rest-frame :math:`NUVrK` plane.

    Parameters
    ----------
    nuv_minus_r:
        Rest-frame :math:`(NUV - r)` AB color in magnitudes.
    r_minus_k:
        Rest-frame :math:`(r - K)` AB color in magnitudes.

    Returns
    -------
    Literal["quiescent", "star_forming", "dusty_star_forming"]
        Arnouts et al. (2013) :math:`NUVrK` galaxy class.
    """
    return arnouts13_nuvrk_evaluate(nuv_minus_r, r_minus_k).category


def arnouts13_nuvrk_quiescent(
    nuv_minus_r: float,
    r_minus_k: float,
) -> bool:
    """Return ``True`` if a galaxy lies in the Arnouts et al. (2013) quiescent box."""
    return arnouts13_nuvrk_classify(nuv_minus_r, r_minus_k) == "quiescent"


# ---------------------------------------------------------------------------
# Red-sequence color-magnitude separator
# ---------------------------------------------------------------------------


def bell04_red_sequence_u_minus_v(
    m_v_abs: float,
    *,
    redshift: float = 0.0,
    h: float = 0.7,
) -> float:
    """Compute the Bell et al. (2004) evolving red-sequence :math:`(U - V)` cut.

    Implements Bell et al. (2004, ApJ, 608, 752, Eq. 2), which defines the
    rest-frame Vega :math:`(U - V)` color threshold separating red-sequence
    galaxies from the blue cloud as a function of rest-frame absolute
    :math:`V`-band magnitude and redshift:

    .. math::

        (U - V)_{\\mathrm{cut}} = 1.15 - 0.31 z
        - 0.08 \\left(M_V - 5 \\log_{10} h + 20\\right)

    Parameters
    ----------
    m_v_abs:
        Rest-frame absolute :math:`V`-band magnitude :math:`M_V`
        (for a cosmology with dimensionless Hubble parameter ``h``).
    redshift:
        Galaxy redshift :math:`z \\ge 0` (default ``0.0``).
    h:
        Dimensionless Hubble parameter :math:`H_0 / (100\\,\\mathrm{km\\,s^{-1}\\,Mpc^{-1}})`
        (must be strictly positive; default ``0.7``).

    Returns
    -------
    float
        Rest-frame :math:`(U - V)` red-sequence color threshold in magnitudes.
    """
    mv = _validate_finite_float(m_v_abs, "m_v_abs")
    z = _validate_non_negative_float(redshift, "redshift")
    h_val = _validate_positive_float(h, "h")

    mv_5logh = mv - 5.0 * math.log10(h_val)
    return (
        BELL04_INTERCEPT
        + BELL04_REDSHIFT_SLOPE * z
        + BELL04_LUMINOSITY_SLOPE * (mv_5logh + BELL04_MAG_PIVOT)
    )


# ---------------------------------------------------------------------------
# Power-law K-corrections (Hogg et al. 2002)
# ---------------------------------------------------------------------------


def powerlaw_k_correction_mag(
    redshift: float,
    *,
    alpha_nu: float = -0.5,
) -> float:
    """Compute the exact AB-magnitude K-correction for a power-law SED.

    For a single-band observation of a power-law spectrum
    :math:`F_\\nu \\propto \\nu^{\\alpha_\\nu}`, Hogg et al. (2002,
    arXiv:astro-ph/0210394, Section 2) gives the exact K-correction:

    .. math::

        K(z) = -2.5 (1 + \\alpha_\\nu) \\log_{10}(1 + z)

    Special cases:

    - :math:`z = 0 \\implies K(0) = 0.0` for all :math:`\\alpha_\\nu`.
    - :math:`\\alpha_\\nu = -1.0` (:math:`F_\\nu \\propto \\nu^{-1}`, i.e.
      :math:`\\nu F_\\nu = \\mathrm{const}`) :math:`\\implies K(z) = 0.0` for
      all :math:`z \\ge 0`.
    - :math:`\\alpha_\\nu = 0.0` (flat in :math:`F_\\nu`)
      :math:`\\implies K(z) = -2.5 \\log_{10}(1 + z)` (pure bandwidth stretching).

    Parameters
    ----------
    redshift:
        Source redshift :math:`z \\ge 0`.
    alpha_nu:
        Frequency spectral index :math:`\\alpha_\\nu` in
        :math:`F_\\nu \\propto \\nu^{\\alpha_\\nu}` (default ``-0.5``).

    Returns
    -------
    float
        AB-magnitude K-correction :math:`K(z)` in magnitudes.
    """
    z = _validate_non_negative_float(redshift, "redshift")
    alpha = _validate_finite_float(alpha_nu, "alpha_nu")

    if z == 0.0 or alpha == -1.0:
        return 0.0
    return _clean_zero(-2.5 * (1.0 + alpha) * math.log10(1.0 + z))


def powerlaw_k_correction_from_beta_mag(
    redshift: float,
    uv_slope_beta: float,
) -> float:
    """Compute the exact AB-magnitude K-correction from a UV continuum slope :math:`\\beta`.

    For a power-law continuum parameterized in wavelength as
    :math:`F_\\lambda \\propto \\lambda^\\beta`, the flux-density conversion
    :math:`F_\\nu \\propto \\lambda^2 F_\\lambda \\propto \\nu^{-(\\beta + 2)}`
    implies :math:`\\alpha_\\nu = -(\\beta + 2)`, yielding:

    .. math::

        K(z) = 2.5 (1 + \\beta) \\log_{10}(1 + z)

    Special cases:

    - :math:`z = 0 \\implies K(0) = 0.0`.
    - :math:`\\beta = -1.0` (:math:`\\alpha_\\nu = -1.0`)
      :math:`\\implies K(z) = 0.0` for all :math:`z \\ge 0`.
    - :math:`\\beta = -2.0` (flat in :math:`F_\\nu`, :math:`\\alpha_\\nu = 0`)
      :math:`\\implies K(z) = -2.5 \\log_{10}(1 + z)`.

    Parameters
    ----------
    redshift:
        Source redshift :math:`z \\ge 0`.
    uv_slope_beta:
        UV continuum slope :math:`\\beta` in :math:`F_\\lambda \\propto \\lambda^\\beta`.

    Returns
    -------
    float
        AB-magnitude K-correction :math:`K(z)` in magnitudes.
    """
    z = _validate_non_negative_float(redshift, "redshift")
    beta = _validate_finite_float(uv_slope_beta, "uv_slope_beta")

    if z == 0.0 or beta == -1.0:
        return 0.0
    return _clean_zero(2.5 * (1.0 + beta) * math.log10(1.0 + z))


# ---------------------------------------------------------------------------
# Dust reddening color shift & color-color reddening vector
# ---------------------------------------------------------------------------


def color_reddening_shift(
    ebv_mag: float,
    k_band1: float,
    k_band2: float,
) -> float:
    """Compute the dust reddening shift :math:`\\Delta(m_1 - m_2)` in a single color.

    Given color excess :math:`E(B - V)` and total-to-selective extinction curve
    values :math:`k_i = A_i / E(B - V)` in bands 1 and 2:

    .. math::

        \\Delta(m_1 - m_2) = A_1 - A_2 = E(B - V) (k_1 - k_2)

    For a standard color with band 1 bluer than band 2 (:math:`k_1 > k_2`),
    dust reddening produces a positive shift :math:`\\Delta(m_1 - m_2) > 0`.

    Parameters
    ----------
    ebv_mag:
        Color excess :math:`E(B - V)` in magnitudes (:math:`\\ge 0`).
    k_band1:
        Extinction curve value :math:`k_1 = A_1 / E(B - V)` for band 1.
    k_band2:
        Extinction curve value :math:`k_2 = A_2 / E(B - V)` for band 2.

    Returns
    -------
    float
        Reddening color shift :math:`\\Delta(m_1 - m_2)` in magnitudes.
    """
    ebv = _validate_non_negative_float(ebv_mag, "ebv_mag")
    k1 = _validate_finite_float(k_band1, "k_band1")
    k2 = _validate_finite_float(k_band2, "k_band2")

    return _clean_zero(ebv * (k1 - k2))


def color_reddening_vector(
    ebv_mag: float,
    *,
    k_y1: float,
    k_y2: float,
    k_x1: float,
    k_x2: float,
) -> ReddeningVector:
    """Compute a two-color dust reddening vector :math:`(\\Delta x, \\Delta y)`.

    For a color-color diagram with vertical color :math:`y = m_{y1} - m_{y2}`
    (e.g. :math:`U - V` or :math:`NUV - r`) and horizontal color
    :math:`x = m_{x1} - m_{x2}` (e.g. :math:`V - J` or :math:`r - K`),
    computes the reddening displacements and vector slope
    :math:`(k_{y1} - k_{y2}) / (k_{x1} - k_{x2})`.

    Parameters
    ----------
    ebv_mag:
        Color excess :math:`E(B - V)` in magnitudes (:math:`\\ge 0`).
    k_y1:
        Extinction curve value for the bluer band of the vertical color.
    k_y2:
        Extinction curve value for the redder band of the vertical color.
    k_x1:
        Extinction curve value for the bluer band of the horizontal color.
    k_x2:
        Extinction curve value for the redder band of the horizontal color.

    Returns
    -------
    ReddeningVector
        Frozen dataclass containing :math:`\\Delta x`, :math:`\\Delta y`, and
        the slope :math:`\\Delta y / \\Delta x`.
    """
    ebv = _validate_non_negative_float(ebv_mag, "ebv_mag")
    ky1 = _validate_finite_float(k_y1, "k_y1")
    ky2 = _validate_finite_float(k_y2, "k_y2")
    kx1 = _validate_finite_float(k_x1, "k_x1")
    kx2 = _validate_finite_float(k_x2, "k_x2")

    dk_y = ky1 - ky2
    dk_x = kx1 - kx2
    slope: float | None = None if dk_x == 0.0 else _clean_zero(dk_y / dk_x)

    return ReddeningVector(
        ebv_mag=ebv,
        delta_color_x=_clean_zero(ebv * dk_x),
        delta_color_y=_clean_zero(ebv * dk_y),
        slope_dy_dx=slope,
    )


# ---------------------------------------------------------------------------
# Distance modulus & absolute magnitude inversion
# ---------------------------------------------------------------------------


def distance_modulus_mag(luminosity_distance_mpc: float) -> float:
    """Compute the cosmological distance modulus :math:`\\mu(D_L)` in magnitudes.

    .. math::

        \\mu = 5 \\log_{10}\\!\\left(\\frac{D_L}{\\mathrm{Mpc}}\\right) + 25

    At :math:`D_L = 10^{-5}\\,\\mathrm{Mpc} = 10\\,\\mathrm{pc}`,
    :math:`\\mu = 0.0` exactly.

    Parameters
    ----------
    luminosity_distance_mpc:
        Luminosity distance :math:`D_L` in Mpc (:math:`> 0`).

    Returns
    -------
    float
        Distance modulus :math:`\\mu` in magnitudes.
    """
    dl = _validate_positive_float(luminosity_distance_mpc, "luminosity_distance_mpc")
    return _clean_zero(5.0 * math.log10(dl) + 25.0)


def absolute_mag_from_apparent(
    m_app: float,
    luminosity_distance_mpc: float,
    *,
    k_corr_mag: float = 0.0,
    a_ext_mag: float = 0.0,
) -> float:
    """Invert apparent magnitude to rest-frame absolute magnitude.

    Implements the standard photometric distance-modulus relation (Hogg et al.
    2002, Eq. 1):

    .. math::

        M = m_{\\mathrm{app}}
        - \\left[5 \\log_{10}\\!\\left(\\frac{D_L}{\\mathrm{Mpc}}\\right) + 25\\right]
        - K(z) - A_{\\mathrm{ext}}

    At :math:`D_L = 10^{-5}\\,\\mathrm{Mpc} = 10\\,\\mathrm{pc}` with
    :math:`K(z) = 0` and :math:`A_{\\mathrm{ext}} = 0`, :math:`M = m_{\\mathrm{app}}`
    identically.

    Parameters
    ----------
    m_app:
        Observed apparent magnitude.
    luminosity_distance_mpc:
        Luminosity distance :math:`D_L` in Mpc (:math:`> 0`).
    k_corr_mag:
        K-correction :math:`K(z)` in magnitudes (default ``0.0``).
    a_ext_mag:
        Extinction correction :math:`A_{\\mathrm{ext}}` in magnitudes (default ``0.0``).

    Returns
    -------
    float
        Rest-frame absolute magnitude :math:`M`.
    """
    m = _validate_finite_float(m_app, "m_app")
    mu = distance_modulus_mag(luminosity_distance_mpc)
    k = _validate_finite_float(k_corr_mag, "k_corr_mag")
    a_ext = _validate_finite_float(a_ext_mag, "a_ext_mag")

    return m - mu - k - a_ext


def evaluate_absolute_mag(
    m_app: float,
    luminosity_distance_mpc: float,
    *,
    k_corr_mag: float = 0.0,
    a_ext_mag: float = 0.0,
) -> AbsoluteMagnitudeSummary:
    """Compute a full photometric breakdown from apparent to absolute magnitude.

    Parameters
    ----------
    m_app:
        Observed apparent magnitude.
    luminosity_distance_mpc:
        Luminosity distance :math:`D_L` in Mpc (:math:`> 0`).
    k_corr_mag:
        K-correction :math:`K(z)` in magnitudes (default ``0.0``).
    a_ext_mag:
        Extinction correction :math:`A_{\\mathrm{ext}}` in magnitudes (default ``0.0``).

    Returns
    -------
    AbsoluteMagnitudeSummary
        Frozen dataclass containing apparent magnitude, luminosity distance,
        distance modulus, K-correction, extinction, and absolute magnitude.
    """
    m = _validate_finite_float(m_app, "m_app")
    dl = _validate_positive_float(luminosity_distance_mpc, "luminosity_distance_mpc")
    k = _validate_finite_float(k_corr_mag, "k_corr_mag")
    a_ext = _validate_finite_float(a_ext_mag, "a_ext_mag")
    mu = distance_modulus_mag(dl)

    return AbsoluteMagnitudeSummary(
        apparent_mag=m,
        luminosity_distance_mpc=dl,
        distance_modulus_mag=mu,
        k_corr_mag=k,
        a_ext_mag=a_ext,
        absolute_mag=m - mu - k - a_ext,
    )
