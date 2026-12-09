"""Pure-Python broadband spectral indices and 4000 Å break utilities.

Zero-dependency, offline, ``mypy --strict``-clean spectroscopic and photometric
continuum-index diagnostics commonly used in extragalactic, CGM, galaxy-evolution,
and multi-wavelength radio/UV astronomy:

- :func:`powerlaw_uv_beta_from_flam`: rest-frame UV continuum slope
  :math:`\\beta` from two monochromatic :math:`f_\\lambda` measurements
  (:math:`f_\\lambda \\propto \\lambda^\\beta`, exact :math:`\\beta = -2` for
  flat :math:`f_\\nu`).
- :func:`uv_beta_from_ab_mags`: Bouwens et al. (2014) exact two-band AB
  magnitude UV continuum slope :math:`\\beta`.
- :func:`dn4000_balogh99_from_spectrum`: Balogh et al. (1999) narrow 4000 Å
  break index :math:`D_n(4000)` over 4000–4100 Å / 3850–3950 Å via exact
  piecewise-linear trapezoidal integration in rest wavelength.
- :func:`d4000_bruzual83_from_spectrum`: Bruzual (1983) wide 4000 Å break index
  :math:`D(4000)` over 4050–4250 Å / 3750–3950 Å.
- :func:`radio_spectral_index_alpha`: two-frequency radio spectral index
  :math:`\\alpha` (:math:`S_\\nu \\propto \\nu^\\alpha`).
- :func:`flux_ratio_to_delta_mag` and :func:`delta_mag_to_flux_ratio`: exact
  Pogson (1856) flux-ratio and magnitude-difference round-trip conversions.

References
----------
- Pogson, N. (1856), MNRAS, 17, 12 (astronomical magnitude scale).
- Bruzual A., G. (1983), ApJ, 273, 105 (wide 4000 Å break index :math:`D(4000)`).
- Balogh, M. L., Morris, S. L., Yee, H. K. C., Carlberg, R. G., & Ellingson, E.
  (1999), ApJ, 527, 54 (narrow 4000 Å break index :math:`D_n(4000)`).
- Bouwens, R. J., et al. (2014), ApJ, 793, 115 (two-band AB-magnitude UV
  continuum slope :math:`\\beta`).
- Condon, J. J., & Ransom, S. M. (2016), *Essential Radio Astronomy* (radio
  power-law spectral index convention :math:`S_\\nu \\propto \\nu^\\alpha`).
"""

from __future__ import annotations

import bisect
import math
import numbers
from collections.abc import Sequence

__all__ = [
    "D4000_BLUE_BAND_A",
    "D4000_RED_BAND_A",
    "DN4000_BLUE_BAND_A",
    "DN4000_RED_BAND_A",
    "d4000_bruzual83_from_spectrum",
    "delta_mag_to_flux_ratio",
    "dn4000_balogh99_from_spectrum",
    "flux_ratio_to_delta_mag",
    "powerlaw_uv_beta_from_flam",
    "radio_spectral_index_alpha",
    "uv_beta_from_ab_mags",
]

#: Balogh et al. (1999) narrow 4000 Å break blue passband [Å] (rest frame).
DN4000_BLUE_BAND_A: tuple[float, float] = (3850.0, 3950.0)

#: Balogh et al. (1999) narrow 4000 Å break red passband [Å] (rest frame).
DN4000_RED_BAND_A: tuple[float, float] = (4000.0, 4100.0)

#: Bruzual (1983) wide 4000 Å break blue passband [Å] (rest frame).
D4000_BLUE_BAND_A: tuple[float, float] = (3750.0, 3950.0)

#: Bruzual (1983) wide 4000 Å break red passband [Å] (rest frame).
D4000_RED_BAND_A: tuple[float, float] = (4050.0, 4250.0)


def _is_bool_like(value: object) -> bool:
    return isinstance(value, bool) or type(value).__name__ == "bool_"


def _require_finite_float(value: object, name: str) -> float:
    if _is_bool_like(value) or not isinstance(value, numbers.Real):
        raise ValueError(f"{name} must be a finite real number, got {type(value).__name__}")
    out = float(value)
    if not math.isfinite(out):
        raise ValueError(f"{name} must be finite, got {value!r}")
    return out


def _require_positive_float(value: object, name: str) -> float:
    out = _require_finite_float(value, name)
    if out <= 0.0:
        raise ValueError(f"{name} must be strictly positive, got {value!r}")
    return out


def _require_sequence(value: object, name: str) -> Sequence[object]:
    if isinstance(value, (str, bytes, bytearray)) or not isinstance(value, Sequence):
        raise ValueError(f"{name} must be a sequence, got {type(value).__name__}")
    return value


def _validate_spectrum_grid(
    rest_wavelength_a: Sequence[float],
    f_nu: Sequence[float],
) -> tuple[list[float], list[float]]:
    raw_lam = _require_sequence(rest_wavelength_a, "rest_wavelength_a")
    raw_fnu = _require_sequence(f_nu, "f_nu")

    if len(raw_lam) != len(raw_fnu):
        raise ValueError(
            f"rest_wavelength_a and f_nu must have the same length, got {len(raw_lam)} and {len(raw_fnu)}"
        )
    if len(raw_lam) < 2:
        raise ValueError(f"spectrum must contain at least 2 points, got {len(raw_lam)}")

    xs: list[float] = []
    ys: list[float] = []
    prev_x: float | None = None
    for idx, (lam_val, fnu_val) in enumerate(zip(raw_lam, raw_fnu)):
        x = _require_positive_float(lam_val, f"rest_wavelength_a[{idx}]")
        y = _require_finite_float(fnu_val, f"f_nu[{idx}]")
        if prev_x is not None and x <= prev_x:
            raise ValueError(
                f"rest_wavelength_a must be strictly increasing, got {x!r} after {prev_x!r} at index {idx}"
            )
        xs.append(x)
        ys.append(y)
        prev_x = x

    return xs, ys


def _interp_linear(xs: list[float], ys: list[float], x: float) -> float:
    idx = bisect.bisect_left(xs, x)
    if idx < len(xs) and xs[idx] == x:
        return ys[idx]
    x0 = xs[idx - 1]
    x1 = xs[idx]
    y0 = ys[idx - 1]
    y1 = ys[idx]
    return y0 + ((x - x0) / (x1 - x0)) * (y1 - y0)


def _band_mean_fnu(xs: list[float], ys: list[float], band_lo: float, band_hi: float) -> float:
    y_lo = _interp_linear(xs, ys, band_lo)
    y_hi = _interp_linear(xs, ys, band_hi)

    i_start = bisect.bisect_right(xs, band_lo)
    i_end = bisect.bisect_left(xs, band_hi)

    integral = 0.0
    prev_x = band_lo
    prev_y = y_lo
    for i in range(i_start, i_end):
        cur_x = xs[i]
        cur_y = ys[i]
        integral += 0.5 * (prev_y + cur_y) * (cur_x - prev_x)
        prev_x = cur_x
        prev_y = cur_y
    integral += 0.5 * (prev_y + y_hi) * (band_hi - prev_x)

    return integral / (band_hi - band_lo)


def _band_ratio_fnu(
    rest_wavelength_a: Sequence[float],
    f_nu: Sequence[float],
    blue_band_a: tuple[float, float],
    red_band_a: tuple[float, float],
    index_name: str,
) -> float:
    xs, ys = _validate_spectrum_grid(rest_wavelength_a, f_nu)
    blue_lo, blue_hi = blue_band_a
    red_lo, red_hi = red_band_a

    if xs[0] > blue_lo or xs[-1] < red_hi:
        raise ValueError(
            f"{index_name} requires rest_wavelength_a to cover [{blue_lo:.1f}, {red_hi:.1f}] A, "
            f"got [{xs[0]:.3f}, {xs[-1]:.3f}] A"
        )

    blue_mean = _band_mean_fnu(xs, ys, blue_lo, blue_hi)
    if blue_mean <= 0.0:
        raise ValueError(f"{index_name} requires strictly positive mean blue-band f_nu, got {blue_mean!r}")

    red_mean = _band_mean_fnu(xs, ys, red_lo, red_hi)
    return red_mean / blue_mean


def powerlaw_uv_beta_from_flam(
    lam1_a: float,
    flam1: float,
    lam2_a: float,
    flam2: float,
) -> float:
    """Compute the rest-frame UV continuum slope :math:`\\beta` from :math:`f_\\lambda`.

    For a power-law continuum :math:`f_\\lambda \\propto \\lambda^\\beta`:

    .. math::
        \\beta = \\frac{\\ln(f_{\\lambda,2} / f_{\\lambda,1})}{\\ln(\\lambda_2 / \\lambda_1)}.

    A flat spectrum in :math:`f_\\nu` has :math:`f_\\lambda \\propto \\lambda^{-2}` and
    therefore yields :math:`\\beta = -2` exactly.

    Parameters
    ----------
    lam1_a : float
        First wavelength in Angstroms (:math:`\\lambda_1 > 0`).
    flam1 : float
        Spectral flux density :math:`f_\\lambda(\\lambda_1)` in any positive
        consistent units (:math:`f_{\\lambda,1} > 0`).
    lam2_a : float
        Second wavelength in Angstroms (:math:`\\lambda_2 > 0`,
        :math:`\\lambda_2 \\neq \\lambda_1`).
    flam2 : float
        Spectral flux density :math:`f_\\lambda(\\lambda_2)` in the same units
        as ``flam1`` (:math:`f_{\\lambda,2} > 0`).

    Returns
    -------
    float
        Dimensionless UV continuum slope :math:`\\beta`.
    """
    l1 = _require_positive_float(lam1_a, "lam1_a")
    f1 = _require_positive_float(flam1, "flam1")
    l2 = _require_positive_float(lam2_a, "lam2_a")
    f2 = _require_positive_float(flam2, "flam2")

    if l1 == l2:
        raise ValueError(f"lam1_a and lam2_a must be distinct, got {l1!r}")

    denom = math.log(l2 / l1)
    if denom == 0.0:
        raise ValueError(f"lam1_a and lam2_a are too close to distinguish, got {l1!r} and {l2!r}")
    return math.log(f2 / f1) / denom


def uv_beta_from_ab_mags(
    lam1_a: float,
    m_ab1: float,
    lam2_a: float,
    m_ab2: float,
) -> float:
    """Compute the two-band UV continuum slope :math:`\\beta` from AB magnitudes.

    Implements the exact Bouwens et al. (2014, ApJ, 793, 115) relation:

    .. math::
        \\beta = \\frac{-0.4\\,(m_{\\mathrm{AB},2} - m_{\\mathrm{AB},1})}{\\log_{10}(\\lambda_2 / \\lambda_1)} - 2.

    When :math:`m_{\\mathrm{AB},1} = m_{\\mathrm{AB},2}` (flat :math:`f_\\nu`),
    this returns :math:`\\beta = -2` exactly.

    Parameters
    ----------
    lam1_a : float
        Effective wavelength of band 1 in Angstroms (:math:`\\lambda_1 > 0`).
    m_ab1 : float
        AB magnitude in band 1 (finite real number).
    lam2_a : float
        Effective wavelength of band 2 in Angstroms (:math:`\\lambda_2 > 0`,
        :math:`\\lambda_2 \\neq \\lambda_1`).
    m_ab2 : float
        AB magnitude in band 2 (finite real number).

    Returns
    -------
    float
        Dimensionless UV continuum slope :math:`\\beta`.
    """
    l1 = _require_positive_float(lam1_a, "lam1_a")
    m1 = _require_finite_float(m_ab1, "m_ab1")
    l2 = _require_positive_float(lam2_a, "lam2_a")
    m2 = _require_finite_float(m_ab2, "m_ab2")

    if l1 == l2:
        raise ValueError(f"lam1_a and lam2_a must be distinct, got {l1!r}")

    denom = math.log10(l2 / l1)
    if denom == 0.0:
        raise ValueError(f"lam1_a and lam2_a are too close to distinguish, got {l1!r} and {l2!r}")
    return (-0.4 * (m2 - m1)) / denom - 2.0


def dn4000_balogh99_from_spectrum(
    rest_wavelength_a: Sequence[float],
    f_nu: Sequence[float],
) -> float:
    """Compute the Balogh et al. (1999) narrow 4000 Å break index :math:`D_n(4000)`.

    Defined by Balogh et al. (1999, ApJ, 527, 54) as the ratio of the average
    spectral flux density :math:`f_\\nu` in the red (4000–4100 Å) and blue
    (3850–3950 Å) rest-frame continuum passbands:

    .. math::
        D_n(4000) = \\frac{\\langle f_\\nu \\rangle_{4000\\text{--}4100\\,\\text{Å}}}
                          {\\langle f_\\nu \\rangle_{3850\\text{--}3950\\,\\text{Å}}},

    where each passband average is computed by exact piecewise-linear
    trapezoidal integration over rest-frame wavelength. Returns ``1.0`` for a
    flat :math:`f_\\nu` continuum and typically ``> 1.5`` for old, passive
    stellar populations.

    Parameters
    ----------
    rest_wavelength_a : Sequence[float]
        Strictly increasing rest-frame wavelengths in Angstroms covering at
        least ``[3850.0, 4100.0]`` Å.
    f_nu : Sequence[float]
        Spectral flux density :math:`f_\\nu` sampled on ``rest_wavelength_a``
        (arbitrary consistent units; must have strictly positive blue-band mean).

    Returns
    -------
    float
        Dimensionless narrow 4000 Å break index :math:`D_n(4000)`.
    """
    return _band_ratio_fnu(
        rest_wavelength_a,
        f_nu,
        DN4000_BLUE_BAND_A,
        DN4000_RED_BAND_A,
        "dn4000_balogh99_from_spectrum",
    )


def d4000_bruzual83_from_spectrum(
    rest_wavelength_a: Sequence[float],
    f_nu: Sequence[float],
) -> float:
    """Compute the Bruzual (1983) wide 4000 Å break index :math:`D(4000)`.

    Defined by Bruzual A. (1983, ApJ, 273, 105) as the ratio of the average
    spectral flux density :math:`f_\\nu` in the red (4050–4250 Å) and blue
    (3750–3950 Å) rest-frame continuum passbands:

    .. math::
        D(4000) = \\frac{\\langle f_\\nu \\rangle_{4050\\text{--}4250\\,\\text{Å}}}
                        {\\langle f_\\nu \\rangle_{3750\\text{--}3950\\,\\text{Å}}},

    computed via exact piecewise-linear trapezoidal integration in rest
    wavelength. Returns ``1.0`` for a flat :math:`f_\\nu` continuum.

    Parameters
    ----------
    rest_wavelength_a : Sequence[float]
        Strictly increasing rest-frame wavelengths in Angstroms covering at
        least ``[3750.0, 4250.0]`` Å.
    f_nu : Sequence[float]
        Spectral flux density :math:`f_\\nu` sampled on ``rest_wavelength_a``
        (arbitrary consistent units; must have strictly positive blue-band mean).

    Returns
    -------
    float
        Dimensionless wide 4000 Å break index :math:`D(4000)`.
    """
    return _band_ratio_fnu(
        rest_wavelength_a,
        f_nu,
        D4000_BLUE_BAND_A,
        D4000_RED_BAND_A,
        "d4000_bruzual83_from_spectrum",
    )


def radio_spectral_index_alpha(
    nu1_ghz: float,
    s1_jy: float,
    nu2_ghz: float,
    s2_jy: float,
) -> float:
    """Compute the two-frequency radio spectral index :math:`\\alpha`.

    Uses the standard convention :math:`S_\\nu \\propto \\nu^\\alpha`:

    .. math::
        \\alpha = \\frac{\\ln(S_2 / S_1)}{\\ln(\\nu_2 / \\nu_1)}.

    Typical regimes: steep optically thin synchrotron (:math:`\\alpha \\approx -0.7`),
    flat-spectrum radio core (:math:`\\alpha \\approx 0`), and optically thick
    synchrotron self-absorption (:math:`\\alpha = +2.5`).

    Parameters
    ----------
    nu1_ghz : float
        First observing frequency in GHz (:math:`\\nu_1 > 0`).
    s1_jy : float
        Flux density at ``nu1_ghz`` in Jansky (:math:`S_1 > 0`).
    nu2_ghz : float
        Second observing frequency in GHz (:math:`\\nu_2 > 0`,
        :math:`\\nu_2 \\neq \\nu_1`).
    s2_jy : float
        Flux density at ``nu2_ghz`` in Jansky (:math:`S_2 > 0`).

    Returns
    -------
    float
        Dimensionless radio spectral index :math:`\\alpha`.
    """
    n1 = _require_positive_float(nu1_ghz, "nu1_ghz")
    s1 = _require_positive_float(s1_jy, "s1_jy")
    n2 = _require_positive_float(nu2_ghz, "nu2_ghz")
    s2 = _require_positive_float(s2_jy, "s2_jy")

    if n1 == n2:
        raise ValueError(f"nu1_ghz and nu2_ghz must be distinct, got {n1!r}")

    denom = math.log(n2 / n1)
    if denom == 0.0:
        raise ValueError(f"nu1_ghz and nu2_ghz are too close to distinguish, got {n1!r} and {n2!r}")
    return math.log(s2 / s1) / denom


def flux_ratio_to_delta_mag(flux_a: float, flux_b: float) -> float:
    """Convert a flux ratio :math:`f_a / f_b` to a magnitude difference :math:`m_a - m_b`.

    Evaluates Pogson's (1856) magnitude relation:

    .. math::
        \\Delta m = m_a - m_b = -2.5 \\log_{10}\\!\\left(\\frac{f_a}{f_b}\\right).

    A brighter source ``a`` (:math:`f_a > f_b`) yields :math:`\\Delta m < 0`
    (e.g., :math:`f_a / f_b = 100 \\Rightarrow \\Delta m = -5`).

    Parameters
    ----------
    flux_a : float
        Flux of source A (:math:`f_a > 0`).
    flux_b : float
        Reference flux of source B (:math:`f_b > 0`).

    Returns
    -------
    float
        Magnitude difference :math:`\\Delta m = m_a - m_b` [mag].
    """
    fa = _require_positive_float(flux_a, "flux_a")
    fb = _require_positive_float(flux_b, "flux_b")
    return -2.5 * math.log10(fa / fb)


def delta_mag_to_flux_ratio(delta_mag: float) -> float:
    """Convert a magnitude difference :math:`\\Delta m = m_a - m_b` to :math:`f_a / f_b`.

    Exact inverse of :func:`flux_ratio_to_delta_mag`:

    .. math::
        \\frac{f_a}{f_b} = 10^{-0.4\\,\\Delta m}.

    Parameters
    ----------
    delta_mag : float
        Magnitude difference :math:`\\Delta m = m_a - m_b` [mag] (finite real).

    Returns
    -------
    float
        Dimensionless flux ratio :math:`f_a / f_b`.
    """
    dm = _require_finite_float(delta_mag, "delta_mag")
    try:
        out = math.pow(10.0, -0.4 * dm)
    except OverflowError as exc:
        raise ValueError(f"delta_mag overflows float64 flux ratio: {delta_mag!r}") from exc
    if not math.isfinite(out):
        raise ValueError(f"delta_mag produces non-finite flux ratio: {delta_mag!r}")
    return out
