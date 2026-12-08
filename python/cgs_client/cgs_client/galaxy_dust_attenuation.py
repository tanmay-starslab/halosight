"""Pure-Python parametric galaxy dust attenuation curves and Balmer decrement utilities.

Zero-dependency, offline utilities for evaluating parametric galaxy dust
attenuation laws widely used in spectral energy distribution (SED) modeling
and nebular emission-line diagnostics without requiring ``astropy``,
``extinction``, or ``scipy``:

- **Charlot & Fall (2000)** two-component power-law attenuation optical depth
  and transmission for young birth-cloud and diffuse-ISM stellar populations.
- **Noll et al. (2009)** modified Calzetti (2000) attenuation curve combining a
  variable power-law slope :math:`(\\lambda/5500\\,\\text{Å})^\\delta` and a
  2175 Å UV dust bump parameterized by a Drude profile (also adopted by
  Kriek & Conroy 2013 and Salim, Boquien & Lee 2018).
- **Balmer decrement** (:math:`\\mathrm{H}\\alpha/\\mathrm{H}\\beta`) nebular
  color excess :math:`E(B-V)_{\\mathrm{neb}}` and Calzetti et al. (2000)
  differential stellar-to-nebular attenuation conversion.
- Exact conversions between attenuation magnitudes :math:`A_\\lambda`, optical
  depth :math:`\\tau_\\lambda`, and linear flux transmission factors
  :math:`f_{\\mathrm{obs}}/f_{\\mathrm{int}}`.

References
----------
- Calzetti, D., Armus, L., Bohlin, R. C., Kinney, A. L., Koornneef, J., &
  Storchi-Bergmann, T. (2000), ApJ, 533, 682 (starburst attenuation curve
  :math:`k'(\\lambda)`, :math:`R_V' = 4.05`, and differential attenuation
  :math:`E(B-V)_{\\mathrm{star}} = 0.44\\,E(B-V)_{\\mathrm{neb}}`).
- Charlot, S., & Fall, S. M. (2000), ApJ, 539, 718 (two-component power-law
  attenuation model :math:`\\tau(\\lambda) = \\tau_V (\\lambda/5500\\,\\text{Å})^{-0.7}`
  with diffuse-ISM fraction :math:`\\mu \\approx 0.3`).
- Osterbrock, D. E., & Ferland, G. J. (2006), *Astrophysics of Gaseous Nebulae
  and Active Galactic Nuclei*, 2nd ed. (Case B intrinsic Balmer decrement
  :math:`\\mathrm{H}\\alpha/\\mathrm{H}\\beta = 2.86` at
  :math:`T_e = 10^4\\,\\mathrm{K}`, :math:`n_e = 10^2\\,\\mathrm{cm}^{-3}`).
- Noll, S., Burgarella, D., Giovannoli, E., Buat, V., Marcillac, D., &
  Muñoz-Mateos, J. C. (2009), A&A, 507, 1793 (CIGALE modified Calzetti
  attenuation law, Eqs. 1–2, with Drude 2175 Å UV bump and slope modifier
  :math:`\\delta`).
- Kriek, M., & Conroy, C. (2013), ApJ, 775, L16 (empirical correlation between
  2175 Å bump strength and attenuation slope :math:`E_b = 0.85 - 1.9\\,\\delta`).
- Salim, S., Boquien, M., & Lee, J. C. (2018), ApJ, 859, 11 (dust attenuation
  curves across the galaxy population in GSWLC-2).
"""

from __future__ import annotations

import math
from dataclasses import dataclass
from typing import Any

__all__ = [
    "BALMER_INTRINSIC_CASE_B",
    "CALZETTI00_K_HALPHA",
    "CALZETTI00_K_HBETA",
    "CALZETTI00_LAMBDA_MAX_ANGSTROM",
    "CALZETTI00_LAMBDA_MIN_ANGSTROM",
    "CALZETTI00_RV_DEFAULT",
    "CALZETTI00_STELLAR_TO_NEBULAR_EBV",
    "CF00_MU_ISM_DEFAULT",
    "CF00_SLOPE_DEFAULT",
    "LAMBDA_V_ANGSTROM",
    "MAG_PER_TAU",
    "UV_BUMP_FWHM_ANGSTROM",
    "UV_BUMP_LAMBDA0_ANGSTROM",
    "BalmerAttenuationSummary",
    "CharlotFall00Model",
    "Noll09Model",
    "attenuation_mag_to_flux_factor",
    "attenuation_mag_to_optical_depth",
    "balmer_decrement_ebv",
    "balmer_decrement_summary",
    "calzetti00_stellar_from_nebular_ebv",
    "charlot_fall00_optical_depth",
    "charlot_fall00_transmission",
    "drude_uv_bump_2175",
    "flux_factor_to_attenuation_mag",
    "kriek_conroy13_bump_from_slope",
    "noll09_attenuation_k_lambda",
    "optical_depth_to_attenuation_mag",
]

#: Reference V-band normalization wavelength [Angstrom] (Charlot & Fall 2000; Noll+09).
LAMBDA_V_ANGSTROM: float = 5500.0

#: Canonical Charlot & Fall (2000) attenuation power-law slope n = -0.7.
CF00_SLOPE_DEFAULT: float = -0.7

#: Canonical Charlot & Fall (2000) diffuse-ISM optical depth fraction mu = 0.3.
CF00_MU_ISM_DEFAULT: float = 0.3

#: Central wavelength of the 2175 A UV dust bump [Angstrom] (Noll et al. 2009).
UV_BUMP_LAMBDA0_ANGSTROM: float = 2175.0

#: Full width at half maximum of the 2175 A UV bump [Angstrom] (Noll et al. 2009).
UV_BUMP_FWHM_ANGSTROM: float = 350.0

#: Canonical Calzetti et al. (2000) starburst attenuation ratio R_V' = 4.05.
CALZETTI00_RV_DEFAULT: float = 4.05

#: Minimum valid wavelength for Calzetti (2000) / Noll et al. (2009) [Angstrom].
CALZETTI00_LAMBDA_MIN_ANGSTROM: float = 1200.0

#: Maximum valid wavelength for Calzetti (2000) / Noll et al. (2009) [Angstrom].
CALZETTI00_LAMBDA_MAX_ANGSTROM: float = 22_000.0

#: Calzetti et al. (2000) differential attenuation factor E(B-V)_star / E(B-V)_neb.
CALZETTI00_STELLAR_TO_NEBULAR_EBV: float = 0.44

#: Case B intrinsic H-alpha / H-beta ratio at T_e = 10^4 K, n_e = 10^2 cm^-3
#: (Osterbrock & Ferland 2006).
BALMER_INTRINSIC_CASE_B: float = 2.86

#: Canonical Calzetti (2000) attenuation curve value k(H-alpha) at 6563 A.
CALZETTI00_K_HALPHA: float = 3.33

#: Canonical Calzetti (2000) attenuation curve value k(H-beta) at 4861 A.
CALZETTI00_K_HBETA: float = 4.60

#: Exact conversion factor A_lambda / tau_lambda = 2.5 / ln(10) [mag].
MAG_PER_TAU: float = 2.5 / math.log(10.0)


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


def _validate_bool(value: Any, name: str) -> bool:
    if not isinstance(value, bool):
        raise ValueError(f"{name} must be a bool, got {type(value).__name__}")
    return value


def _calzetti00_base_k_lambda(wl_angstrom: float, r_v_calzetti: float) -> float:
    """Evaluate the Calzetti et al. (2000, Eq. 4) starburst curve k'(lambda)."""
    if wl_angstrom < CALZETTI00_LAMBDA_MIN_ANGSTROM or wl_angstrom > CALZETTI00_LAMBDA_MAX_ANGSTROM:
        raise ValueError(
            f"wavelength_angstrom={wl_angstrom!r} A is outside the Calzetti (2000) / "
            f"Noll+09 validity range "
            f"[{CALZETTI00_LAMBDA_MIN_ANGSTROM:.1f}, {CALZETTI00_LAMBDA_MAX_ANGSTROM:.1f}] A"
        )
    lam_um = wl_angstrom * 1.0e-4
    inv_lam = 1.0 / lam_um
    if wl_angstrom < 6300.0:
        poly = -2.156 + inv_lam * (1.509 + inv_lam * (-0.198 + inv_lam * 0.011))
    else:
        poly = -1.857 + 1.040 * inv_lam
    return 2.659 * poly + r_v_calzetti


def charlot_fall00_optical_depth(
    wavelength_angstrom: float,
    tau_v: float,
    *,
    slope_n: float = CF00_SLOPE_DEFAULT,
    lambda_v_angstrom: float = LAMBDA_V_ANGSTROM,
) -> float:
    """Charlot & Fall (2000) power-law attenuation optical depth :math:`\\tau(\\lambda)`.

    Evaluates the power-law attenuation optical depth of Charlot & Fall
    (2000, ApJ, 539, 718):

    .. math::
        \\tau(\\lambda) = \\tau_V \\left(\\frac{\\lambda}{\\lambda_V}\\right)^{n},

    where :math:`\\lambda_V = 5500\\,\\text{Å}` and :math:`n = -0.7` by default.

    Parameters
    ----------
    wavelength_angstrom : float
        Rest-frame wavelength in Angstroms (:math:`\\lambda > 0`).
    tau_v : float
        Effective V-band optical depth :math:`\\tau_V \\ge 0`.
    slope_n : float, optional
        Power-law attenuation slope :math:`n`. Defaults to ``-0.7``
        (Charlot & Fall 2000).
    lambda_v_angstrom : float, optional
        Normalization wavelength :math:`\\lambda_V` in Angstroms (:math:`> 0`).
        Defaults to ``5500.0``.

    Returns
    -------
    float
        Dimensionless optical depth :math:`\\tau(\\lambda) \\ge 0`.

    Raises
    ------
    ValueError
        If any input is non-finite, boolean, out of physical range, or if the
        resulting optical depth overflows floating-point precision.
    """
    wl = _validate_positive(wavelength_angstrom, "wavelength_angstrom")
    tv = _validate_non_negative(tau_v, "tau_v")
    n = _require_finite_float(slope_n, "slope_n")
    lv = _validate_positive(lambda_v_angstrom, "lambda_v_angstrom")

    if tv == 0.0:
        return 0.0
    if wl == lv:
        return tv

    try:
        tau = tv * math.pow(wl / lv, n)
    except OverflowError as exc:
        raise ValueError(f"Optical depth overflow for wavelength_angstrom={wl!r}, slope_n={n!r}") from exc

    if not math.isfinite(tau):
        raise ValueError(f"Optical depth is non-finite for wavelength_angstrom={wl!r}, slope_n={n!r}")
    return tau


def charlot_fall00_transmission(
    wavelength_angstrom: float,
    tau_v: float,
    *,
    slope_n: float = CF00_SLOPE_DEFAULT,
    lambda_v_angstrom: float = LAMBDA_V_ANGSTROM,
) -> float:
    """Charlot & Fall (2000) flux transmission factor :math:`e^{-\\tau(\\lambda)}`.

    Parameters
    ----------
    wavelength_angstrom : float
        Rest-frame wavelength in Angstroms (:math:`\\lambda > 0`).
    tau_v : float
        Effective V-band optical depth :math:`\\tau_V \\ge 0`.
    slope_n : float, optional
        Power-law attenuation slope :math:`n`. Defaults to ``-0.7``.
    lambda_v_angstrom : float, optional
        Normalization wavelength :math:`\\lambda_V` in Angstroms (:math:`> 0`).
        Defaults to ``5500.0``.

    Returns
    -------
    float
        Dimensionless transmission :math:`T(\\lambda) = e^{-\\tau(\\lambda)} \\in [0, 1]`.
    """
    tau = charlot_fall00_optical_depth(
        wavelength_angstrom,
        tau_v,
        slope_n=slope_n,
        lambda_v_angstrom=lambda_v_angstrom,
    )
    if tau == 0.0:
        return 1.0
    return math.exp(-tau)


def drude_uv_bump_2175(
    wavelength_angstrom: float,
    *,
    bump_strength_eb: float = 1.0,
    lambda0_angstrom: float = UV_BUMP_LAMBDA0_ANGSTROM,
    fwhm_angstrom: float = UV_BUMP_FWHM_ANGSTROM,
) -> float:
    """Noll et al. (2009) 2175 Å UV dust bump Drude profile :math:`D(\\lambda)`.

    Evaluates the Drude profile parametrization of Noll et al. (2009, A&A,
    507, 1793, Eq. 2; also Kriek & Conroy 2013; Salim, Boquien & Lee 2018):

    .. math::
        D(\\lambda) = \\frac{E_b \\, (\\lambda \\, \\Delta\\lambda)^2}
                           {(\\lambda^2 - \\lambda_0^2)^2 + (\\lambda \\, \\Delta\\lambda)^2}.

    At :math:`\\lambda = \\lambda_0`, :math:`D(\\lambda_0) = E_b` exactly.

    Parameters
    ----------
    wavelength_angstrom : float
        Rest-frame wavelength in Angstroms (:math:`\\lambda > 0`).
    bump_strength_eb : float, optional
        Amplitude :math:`E_b \\ge 0` of the 2175 Å UV bump in units of
        :math:`k(\\lambda)`. Defaults to ``1.0``.
    lambda0_angstrom : float, optional
        Central wavelength :math:`\\lambda_0` in Angstroms (:math:`> 0`).
        Defaults to ``2175.0``.
    fwhm_angstrom : float, optional
        Full width at half maximum :math:`\\Delta\\lambda` in Angstroms (:math:`> 0`).
        Defaults to ``350.0``.

    Returns
    -------
    float
        Dimensionless Drude bump contribution :math:`D(\\lambda) \\in [0, E_b]`.

    Raises
    ------
    ValueError
        If any input is non-finite, boolean, or outside its valid physical range.
    """
    wl = _validate_positive(wavelength_angstrom, "wavelength_angstrom")
    eb = _validate_non_negative(bump_strength_eb, "bump_strength_eb")
    lam0 = _validate_positive(lambda0_angstrom, "lambda0_angstrom")
    fwhm = _validate_positive(fwhm_angstrom, "fwhm_angstrom")

    if eb == 0.0:
        return 0.0
    if wl == lam0:
        return eb

    # Numerically stable form avoiding wl^4 overflow and cancellation near lam0:
    # D(wl) = E_b / (1 + ((wl - lam0) * (wl + lam0) / (wl * fwhm))^2)
    ratio = ((wl - lam0) * (wl + lam0)) / (wl * fwhm)
    try:
        ratio_sq = ratio * ratio
    except OverflowError:
        return 0.0
    if not math.isfinite(ratio_sq):
        return 0.0
    return eb / (1.0 + ratio_sq)


def noll09_attenuation_k_lambda(
    wavelength_angstrom: float,
    *,
    delta_slope: float = 0.0,
    bump_strength_eb: float = 0.0,
    r_v_calzetti: float = CALZETTI00_RV_DEFAULT,
    lambda0_angstrom: float = UV_BUMP_LAMBDA0_ANGSTROM,
    fwhm_angstrom: float = UV_BUMP_FWHM_ANGSTROM,
) -> float:
    """Noll et al. (2009) modified Calzetti (2000) attenuation curve :math:`k_{\\mathrm{mod}}(\\lambda)`.

    Evaluates Eq. 1 of Noll et al. (2009, A&A, 507, 1793):

    .. math::
        k_{\\mathrm{mod}}(\\lambda) =
        \\left[k_{\\mathrm{Calz}}(\\lambda) + D(\\lambda)\\right]
        \\left(\\frac{\\lambda}{5500\\,\\text{Å}}\\right)^{\\delta},

    where :math:`k_{\\mathrm{Calz}}(\\lambda)` is the Calzetti et al. (2000,
    ApJ, 533, 682, Eq. 4) starburst curve over ``[1200, 22000]`` Å and
    :math:`D(\\lambda)` is the Drude 2175 Å UV bump profile. When
    ``delta_slope == 0.0`` and ``bump_strength_eb == 0.0``, this reproduces
    the standard Calzetti et al. (2000) attenuation curve identically.

    Parameters
    ----------
    wavelength_angstrom : float
        Rest-frame wavelength in Angstroms, valid over
        ``1200.0 <= wavelength_angstrom <= 22000.0``.
    delta_slope : float, optional
        Power-law slope deviation :math:`\\delta` relative to Calzetti (2000)
        (:math:`\\delta < 0` gives a steeper SMC-like curve; :math:`\\delta > 0`
        gives a shallower curve). Defaults to ``0.0``.
    bump_strength_eb : float, optional
        2175 Å UV bump amplitude :math:`E_b \\ge 0`. Defaults to ``0.0``.
    r_v_calzetti : float, optional
        Baseline Calzetti effective total-to-selective attenuation ratio
        :math:`R_V' > 0`. Defaults to ``4.05``.
    lambda0_angstrom : float, optional
        Central wavelength of the UV bump in Angstroms (:math:`> 0`).
        Defaults to ``2175.0``.
    fwhm_angstrom : float, optional
        FWHM of the UV bump in Angstroms (:math:`> 0`). Defaults to ``350.0``.

    Returns
    -------
    float
        Modified attenuation curve value :math:`k_{\\mathrm{mod}}(\\lambda)`.

    Raises
    ------
    ValueError
        If ``wavelength_angstrom`` is outside ``[1200.0, 22000.0]`` Å or if
        any parameter is non-finite, boolean, or invalid.
    """
    wl = _validate_positive(wavelength_angstrom, "wavelength_angstrom")
    delta = _require_finite_float(delta_slope, "delta_slope")
    eb = _validate_non_negative(bump_strength_eb, "bump_strength_eb")
    rv = _validate_positive(r_v_calzetti, "r_v_calzetti")

    k_calz = _calzetti00_base_k_lambda(wl, rv)
    bump = drude_uv_bump_2175(
        wl,
        bump_strength_eb=eb,
        lambda0_angstrom=lambda0_angstrom,
        fwhm_angstrom=fwhm_angstrom,
    )

    k_sum = k_calz + bump
    if delta == 0.0 or wl == LAMBDA_V_ANGSTROM:
        return k_sum

    try:
        out = k_sum * math.pow(wl / LAMBDA_V_ANGSTROM, delta)
    except OverflowError as exc:
        raise ValueError(f"Attenuation curve overflow for wavelength_angstrom={wl!r}, delta_slope={delta!r}") from exc

    if not math.isfinite(out):
        raise ValueError(f"Attenuation curve is non-finite for wavelength_angstrom={wl!r}, delta_slope={delta!r}")
    return out


def kriek_conroy13_bump_from_slope(delta_slope: float) -> float:
    """Kriek & Conroy (2013) empirical UV bump strength :math:`E_b(\\delta)`.

    Evaluates the empirical correlation between attenuation curve slope
    :math:`\\delta` and 2175 Å UV bump amplitude :math:`E_b` from
    Kriek & Conroy (2013, ApJ, 775, L16, Eq. 3):

    .. math::
        E_b = \\max(0,\\; 0.85 - 1.9\\,\\delta).

    Steeper attenuation curves (:math:`\\delta < 0`) exhibit systematically
    stronger 2175 Å bumps, while very shallow curves (:math:`\\delta \\ge 0.447`)
    have :math:`E_b = 0`.

    Parameters
    ----------
    delta_slope : float
        Power-law slope modifier :math:`\\delta` relative to Calzetti (2000).

    Returns
    -------
    float
        Non-negative UV bump amplitude :math:`E_b \\ge 0`.
    """
    delta = _require_finite_float(delta_slope, "delta_slope")
    eb = 0.85 - 1.9 * delta
    return 0.0 if eb <= 0.0 else eb


def balmer_decrement_ebv(
    ha_hb_obs: float,
    *,
    k_ha: float = CALZETTI00_K_HALPHA,
    k_hb: float = CALZETTI00_K_HBETA,
    intrinsic_ha_hb: float = BALMER_INTRINSIC_CASE_B,
    clamp_nonnegative: bool = True,
) -> float:
    """Nebular color excess :math:`E(B-V)_{\\mathrm{neb}}` from the Balmer decrement.

    Computes the nebular dust reddening from the observed
    :math:`\\mathrm{H}\\alpha / \\mathrm{H}\\beta` flux ratio relative to the
    Case B recombination value (Osterbrock & Ferland 2006):

    .. math::
        E(B-V)_{\\mathrm{neb}} =
        \\frac{2.5}{k(\\mathrm{H}\\beta) - k(\\mathrm{H}\\alpha)}
        \\log_{10}\\!\\left(
            \\frac{(\\mathrm{H}\\alpha/\\mathrm{H}\\beta)_{\\mathrm{obs}}}
                 {(\\mathrm{H}\\alpha/\\mathrm{H}\\beta)_{\\mathrm{int}}}
        \\right).

    Parameters
    ----------
    ha_hb_obs : float
        Observed :math:`\\mathrm{H}\\alpha/\\mathrm{H}\\beta` flux ratio (:math:`> 0`).
    k_ha : float, optional
        Attenuation curve value :math:`k(\\mathrm{H}\\alpha)`. Defaults to ``3.33``
        (Calzetti et al. 2000 at 6563 Å).
    k_hb : float, optional
        Attenuation curve value :math:`k(\\mathrm{H}\\beta)`, which must satisfy
        ``k_hb > k_ha``. Defaults to ``4.60`` (Calzetti et al. 2000 at 4861 Å).
    intrinsic_ha_hb : float, optional
        Intrinsic Case B :math:`\\mathrm{H}\\alpha/\\mathrm{H}\\beta` ratio (:math:`> 0`).
        Defaults to ``2.86`` (:math:`T_e = 10^4\\,\\mathrm{K}`,
        :math:`n_e = 10^2\\,\\mathrm{cm}^{-3}`).
    clamp_nonnegative : bool, optional
        If ``True`` (default), clamp values with
        ``ha_hb_obs <= intrinsic_ha_hb`` to ``0.0``. If ``False``, return the
        unclamped signed value.

    Returns
    -------
    float
        Nebular color excess :math:`E(B-V)_{\\mathrm{neb}}` in magnitudes.

    Raises
    ------
    ValueError
        If ``ha_hb_obs <= 0``, ``intrinsic_ha_hb <= 0``, ``k_hb <= k_ha``,
        ``clamp_nonnegative`` is not a ``bool``, or any numeric input is
        non-finite or boolean.
    """
    obs = _validate_positive(ha_hb_obs, "ha_hb_obs")
    kha = _require_finite_float(k_ha, "k_ha")
    khb = _require_finite_float(k_hb, "k_hb")
    intr = _validate_positive(intrinsic_ha_hb, "intrinsic_ha_hb")
    clamp = _validate_bool(clamp_nonnegative, "clamp_nonnegative")

    if khb <= kha:
        raise ValueError(f"k_hb must be strictly greater than k_ha, got k_hb={khb!r}, k_ha={kha!r}")

    if obs == intr:
        return 0.0
    if clamp and obs < intr:
        return 0.0

    return (2.5 / (khb - kha)) * math.log10(obs / intr)


def calzetti00_stellar_from_nebular_ebv(
    ebv_nebular: float,
    *,
    factor: float = CALZETTI00_STELLAR_TO_NEBULAR_EBV,
) -> float:
    """Convert nebular color excess to stellar continuum color excess (Calzetti+00).

    Applies the differential dust attenuation relation of Calzetti et al.
    (2000, ApJ, 533, 682):

    .. math::
        E(B-V)_{\\mathrm{star}} = f \\, E(B-V)_{\\mathrm{neb}},

    with :math:`f = 0.44` by default (reflecting extra birth-cloud attenuation
    toward H II regions compared to the diffuse stellar continuum).

    Parameters
    ----------
    ebv_nebular : float
        Nebular color excess :math:`E(B-V)_{\\mathrm{neb}} \\ge 0` [mag].
    factor : float, optional
        Stellar-to-nebular reddening ratio :math:`f > 0`. Defaults to ``0.44``.

    Returns
    -------
    float
        Stellar continuum color excess :math:`E(B-V)_{\\mathrm{star}} \\ge 0` [mag].
    """
    ebv_neb = _validate_non_negative(ebv_nebular, "ebv_nebular")
    fac = _validate_positive(factor, "factor")
    return fac * ebv_neb


def attenuation_mag_to_flux_factor(a_lambda_mag: float) -> float:
    """Convert dust attenuation in magnitudes to linear flux transmission factor.

    Computes the exact flux suppression factor:

    .. math::
        \\frac{f_{\\mathrm{obs}}}{f_{\\mathrm{int}}} = 10^{-0.4\\,A_\\lambda}.

    Parameters
    ----------
    a_lambda_mag : float
        Dust attenuation :math:`A_\\lambda \\ge 0` in magnitudes.

    Returns
    -------
    float
        Linear flux transmission factor :math:`f_{\\mathrm{obs}}/f_{\\mathrm{int}} \\in [0, 1]`.
    """
    a_mag = _validate_non_negative(a_lambda_mag, "a_lambda_mag")
    if a_mag == 0.0:
        return 1.0
    return math.pow(10.0, -0.4 * a_mag)


def flux_factor_to_attenuation_mag(flux_ratio: float) -> float:
    """Convert linear flux transmission factor to dust attenuation in magnitudes.

    Exact inverse of :func:`attenuation_mag_to_flux_factor`:

    .. math::
        A_\\lambda = -2.5 \\log_{10}\\!\\left(\\frac{f_{\\mathrm{obs}}}{f_{\\mathrm{int}}}\\right).

    Parameters
    ----------
    flux_ratio : float
        Linear flux transmission factor :math:`f_{\\mathrm{obs}}/f_{\\mathrm{int}} \\in (0, 1]`.

    Returns
    -------
    float
        Dust attenuation :math:`A_\\lambda \\ge 0` in magnitudes.

    Raises
    ------
    ValueError
        If ``flux_ratio`` is non-finite, boolean, ``<= 0``, or ``> 1``.
    """
    ratio = _validate_positive(flux_ratio, "flux_ratio")
    if ratio > 1.0:
        raise ValueError(f"flux_ratio must be <= 1.0 for physical attenuation, got {flux_ratio!r}")
    if ratio == 1.0:
        return 0.0
    return -2.5 * math.log10(ratio)


def optical_depth_to_attenuation_mag(tau: float) -> float:
    """Convert attenuation optical depth :math:`\\tau_\\lambda` to magnitudes :math:`A_\\lambda`.

    Computes :math:`A_\\lambda = (2.5 / \\ln 10)\\,\\tau_\\lambda \\approx 1.085736\\,\\tau_\\lambda`.

    Parameters
    ----------
    tau : float
        Optical depth :math:`\\tau_\\lambda \\ge 0`.

    Returns
    -------
    float
        Attenuation :math:`A_\\lambda \\ge 0` in magnitudes.
    """
    t = _validate_non_negative(tau, "tau")
    return MAG_PER_TAU * t


def attenuation_mag_to_optical_depth(a_lambda_mag: float) -> float:
    """Convert attenuation :math:`A_\\lambda` in magnitudes to optical depth :math:`\\tau_\\lambda`.

    Computes :math:`\\tau_\\lambda = (0.4 \\ln 10)\\,A_\\lambda \\approx 0.921034\\,A_\\lambda`.

    Parameters
    ----------
    a_lambda_mag : float
        Attenuation :math:`A_\\lambda \\ge 0` in magnitudes.

    Returns
    -------
    float
        Optical depth :math:`\\tau_\\lambda \\ge 0`.
    """
    a_mag = _validate_non_negative(a_lambda_mag, "a_lambda_mag")
    return a_mag / MAG_PER_TAU


@dataclass(frozen=True)
class CharlotFall00Model:
    """Two-component Charlot & Fall (2000) dust attenuation model.

    Young stellar populations (age :math:`\\le 10^7\\,\\mathrm{yr}`, embedded in
    stellar birth clouds) experience both birth-cloud and diffuse-ISM
    attenuation, whereas older populations experience only the diffuse ISM:

    .. math::
        \\tau_{\\mathrm{young}}(\\lambda)
        = (1 - \\mu)\\,\\tau_V \\left(\\frac{\\lambda}{\\lambda_V}\\right)^{n_{\\mathrm{BC}}}
        + \\mu\\,\\tau_V \\left(\\frac{\\lambda}{\\lambda_V}\\right)^{n_{\\mathrm{ISM}}},

    .. math::
        \\tau_{\\mathrm{old}}(\\lambda)
        = \\mu\\,\\tau_V \\left(\\frac{\\lambda}{\\lambda_V}\\right)^{n_{\\mathrm{ISM}}}.

    Attributes
    ----------
    tau_v : float
        Total V-band optical depth :math:`\\tau_V \\ge 0` for young populations.
    mu_ism : float
        Fraction :math:`\\mu \\in [0, 1]` of :math:`\\tau_V` in the diffuse ISM.
        Defaults to ``0.3`` (Charlot & Fall 2000).
    slope_bc : float
        Power-law slope :math:`n_{\\mathrm{BC}}` of the birth-cloud component.
        Defaults to ``-0.7``.
    slope_ism : float
        Power-law slope :math:`n_{\\mathrm{ISM}}` of the diffuse-ISM component.
        Defaults to ``-0.7``.
    lambda_v_angstrom : float
        Normalization wavelength :math:`\\lambda_V > 0` in Angstroms.
        Defaults to ``5500.0``.
    """

    tau_v: float
    mu_ism: float = CF00_MU_ISM_DEFAULT
    slope_bc: float = CF00_SLOPE_DEFAULT
    slope_ism: float = CF00_SLOPE_DEFAULT
    lambda_v_angstrom: float = LAMBDA_V_ANGSTROM

    def __post_init__(self) -> None:
        tv = _validate_non_negative(self.tau_v, "tau_v")
        mu = _require_finite_float(self.mu_ism, "mu_ism")
        if mu < 0.0 or mu > 1.0:
            raise ValueError(f"mu_ism must lie in [0.0, 1.0], got {self.mu_ism!r}")
        s_bc = _require_finite_float(self.slope_bc, "slope_bc")
        s_ism = _require_finite_float(self.slope_ism, "slope_ism")
        lv = _validate_positive(self.lambda_v_angstrom, "lambda_v_angstrom")
        object.__setattr__(self, "tau_v", tv)
        object.__setattr__(self, "mu_ism", mu)
        object.__setattr__(self, "slope_bc", s_bc)
        object.__setattr__(self, "slope_ism", s_ism)
        object.__setattr__(self, "lambda_v_angstrom", lv)

    def optical_depth(self, wavelength_angstrom: float, *, young_population: bool = True) -> float:
        """Evaluate total optical depth :math:`\\tau(\\lambda)` for young or old stars."""
        is_young = _validate_bool(young_population, "young_population")
        tau_ism = charlot_fall00_optical_depth(
            wavelength_angstrom,
            self.mu_ism * self.tau_v,
            slope_n=self.slope_ism,
            lambda_v_angstrom=self.lambda_v_angstrom,
        )
        if not is_young:
            return tau_ism
        tau_bc = charlot_fall00_optical_depth(
            wavelength_angstrom,
            (1.0 - self.mu_ism) * self.tau_v,
            slope_n=self.slope_bc,
            lambda_v_angstrom=self.lambda_v_angstrom,
        )
        return tau_bc + tau_ism

    def transmission(self, wavelength_angstrom: float, *, young_population: bool = True) -> float:
        """Evaluate flux transmission :math:`e^{-\\tau(\\lambda)}` for young or old stars."""
        tau = self.optical_depth(wavelength_angstrom, young_population=young_population)
        return 1.0 if tau == 0.0 else math.exp(-tau)

    def attenuation_mag(self, wavelength_angstrom: float, *, young_population: bool = True) -> float:
        """Evaluate attenuation :math:`A(\\lambda)` in magnitudes for young or old stars."""
        return optical_depth_to_attenuation_mag(
            self.optical_depth(wavelength_angstrom, young_population=young_population)
        )


@dataclass(frozen=True)
class Noll09Model:
    """Parametric Noll et al. (2009) modified Calzetti (2000) attenuation curve.

    Encapsulates the slope deviation :math:`\\delta`, 2175 Å UV bump parameters
    (:math:`E_b`, :math:`\\lambda_0`, :math:`\\Delta\\lambda`), and Calzetti
    baseline :math:`R_V'`.

    Attributes
    ----------
    delta_slope : float
        Power-law slope modifier :math:`\\delta` relative to Calzetti (2000).
        Defaults to ``0.0``.
    bump_strength_eb : float
        2175 Å UV bump amplitude :math:`E_b \\ge 0`. Defaults to ``0.0``.
    r_v_calzetti : float
        Baseline Calzetti effective :math:`R_V' > 0`. Defaults to ``4.05``.
    lambda0_angstrom : float
        Central wavelength of the UV bump in Angstroms (:math:`> 0`).
        Defaults to ``2175.0``.
    fwhm_angstrom : float
        FWHM of the UV bump in Angstroms (:math:`> 0`). Defaults to ``350.0``.
    """

    delta_slope: float = 0.0
    bump_strength_eb: float = 0.0
    r_v_calzetti: float = CALZETTI00_RV_DEFAULT
    lambda0_angstrom: float = UV_BUMP_LAMBDA0_ANGSTROM
    fwhm_angstrom: float = UV_BUMP_FWHM_ANGSTROM

    def __post_init__(self) -> None:
        delta = _require_finite_float(self.delta_slope, "delta_slope")
        eb = _validate_non_negative(self.bump_strength_eb, "bump_strength_eb")
        rv = _validate_positive(self.r_v_calzetti, "r_v_calzetti")
        lam0 = _validate_positive(self.lambda0_angstrom, "lambda0_angstrom")
        fwhm = _validate_positive(self.fwhm_angstrom, "fwhm_angstrom")
        object.__setattr__(self, "delta_slope", delta)
        object.__setattr__(self, "bump_strength_eb", eb)
        object.__setattr__(self, "r_v_calzetti", rv)
        object.__setattr__(self, "lambda0_angstrom", lam0)
        object.__setattr__(self, "fwhm_angstrom", fwhm)

    def k_lambda(self, wavelength_angstrom: float) -> float:
        """Evaluate :math:`k_{\\mathrm{mod}}(\\lambda)` at ``wavelength_angstrom``."""
        return noll09_attenuation_k_lambda(
            wavelength_angstrom,
            delta_slope=self.delta_slope,
            bump_strength_eb=self.bump_strength_eb,
            r_v_calzetti=self.r_v_calzetti,
            lambda0_angstrom=self.lambda0_angstrom,
            fwhm_angstrom=self.fwhm_angstrom,
        )

    def attenuation_mag(self, wavelength_angstrom: float, ebv: float) -> float:
        """Evaluate attenuation :math:`A(\\lambda) = k_{\\mathrm{mod}}(\\lambda)\\,E(B-V)` [mag]."""
        ebv_val = _validate_non_negative(ebv, "ebv")
        k_val = self.k_lambda(wavelength_angstrom)
        if k_val < 0.0:
            raise ValueError(
                f"Model produced negative k_lambda={k_val!r} at wavelength_angstrom={wavelength_angstrom!r}"
            )
        return k_val * ebv_val

    def flux_factor(self, wavelength_angstrom: float, ebv: float) -> float:
        """Evaluate linear flux transmission :math:`10^{-0.4 A(\\lambda)}`."""
        return attenuation_mag_to_flux_factor(self.attenuation_mag(wavelength_angstrom, ebv))


@dataclass(frozen=True)
class BalmerAttenuationSummary:
    """Summary of nebular and stellar dust attenuation inferred from a Balmer decrement.

    Attributes
    ----------
    ha_hb_obs : float
        Observed :math:`\\mathrm{H}\\alpha/\\mathrm{H}\\beta` flux ratio.
    intrinsic_ha_hb : float
        Adopted intrinsic Case B :math:`\\mathrm{H}\\alpha/\\mathrm{H}\\beta` ratio.
    ebv_nebular : float
        Inferred nebular color excess :math:`E(B-V)_{\\mathrm{neb}}` [mag].
    ebv_stellar : float
        Inferred stellar continuum color excess :math:`E(B-V)_{\\mathrm{star}}` [mag].
    a_halpha_mag : float
        Nebular attenuation at :math:`\\mathrm{H}\\alpha`, :math:`k(\\mathrm{H}\\alpha)\\,E(B-V)_{\\mathrm{neb}}` [mag].
    a_hbeta_mag : float
        Nebular attenuation at :math:`\\mathrm{H}\\beta`, :math:`k(\\mathrm{H}\\beta)\\,E(B-V)_{\\mathrm{neb}}` [mag].
    a_v_nebular_mag : float
        Nebular V-band attenuation :math:`R_V\\,E(B-V)_{\\mathrm{neb}}` [mag].
    a_v_stellar_mag : float
        Stellar V-band attenuation :math:`R_V\\,E(B-V)_{\\mathrm{star}}` [mag].
    """

    ha_hb_obs: float
    intrinsic_ha_hb: float
    ebv_nebular: float
    ebv_stellar: float
    a_halpha_mag: float
    a_hbeta_mag: float
    a_v_nebular_mag: float
    a_v_stellar_mag: float


def balmer_decrement_summary(
    ha_hb_obs: float,
    *,
    k_ha: float = CALZETTI00_K_HALPHA,
    k_hb: float = CALZETTI00_K_HBETA,
    r_v: float = CALZETTI00_RV_DEFAULT,
    intrinsic_ha_hb: float = BALMER_INTRINSIC_CASE_B,
    stellar_to_nebular_factor: float = CALZETTI00_STELLAR_TO_NEBULAR_EBV,
) -> BalmerAttenuationSummary:
    """Compute a complete nebular + stellar attenuation summary from :math:`\\mathrm{H}\\alpha/\\mathrm{H}\\beta`.

    Parameters
    ----------
    ha_hb_obs : float
        Observed :math:`\\mathrm{H}\\alpha/\\mathrm{H}\\beta` flux ratio (:math:`> 0`).
    k_ha : float, optional
        Attenuation curve value :math:`k(\\mathrm{H}\\alpha) \\ge 0`. Defaults to ``3.33``.
    k_hb : float, optional
        Attenuation curve value :math:`k(\\mathrm{H}\\beta) > k(\\mathrm{H}\\alpha)`.
        Defaults to ``4.60``.
    r_v : float, optional
        Total-to-selective attenuation ratio :math:`R_V > 0`. Defaults to ``4.05``.
    intrinsic_ha_hb : float, optional
        Intrinsic Case B :math:`\\mathrm{H}\\alpha/\\mathrm{H}\\beta` ratio (:math:`> 0`).
        Defaults to ``2.86``.
    stellar_to_nebular_factor : float, optional
        Calzetti et al. (2000) differential factor :math:`E(B-V)_{\\mathrm{star}}/E(B-V)_{\\mathrm{neb}} > 0`.
        Defaults to ``0.44``.

    Returns
    -------
    BalmerAttenuationSummary
        Frozen dataclass containing nebular and stellar :math:`E(B-V)` and
        derived :math:`\\mathrm{H}\\alpha`, :math:`\\mathrm{H}\\beta`, and V-band attenuations.
    """
    obs = _validate_positive(ha_hb_obs, "ha_hb_obs")
    kha = _validate_non_negative(k_ha, "k_ha")
    khb = _validate_non_negative(k_hb, "k_hb")
    rv = _validate_positive(r_v, "r_v")
    intr = _validate_positive(intrinsic_ha_hb, "intrinsic_ha_hb")

    ebv_neb = balmer_decrement_ebv(
        obs,
        k_ha=kha,
        k_hb=khb,
        intrinsic_ha_hb=intr,
        clamp_nonnegative=True,
    )
    ebv_star = calzetti00_stellar_from_nebular_ebv(
        ebv_neb,
        factor=stellar_to_nebular_factor,
    )
    return BalmerAttenuationSummary(
        ha_hb_obs=obs,
        intrinsic_ha_hb=intr,
        ebv_nebular=ebv_neb,
        ebv_stellar=ebv_star,
        a_halpha_mag=kha * ebv_neb,
        a_hbeta_mag=khb * ebv_neb,
        a_v_nebular_mag=rv * ebv_neb,
        a_v_stellar_mag=rv * ebv_star,
    )
