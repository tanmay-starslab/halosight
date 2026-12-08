"""Pure-Python radiative cooling and CGM/ICM thermal-instability utilities for HaloSight.

Zero-dependency, offline utilities providing classical plasma cooling,
thermal-conduction, and precipitation diagnostics for circumgalactic (CGM)
and intracluster (ICM) media:

* Thermal free-free bremsstrahlung cooling :math:`\\Lambda_{\\mathrm{ff}}(T)`
  (Rybicki & Lightman 1979, Eq. 5.15b).
* A smooth, positive, monotone-in-:math:`Z` **analytical Collisional Ionization
  Equilibrium (CIE) cooling approximation** :math:`\\Lambda(T, Z)` over
  :math:`T \\in [10^4, 10^9]\\,\\mathrm{K}` capturing the primordial H/He peak
  (:math:`\\sim 10^{4.2}\\,\\mathrm{K}`), metal line-cooling peak
  (:math:`\\sim 10^{5.3}\\,\\mathrm{K}`), and free-free bremsstrahlung floor
  (:math:`T \\gtrsim 10^7\\,\\mathrm{K}`).  This function is explicitly an
  analytical approximation for rapid physical estimates — it is **not** a full
  CLOUDY, photoionization, or non-equilibrium cooling table.
* Classical Spitzer (1962) electron thermal conductivity
  :math:`\\kappa_{\\mathrm{Sp}}(T) \\propto T^{5/2}`.
* Field (1965) thermal-conduction length
  :math:`\\lambda_F = \\sqrt{\\kappa T / (n_{\\mathrm{H}}^2 \\Lambda)}` in kpc.
* Voit et al. (2015) CGM/ICM precipitation ratio :math:`t_{\\mathrm{cool}} / t_{\\mathrm{ff}}`
  and thermal-instability regime classification.
"""

from __future__ import annotations

import math
import numbers
from typing import Any

__all__ = [
    "BREMSSTRAHLUNG_PREFACTOR_ERG_CM3_S",
    "CM_PER_KPC",
    "DEFAULT_COULOMB_LN",
    "DEFAULT_GAUNT_FACTOR",
    "MAX_CIE_TEMP_K",
    "MIN_CIE_TEMP_K",
    "PRECIPITATION_MARGINAL_MAX",
    "PRECIPITATION_THRESHOLD",
    "SPITZER_PREFACTOR_CGS",
    "bremsstrahlung_cooling_erg_cm3_s",
    "cie_cooling_approx_erg_cm3_s",
    "field_length_kpc",
    "precipitation_ratio_tcool_tff",
    "spitzer_conductivity_cgs",
]

#: Free-free bremsstrahlung prefactor [erg cm^3 s^-1 K^-1/2] (Rybicki & Lightman 1979, Eq. 5.15b).
BREMSSTRAHLUNG_PREFACTOR_ERG_CM3_S: float = 1.42e-27

#: Default thermal-averaged free-free Gaunt factor g_ff for hot CGM/ICM plasmas.
DEFAULT_GAUNT_FACTOR: float = 1.2

#: Classical Spitzer (1962) electron conductivity prefactor [erg s^-1 cm^-1 K^-7/2].
SPITZER_PREFACTOR_CGS: float = 1.84e-5

#: Default Coulomb logarithm ln(Lambda) for hot, diffuse CGM/ICM plasmas.
DEFAULT_COULOMB_LN: float = 30.0

#: Centimeters per kiloparsec (IAU 2012 exact astronomical unit & parsec definition).
CM_PER_KPC: float = 3.085_677_581_491_367_3e21

#: Lower temperature bound [K] of the analytical CIE cooling approximation.
MIN_CIE_TEMP_K: float = 1.0e4

#: Upper temperature bound [K] of the analytical CIE cooling approximation.
MAX_CIE_TEMP_K: float = 1.0e9

#: Voit et al. (2015) upper threshold of the thermally unstable precipitating regime.
PRECIPITATION_THRESHOLD: float = 10.0

#: Voit et al. (2015) upper threshold of the marginally unstable transition regime.
PRECIPITATION_MARGINAL_MAX: float = 20.0

# Analytical CIE log-Gaussian component parameters (amplitudes in erg cm^3 s^-1,
# centers and widths in log10(T / K)), calibrated to reproduce the main features
# of Sutherland & Dopita (1993) / Wiersma et al. (2009) CIE cooling curves:
#   - Primordial H Ly-alpha peak near 10^4.2 K and He II shoulder near 10^4.9 K
#   - Metal resonance-line peak (C/N/O/Ne/Mg/Si) near 10^5.3 K
#   - High-temperature Fe L-shell shoulder near 10^6.3 K
_CIE_H_AMP: float = 2.0e-22
_CIE_H_LOGT: float = 4.2
_CIE_H_SIGMA: float = 0.22

_CIE_HE_AMP: float = 4.0e-23
_CIE_HE_LOGT: float = 4.9
_CIE_HE_SIGMA: float = 0.28

_CIE_METAL_MAIN_AMP: float = 5.0e-22
_CIE_METAL_MAIN_LOGT: float = 5.3
_CIE_METAL_MAIN_SIGMA: float = 0.40

_CIE_METAL_FE_AMP: float = 4.5e-23
_CIE_METAL_FE_LOGT: float = 6.3
_CIE_METAL_FE_SIGMA: float = 0.42


def _is_bool_like(value: Any) -> bool:
    return isinstance(value, bool) or type(value).__name__ == "bool_"


def _require_finite_float(value: Any, name: str) -> float:
    if _is_bool_like(value) or not isinstance(value, numbers.Real):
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


def _log_gaussian(log10_t: float, amplitude: float, center: float, sigma: float) -> float:
    dz = (log10_t - center) / sigma
    return amplitude * math.exp(-0.5 * dz * dz)


def bremsstrahlung_cooling_erg_cm3_s(
    temp_k: float,
    *,
    gaunt_factor: float = DEFAULT_GAUNT_FACTOR,
) -> float:
    """Thermal free-free bremsstrahlung cooling function :math:`\\Lambda_{\\mathrm{ff}}(T)`.

    Computes

    .. math::
        \\Lambda_{\\mathrm{ff}}(T) = 1.42 \\times 10^{-27}\\, g_{\\mathrm{ff}}\\, T^{1/2}
        \\;\\mathrm{erg\\,cm^3\\,s^{-1}}

    following Rybicki & Lightman (1979, *Radiative Processes in Astrophysics*,
    Eq. 5.15b) normalized per :math:`n_e n_i`.

    Parameters
    ----------
    temp_k:
        Gas temperature in Kelvin (strictly positive, finite).
    gaunt_factor:
        Thermal-averaged free-free Gaunt factor :math:`g_{\\mathrm{ff}}`
        (strictly positive, finite; default ``1.2``).

    Returns
    -------
    float
        Free-free cooling function :math:`\\Lambda_{\\mathrm{ff}}` in
        :math:`\\mathrm{erg\\,cm^3\\,s^{-1}}`.
    """
    t_val = _validate_positive(temp_k, "temp_k")
    g_val = _validate_positive(gaunt_factor, "gaunt_factor")
    out = BREMSSTRAHLUNG_PREFACTOR_ERG_CM3_S * g_val * math.sqrt(t_val)
    if not math.isfinite(out):
        raise OverflowError("bremsstrahlung cooling computation overflowed float range")
    return out


def cie_cooling_approx_erg_cm3_s(
    temp_k: float,
    metallicity_zsun: float = 1.0,
) -> float:
    """Smooth analytical CIE cooling-function approximation :math:`\\Lambda(T, Z)`.

    Provides a strictly positive, :math:`C^\\infty`-smooth, monotone-in-:math:`Z`
    analytical approximation to the Collisional Ionization Equilibrium (CIE)
    radiative cooling curve over :math:`T \\in [10^4, 10^9]\\,\\mathrm{K}`:

    * Primordial H/He collisional-excitation peak near :math:`10^{4.2}\\,\\mathrm{K}`
      with a He II shoulder near :math:`10^{4.9}\\,\\mathrm{K}`.
    * Metal line-cooling peak (C, N, O, Ne, Mg, Si) near :math:`10^{5.3}\\,\\mathrm{K}`
      and Fe L-shell shoulder near :math:`10^{6.3}\\,\\mathrm{K}`, scaling linearly
      with ``metallicity_zsun``.
    * Free-free bremsstrahlung floor dominating at :math:`T \\gtrsim 10^7\\,\\mathrm{K}`.

    .. note::
        This is an **analytical CIE approximation** intended for fast physical
        estimates and scaling checks.  It is **not** a full CLOUDY, photoionized,
        or non-equilibrium cooling table and does not model UV-background
        photoheating suppression at low densities.

    Parameters
    ----------
    temp_k:
        Gas temperature in Kelvin; must lie in ``[1e4, 1e9]`` K.
    metallicity_zsun:
        Gas metallicity in solar units :math:`Z / Z_\\odot` (non-negative, finite;
        ``0.0`` gives primordial H/He + bremsstrahlung cooling).

    Returns
    -------
    float
        Approximate CIE cooling function :math:`\\Lambda(T, Z)` in
        :math:`\\mathrm{erg\\,cm^3\\,s^{-1}}`.
    """
    t_val = _validate_positive(temp_k, "temp_k")
    if t_val < MIN_CIE_TEMP_K or t_val > MAX_CIE_TEMP_K:
        raise ValueError(
            f"temp_k must be within [{MIN_CIE_TEMP_K:.1e}, {MAX_CIE_TEMP_K:.1e}] K "
            f"for the analytical CIE approximation, got {temp_k!r}"
        )
    z_val = _validate_non_negative(metallicity_zsun, "metallicity_zsun")

    log10_t = math.log10(t_val)
    lambda_primordial = _log_gaussian(log10_t, _CIE_H_AMP, _CIE_H_LOGT, _CIE_H_SIGMA) + _log_gaussian(
        log10_t, _CIE_HE_AMP, _CIE_HE_LOGT, _CIE_HE_SIGMA
    )
    lambda_metals = z_val * (
        _log_gaussian(log10_t, _CIE_METAL_MAIN_AMP, _CIE_METAL_MAIN_LOGT, _CIE_METAL_MAIN_SIGMA)
        + _log_gaussian(log10_t, _CIE_METAL_FE_AMP, _CIE_METAL_FE_LOGT, _CIE_METAL_FE_SIGMA)
    )
    lambda_ff = bremsstrahlung_cooling_erg_cm3_s(t_val, gaunt_factor=DEFAULT_GAUNT_FACTOR)
    out = lambda_primordial + lambda_metals + lambda_ff
    if not math.isfinite(out):
        raise OverflowError("CIE cooling approximation overflowed float range")
    return out


def spitzer_conductivity_cgs(
    temp_k: float,
    *,
    coulomb_ln: float = DEFAULT_COULOMB_LN,
) -> float:
    """Classical Spitzer (1962) electron thermal conductivity :math:`\\kappa_{\\mathrm{Sp}}(T)`.

    Computes

    .. math::
        \\kappa_{\\mathrm{Sp}}(T) = \\frac{1.84 \\times 10^{-5}}{\\ln \\Lambda}\\, T^{5/2}
        \\;\\mathrm{erg\\,s^{-1}\\,cm^{-1}\\,K^{-1}}

    following Spitzer (1962, *Physics of Fully Ionized Gases*) and Cowie & McKee
    (1977, ApJ 211, 135).

    Parameters
    ----------
    temp_k:
        Electron/gas temperature in Kelvin (strictly positive, finite).
    coulomb_ln:
        Coulomb logarithm :math:`\\ln \\Lambda` (strictly positive, finite;
        default ``30.0``).

    Returns
    -------
    float
        Classical Spitzer thermal conductivity in
        :math:`\\mathrm{erg\\,s^{-1}\\,cm^{-1}\\,K^{-1}}`.
    """
    t_val = _validate_positive(temp_k, "temp_k")
    ln_val = _validate_positive(coulomb_ln, "coulomb_ln")
    try:
        t_pow = t_val * t_val * math.sqrt(t_val)
    except OverflowError as exc:
        raise OverflowError("Spitzer conductivity computation overflowed float range") from exc
    out = (SPITZER_PREFACTOR_CGS / ln_val) * t_pow
    if not math.isfinite(out):
        raise OverflowError("Spitzer conductivity computation overflowed float range")
    return out


def field_length_kpc(
    temp_k: float,
    n_h_cm3: float,
    lambda_erg_cm3_s: float,
    *,
    f_spitzer: float = 1.0,
    coulomb_ln: float = DEFAULT_COULOMB_LN,
) -> float:
    """Field (1965) thermal-conduction length :math:`\\lambda_F` in kiloparsecs.

    Computes the critical wavelength below which thermal conduction suppresses
    isobaric thermal instability (Field 1965, ApJ 142, 531; Begelman & McKee
    1990, ApJ 358, 375):

    .. math::
        \\lambda_F = \\sqrt{\\frac{\\kappa\\, T}{n_{\\mathrm{H}}^2\\, \\Lambda}},
        \\qquad \\kappa = f_{\\mathrm{Sp}}\\, \\kappa_{\\mathrm{Sp}}(T),

    yielding the scaling
    :math:`\\lambda_F \\propto f_{\\mathrm{Sp}}^{1/2} T^{7/4} n_{\\mathrm{H}}^{-1} \\Lambda^{-1/2}`.

    Parameters
    ----------
    temp_k:
        Gas temperature in Kelvin (strictly positive, finite).
    n_h_cm3:
        Hydrogen number density :math:`n_{\\mathrm{H}}` in :math:`\\mathrm{cm^{-3}}`
        (strictly positive, finite).
    lambda_erg_cm3_s:
        Radiative cooling function :math:`\\Lambda` in
        :math:`\\mathrm{erg\\,cm^3\\,s^{-1}}` (strictly positive, finite).
    f_spitzer:
        Magnetic suppression factor :math:`f_{\\mathrm{Sp}} \\ge 0` multiplying
        the classical Spitzer conductivity (default ``1.0``; ``0.0`` returns ``0.0``).
    coulomb_ln:
        Coulomb logarithm :math:`\\ln \\Lambda` passed to
        :func:`spitzer_conductivity_cgs` (strictly positive, finite; default ``30.0``).

    Returns
    -------
    float
        Field length :math:`\\lambda_F` in kiloparsecs (kpc).
    """
    t_val = _validate_positive(temp_k, "temp_k")
    n_val = _validate_positive(n_h_cm3, "n_h_cm3")
    lam_val = _validate_positive(lambda_erg_cm3_s, "lambda_erg_cm3_s")
    f_val = _validate_non_negative(f_spitzer, "f_spitzer")
    ln_val = _validate_positive(coulomb_ln, "coulomb_ln")

    if f_val == 0.0:
        return 0.0

    kappa = f_val * spitzer_conductivity_cgs(t_val, coulomb_ln=ln_val)
    numerator = kappa * t_val
    ratio = numerator / lam_val
    if not math.isfinite(ratio) or ratio < 0.0:
        raise OverflowError("Field length computation overflowed float range")
    length_cm = math.sqrt(ratio) / n_val
    out = length_cm / CM_PER_KPC
    if not math.isfinite(out):
        raise OverflowError("Field length computation overflowed float range")
    return out


def precipitation_ratio_tcool_tff(
    t_cool_gyr: float,
    t_ff_gyr: float,
) -> tuple[float, str]:
    """Compute :math:`t_{\\mathrm{cool}} / t_{\\mathrm{ff}}` and Voit et al. (2015) regime.

    Evaluates the ratio of the radiative cooling time to the gravitational
    free-fall time and classifies the CGM/ICM thermal-instability regime
    following Voit et al. (2015, Nature 519, 203; ApJL 808, L30):

    * ``"precipitating"`` if :math:`t_{\\mathrm{cool}} / t_{\\mathrm{ff}} \\le 10`
    * ``"marginal"`` if :math:`10 < t_{\\mathrm{cool}} / t_{\\mathrm{ff}} \\le 20`
    * ``"thermally_stable"`` if :math:`t_{\\mathrm{cool}} / t_{\\mathrm{ff}} > 20`

    Parameters
    ----------
    t_cool_gyr:
        Radiative cooling time :math:`t_{\\mathrm{cool}}` in Gyr (strictly positive, finite).
    t_ff_gyr:
        Gravitational free-fall time :math:`t_{\\mathrm{ff}}` in Gyr (strictly positive, finite).

    Returns
    -------
    tuple[float, str]
        ``(ratio, regime)`` where ``ratio = t_cool_gyr / t_ff_gyr`` and
        ``regime`` is one of ``"precipitating"``, ``"marginal"``, or
        ``"thermally_stable"``.
    """
    tc_val = _validate_positive(t_cool_gyr, "t_cool_gyr")
    tff_val = _validate_positive(t_ff_gyr, "t_ff_gyr")
    ratio = tc_val / tff_val
    if not math.isfinite(ratio):
        raise OverflowError("t_cool / t_ff ratio overflowed float range")

    if ratio <= PRECIPITATION_THRESHOLD:
        regime = "precipitating"
    elif ratio <= PRECIPITATION_MARGINAL_MAX:
        regime = "marginal"
    else:
        regime = "thermally_stable"
    return (ratio, regime)
