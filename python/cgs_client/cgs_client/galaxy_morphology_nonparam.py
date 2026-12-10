"""Pure-Python non-parametric galaxy morphology (Conselice 2003 CAS & Lotz+04/08 Gini-M20).

Zero-dependency, offline utilities implementing canonical non-parametric optical
galaxy morphology statistics without requiring third-party packages:

- **Concentration Index** — Conselice (2003, ApJS, 147, 1, Eq. 1):
  :math:`C = 5 \\log_{10}(r_{80} / r_{20})`, where :math:`r_{20}` and
  :math:`r_{80}` are the circular aperture radii enclosing 20% and 80% of the
  galaxy's total light (typically :math:`C \\approx 2.7\\text{--}2.9` for an
  exponential disk and :math:`C \\approx 5.2` for a de Vaucouleurs spheroid).
- **Asymmetry Index** — Conselice (2003, ApJS, 147, 1, Eq. 3):
  :math:`A = \\frac{\\sum_i |I_i - I_{180,i}|}{\\sum_i |I_i|} - A_{\\mathrm{bkg}}`,
  measuring 180-degree rotational asymmetry with background correction.
- **Gini Coefficient** — Glasser (1962); Abraham, van den Bergh & Nair (2003,
  ApJ, 588, 218); Lotz, Primack & Madau (2004, AJ, 128, 163, Eq. 4):
  :math:`G = \\frac{1}{\\bar{f}\\, n (n - 1)} \\sum_{i=1}^{n} (2 i - n - 1) f_i`
  for sorted pixel fluxes :math:`0 \\le f_1 \\le \\dots \\le f_n`, quantifying
  the inequality of the flux distribution (:math:`G = 0` for uniform light,
  :math:`G = 1` when all flux resides in a single pixel).
- **M20 Statistic** — Lotz, Primack & Madau (2004, AJ, 128, 163, Eqs. 6–8):
  :math:`M_{20} = \\log_{10}\\!\\left(\\frac{\\sum_i M_i}{M_{\\mathrm{tot}}}\\right)`
  summed over the brightest 20% of pixels ranked by flux, where
  :math:`M_i = f_i [(x_i - x_c)^2 + (y_i - y_c)^2]`. More negative values
  indicate stronger central concentration.
- **Lotz et al. (2008) Merger and Bulge Diagnostics** — Lotz et al. (2008,
  ApJ, 672, 177, Eq. 1 & Section 3):
  merger statistic :math:`S(G, M_{20}) = G - (-0.14\\, M_{20} + 0.33)`
  (mergers satisfy :math:`S > 0`) and early- vs. late-type bulge separator
  :math:`F(G, M_{20}) = G - (0.14\\, M_{20} + 0.80)`.

References
----------
- Glasser, G. J. (1962), J. Am. Stat. Assoc., 57, 648
  (variance formulas for the mean difference and coefficient of concentration).
- Abraham, R. G., van den Bergh, S., & Nair, P. (2003), ApJ, 588, 218
  (a new approach to galaxy morphology: Gini coefficient in SDSS).
- Conselice, C. J. (2003), ApJS, 147, 1, Eqs. 1 & 3
  (the relationship between stellar light distributions of galaxies and their
  formation histories: the CAS system).
- Lotz, J. M., Primack, J., & Madau, P. (2004), AJ, 128, 163, Eqs. 4 & 6–8
  (a new nonparametric approach to galaxy morphological classification).
- Lotz, J. M., et al. (2008), ApJ, 672, 177, Eq. 1
  (the evolution of galaxy mergers and morphology at z < 1.2 in the Extended
  Groth Strip).
"""

from __future__ import annotations

import math
from collections.abc import Sequence
from dataclasses import dataclass
from typing import Literal

MorphologyClass = Literal["merger", "early_type", "late_type"]

__all__ = [
    "LOTZ08_BULGE_INTERCEPT",
    "LOTZ08_BULGE_SLOPE",
    "LOTZ08_MERGER_INTERCEPT",
    "LOTZ08_MERGER_SLOPE",
    "M20_BRIGHTEST_FLUX_FRACTION",
    "Lotz08Classification",
    "MorphologyClass",
    "NonParametricMorphology",
    "asymmetry_index",
    "classify_lotz08",
    "concentration_index_c",
    "evaluate_nonparam_morphology",
    "gini_coefficient",
    "lotz08_bulge_statistic_f",
    "lotz08_merger_statistic_s",
    "m20_statistic",
]

#: Brightest-flux fraction (20%) used in the Lotz, Primack & Madau (2004) M20 statistic.
M20_BRIGHTEST_FLUX_FRACTION: float = 0.20

#: Lotz et al. (2008, ApJ, 672, 177, Eq. 1) merger line slope in G vs. M20.
LOTZ08_MERGER_SLOPE: float = -0.14

#: Lotz et al. (2008, ApJ, 672, 177, Eq. 1) merger line intercept in G vs. M20.
LOTZ08_MERGER_INTERCEPT: float = 0.33

#: Lotz et al. (2008, ApJ, 672, 177) early-/late-type separator slope in G vs. M20.
LOTZ08_BULGE_SLOPE: float = 0.14

#: Lotz et al. (2008, ApJ, 672, 177) early-/late-type separator intercept in G vs. M20.
LOTZ08_BULGE_INTERCEPT: float = 0.80


@dataclass(frozen=True)
class Lotz08Classification:
    """Lotz et al. (2008) Gini-M20 morphological classification summary.

    Attributes
    ----------
    gini : float
        Gini coefficient :math:`G \\in [0, 1]`.
    m20 : float
        Normalized second-order moment :math:`M_{20} \\le 0`.
    merger_statistic_s : float
        Lotz et al. (2008, Eq. 1) merger statistic
        :math:`S = G - (-0.14\\, M_{20} + 0.33)`.
    is_merger : bool
        ``True`` if :math:`S > 0`.
    bulge_statistic_f : float
        Lotz et al. (2008) early-/late-type bulge separator
        :math:`F = G - (0.14\\, M_{20} + 0.80)`.
    morphology_class : {"merger", "early_type", "late_type"}
        Discrete morphological class in the :math:`G\\text{--}M_{20}` plane.
    """

    gini: float
    m20: float
    merger_statistic_s: float
    is_merger: bool
    bulge_statistic_f: float
    morphology_class: MorphologyClass


@dataclass(frozen=True)
class NonParametricMorphology:
    """Bundled non-parametric CAS and Gini-M20 galaxy morphology measurements.

    Attributes
    ----------
    gini : float
        Gini coefficient :math:`G \\in [0, 1]` (Lotz, Primack & Madau 2004).
    m20 : float
        Normalized second-order moment :math:`M_{20} \\le 0` (Lotz, Primack & Madau 2004).
    merger_statistic_s : float
        Lotz et al. (2008, Eq. 1) merger statistic :math:`S(G, M_{20})`.
    is_merger : bool
        ``True`` if :math:`S > 0`.
    bulge_statistic_f : float
        Lotz et al. (2008) early-/late-type separator :math:`F(G, M_{20})`.
    morphology_class : {"merger", "early_type", "late_type"}
        Discrete Lotz et al. (2008) morphological classification.
    concentration_c : float | None
        Conselice (2003, Eq. 1) concentration index :math:`C`, or ``None`` if
        aperture radii were not supplied.
    asymmetry_a : float | None
        Conselice (2003, Eq. 3) 180-degree rotational asymmetry index :math:`A`,
        or ``None`` if a 180-degree rotated image was not supplied.
    """

    gini: float
    m20: float
    merger_statistic_s: float
    is_merger: bool
    bulge_statistic_f: float
    morphology_class: MorphologyClass
    concentration_c: float | None = None
    asymmetry_a: float | None = None


def _is_bool_like(value: object) -> bool:
    """Return True for Python ``bool`` and NumPy-style ``bool_`` scalars."""
    return isinstance(value, bool) or type(value).__name__ == "bool_"


def _require_finite_float(value: object, name: str) -> float:
    """Validate that ``value`` is a finite real scalar (rejecting booleans)."""
    if _is_bool_like(value) or not isinstance(value, (int, float)):
        raise ValueError(f"{name} must be a finite real number, got {type(value).__name__}")
    out = float(value)
    if not math.isfinite(out):
        raise ValueError(f"{name} must be finite, got {value!r}")
    return out


def _validate_positive(value: object, name: str) -> float:
    """Validate that ``value`` is a strictly positive finite real scalar."""
    out = _require_finite_float(value, name)
    if out <= 0.0:
        raise ValueError(f"{name} must be strictly positive, got {value!r}")
    return out


def _validate_non_negative(value: object, name: str) -> float:
    """Validate that ``value`` is a non-negative finite real scalar."""
    out = _require_finite_float(value, name)
    if out < 0.0:
        raise ValueError(f"{name} must be non-negative, got {value!r}")
    return out


def _validate_finite_sequence(
    values: Sequence[float],
    name: str,
    *,
    min_length: int = 1,
    non_negative: bool = False,
) -> list[float]:
    """Validate a sequence of finite real numbers and return a concrete list of floats."""
    if isinstance(values, (str, bytes)) or not isinstance(values, Sequence):
        raise ValueError(f"{name} must be a sequence of finite real numbers")
    if len(values) < min_length:
        raise ValueError(f"{name} must contain at least {min_length} element(s), got {len(values)}")
    validated: list[float] = []
    for idx, item in enumerate(values):
        val = (
            _validate_non_negative(item, f"{name}[{idx}]")
            if non_negative
            else _require_finite_float(item, f"{name}[{idx}]")
        )
        validated.append(val)
    return validated


def concentration_index_c(r20_pix: float, r80_pix: float) -> float:
    """Compute the Conselice (2003) galaxy concentration index :math:`C`.

    Implements Conselice (2003, ApJS, 147, 1, Eq. 1):

    .. math::

        C = 5 \\log_{10}\\!\\left(\\frac{r_{80}}{r_{20}}\\right)

    where :math:`r_{20}` and :math:`r_{80}` are the circular radii enclosing
    20% and 80% of the total galaxy flux. Representative values are
    :math:`C \\approx 2.7\\text{--}2.9` for an exponential disk (:math:`n = 1`)
    and :math:`C \\approx 5.2` for a de Vaucouleurs profile (:math:`n = 4`).

    Parameters
    ----------
    r20_pix : float
        Radius enclosing 20% of the total flux (in pixels or any consistent
        linear unit), strictly positive.
    r80_pix : float
        Radius enclosing 80% of the total flux (in the same unit as
        ``r20_pix``), satisfying ``r80_pix >= r20_pix > 0``.

    Returns
    -------
    float
        Dimensionless concentration index :math:`C \\ge 0`.

    Raises
    ------
    ValueError
        If either radius is non-finite, boolean, non-positive, or if
        ``r80_pix < r20_pix``.
    """
    r20 = _validate_positive(r20_pix, "r20_pix")
    r80 = _validate_positive(r80_pix, "r80_pix")
    if r80 < r20:
        raise ValueError(f"r80_pix ({r80!r}) must be greater than or equal to r20_pix ({r20!r})")
    return 5.0 * math.log10(r80 / r20)


def gini_coefficient(fluxes: Sequence[float]) -> float:
    """Compute the Gini coefficient :math:`G` of a pixel flux distribution.

    Implements the unbiased Glasser (1962) / Lotz, Primack & Madau (2004, AJ,
    128, 163, Eq. 4) estimator over :math:`n \\ge 2` sorted non-negative pixel
    fluxes :math:`0 \\le f_1 \\le f_2 \\le \\dots \\le f_n`:

    .. math::

        G = \\frac{1}{\\bar{f}\\, n (n - 1)} \\sum_{i=1}^{n} (2 i - n - 1) f_i

    Properties:
    - :math:`G = 0` for a perfectly uniform flux distribution.
    - :math:`G = 1` when all flux is concentrated in a single pixel.
    - Scale-invariant: :math:`G(k f) = G(f)` for any :math:`k > 0`.

    Parameters
    ----------
    fluxes : Sequence[float]
        Sequence of :math:`n \\ge 2` finite non-negative pixel fluxes with
        strictly positive total sum.

    Returns
    -------
    float
        Gini coefficient :math:`G \\in [0, 1]`.

    Raises
    ------
    ValueError
        If ``fluxes`` has fewer than 2 elements, contains non-finite, boolean,
        or negative values, or sums to zero.
    """
    vals = _validate_finite_sequence(fluxes, "fluxes", min_length=2, non_negative=True)
    total_flux = math.fsum(vals)
    if total_flux <= 0.0:
        raise ValueError("fluxes must have a strictly positive total sum")

    sorted_vals = sorted(vals)
    n = len(sorted_vals)
    numerator = math.fsum((2 * idx - n - 1) * flux for idx, flux in enumerate(sorted_vals, start=1))
    gini = numerator / ((n - 1) * total_flux)
    return min(1.0, max(0.0, gini))


def m20_statistic(
    fluxes: Sequence[float],
    x_coords: Sequence[float],
    y_coords: Sequence[float],
    *,
    center_x: float | None = None,
    center_y: float | None = None,
) -> float:
    """Compute the Lotz, Primack & Madau (2004) :math:`M_{20}` statistic.

    Implements Lotz, Primack & Madau (2004, AJ, 128, 163, Eqs. 6–8):

    .. math::

        M_{\\mathrm{tot}} = \\sum_{i=1}^{n} f_i \\left[(x_i - x_c)^2 + (y_i - y_c)^2\\right]

    .. math::

        M_{20} = \\log_{10}\\!\\left(\\frac{\\sum_i M_i}{M_{\\mathrm{tot}}}\\right)
        \\quad \\text{while } \\sum_i f_i \\le 0.20\\, f_{\\mathrm{tot}}

    Pixels are rank-ordered by descending flux :math:`f_i`. If the brightest
    single pixel already exceeds 20% of :math:`f_{\\mathrm{tot}}`, that first
    pixel is included so the brightest-pixel sum is non-empty. More negative
    values of :math:`M_{20}` indicate more centrally concentrated light.

    Parameters
    ----------
    fluxes : Sequence[float]
        Sequence of :math:`n \\ge 2` finite non-negative pixel fluxes with
        strictly positive total sum.
    x_coords : Sequence[float]
        Pixel x-coordinates matching ``fluxes`` in length.
    y_coords : Sequence[float]
        Pixel y-coordinates matching ``fluxes`` in length.
    center_x : float | None, optional
        Reference center x-coordinate :math:`x_c`. Defaults to the
        flux-weighted centroid :math:`\\sum f_i x_i / \\sum f_i`.
    center_y : float | None, optional
        Reference center y-coordinate :math:`y_c`. Defaults to the
        flux-weighted centroid :math:`\\sum f_i y_i / \\sum f_i`.

    Returns
    -------
    float
        Normalized second-order moment :math:`M_{20} \\le 0`.

    Raises
    ------
    ValueError
        If input lengths do not match, fewer than 2 pixels are supplied, any
        value is non-finite or boolean, fluxes are negative or sum to zero,
        :math:`M_{\\mathrm{tot}} = 0`, or the brightest-20% moment sum is zero.
    """
    f_vals = _validate_finite_sequence(fluxes, "fluxes", min_length=2, non_negative=True)
    x_vals = _validate_finite_sequence(x_coords, "x_coords", min_length=2, non_negative=False)
    y_vals = _validate_finite_sequence(y_coords, "y_coords", min_length=2, non_negative=False)
    if not (len(f_vals) == len(x_vals) == len(y_vals)):
        raise ValueError(
            f"fluxes, x_coords, and y_coords must have the same length, got {len(f_vals)}, {len(x_vals)}, {len(y_vals)}"
        )

    total_flux = math.fsum(f_vals)
    if total_flux <= 0.0:
        raise ValueError("fluxes must have a strictly positive total sum")

    xc = (
        math.fsum(f * x for f, x in zip(f_vals, x_vals)) / total_flux
        if center_x is None
        else _require_finite_float(center_x, "center_x")
    )
    yc = (
        math.fsum(f * y for f, y in zip(f_vals, y_vals)) / total_flux
        if center_y is None
        else _require_finite_float(center_y, "center_y")
    )

    flux_and_r2: list[tuple[float, float]] = [
        (f, (x - xc) ** 2 + (y - yc) ** 2) for f, x, y in zip(f_vals, x_vals, y_vals)
    ]
    m_tot = math.fsum(f * r2 for f, r2 in flux_and_r2)
    if m_tot <= 0.0:
        raise ValueError(
            "total second-order moment M_tot must be strictly positive "
            "(positive-flux pixels cannot all coincide with the center)"
        )

    ordered = sorted(flux_and_r2, key=lambda pair: pair[0], reverse=True)
    threshold = M20_BRIGHTEST_FLUX_FRACTION * total_flux
    threshold_tol = threshold * (1.0 + 1e-12)

    cum_flux = 0.0
    m20_terms: list[float] = []
    for idx, (flux, r2) in enumerate(ordered):
        if idx > 0 and cum_flux + flux > threshold_tol:
            break
        cum_flux += flux
        m20_terms.append(flux * r2)

    m20_sum = math.fsum(m20_terms)
    if m20_sum <= 0.0:
        raise ValueError(
            "brightest-20% second-order moment sum is zero (all brightest-20% flux lies exactly at the center)"
        )

    return min(0.0, math.log10(m20_sum / m_tot))


def asymmetry_index(
    image_fluxes: Sequence[float],
    rotated_180_fluxes: Sequence[float],
    *,
    background_asymmetry: float = 0.0,
) -> float:
    """Compute the Conselice (2003) 180-degree rotational asymmetry index :math:`A`.

    Implements Conselice (2003, ApJS, 147, 1, Eq. 3):

    .. math::

        A = \\frac{\\sum_i |I_i - I_{180,i}|}{\\sum_i |I_i|} - A_{\\mathrm{bkg}}

    Sky-subtracted pixel fluxes may include negative noise fluctuations, so
    both sequences accept any finite real values provided
    :math:`\\sum_i |I_i| > 0`.

    Parameters
    ----------
    image_fluxes : Sequence[float]
        Flattened pixel fluxes :math:`I_i` of the original image.
    rotated_180_fluxes : Sequence[float]
        Flattened pixel fluxes :math:`I_{180,i}` of the 180-degree rotated
        image, matching ``image_fluxes`` in length.
    background_asymmetry : float, optional
        Background asymmetry correction :math:`A_{\\mathrm{bkg}} \\ge 0`
        (default ``0.0``).

    Returns
    -------
    float
        Rotational asymmetry index :math:`A` (``0.0`` for a 180-degree
        symmetric image with ``background_asymmetry=0.0``).

    Raises
    ------
    ValueError
        If the sequences are empty, differ in length, contain non-finite or
        boolean values, if ``sum(|I_i|) == 0``, or if
        ``background_asymmetry < 0``.
    """
    img = _validate_finite_sequence(image_fluxes, "image_fluxes", min_length=1, non_negative=False)
    rot = _validate_finite_sequence(rotated_180_fluxes, "rotated_180_fluxes", min_length=1, non_negative=False)
    if len(img) != len(rot):
        raise ValueError(
            f"image_fluxes and rotated_180_fluxes must have the same length, got {len(img)} and {len(rot)}"
        )
    a_bkg = _validate_non_negative(background_asymmetry, "background_asymmetry")

    denom = math.fsum(abs(val) for val in img)
    if denom <= 0.0:
        raise ValueError("image_fluxes must have a strictly positive sum of absolute values")

    numer = math.fsum(abs(i_val - r_val) for i_val, r_val in zip(img, rot))
    return (numer / denom) - a_bkg


def _validate_gini(gini: float) -> float:
    """Validate that ``gini`` is a finite real scalar in ``[0, 1]``."""
    g_val = _require_finite_float(gini, "gini")
    if not (0.0 <= g_val <= 1.0):
        raise ValueError(f"gini must lie in [0, 1], got {gini!r}")
    return g_val


def _validate_m20(m20: float) -> float:
    """Validate that ``m20`` is a finite real scalar ``<= 0``."""
    m20_val = _require_finite_float(m20, "m20")
    if m20_val > 0.0:
        raise ValueError(f"m20 must be less than or equal to 0, got {m20!r}")
    return m20_val


def lotz08_merger_statistic_s(gini: float, m20: float) -> tuple[float, bool]:
    """Compute the Lotz et al. (2008) merger statistic :math:`S(G, M_{20})`.

    Implements Lotz et al. (2008, ApJ, 672, 177, Eq. 1):

    .. math::

        S(G, M_{20}) = G - (-0.14\\, M_{20} + 0.33)

    Galaxies with :math:`S > 0` lie above the merger threshold in the
    :math:`G\\text{--}M_{20}` plane.

    Parameters
    ----------
    gini : float
        Gini coefficient :math:`G \\in [0, 1]`.
    m20 : float
        Normalized second-order moment :math:`M_{20} \\le 0`.

    Returns
    -------
    tuple[float, bool]
        ``(s_value, is_merger)`` where ``is_merger`` is ``s_value > 0.0``.

    Raises
    ------
    ValueError
        If ``gini`` is outside ``[0, 1]``, ``m20 > 0``, or either input is
        non-finite or boolean.
    """
    g_val = _validate_gini(gini)
    m20_val = _validate_m20(m20)
    s_val = g_val - (LOTZ08_MERGER_SLOPE * m20_val + LOTZ08_MERGER_INTERCEPT)
    return (s_val, s_val > 0.0)


def lotz08_bulge_statistic_f(gini: float, m20: float) -> tuple[float, MorphologyClass]:
    """Compute the Lotz et al. (2008) bulge statistic :math:`F(G, M_{20})` and class.

    Implements the Lotz et al. (2008, ApJ, 672, 177) morphological separator:

    .. math::

        F(G, M_{20}) = G - (0.14\\, M_{20} + 0.80)

    Combined with :math:`S(G, M_{20}) = G - (-0.14\\, M_{20} + 0.33)`, galaxies
    are classified as:
    - ``"merger"`` if :math:`S > 0`
    - ``"early_type"`` if :math:`S \\le 0` and :math:`F \\ge 0`
    - ``"late_type"`` if :math:`S \\le 0` and :math:`F < 0`

    Parameters
    ----------
    gini : float
        Gini coefficient :math:`G \\in [0, 1]`.
    m20 : float
        Normalized second-order moment :math:`M_{20} \\le 0`.

    Returns
    -------
    tuple[float, MorphologyClass]
        ``(f_value, morphology_class)`` where ``morphology_class`` is one of
        ``"merger"``, ``"early_type"``, or ``"late_type"``.

    Raises
    ------
    ValueError
        If ``gini`` is outside ``[0, 1]``, ``m20 > 0``, or either input is
        non-finite or boolean.
    """
    g_val = _validate_gini(gini)
    m20_val = _validate_m20(m20)
    _, is_merger = lotz08_merger_statistic_s(g_val, m20_val)
    f_val = g_val - (LOTZ08_BULGE_SLOPE * m20_val + LOTZ08_BULGE_INTERCEPT)
    if is_merger:
        morph_class: MorphologyClass = "merger"
    elif f_val >= 0.0:
        morph_class = "early_type"
    else:
        morph_class = "late_type"
    return (f_val, morph_class)


def classify_lotz08(gini: float, m20: float) -> Lotz08Classification:
    """Return a bundled Lotz et al. (2008) :math:`G\\text{--}M_{20}` classification.

    Parameters
    ----------
    gini : float
        Gini coefficient :math:`G \\in [0, 1]`.
    m20 : float
        Normalized second-order moment :math:`M_{20} \\le 0`.

    Returns
    -------
    Lotz08Classification
        Frozen dataclass containing :math:`G`, :math:`M_{20}`, :math:`S`,
        ``is_merger``, :math:`F`, and ``morphology_class``.
    """
    g_val = _validate_gini(gini)
    m20_val = _validate_m20(m20)
    s_val, is_merger = lotz08_merger_statistic_s(g_val, m20_val)
    f_val, morph_class = lotz08_bulge_statistic_f(g_val, m20_val)
    return Lotz08Classification(
        gini=g_val,
        m20=m20_val,
        merger_statistic_s=s_val,
        is_merger=is_merger,
        bulge_statistic_f=f_val,
        morphology_class=morph_class,
    )


def evaluate_nonparam_morphology(
    fluxes: Sequence[float],
    x_coords: Sequence[float],
    y_coords: Sequence[float],
    *,
    center_x: float | None = None,
    center_y: float | None = None,
    r20_pix: float | None = None,
    r80_pix: float | None = None,
    rotated_180_fluxes: Sequence[float] | None = None,
    background_asymmetry: float = 0.0,
) -> NonParametricMorphology:
    """Evaluate a complete non-parametric CAS + Gini-M20 morphology summary.

    Parameters
    ----------
    fluxes : Sequence[float]
        Sequence of :math:`n \\ge 2` finite non-negative pixel fluxes with
        strictly positive total sum.
    x_coords : Sequence[float]
        Pixel x-coordinates matching ``fluxes`` in length.
    y_coords : Sequence[float]
        Pixel y-coordinates matching ``fluxes`` in length.
    center_x : float | None, optional
        Optional reference center x-coordinate for :math:`M_{20}`.
    center_y : float | None, optional
        Optional reference center y-coordinate for :math:`M_{20}`.
    r20_pix : float | None, optional
        20%-flux aperture radius for Conselice (2003) :math:`C`. Must be
        provided together with ``r80_pix``.
    r80_pix : float | None, optional
        80%-flux aperture radius for Conselice (2003) :math:`C`. Must be
        provided together with ``r20_pix``.
    rotated_180_fluxes : Sequence[float] | None, optional
        Optional 180-degree rotated pixel fluxes for Conselice (2003) :math:`A`.
    background_asymmetry : float, optional
        Background asymmetry correction :math:`A_{\\mathrm{bkg}} \\ge 0`
        (default ``0.0``).

    Returns
    -------
    NonParametricMorphology
        Frozen dataclass bundling Gini, :math:`M_{20}`, Lotz et al. (2008)
        merger/bulge diagnostics, and optional :math:`C` and :math:`A`.

    Raises
    ------
    ValueError
        If only one of ``r20_pix`` or ``r80_pix`` is provided, or if any
        underlying morphology calculation fails validation.
    """
    if (r20_pix is None) != (r80_pix is None):
        raise ValueError("r20_pix and r80_pix must either both be provided or both be None")

    gini = gini_coefficient(fluxes)
    m20 = m20_statistic(fluxes, x_coords, y_coords, center_x=center_x, center_y=center_y)
    lotz = classify_lotz08(gini, m20)

    conc: float | None = None
    if r20_pix is not None and r80_pix is not None:
        conc = concentration_index_c(r20_pix, r80_pix)

    asym: float | None = None
    if rotated_180_fluxes is not None:
        asym = asymmetry_index(
            fluxes,
            rotated_180_fluxes,
            background_asymmetry=background_asymmetry,
        )

    return NonParametricMorphology(
        gini=gini,
        m20=m20,
        merger_statistic_s=lotz.merger_statistic_s,
        is_merger=lotz.is_merger,
        bulge_statistic_f=lotz.bulge_statistic_f,
        morphology_class=lotz.morphology_class,
        concentration_c=conc,
        asymmetry_a=asym,
    )
