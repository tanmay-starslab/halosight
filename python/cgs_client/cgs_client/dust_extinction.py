"""Pure-Python interstellar and circumgalactic dust extinction & attenuation utilities.

Zero-dependency, offline utilities for evaluating canonical dust extinction and
starburst attenuation laws, applying or removing dust reddening on fluxes,
inferring color excess :math:`E(B-V)` from the Balmer decrement
(:math:`\\mathrm{H}\\alpha/\\mathrm{H}\\beta`), and converting visual extinction
:math:`A_V` to neutral hydrogen column density :math:`N_{\\mathrm{H}}` without
requiring ``astropy``, ``extinction``, or ``scipy``.

References
----------
- Cardelli, J. A., Clayton, G. C., & Mathis, J. S. (1989), ApJ, 345, 245
  (Galactic UV/optical/IR extinction law :math:`A(\\lambda)/A(V)`).
- Calzetti, D., Armus, L., Bohlin, R. C., Kinney, A. L., Koornneef, J., &
  Storchi-Bergmann, T. (2000), ApJ, 533, 682 (starburst attenuation curve
  :math:`k'(\\lambda)`).
- Osterbrock, D. E., & Ferland, G. J. (2006), *Astrophysics of Gaseous Nebulae
  and Active Galactic Nuclei*, 2nd ed. (Case B Balmer decrement
  :math:`\\mathrm{H}\\alpha/\\mathrm{H}\\beta = 2.86` at
  :math:`T_e = 10^4\\,\\mathrm{K}`, :math:`n_e = 10^2\\,\\mathrm{cm^{-3}}`).
- Bohlin, R. C., Savage, B. D., & Drake, J. F. (1978), ApJ, 224, 132;
  Güver, T., & Özel, F. (2009), MNRAS, 400, 2050
  (:math:`N_{\\mathrm{H}}/A_V \\approx 2.21 \\times 10^{21}\\,\\mathrm{cm^{-2}\\,mag^{-1}}`).
"""

from __future__ import annotations

import math
import numbers
from typing import Any

__all__ = [
    "BALMER_INTRINSIC_CASE_B",
    "CALZETTI00_LAMBDA_MAX_A",
    "CALZETTI00_LAMBDA_MIN_A",
    "CALZETTI00_RV_DEFAULT",
    "CCM89_LAMBDA_MAX_A",
    "CCM89_LAMBDA_MIN_A",
    "CCM89_RV_DEFAULT",
    "HALPHA_AIR_A",
    "HBETA_AIR_A",
    "NH_PER_AV_GALACTIC_CM2_MAG",
    "attenuate_flux",
    "calzetti00_k_lambda",
    "ccm89_a_lambda_over_a_v",
    "deredden_flux",
    "ebv_from_balmer_decrement",
    "nh_from_av_bohlin78",
]

#: Minimum valid wavelength for CCM89 [Angstrom] (x = 10.0 um^-1).
CCM89_LAMBDA_MIN_A: float = 1000.0

#: Maximum valid wavelength for CCM89 [Angstrom] (x = 0.3 um^-1).
CCM89_LAMBDA_MAX_A: float = 10_000.0 / 0.3

#: Canonical Milky Way diffuse ISM total-to-selective extinction ratio R_V.
CCM89_RV_DEFAULT: float = 3.1

#: Minimum valid wavelength for Calzetti+ (2000) [Angstrom] (0.12 um).
CALZETTI00_LAMBDA_MIN_A: float = 1200.0

#: Maximum valid wavelength for Calzetti+ (2000) [Angstrom] (2.20 um).
CALZETTI00_LAMBDA_MAX_A: float = 22_000.0

#: Canonical starburst attenuation ratio R_V' (Calzetti et al. 2000).
CALZETTI00_RV_DEFAULT: float = 4.05

#: Rest-frame air wavelength of H-alpha [Angstrom] (Osterbrock & Ferland 2006).
HALPHA_AIR_A: float = 6562.80

#: Rest-frame air wavelength of H-beta [Angstrom] (Osterbrock & Ferland 2006).
HBETA_AIR_A: float = 4861.33

#: Case B intrinsic H-alpha / H-beta ratio at T_e = 10^4 K, n_e = 10^2 cm^-3.
BALMER_INTRINSIC_CASE_B: float = 2.86

#: Galactic N_H / A_V ratio [cm^-2 mag^-1] (Bohlin et al. 1978; Guver & Ozel 2009).
NH_PER_AV_GALACTIC_CM2_MAG: float = 2.21e21

#: Supported extinction/attenuation curve identifiers for Balmer decrement inversion.
_SUPPORTED_CURVES: frozenset[str] = frozenset({"ccm89", "calzetti00"})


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


def ccm89_a_lambda_over_a_v(wavelength_a: float, *, r_v: float = CCM89_RV_DEFAULT) -> float:
    """Cardelli, Clayton & Mathis (1989) extinction law :math:`A(\\lambda)/A(V)`.

    Evaluates the piecewise polynomial parametrization of Cardelli, Clayton &
    Mathis (1989, ApJ, 345, 245, Eqs. 1–5b) across the infrared, optical/NIR,
    ultraviolet (including the 2175 Å bump), and far-UV regimes:

    .. math::
        \\frac{A(\\lambda)}{A(V)} = a(x) + \\frac{b(x)}{R_V},
        \\quad x = \\frac{10^4}{\\lambda_{\\text{Å}}}\\,[\\mu\\mathrm{m}^{-1}].

    Parameters
    ----------
    wavelength_a : float
        Rest-frame wavelength in Angstroms, valid over
        ``1000.0 <= wavelength_a <= 33333.333...`` (:math:`0.3 \\le x \\le 10.0\\,\\mu\\mathrm{m}^{-1}`).
    r_v : float, optional
        Total-to-selective extinction ratio :math:`R_V = A(V)/E(B-V)` (> 0).
        Defaults to ``3.1`` (diffuse Milky Way ISM).

    Returns
    -------
    float
        Dimensionless relative extinction :math:`A(\\lambda)/A(V)`.

    Raises
    ------
    ValueError
        If ``wavelength_a`` is outside the CCM89 validity domain or if any
        input is non-finite, boolean, or non-positive.
    """
    wl = _validate_positive(wavelength_a, "wavelength_a")
    rv = _validate_positive(r_v, "r_v")

    x = 10_000.0 / wl
    if x < 0.3 or x > 10.0:
        raise ValueError(
            f"wavelength_a={wl!r} A (x={x:.6g} um^-1) is outside the CCM89 "
            f"validity range [{CCM89_LAMBDA_MIN_A:.1f}, {CCM89_LAMBDA_MAX_A:.2f}] A "
            f"(0.3 <= x <= 10.0 um^-1)"
        )

    if x < 1.1:
        # Infrared: 0.3 <= x < 1.1 um^-1 (Eqs. 2a, 2b)
        x161 = math.pow(x, 1.61)
        a_x = 0.574 * x161
        b_x = -0.527 * x161
    elif x <= 3.3:
        # Optical / NIR: 1.1 <= x <= 3.3 um^-1 (Eqs. 3a, 3b)
        y = x - 1.82
        a_x = (
            1.0
            + y
            * (
                0.17699
                + y
                * (
                    -0.50447
                    + y
                    * (
                        -0.02427
                        + y * (0.72085 + y * (0.01979 + y * (-0.77530 + y * 0.32999)))
                    )
                )
            )
        )
        b_x = y * (
            1.41338
            + y
            * (
                2.28305
                + y
                * (
                    1.07233
                    + y * (-5.38434 + y * (-0.62251 + y * (5.30260 + y * (-2.09002))))
                )
            )
        )
    elif x <= 8.0:
        # Ultraviolet: 3.3 < x <= 8.0 um^-1 (Eqs. 4a, 4b)
        if x >= 5.9:
            dx = x - 5.9
            dx2 = dx * dx
            dx3 = dx2 * dx
            f_a = -0.04473 * dx2 - 0.009779 * dx3
            f_b = 0.2130 * dx2 + 0.1207 * dx3
        else:
            f_a = 0.0
            f_b = 0.0
        a_x = 1.752 - 0.316 * x - 0.104 / ((x - 4.67) ** 2 + 0.341) + f_a
        b_x = -3.090 + 1.825 * x + 1.206 / ((x - 4.62) ** 2 + 0.263) + f_b
    else:
        # Far-UV: 8.0 < x <= 10.0 um^-1 (Eqs. 5a, 5b)
        z = x - 8.0
        a_x = -1.073 + z * (-0.628 + z * (0.137 - 0.070 * z))
        b_x = 13.670 + z * (4.257 + z * (-0.420 + 0.374 * z))

    return a_x + b_x / rv


def calzetti00_k_lambda(wavelength_a: float, *, r_v: float = CALZETTI00_RV_DEFAULT) -> float:
    """Calzetti et al. (2000) starburst attenuation curve :math:`k'(\\lambda)`.

    Evaluates the continuum attenuation law of Calzetti et al. (2000, ApJ, 533,
    682, Eq. 4), normalized such that :math:`A(\\lambda) = k'(\\lambda)\\,E(B-V)_s`:

    .. math::
        k'(\\lambda) =
        \\begin{cases}
            2.659\\left(-2.156 + \\frac{1.509}{\\lambda} - \\frac{0.198}{\\lambda^2}
            + \\frac{0.011}{\\lambda^3}\\right) + R_V',
            & 0.12\\,\\mu\\mathrm{m} \\le \\lambda < 0.63\\,\\mu\\mathrm{m}, \\\\
            2.659\\left(-1.857 + \\frac{1.040}{\\lambda}\\right) + R_V',
            & 0.63\\,\\mu\\mathrm{m} \\le \\lambda \\le 2.20\\,\\mu\\mathrm{m}.
        \\end{cases}

    Parameters
    ----------
    wavelength_a : float
        Rest-frame wavelength in Angstroms, valid over
        ``1200.0 <= wavelength_a <= 22000.0``.
    r_v : float, optional
        Effective starburst attenuation ratio :math:`R_V'` (> 0).
        Defaults to ``4.05`` (Calzetti et al. 2000).

    Returns
    -------
    float
        Dimensionless attenuation curve value :math:`k'(\\lambda) = A(\\lambda)/E(B-V)`.

    Raises
    ------
    ValueError
        If ``wavelength_a`` is outside ``[1200.0, 22000.0]`` Å or if any input
        is non-finite, boolean, or non-positive.
    """
    wl = _validate_positive(wavelength_a, "wavelength_a")
    rv = _validate_positive(r_v, "r_v")

    if wl < CALZETTI00_LAMBDA_MIN_A or wl > CALZETTI00_LAMBDA_MAX_A:
        raise ValueError(
            f"wavelength_a={wl!r} A is outside the Calzetti+ (2000) "
            f"validity range [{CALZETTI00_LAMBDA_MIN_A:.1f}, {CALZETTI00_LAMBDA_MAX_A:.1f}] A"
        )

    lam_um = wl * 1.0e-4
    inv_lam = 1.0 / lam_um

    if wl < 6300.0:
        poly = -2.156 + inv_lam * (1.509 + inv_lam * (-0.198 + inv_lam * 0.011))
    else:
        poly = -1.857 + 1.040 * inv_lam

    return 2.659 * poly + rv


def attenuate_flux(flux: float, a_lambda_mag: float) -> float:
    """Apply dust extinction/attenuation in magnitudes to a linear flux.

    Computes the observed (reddened) flux:

    .. math::
        F_{\\mathrm{obs}} = F_{\\mathrm{int}} \\cdot 10^{-0.4\\,A_\\lambda}.

    Parameters
    ----------
    flux : float
        Intrinsic linear flux (any finite real number).
    a_lambda_mag : float
        Extinction/attenuation at the wavelength of interest in magnitudes
        (:math:`A_\\lambda \\ge 0`).

    Returns
    -------
    float
        Attenuated flux :math:`F_{\\mathrm{obs}}`.
    """
    f_val = _require_finite_float(flux, "flux")
    a_mag = _validate_non_negative(a_lambda_mag, "a_lambda_mag")
    return f_val * math.pow(10.0, -0.4 * a_mag)


def deredden_flux(flux: float, a_lambda_mag: float) -> float:
    """Remove dust extinction/attenuation in magnitudes from an observed flux.

    Computes the intrinsic (dereddened) flux, the exact inverse of
    :func:`attenuate_flux`:

    .. math::
        F_{\\mathrm{int}} = F_{\\mathrm{obs}} \\cdot 10^{+0.4\\,A_\\lambda}.

    Parameters
    ----------
    flux : float
        Observed linear flux (any finite real number).
    a_lambda_mag : float
        Extinction/attenuation at the wavelength of interest in magnitudes
        (:math:`A_\\lambda \\ge 0`).

    Returns
    -------
    float
        Dereddened intrinsic flux :math:`F_{\\mathrm{int}}`.

    Raises
    ------
    ValueError
        If ``a_lambda_mag`` is negative or large enough to cause float64 overflow.
    """
    f_val = _require_finite_float(flux, "flux")
    a_mag = _validate_non_negative(a_lambda_mag, "a_lambda_mag")
    try:
        factor = math.pow(10.0, 0.4 * a_mag)
    except OverflowError as exc:
        raise ValueError(f"a_lambda_mag={a_mag!r} overflows float64 dereddening factor") from exc
    out = f_val * factor
    if not math.isfinite(out):
        raise ValueError(f"dereddened flux overflowed float64 for flux={f_val!r}, a_lambda_mag={a_mag!r}")
    return out


def ebv_from_balmer_decrement(
    ha_over_hb_obs: float,
    *,
    intrinsic_ratio: float = BALMER_INTRINSIC_CASE_B,
    curve: str = "ccm89",
    r_v: float = CCM89_RV_DEFAULT,
    allow_negative: bool = False,
) -> float:
    """Infer color excess :math:`E(B-V)` from an observed Balmer decrement.

    Solves the standard nebular reddening relation:

    .. math::
        E(B-V) = \\frac{2.5}{k(\\mathrm{H}\\beta) - k(\\mathrm{H}\\alpha)}
                 \\log_{10}\\!\\left(
                     \\frac{(\\mathrm{H}\\alpha/\\mathrm{H}\\beta)_{\\mathrm{obs}}}
                          {(\\mathrm{H}\\alpha/\\mathrm{H}\\beta)_{\\mathrm{int}}}
                 \\right),

    where :math:`k(\\lambda) = A(\\lambda)/E(B-V)` is evaluated at the rest-frame
    air wavelengths :math:`\\mathrm{H}\\alpha = 6562.80\\,\\text{Å}` and
    :math:`\\mathrm{H}\\beta = 4861.33\\,\\text{Å}`.

    Parameters
    ----------
    ha_over_hb_obs : float
        Observed :math:`\\mathrm{H}\\alpha / \\mathrm{H}\\beta` flux ratio (> 0).
    intrinsic_ratio : float, optional
        Intrinsic unreddened :math:`\\mathrm{H}\\alpha / \\mathrm{H}\\beta` ratio
        (> 0). Defaults to ``2.86`` (Case B recombination at
        :math:`T_e = 10^4\\,\\mathrm{K}`, :math:`n_e = 10^2\\,\\mathrm{cm^{-3}}`).
    curve : str, optional
        Extinction/attenuation law identifier: ``"ccm89"`` (default) or
        ``"calzetti00"`` (case-insensitive).
    r_v : float, optional
        Total-to-selective extinction ratio :math:`R_V` (> 0). Defaults to
        ``3.1``. (For ``"calzetti00"``, :math:`k'(\\mathrm{H}\\beta) - k'(\\mathrm{H}\\alpha)`
        is algebraically independent of :math:`R_V'`.)
    allow_negative : bool, optional
        If ``False`` (default), observed ratios :math:`\\le` ``intrinsic_ratio``
        clamp cleanly to ``0.0``. If ``True``, returns the signed negative value
        for diagnostic/error-propagation use.

    Returns
    -------
    float
        Color excess :math:`E(B-V)` in magnitudes.

    Raises
    ------
    ValueError
        If ``curve`` is unsupported or if any numeric/boolean input is invalid.
    """
    obs = _validate_positive(ha_over_hb_obs, "ha_over_hb_obs")
    intrinsic = _validate_positive(intrinsic_ratio, "intrinsic_ratio")
    rv = _validate_positive(r_v, "r_v")

    if not isinstance(allow_negative, bool):
        raise ValueError(f"allow_negative must be a bool, got {type(allow_negative).__name__}")

    if not isinstance(curve, str):
        raise ValueError(f"curve must be a string in {sorted(_SUPPORTED_CURVES)}, got {type(curve).__name__}")
    curve_key = curve.strip().lower()
    if curve_key not in _SUPPORTED_CURVES:
        raise ValueError(f"unsupported curve {curve!r}; expected one of {sorted(_SUPPORTED_CURVES)}")

    if curve_key == "ccm89":
        k_hb = rv * ccm89_a_lambda_over_a_v(HBETA_AIR_A, r_v=rv)
        k_ha = rv * ccm89_a_lambda_over_a_v(HALPHA_AIR_A, r_v=rv)
    else:
        k_hb = calzetti00_k_lambda(HBETA_AIR_A, r_v=rv)
        k_ha = calzetti00_k_lambda(HALPHA_AIR_A, r_v=rv)

    delta_k = k_hb - k_ha
    if obs == intrinsic:
        return 0.0
    if not allow_negative and obs < intrinsic:
        return 0.0
    return (2.5 / delta_k) * math.log10(obs / intrinsic)


def nh_from_av_bohlin78(a_v_mag: float, *, metallicity_zsun: float = 1.0) -> float:
    """Hydrogen column density :math:`N_{\\mathrm{H}}` from visual extinction :math:`A_V`.

    Uses the Galactic gas-to-dust calibration of Bohlin, Savage & Drake (1978,
    ApJ, 224, 132) / Güver & Özel (2009, MNRAS, 400, 2050) scaled inversely with
    gas-phase metallicity:

    .. math::
        N_{\\mathrm{H}} = \\frac{2.21 \\times 10^{21}\\,\\mathrm{cm^{-2}\\,mag^{-1}}}
                               {Z / Z_\\odot}\\,A_V.

    Parameters
    ----------
    a_v_mag : float
        Visual extinction :math:`A_V` in magnitudes (:math:`\\ge 0`).
    metallicity_zsun : float, optional
        Gas-phase metallicity in solar units :math:`Z / Z_\\odot` (> 0).
        Defaults to ``1.0`` (solar / Galactic).

    Returns
    -------
    float
        Total hydrogen column density :math:`N_{\\mathrm{H}}` in
        :math:`\\mathrm{cm^{-2}}` (:math:`\\ge 0`).
    """
    av = _validate_non_negative(a_v_mag, "a_v_mag")
    z_sol = _validate_positive(metallicity_zsun, "metallicity_zsun")
    return (NH_PER_AV_GALACTIC_CM2_MAG / z_sol) * av
