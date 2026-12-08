"""Pure-Python tidal torque theory, halo spin parameters, and LSB/compact halo fractions.

Zero-dependency, offline utilities for dark-matter halo angular momentum
acquisition via cosmological tidal torques and log-normal halo spin
statistics:

- Peebles (1969) classical dimensionless spin parameter
  (:math:`\\lambda_P = J |E|^{1/2} / (G M^{5/2})`) in CGS/solar units.
- Bullock et al. (2001) modified virial spin parameter
  (:math:`\\lambda' = j / (\\sqrt{2}\\,R_{\\mathrm{vir}} V_{\\mathrm{vir}})`)
  avoiding explicit binding-energy evaluation.
- Mo, Mao & White (1998) exact NFW binding-energy concentration factor
  :math:`f_c(c)` and exact conversion :math:`\\lambda_P = \\lambda' \\sqrt{f_c}`
  (reducing identically to :math:`\\lambda_P = \\lambda'` for a singular
  isothermal sphere with :math:`f_c = 1`).
- Bullock et al. (2001) log-normal halo spin probability density function
  :math:`p(\\lambda)`, exact analytical cumulative distribution function
  :math:`F(\\le \\lambda)`, tail-accurate high-spin survival fraction
  :math:`P(\\lambda \\ge \\lambda_{\\min})`, and exact log-normal mean and
  mode (:math:`\\lambda_{\\mathrm{mode}} < \\lambda_0 < \\langle\\lambda\\rangle`).
- Population-level compact (low-spin) vs. low-surface-brightness / ultra-diffuse
  (high-spin) halo tail fractions following Mo, Mao & White (1998),
  Macciò et al. (2007), and Amorisco & Loeb (2016).

All physical constants follow CODATA 2018 / SI 2019 exact CGS values and
IAU 2012/2015 astronomical definitions.

References
----------
- Peebles, P. J. E. (1969), ApJ, 155, 393 (origin of the angular momentum of
  galaxies and definition of the dimensionless spin parameter
  :math:`\\lambda_P = J |E|^{1/2} G^{-1} M^{-5/2}`).
- White, S. D. M. (1984), ApJ, 286, 38 (linear tidal torque theory for
  protogalactic angular momentum growth in expanding universes).
- Mo, H. J., Mao, S., & White, S. D. M. (1998), MNRAS, 295, 319 (formation of
  galactic discs, NFW binding-energy factor :math:`f_c(c)`, and high-spin
  low-surface-brightness galaxy formation).
- Bullock, J. S., Dekel, A., Kolatt, T. S., Kravtsov, A. V., Klypin, A. A.,
  Porciani, C., & Primack, J. R. (2001), ApJ, 555, 240 (universal angular
  momentum profile, modified spin parameter :math:`\\lambda'`, and log-normal
  spin distribution :math:`\\lambda_0 \\approx 0.035`,
  :math:`\\sigma_{\\ln} \\approx 0.50`).
- Macciò, A. V., Dutton, A. A., van den Bosch, F. C., Moore, B., Potter, D.,
  & Stadel, J. (2007), MNRAS, 378, 55 (concentration, spin, and shape of dark
  matter haloes across mass and cosmology).
- Amorisco, N. C., & Loeb, A. (2016), MNRAS, 459, L51 (ultra-diffuse galaxies
  as the high-spin tail of the standard dwarf-halo spin distribution).
"""

from __future__ import annotations

import math
from dataclasses import dataclass
from typing import Any

__all__ = [
    "AU_CM",
    "BULLOCK01_LAMBDA0",
    "BULLOCK01_SIGMA_LN",
    "DEFAULT_COMPACT_SPIN_THRESHOLD",
    "DEFAULT_LSB_SPIN_THRESHOLD",
    "G_CGS",
    "GM_SUN_CGS",
    "HaloSpinSummary",
    "KM_CM",
    "KPC_CM",
    "MSUN_G",
    "PC_CM",
    "SpinPopulationFractions",
    "bullock01_high_spin_fraction",
    "bullock01_spin_cdf",
    "bullock01_spin_mean_and_mode",
    "bullock01_spin_parameter",
    "bullock01_spin_pdf",
    "evaluate_halo_spin",
    "evaluate_spin_population_fractions",
    "nfw_energy_factor_fc",
    "peebles69_spin_parameter",
    "peebles_from_bullock_spin",
]

#: Newtonian gravitational constant [cm^3 g^-1 s^-2] (CODATA 2018).
G_CGS: float = 6.674_30e-8

#: Nominal solar mass parameter (GM)_sun^N [cm^3 s^-2] (IAU 2015 Resolution B3).
GM_SUN_CGS: float = 1.327_124_4e26

#: Nominal solar mass [g] derived from (GM)_sun^N / G.
MSUN_G: float = GM_SUN_CGS / G_CGS

#: Exact astronomical unit [cm] (IAU 2012 Resolution B2).
AU_CM: float = 1.495_978_707e13

#: Parsec [cm] defined as (648000 / pi) au (IAU 2015 Resolution B2).
PC_CM: float = (648_000.0 / math.pi) * AU_CM

#: Kiloparsec [cm] (10^3 pc).
KPC_CM: float = 1.0e3 * PC_CM

#: Exact kilometer [cm].
KM_CM: float = 1.0e5

#: Fiducial Bullock et al. (2001) median halo spin parameter :math:`\\lambda_0`.
BULLOCK01_LAMBDA0: float = 0.035

#: Fiducial Bullock et al. (2001) log-normal spin dispersion :math:`\\sigma_{\\ln}`.
BULLOCK01_SIGMA_LN: float = 0.50

#: Representative low-spin compact halo threshold (:math:`\\lambda \\le 0.015`).
DEFAULT_COMPACT_SPIN_THRESHOLD: float = 0.015

#: Representative high-spin LSB / UDG halo threshold (:math:`\\lambda \\ge 0.070`).
DEFAULT_LSB_SPIN_THRESHOLD: float = 0.070

_SQRT_2: float = math.sqrt(2.0)
_SQRT_2PI: float = math.sqrt(2.0 * math.pi)


@dataclass(frozen=True)
class HaloSpinSummary:
    """Combined Bullock (2001) and Peebles (1969) spin diagnostics for a halo.

    Attributes
    ----------
    lambda_bullock : float
        Bullock et al. (2001) modified dimensionless spin parameter
        :math:`\\lambda'`.
    lambda_peebles : float
        Equivalent Peebles (1969) dimensionless spin parameter
        :math:`\\lambda_P = \\lambda' \\sqrt{f_c}`.
    nfw_fc : float
        NFW binding-energy concentration factor :math:`f_c`
        (:math:`f_c = 1` for a singular isothermal sphere).
    spin_pdf : float
        Bullock et al. (2001) log-normal probability density
        :math:`p(\\lambda')`.
    spin_cdf : float
        Cumulative probability :math:`P(\\lambda \\le \\lambda')`.
    high_spin_fraction : float
        Upper-tail survival probability :math:`P(\\lambda \\ge \\lambda')`.
    regime : str
        Qualitative spin regime: ``"compact_low_spin"`` if
        :math:`\\lambda' \\le \\lambda_{\\mathrm{compact}}`,
        ``"lsb_high_spin"`` if
        :math:`\\lambda' \\ge \\lambda_{\\mathrm{lsb}}`, else
        ``"normal_disk"``.
    """

    lambda_bullock: float
    lambda_peebles: float
    nfw_fc: float
    spin_pdf: float
    spin_cdf: float
    high_spin_fraction: float
    regime: str

    def to_dict(self) -> dict[str, Any]:
        """Serialize the halo spin summary into a plain dictionary."""
        return {
            "lambda_bullock": self.lambda_bullock,
            "lambda_peebles": self.lambda_peebles,
            "nfw_fc": self.nfw_fc,
            "spin_pdf": self.spin_pdf,
            "spin_cdf": self.spin_cdf,
            "high_spin_fraction": self.high_spin_fraction,
            "regime": self.regime,
        }


@dataclass(frozen=True)
class SpinPopulationFractions:
    """Population-level log-normal spin moments and LSB/compact halo fractions.

    Attributes
    ----------
    lambda0 : float
        Log-normal median spin parameter :math:`\\lambda_0`.
    sigma_ln : float
        Natural-logarithmic dispersion :math:`\\sigma_{\\ln}`.
    mean_spin : float
        Exact log-normal mean :math:`\\langle\\lambda\\rangle = \\lambda_0 e^{\\sigma_{\\ln}^2 / 2}`.
    median_spin : float
        Exact log-normal median (:math:`\\lambda_0`).
    mode_spin : float
        Exact log-normal mode :math:`\\lambda_{\\mathrm{mode}} = \\lambda_0 e^{-\\sigma_{\\ln}^2}`.
    compact_threshold : float
        Upper spin boundary for the compact low-spin halo tail.
    lsb_threshold : float
        Lower spin boundary for the extended LSB / UDG high-spin halo tail.
    compact_fraction : float
        Fraction of haloes with :math:`\\lambda \\le \\lambda_{\\mathrm{compact}}`.
    normal_fraction : float
        Fraction of haloes with
        :math:`\\lambda_{\\mathrm{compact}} < \\lambda < \\lambda_{\\mathrm{lsb}}`.
    lsb_fraction : float
        Fraction of haloes with :math:`\\lambda \\ge \\lambda_{\\mathrm{lsb}}`.
    """

    lambda0: float
    sigma_ln: float
    mean_spin: float
    median_spin: float
    mode_spin: float
    compact_threshold: float
    lsb_threshold: float
    compact_fraction: float
    normal_fraction: float
    lsb_fraction: float

    def to_dict(self) -> dict[str, Any]:
        """Serialize the population spin statistics into a plain dictionary."""
        return {
            "lambda0": self.lambda0,
            "sigma_ln": self.sigma_ln,
            "mean_spin": self.mean_spin,
            "median_spin": self.median_spin,
            "mode_spin": self.mode_spin,
            "compact_threshold": self.compact_threshold,
            "lsb_threshold": self.lsb_threshold,
            "compact_fraction": self.compact_fraction,
            "normal_fraction": self.normal_fraction,
            "lsb_fraction": self.lsb_fraction,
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


def _validate_positive(value: float, name: str) -> float:
    out = _require_finite_float(value, name)
    if out <= 0.0:
        raise ValueError(f"{name} must be strictly positive, got {value!r}")
    return out


def peebles69_spin_parameter(
    j_total_cgs: float,
    abs_energy_erg: float,
    m_halo_msun: float,
) -> float:
    """Compute the Peebles (1969) classical dimensionless halo spin parameter.

    Evaluates

    .. math::

        \\lambda_P = \\frac{J |E|^{1/2}}{G M^{5/2}}

    following Peebles (1969, ApJ, 155, 393) and White (1984, ApJ, 286, 38).
    Log-space evaluation avoids intermediate floating-point overflow across
    dwarf through galaxy-cluster halo masses.

    Parameters
    ----------
    j_total_cgs : float
        Total halo angular momentum magnitude :math:`J` in
        :math:`\\mathrm{g\\,cm^2\\,s^{-1}}` (:math:`\\mathrm{erg\\,s}`).
        Must be finite and strictly positive.
    abs_energy_erg : float
        Magnitude of the halo total binding energy :math:`|E|` in
        :math:`\\mathrm{erg}`. Must be finite and strictly positive.
    m_halo_msun : float
        Total halo mass :math:`M` in solar masses (:math:`M_\\odot`).
        Must be finite and strictly positive.

    Returns
    -------
    float
        Dimensionless Peebles spin parameter :math:`\\lambda_P`.
    """
    j_cgs = _validate_positive(j_total_cgs, "j_total_cgs")
    abs_e = _validate_positive(abs_energy_erg, "abs_energy_erg")
    m_msun = _validate_positive(m_halo_msun, "m_halo_msun")

    m_g = m_msun * MSUN_G
    log_lambda = (
        math.log(j_cgs)
        + 0.5 * math.log(abs_e)
        - math.log(G_CGS)
        - 2.5 * math.log(m_g)
    )
    return math.exp(log_lambda)


def bullock01_spin_parameter(
    j_specific_kpc_kms: float,
    r_vir_kpc: float,
    v_vir_kms: float,
) -> float:
    """Compute the Bullock et al. (2001) modified dimensionless spin parameter.

    Evaluates Eq. (5) of Bullock et al. (2001, ApJ, 555, 240):

    .. math::

        \\lambda' = \\frac{j}{\\sqrt{2}\\,R_{\\mathrm{vir}} V_{\\mathrm{vir}}}

    where :math:`j = J / M_{\\mathrm{vir}}` is the specific angular momentum.
    Unlike :math:`\\lambda_P`, :math:`\\lambda'` does not require computing the
    halo's total binding energy :math:`|E|`.

    Parameters
    ----------
    j_specific_kpc_kms : float
        Halo specific angular momentum :math:`j = J / M_{\\mathrm{vir}}` in
        :math:`\\mathrm{kpc\\,km\\,s^{-1}}`. Must be finite and strictly
        positive.
    r_vir_kpc : float
        Halo virial radius :math:`R_{\\mathrm{vir}}` in :math:`\\mathrm{kpc}`.
        Must be finite and strictly positive.
    v_vir_kms : float
        Halo virial circular velocity :math:`V_{\\mathrm{vir}}` in
        :math:`\\mathrm{km\\,s^{-1}}`. Must be finite and strictly positive.

    Returns
    -------
    float
        Dimensionless Bullock modified spin parameter :math:`\\lambda'`.
    """
    j_spec = _validate_positive(j_specific_kpc_kms, "j_specific_kpc_kms")
    r_vir = _validate_positive(r_vir_kpc, "r_vir_kpc")
    v_vir = _validate_positive(v_vir_kms, "v_vir_kms")
    return j_spec / (_SQRT_2 * r_vir * v_vir)


def nfw_energy_factor_fc(concentration: float) -> float:
    """Compute the Mo, Mao & White (1998) NFW binding-energy factor :math:`f_c(c)`.

    Evaluates Eq. (23) of Mo, Mao & White (1998, MNRAS, 295, 319):

    .. math::

        f_c(c) = \\frac{c}{2}
        \\frac{1 - (1 + c)^{-2} - 2\\ln(1 + c)/(1 + c)}
        {\\left[\\ln(1 + c) - c/(1 + c)\\right]^2}

    which relates the virial binding energy of a Navarro-Frenk-White halo of
    concentration :math:`c = R_{\\mathrm{vir}} / r_s` to that of a singular
    isothermal sphere (:math:`f_c = 1`):
    :math:`|E_{\\mathrm{NFW}}| = f_c(c)\\,|E_{\\mathrm{SIS}}|`.

    For very small concentrations (:math:`c < 10^{-3}`), a fifth-order Taylor
    expansion around :math:`c = 0` is used to avoid catastrophic cancellation.

    Parameters
    ----------
    concentration : float
        NFW halo concentration parameter :math:`c = R_{\\mathrm{vir}} / r_s`.
        Must be finite and strictly positive.

    Returns
    -------
    float
        Dimensionless NFW binding-energy factor :math:`f_c(c)`.
    """
    c = _validate_positive(concentration, "concentration")
    if c < 1.0e-3:
        # Exact small-c series:
        # numerator/c^3 = 1/3 - 5c/6 + 7c^2/5 - ...
        # denom/c^2     = 1/2 - 2c/3 + 3c^2/4 - ...
        # f_c(c) = (c/2) * (num / denom^2) = 2/3 + c/9 - 2c^2/135 + O(c^3)
        return (2.0 / 3.0) + (c / 9.0) - (2.0 * c * c / 135.0)

    one_plus_c = 1.0 + c
    ln_one_plus_c = math.log1p(c)
    num = 1.0 - 1.0 / (one_plus_c * one_plus_c) - (2.0 * ln_one_plus_c) / one_plus_c
    denom = ln_one_plus_c - c / one_plus_c
    return 0.5 * c * num / (denom * denom)


def peebles_from_bullock_spin(lambda_bullock: float, nfw_fc: float) -> float:
    """Convert Bullock et al. (2001) spin :math:`\\lambda'` to Peebles (1969) :math:`\\lambda_P`.

    Uses the exact Mo, Mao & White (1998, MNRAS, 295, 319) / Bullock et al.
    (2001, ApJ, 555, 240, Eq. 4) relation:

    .. math::

        \\lambda_P = \\lambda' \\sqrt{f_c}

    For a singular isothermal sphere (:math:`f_c = 1`), this reduces identically
    to :math:`\\lambda_P = \\lambda'`.

    Parameters
    ----------
    lambda_bullock : float
        Bullock et al. (2001) modified spin parameter :math:`\\lambda'`.
        Must be finite and strictly positive.
    nfw_fc : float
        NFW binding-energy concentration factor :math:`f_c` (e.g., from
        :func:`nfw_energy_factor_fc`, or ``1.0`` for a singular isothermal
        sphere). Must be finite and strictly positive.

    Returns
    -------
    float
        Equivalent Peebles (1969) spin parameter :math:`\\lambda_P`.
    """
    lam = _validate_positive(lambda_bullock, "lambda_bullock")
    fc = _validate_positive(nfw_fc, "nfw_fc")
    return lam * math.sqrt(fc)


def bullock01_spin_pdf(
    spin_lambda: float,
    *,
    lambda0: float = BULLOCK01_LAMBDA0,
    sigma_ln: float = BULLOCK01_SIGMA_LN,
) -> float:
    """Evaluate the Bullock et al. (2001) log-normal halo spin PDF :math:`p(\\lambda)`.

    Evaluates Eq. (6) of Bullock et al. (2001, ApJ, 555, 240):

    .. math::

        p(\\lambda) = \\frac{1}{\\lambda \\sqrt{2\\pi}\\,\\sigma_{\\ln}}
        \\exp\\!\\left[-\\frac{\\left(\\ln(\\lambda / \\lambda_0)\\right)^2}
        {2 \\sigma_{\\ln}^2}\\right]

    Parameters
    ----------
    spin_lambda : float
        Dimensionless halo spin parameter :math:`\\lambda`.
        Must be finite and strictly positive.
    lambda0 : float, optional
        Median spin parameter :math:`\\lambda_0` (default ``0.035``,
        Bullock et al. 2001; Macciò et al. 2007). Must be finite and
        strictly positive.
    sigma_ln : float, optional
        Natural-logarithmic dispersion :math:`\\sigma_{\\ln}` (default
        ``0.50``, Bullock et al. 2001). Must be finite and strictly positive.

    Returns
    -------
    float
        Probability density :math:`p(\\lambda)` per unit :math:`\\lambda`.
    """
    lam = _validate_positive(spin_lambda, "spin_lambda")
    lam0 = _validate_positive(lambda0, "lambda0")
    sig = _validate_positive(sigma_ln, "sigma_ln")

    z = math.log(lam / lam0) / sig
    return math.exp(-0.5 * z * z) / (lam * _SQRT_2PI * sig)


def bullock01_spin_cdf(
    spin_lambda: float,
    *,
    lambda0: float = BULLOCK01_LAMBDA0,
    sigma_ln: float = BULLOCK01_SIGMA_LN,
) -> float:
    """Evaluate the exact analytical Bullock et al. (2001) spin CDF :math:`F(\\le \\lambda)`.

    Evaluates

    .. math::

        F(\\le \\lambda) = \\int_0^{\\lambda} p(\\lambda')\\,d\\lambda'
        = \\frac{1}{2}\\,\\mathrm{erfc}\\!\\left(
            -\\frac{\\ln(\\lambda / \\lambda_0)}{\\sqrt{2}\\,\\sigma_{\\ln}}
        \\right)

    Satisfies :math:`F(\\le \\lambda_0) = 0.5` identically.

    Parameters
    ----------
    spin_lambda : float
        Upper spin threshold :math:`\\lambda`. Must be finite and strictly
        positive.
    lambda0 : float, optional
        Median spin parameter :math:`\\lambda_0` (default ``0.035``).
        Must be finite and strictly positive.
    sigma_ln : float, optional
        Natural-logarithmic dispersion :math:`\\sigma_{\\ln}` (default
        ``0.50``). Must be finite and strictly positive.

    Returns
    -------
    float
        Cumulative probability :math:`P(\\lambda' \\le \\lambda) \\in [0, 1]`.
    """
    lam = _validate_positive(spin_lambda, "spin_lambda")
    lam0 = _validate_positive(lambda0, "lambda0")
    sig = _validate_positive(sigma_ln, "sigma_ln")

    z = math.log(lam / lam0) / (_SQRT_2 * sig)
    return 0.5 * math.erfc(-z)


def bullock01_high_spin_fraction(
    lambda_min: float,
    *,
    lambda0: float = BULLOCK01_LAMBDA0,
    sigma_ln: float = BULLOCK01_SIGMA_LN,
) -> float:
    """Evaluate the high-spin halo survival fraction :math:`P(\\lambda \\ge \\lambda_{\\min})`.

    Evaluates the exact analytical upper tail of the Bullock et al. (2001)
    log-normal spin distribution:

    .. math::

        P(\\lambda \\ge \\lambda_{\\min}) = 1 - F(\\le \\lambda_{\\min})
        = \\frac{1}{2}\\,\\mathrm{erfc}\\!\\left(
            \\frac{\\ln(\\lambda_{\\min} / \\lambda_0)}{\\sqrt{2}\\,\\sigma_{\\ln}}
        \\right)

    Direct evaluation via :func:`math.erfc` preserves full floating-point
    accuracy in the extreme high-spin LSB / UDG tail (Amorisco & Loeb 2016)
    without catastrophic cancellation from ``1.0 - cdf``.

    Parameters
    ----------
    lambda_min : float
        Minimum spin threshold :math:`\\lambda_{\\min}`. Must be finite and
        strictly positive.
    lambda0 : float, optional
        Median spin parameter :math:`\\lambda_0` (default ``0.035``).
        Must be finite and strictly positive.
    sigma_ln : float, optional
        Natural-logarithmic dispersion :math:`\\sigma_{\\ln}` (default
        ``0.50``). Must be finite and strictly positive.

    Returns
    -------
    float
        Survival fraction :math:`P(\\lambda \\ge \\lambda_{\\min}) \\in [0, 1]`.
    """
    lam_min = _validate_positive(lambda_min, "lambda_min")
    lam0 = _validate_positive(lambda0, "lambda0")
    sig = _validate_positive(sigma_ln, "sigma_ln")

    z = math.log(lam_min / lam0) / (_SQRT_2 * sig)
    return 0.5 * math.erfc(z)


def bullock01_spin_mean_and_mode(
    lambda0: float = BULLOCK01_LAMBDA0,
    sigma_ln: float = BULLOCK01_SIGMA_LN,
) -> tuple[float, float]:
    """Compute the exact log-normal mean and mode of the Bullock et al. (2001) spin distribution.

    Evaluates

    .. math::

        \\langle \\lambda \\rangle = \\lambda_0 \\exp\\!\\left(\\frac{\\sigma_{\\ln}^2}{2}\\right),
        \\qquad
        \\lambda_{\\mathrm{mode}} = \\lambda_0 \\exp\\!\\left(-\\sigma_{\\ln}^2\\right)

    For any :math:`\\sigma_{\\ln} > 0`, the right-skewed log-normal distribution
    strictly obeys :math:`\\lambda_{\\mathrm{mode}} < \\lambda_0 < \\langle\\lambda\\rangle`.

    Parameters
    ----------
    lambda0 : float, optional
        Median spin parameter :math:`\\lambda_0` (default ``0.035``).
        Must be finite and strictly positive.
    sigma_ln : float, optional
        Natural-logarithmic dispersion :math:`\\sigma_{\\ln}` (default
        ``0.50``). Must be finite and strictly positive.

    Returns
    -------
    tuple[float, float]
        ``(mean_spin, mode_spin)`` tuple.
    """
    lam0 = _validate_positive(lambda0, "lambda0")
    sig = _validate_positive(sigma_ln, "sigma_ln")

    sig2 = sig * sig
    mean_spin = lam0 * math.exp(0.5 * sig2)
    mode_spin = lam0 * math.exp(-sig2)
    return (mean_spin, mode_spin)


def evaluate_halo_spin(
    j_specific_kpc_kms: float,
    r_vir_kpc: float,
    v_vir_kms: float,
    *,
    nfw_fc: float = 1.0,
    lambda0: float = BULLOCK01_LAMBDA0,
    sigma_ln: float = BULLOCK01_SIGMA_LN,
    compact_threshold: float = DEFAULT_COMPACT_SPIN_THRESHOLD,
    lsb_threshold: float = DEFAULT_LSB_SPIN_THRESHOLD,
) -> HaloSpinSummary:
    """Compute a complete Bullock/Peebles spin and population-percentile summary for a halo.

    Parameters
    ----------
    j_specific_kpc_kms : float
        Halo specific angular momentum :math:`j` in
        :math:`\\mathrm{kpc\\,km\\,s^{-1}}`.
    r_vir_kpc : float
        Halo virial radius :math:`R_{\\mathrm{vir}}` in :math:`\\mathrm{kpc}`.
    v_vir_kms : float
        Halo virial circular velocity :math:`V_{\\mathrm{vir}}` in
        :math:`\\mathrm{km\\,s^{-1}}`.
    nfw_fc : float, optional
        NFW binding-energy concentration factor :math:`f_c` (default ``1.0``
        for a singular isothermal sphere).
    lambda0 : float, optional
        Log-normal median spin parameter :math:`\\lambda_0` (default ``0.035``).
    sigma_ln : float, optional
        Log-normal dispersion :math:`\\sigma_{\\ln}` (default ``0.50``).
    compact_threshold : float, optional
        Upper spin boundary for ``"compact_low_spin"`` (default ``0.015``).
    lsb_threshold : float, optional
        Lower spin boundary for ``"lsb_high_spin"`` (default ``0.070``).

    Returns
    -------
    HaloSpinSummary
        Frozen summary dataclass with spin parameters, distribution quantiles,
        and regime classification.
    """
    c_thresh = _validate_positive(compact_threshold, "compact_threshold")
    l_thresh = _validate_positive(lsb_threshold, "lsb_threshold")
    if c_thresh >= l_thresh:
        raise ValueError(
            f"compact_threshold ({c_thresh!r}) must be strictly less than "
            f"lsb_threshold ({l_thresh!r})"
        )

    lam_b = bullock01_spin_parameter(j_specific_kpc_kms, r_vir_kpc, v_vir_kms)
    fc = _validate_positive(nfw_fc, "nfw_fc")
    lam_p = peebles_from_bullock_spin(lam_b, fc)
    pdf_val = bullock01_spin_pdf(lam_b, lambda0=lambda0, sigma_ln=sigma_ln)
    cdf_val = bullock01_spin_cdf(lam_b, lambda0=lambda0, sigma_ln=sigma_ln)
    high_val = bullock01_high_spin_fraction(lam_b, lambda0=lambda0, sigma_ln=sigma_ln)

    if lam_b <= c_thresh:
        regime = "compact_low_spin"
    elif lam_b >= l_thresh:
        regime = "lsb_high_spin"
    else:
        regime = "normal_disk"

    return HaloSpinSummary(
        lambda_bullock=lam_b,
        lambda_peebles=lam_p,
        nfw_fc=fc,
        spin_pdf=pdf_val,
        spin_cdf=cdf_val,
        high_spin_fraction=high_val,
        regime=regime,
    )


def evaluate_spin_population_fractions(
    *,
    lambda0: float = BULLOCK01_LAMBDA0,
    sigma_ln: float = BULLOCK01_SIGMA_LN,
    compact_threshold: float = DEFAULT_COMPACT_SPIN_THRESHOLD,
    lsb_threshold: float = DEFAULT_LSB_SPIN_THRESHOLD,
) -> SpinPopulationFractions:
    """Compute population-level compact, normal-disk, and LSB/UDG halo spin fractions.

    Parameters
    ----------
    lambda0 : float, optional
        Log-normal median spin parameter :math:`\\lambda_0` (default ``0.035``).
    sigma_ln : float, optional
        Log-normal dispersion :math:`\\sigma_{\\ln}` (default ``0.50``).
    compact_threshold : float, optional
        Upper spin threshold for compact low-spin haloes (default ``0.015``).
    lsb_threshold : float, optional
        Lower spin threshold for high-spin LSB / UDG haloes (default ``0.070``).

    Returns
    -------
    SpinPopulationFractions
        Frozen summary dataclass with exact log-normal moments and mutually
        exclusive tail fractions summing to ``1.0``.
    """
    lam0 = _validate_positive(lambda0, "lambda0")
    sig = _validate_positive(sigma_ln, "sigma_ln")
    c_thresh = _validate_positive(compact_threshold, "compact_threshold")
    l_thresh = _validate_positive(lsb_threshold, "lsb_threshold")
    if c_thresh >= l_thresh:
        raise ValueError(
            f"compact_threshold ({c_thresh!r}) must be strictly less than "
            f"lsb_threshold ({l_thresh!r})"
        )

    mean_spin, mode_spin = bullock01_spin_mean_and_mode(lam0, sig)
    compact_frac = bullock01_spin_cdf(c_thresh, lambda0=lam0, sigma_ln=sig)
    lsb_frac = bullock01_high_spin_fraction(l_thresh, lambda0=lam0, sigma_ln=sig)
    normal_frac = max(0.0, 1.0 - compact_frac - lsb_frac)

    return SpinPopulationFractions(
        lambda0=lam0,
        sigma_ln=sig,
        mean_spin=mean_spin,
        median_spin=lam0,
        mode_spin=mode_spin,
        compact_threshold=c_thresh,
        lsb_threshold=l_thresh,
        compact_fraction=compact_frac,
        normal_fraction=normal_frac,
        lsb_fraction=lsb_frac,
    )
