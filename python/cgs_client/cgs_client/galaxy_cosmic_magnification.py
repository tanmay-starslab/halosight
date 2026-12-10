"""Pure-Python gravitational lensing magnification bias, Jacobian eigenvalues, and source-plane dilution.

Zero-dependency, offline utilities implementing canonical gravitational lensing
magnification, local Jacobian eigen-decomposition, image-parity classification,
Broadhurst-Narayan magnification bias, flux/magnitude delensing, and source-plane
area dilution without requiring third-party packages:

- **Lensing Jacobian Eigenvalues** — Schneider, Ehlers & Falco (1992, Ch. 5) and
  Bartelmann & Schneider (2001, Phys. Rep., 340, 291, Section 3.1):
  :math:`\\lambda_t = 1 - \\kappa - |\\gamma|` (tangential) and
  :math:`\\lambda_r = 1 - \\kappa + |\\gamma|` (radial), satisfying
  :math:`\\lambda_t \\le \\lambda_r` and
  :math:`\\det \\mathcal{A} = \\lambda_t \\lambda_r = (1 - \\kappa)^2 - \\gamma^2`.
- **Signed Magnification & Image Parity** — Schneider, Ehlers & Falco (1992);
  Bartelmann & Schneider (2001):
  :math:`\\mu = (\\det \\mathcal{A})^{-1} = [(1 - \\kappa)^2 - \\gamma^2]^{-1}`.
  Images are classified by the signs of :math:`(\\lambda_t, \\lambda_r)` as
  ``"minimum"`` (:math:`\\lambda_t > 0, \\lambda_r > 0`, positive parity),
  ``"saddle"`` (:math:`\\lambda_t < 0 < \\lambda_r`, negative parity),
  ``"maximum"`` (:math:`\\lambda_t < 0, \\lambda_r < 0`, positive parity), or
  ``"critical_curve"`` (:math:`\\lambda_t = 0` or :math:`\\lambda_r = 0`).
- **Magnification Bias (Flux-Count & Magnitude-Count Forms)** — Narayan (1989,
  ApJ, 339, L53); Broadhurst, Taylor & Peacock (1995, ApJ, 438, 49);
  Hildebrandt, van Waerbeke & Erben (2009, A&A, 507, 683):
  For cumulative intrinsic counts :math:`n_0(> S) \\propto S^{-\\alpha}`,
  :math:`n_{\\mathrm{obs}}(> S) / n_0(> S) = |\\mu|^{\\alpha - 1}`.
  In magnitude space with :math:`s = d\\log_{10} N(< m)/dm`,
  :math:`\\alpha = 2.5\\,s` and
  :math:`n_{\\mathrm{obs}}(< m) / n_0(< m) = |\\mu|^{2.5 s - 1}`, with neutral
  balance (exact cancellation between flux boosting and area dilution) at
  :math:`\\alpha = 1` (:math:`s = 0.4`).
- **Delensing & Source-Plane Dilution**:
  Intrinsic flux :math:`F_{\\mathrm{int}} = F_{\\mathrm{obs}} / |\\mu|`,
  intrinsic magnitude :math:`m_{\\mathrm{int}} = m_{\\mathrm{obs}} + 2.5 \\log_{10}|\\mu|`,
  and effective delensed source-plane survey area
  :math:`\\Omega_s = \\Omega_{\\mathrm{img}} / |\\mu|`.

References
----------
- Narayan, R. (1989), ApJ, 339, L53
  (gravitational lensing, quasar-galaxy associations, and magnification bias).
- Schneider, P., Ehlers, J., & Falco, E. E. (1992), *Gravitational Lenses*,
  Springer-Verlag, Berlin (Ch. 5: local properties of the lens mapping).
- Broadhurst, T. J., Taylor, A. N., & Peacock, J. A. (1995), ApJ, 438, 49
  (mapping cluster mass distributions via gravitational lensing of background galaxies).
- Bartelmann, M., & Schneider, P. (2001), Phys. Rep., 340, 291
  (weak gravitational lensing review, Section 3.1).
- Hildebrandt, H., van Waerbeke, L., & Erben, T. (2009), A&A, 507, 683
  (cosmic magnification in the CFHTLS).
"""

from __future__ import annotations

import math
from dataclasses import dataclass
from typing import Literal

ImageParity = Literal["minimum", "saddle", "maximum", "critical_curve"]

__all__ = [
    "NEUTRAL_COUNT_SLOPE_ALPHA",
    "NEUTRAL_MAG_COUNT_SLOPE",
    "POGSON_FACTOR",
    "ImageParity",
    "LensingJacobianResult",
    "MagnificationBiasSummary",
    "delensed_intrinsic_flux",
    "delensed_intrinsic_mag",
    "evaluate_lensing_jacobian",
    "evaluate_magnification_bias",
    "image_parity_classification",
    "lensing_jacobian_eigenvalues",
    "lensing_signed_magnification",
    "magnification_bias_from_mag_slope",
    "magnification_bias_number_ratio",
    "source_plane_area_arcsec2",
]

#: Pogson magnitude-to-flux-ratio factor (2.5 in dm = 2.5 log10 |mu| and alpha = 2.5 s).
POGSON_FACTOR: float = 2.5

#: Critical cumulative flux-count slope alpha where magnification bias equals unity.
NEUTRAL_COUNT_SLOPE_ALPHA: float = 1.0

#: Critical cumulative magnitude-count slope s = dlog10(N)/dm = 0.4 (alpha = 2.5 s = 1.0).
NEUTRAL_MAG_COUNT_SLOPE: float = 0.4


@dataclass(frozen=True)
class LensingJacobianResult:
    """Local gravitational lensing Jacobian eigen-decomposition and magnification summary.

    Attributes
    ----------
    kappa : float
        Dimensionless lensing convergence :math:`\\kappa`.
    gamma : float
        Non-negative lensing shear amplitude :math:`|\\gamma|`.
    lambda_t : float
        Tangential inverse-magnification eigenvalue :math:`\\lambda_t = 1 - \\kappa - |\\gamma|`.
    lambda_r : float
        Radial inverse-magnification eigenvalue :math:`\\lambda_r = 1 - \\kappa + |\\gamma|`.
    det_a : float
        Jacobian determinant :math:`\\det \\mathcal{A} = \\lambda_t \\lambda_r`.
    signed_magnification : float | None
        Signed lensing magnification :math:`\\mu = (\\det \\mathcal{A})^{-1}`, or
        ``None`` on a critical curve (:math:`\\det \\mathcal{A} = 0`).
    abs_magnification : float | None
        Absolute magnification :math:`|\\mu|`, or ``None`` on a critical curve.
    parity : ImageParity
        Image parity classification (``"minimum"``, ``"saddle"``, ``"maximum"``,
        or ``"critical_curve"``).
    """

    kappa: float
    gamma: float
    lambda_t: float
    lambda_r: float
    det_a: float
    signed_magnification: float | None
    abs_magnification: float | None
    parity: ImageParity


@dataclass(frozen=True)
class MagnificationBiasSummary:
    """Summary of magnification bias and source-plane dilution for a given magnification.

    Attributes
    ----------
    mu_abs : float
        Absolute gravitational lensing magnification :math:`|\\mu| > 0`.
    count_slope_alpha : float
        Cumulative flux-count power-law slope :math:`\\alpha \\ge 0` where
        :math:`n_0(> S) \\propto S^{-\\alpha}`.
    dlog10n_dm : float
        Equivalent cumulative magnitude-count slope :math:`s = d\\log_{10} N / dm = \\alpha / 2.5`.
    number_density_ratio : float
        Observed-to-unlensed cumulative number-density ratio
        :math:`n_{\\mathrm{obs}}(> S) / n_0(> S) = |\\mu|^{\\alpha - 1}`.
    delta_mag_brightening : float
        Apparent magnitude shift :math:`\\Delta m = -2.5 \\log_{10} |\\mu|`
        (negative for magnification :math:`|\\mu| > 1`, corresponding to brightening).
    area_dilution_factor : float
        Source-plane to image-plane solid-angle ratio :math:`\\Omega_s / \\Omega_{\\mathrm{img}} = 1 / |\\mu|`.
    """

    mu_abs: float
    count_slope_alpha: float
    dlog10n_dm: float
    number_density_ratio: float
    delta_mag_brightening: float
    area_dilution_factor: float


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


def lensing_jacobian_eigenvalues(kappa: float, gamma: float) -> tuple[float, float]:
    """Compute tangential and radial inverse-magnification Jacobian eigenvalues.

    Following Schneider, Ehlers & Falco (1992, Ch. 5) and Bartelmann & Schneider
    (2001, Section 3.1), the symmetric lensing Jacobian matrix
    :math:`\\mathcal{A} = \\partial \\boldsymbol{\\beta} / \\partial \\boldsymbol{\\theta}`
    has eigenvalues:

    .. math::

        \\lambda_t = 1 - \\kappa - |\\gamma|, \\qquad
        \\lambda_r = 1 - \\kappa + |\\gamma|,

    satisfying :math:`\\lambda_t \\le \\lambda_r` and
    :math:`\\det \\mathcal{A} = \\lambda_t \\lambda_r = (1 - \\kappa)^2 - \\gamma^2`.

    Parameters
    ----------
    kappa : float
        Dimensionless surface mass density (convergence) :math:`\\kappa`.
    gamma : float
        Lensing shear component or amplitude :math:`\\gamma` (only :math:`|\\gamma|`
        enters the eigenvalues).

    Returns
    -------
    tuple[float, float]
        ``(lambda_t, lambda_r)`` where ``lambda_t <= lambda_r``.

    Raises
    ------
    ValueError
        If ``kappa`` or ``gamma`` is not a finite real number (or is a boolean).
    """
    k = _require_finite_float(kappa, "kappa")
    g = abs(_require_finite_float(gamma, "gamma"))
    lambda_t = 1.0 - k - g
    lambda_r = 1.0 - k + g
    return (lambda_t, lambda_r)


def lensing_signed_magnification(kappa: float, gamma: float) -> float:
    """Compute signed gravitational lensing magnification :math:`\\mu`.

    .. math::

        \\mu = \\frac{1}{\\det \\mathcal{A}}
             = \\frac{1}{\\lambda_t \\lambda_r}
             = \\frac{1}{(1 - \\kappa)^2 - \\gamma^2}.

    Positive parity (:math:`\\mu > 0`) corresponds to time-delay minima or maxima,
    whereas negative parity (:math:`\\mu < 0`) corresponds to saddle-point images
    (Schneider, Ehlers & Falco 1992; Bartelmann & Schneider 2001).

    Parameters
    ----------
    kappa : float
        Dimensionless lensing convergence :math:`\\kappa`.
    gamma : float
        Lensing shear :math:`\\gamma`.

    Returns
    -------
    float
        Signed lensing magnification :math:`\\mu` (exact ``1.0`` at
        :math:`\\kappa = \\gamma = 0`).

    Raises
    ------
    ValueError
        If inputs are invalid, or if the point lies on a critical curve where
        :math:`\\det \\mathcal{A} = 0` (or magnification overflows to infinity).
    """
    lambda_t, lambda_r = lensing_jacobian_eigenvalues(kappa, gamma)
    det_a = lambda_t * lambda_r
    if det_a == 0.0:
        raise ValueError(
            f"Point (kappa={kappa!r}, gamma={gamma!r}) lies on a critical curve "
            "(det(A) == 0; magnification diverges)"
        )
    mu = 1.0 / det_a
    if not math.isfinite(mu):
        raise ValueError(
            f"Magnification overflow for (kappa={kappa!r}, gamma={gamma!r}); "
            "point is numerically indistinguishable from a critical curve"
        )
    return mu


def image_parity_classification(kappa: float, gamma: float) -> ImageParity:
    """Classify gravitational lensing image parity from Jacobian eigenvalues.

    Uses the eigenvalues :math:`\\lambda_t = 1 - \\kappa - |\\gamma|` and
    :math:`\\lambda_r = 1 - \\kappa + |\\gamma|` (Schneider, Ehlers & Falco 1992):

    - ``"critical_curve"`` if :math:`\\lambda_t = 0` or :math:`\\lambda_r = 0`
    - ``"minimum"`` if :math:`\\lambda_t > 0` and :math:`\\lambda_r > 0`
    - ``"saddle"`` if :math:`\\lambda_t < 0 < \\lambda_r`
    - ``"maximum"`` if :math:`\\lambda_t < 0` and :math:`\\lambda_r < 0`

    Parameters
    ----------
    kappa : float
        Dimensionless lensing convergence :math:`\\kappa`.
    gamma : float
        Lensing shear :math:`\\gamma`.

    Returns
    -------
    ImageParity
        One of ``"minimum"``, ``"saddle"``, ``"maximum"``, or ``"critical_curve"``.

    Raises
    ------
    ValueError
        If ``kappa`` or ``gamma`` is not a finite real number (or is a boolean).
    """
    lambda_t, lambda_r = lensing_jacobian_eigenvalues(kappa, gamma)
    if lambda_t == 0.0 or lambda_r == 0.0:
        return "critical_curve"
    if lambda_t > 0.0 and lambda_r > 0.0:
        return "minimum"
    if lambda_t < 0.0 < lambda_r:
        return "saddle"
    return "maximum"


def magnification_bias_number_ratio(mu_abs: float, count_slope_alpha: float) -> float:
    """Compute the Broadhurst-Narayan cumulative number-count magnification bias ratio.

    For an unlensed cumulative flux-limited number density
    :math:`n_0(> S) \\propto S^{-\\alpha}`, lensing boosts fluxes by :math:`|\\mu|`
    while diluting solid angle by :math:`1 / |\\mu|`, yielding
    (Narayan 1989; Broadhurst, Taylor & Peacock 1995; Hildebrandt, van Waerbeke & Erben 2009):

    .. math::

        \\frac{n_{\\mathrm{obs}}(> S)}{n_0(> S)} = |\\mu|^{\\alpha - 1}.

    At the critical slope :math:`\\alpha = 1`, flux boosting and area dilution
    cancel exactly so the ratio is ``1.0`` for all :math:`|\\mu| > 0`. For
    :math:`|\\mu| > 1`, steep counts (:math:`\\alpha > 1`) produce enhancement
    (:math:`> 1`) and shallow counts (:math:`\\alpha < 1`) produce depletion (:math:`< 1`).

    Parameters
    ----------
    mu_abs : float
        Absolute magnification :math:`|\\mu| > 0`.
    count_slope_alpha : float
        Cumulative flux-count power-law slope :math:`\\alpha \\ge 0`.

    Returns
    -------
    float
        Observed-to-unlensed cumulative number-density ratio :math:`|\\mu|^{\\alpha - 1}`.

    Raises
    ------
    ValueError
        If ``mu_abs <= 0``, ``count_slope_alpha < 0``, inputs are non-finite or boolean,
        or the result overflows.
    """
    mu = _validate_positive(mu_abs, "mu_abs")
    alpha = _validate_non_negative(count_slope_alpha, "count_slope_alpha")
    try:
        ratio = math.pow(mu, alpha - NEUTRAL_COUNT_SLOPE_ALPHA)
    except OverflowError as exc:
        raise ValueError(
            f"Magnification bias overflow for mu_abs={mu_abs!r}, "
            f"count_slope_alpha={count_slope_alpha!r}"
        ) from exc
    if not math.isfinite(ratio):
        raise ValueError(
            f"Magnification bias overflow for mu_abs={mu_abs!r}, "
            f"count_slope_alpha={count_slope_alpha!r}"
        )
    return ratio


def magnification_bias_from_mag_slope(mu_abs: float, dlog10n_dm: float) -> float:
    """Compute cumulative number-count magnification bias from magnitude-count slope.

    In magnitude space with cumulative count slope
    :math:`s = d\\log_{10} N(< m) / dm` (Broadhurst, Taylor & Peacock 1995,
    Eq. 3; Hildebrandt, van Waerbeke & Erben 2009, Eq. 3):

    .. math::

        \\frac{n_{\\mathrm{obs}}(< m)}{n_0(< m)} = |\\mu|^{2.5 s - 1},

    which is identically equivalent to :func:`magnification_bias_number_ratio`
    with :math:`\\alpha = 2.5\\,s` and neutral slope :math:`s = 0.4`.

    Parameters
    ----------
    mu_abs : float
        Absolute magnification :math:`|\\mu| > 0`.
    dlog10n_dm : float
        Cumulative magnitude-count slope :math:`s = d\\log_{10} N(< m)/dm \\ge 0`.

    Returns
    -------
    float
        Observed-to-unlensed cumulative number-density ratio :math:`|\\mu|^{2.5 s - 1}`.

    Raises
    ------
    ValueError
        If ``mu_abs <= 0``, ``dlog10n_dm < 0``, inputs are non-finite or boolean,
        or the result overflows.
    """
    s = _validate_non_negative(dlog10n_dm, "dlog10n_dm")
    alpha = POGSON_FACTOR * s
    return magnification_bias_number_ratio(mu_abs, alpha)


def delensed_intrinsic_flux(flux_obs: float, mu_abs: float) -> float:
    """Compute delensed intrinsic flux from observed lensed flux.

    Because gravitational lensing conserves surface brightness while enlarging
    apparent solid angle by :math:`|\\mu|`, the intrinsic (unlensed) flux is:

    .. math::

        F_{\\mathrm{int}} = \\frac{F_{\\mathrm{obs}}}{|\\mu|}.

    Parameters
    ----------
    flux_obs : float
        Observed lensed flux :math:`F_{\\mathrm{obs}} > 0` (arbitrary linear flux units).
    mu_abs : float
        Absolute magnification :math:`|\\mu| > 0`.

    Returns
    -------
    float
        Delensed intrinsic flux :math:`F_{\\mathrm{int}}` in the same units as ``flux_obs``.

    Raises
    ------
    ValueError
        If ``flux_obs <= 0``, ``mu_abs <= 0``, inputs are non-finite or boolean,
        or the result overflows.
    """
    f_obs = _validate_positive(flux_obs, "flux_obs")
    mu = _validate_positive(mu_abs, "mu_abs")
    f_int = f_obs / mu
    if not math.isfinite(f_int):
        raise ValueError(
            f"Delensed flux overflow for flux_obs={flux_obs!r}, mu_abs={mu_abs!r}"
        )
    return f_int


def delensed_intrinsic_mag(m_obs: float, mu_abs: float) -> float:
    """Compute delensed intrinsic apparent magnitude from observed lensed magnitude.

    Using the Pogson magnitude scale:

    .. math::

        m_{\\mathrm{int}} = m_{\\mathrm{obs}} + 2.5 \\log_{10} |\\mu|.

    For magnification :math:`|\\mu| > 1`, the source appears brighter than its
    intrinsic brightness (:math:`m_{\\mathrm{obs}} < m_{\\mathrm{int}}`), so
    delensing shifts the magnitude fainter (more positive).

    Parameters
    ----------
    m_obs : float
        Observed lensed apparent magnitude :math:`m_{\\mathrm{obs}}` (finite real).
    mu_abs : float
        Absolute magnification :math:`|\\mu| > 0`.

    Returns
    -------
    float
        Delensed intrinsic apparent magnitude :math:`m_{\\mathrm{int}}`.

    Raises
    ------
    ValueError
        If ``m_obs`` is non-finite/boolean or ``mu_abs <= 0``.
    """
    m = _require_finite_float(m_obs, "m_obs")
    mu = _validate_positive(mu_abs, "mu_abs")
    return m + POGSON_FACTOR * math.log10(mu)


def source_plane_area_arcsec2(image_plane_area_arcsec2: float, mu_abs: float) -> float:
    """Compute effective delensed source-plane survey area in square arcseconds.

    Gravitational magnification stretches a source-plane solid angle by :math:`|\\mu|`,
    so a survey covering image-plane area :math:`\\Omega_{\\mathrm{img}}` probes a
    smaller intrinsic source-plane area:

    .. math::

        \\Omega_s = \\frac{\\Omega_{\\mathrm{img}}}{|\\mu|}.

    Parameters
    ----------
    image_plane_area_arcsec2 : float
        Observed image-plane survey area :math:`\\Omega_{\\mathrm{img}} > 0` in arcsec^2.
    mu_abs : float
        Absolute magnification :math:`|\\mu| > 0`.

    Returns
    -------
    float
        Delensed source-plane survey area :math:`\\Omega_s` in arcsec^2.

    Raises
    ------
    ValueError
        If ``image_plane_area_arcsec2 <= 0``, ``mu_abs <= 0``, inputs are
        non-finite/boolean, or the result overflows.
    """
    area_img = _validate_positive(image_plane_area_arcsec2, "image_plane_area_arcsec2")
    mu = _validate_positive(mu_abs, "mu_abs")
    area_src = area_img / mu
    if not math.isfinite(area_src):
        raise ValueError(
            f"Source-plane area overflow for image_plane_area_arcsec2={image_plane_area_arcsec2!r}, "
            f"mu_abs={mu_abs!r}"
        )
    return area_src


def evaluate_lensing_jacobian(kappa: float, gamma: float) -> LensingJacobianResult:
    """Evaluate the full local lensing Jacobian decomposition and parity summary.

    Parameters
    ----------
    kappa : float
        Dimensionless lensing convergence :math:`\\kappa`.
    gamma : float
        Lensing shear :math:`\\gamma`.

    Returns
    -------
    LensingJacobianResult
        Frozen dataclass containing eigenvalues, determinant, magnification
        (``None`` on a critical curve), and parity classification.

    Raises
    ------
    ValueError
        If ``kappa`` or ``gamma`` is not a finite real number (or is a boolean).
    """
    k = _require_finite_float(kappa, "kappa")
    g = abs(_require_finite_float(gamma, "gamma"))
    lambda_t, lambda_r = lensing_jacobian_eigenvalues(k, g)
    det_a = lambda_t * lambda_r
    parity = image_parity_classification(k, g)
    if parity == "critical_curve":
        signed_mu: float | None = None
        abs_mu: float | None = None
    else:
        raw_mu = 1.0 / det_a
        if not math.isfinite(raw_mu):
            signed_mu = None
            abs_mu = None
            parity = "critical_curve"
        else:
            signed_mu = raw_mu
            abs_mu = abs(raw_mu)
    return LensingJacobianResult(
        kappa=k,
        gamma=g,
        lambda_t=lambda_t,
        lambda_r=lambda_r,
        det_a=det_a,
        signed_magnification=signed_mu,
        abs_magnification=abs_mu,
        parity=parity,
    )


def evaluate_magnification_bias(
    mu_abs: float, count_slope_alpha: float
) -> MagnificationBiasSummary:
    """Evaluate magnification bias, magnitude brightening, and area dilution summary.

    Parameters
    ----------
    mu_abs : float
        Absolute magnification :math:`|\\mu| > 0`.
    count_slope_alpha : float
        Cumulative flux-count power-law slope :math:`\\alpha \\ge 0`.

    Returns
    -------
    MagnificationBiasSummary
        Frozen dataclass summarizing bias ratio, equivalent magnitude slope,
        magnitude brightening shift, and source-plane area dilution factor.

    Raises
    ------
    ValueError
        If ``mu_abs <= 0``, ``count_slope_alpha < 0``, or inputs are non-finite/boolean.
    """
    mu = _validate_positive(mu_abs, "mu_abs")
    alpha = _validate_non_negative(count_slope_alpha, "count_slope_alpha")
    ratio = magnification_bias_number_ratio(mu, alpha)
    dlog10n_dm = alpha / POGSON_FACTOR
    delta_mag = -POGSON_FACTOR * math.log10(mu)
    area_factor = 1.0 / mu
    if not math.isfinite(area_factor):
        raise ValueError(f"Area dilution factor overflow for mu_abs={mu_abs!r}")
    return MagnificationBiasSummary(
        mu_abs=mu,
        count_slope_alpha=alpha,
        dlog10n_dm=dlog10n_dm,
        number_density_ratio=ratio,
        delta_mag_brightening=delta_mag,
        area_dilution_factor=area_factor,
    )
