"""Pure-Python supersonic ISM/CGM turbulence and log-normal density-PDF utilities.

Zero-dependency, offline utilities for supersonic isothermal and magnetized
turbulence in the interstellar and circumgalactic medium (ISM/CGM): sonic and
Alfvénic Mach numbers, Padoan-Nordlund-Jones / Molina log-normal density
variance, mass-conserving volume-weighted log-density probability distribution
functions, eddy turnover timescales, Kolmogorov/Burgers turbulent cascade
velocity scalings, and Larson's (1981) giant molecular cloud (GMC)
linewidth-size relation without requiring ``astropy`` or ``scipy``.

All physical constants follow IAU 2012/2015 astronomical definitions.

References
----------
- Padoan, P., Nordlund, Å., & Jones, B. J. T. (1997), MNRAS, 288, 145
  (log-normal density PDF of supersonic isothermal turbulence).
- Federrath, C., Klessen, R. S., & Schmidt, W. (2008), ApJ, 688, L79;
  Federrath, C., et al. (2010), A&A, 512, A81
  (turbulence forcing parameter :math:`b`: :math:`1/3` solenoidal,
  :math:`\\approx 0.4` mixed, :math:`1` compressive).
- Molina, F. Z., Glover, S. C. O., Federrath, C., & Klessen, R. S. (2012),
  MNRAS, 423, 2680, Eq. 11
  (magnetized log-density variance with plasma :math:`\\beta` suppression).
- Kolmogorov, A. N. (1941), Dokl. Akad. Nauk SSSR, 30, 301
  (incompressible turbulent energy cascade, :math:`v(l) \\propto l^{1/3}`).
- Larson, R. B. (1981), MNRAS, 194, 809, Eq. 1
  (GMC velocity dispersion-size relation,
  :math:`\\sigma_v = 1.10\\,(L/1\\,\\mathrm{pc})^{0.38}\\,\\mathrm{km\\,s^{-1}}`).
"""

from __future__ import annotations

import math
import numbers
from typing import Any

__all__ = [
    "AU_CM",
    "B_FORCING_COMPRESSIVE",
    "B_FORCING_MIXED_DEFAULT",
    "B_FORCING_SOLENOIDAL",
    "BURGERS_EXPONENT",
    "JULIAN_YEAR_S",
    "KM_CM",
    "KOLMOGOROV_EXPONENT",
    "LARSON81_COEFF_KMS",
    "LARSON81_EXPONENT",
    "MYR_S",
    "PC_CM",
    "PC_PER_KMS_IN_MYR",
    "alfvenic_mach_number",
    "eddy_turnover_time_myr",
    "kolmogorov_cascade_velocity_kms",
    "larson81_linewidth_kms",
    "lognormal_density_variance",
    "lognormal_volume_pdf",
    "sonic_mach_number",
]

#: Exact astronomical unit [cm] (IAU 2012 Resolution B2).
AU_CM: float = 1.495_978_707e13

#: Parsec [cm] defined as (648000 / pi) au (IAU 2015 Resolution B2).
PC_CM: float = (648_000.0 / math.pi) * AU_CM

#: Exact kilometer [cm].
KM_CM: float = 1.0e5

#: Exact Julian year [s] (365.25 * 86400 s, IAU).
JULIAN_YEAR_S: float = 31_557_600.0

#: Exact megayear [s] (10^6 Julian years).
MYR_S: float = 1.0e6 * JULIAN_YEAR_S

#: Conversion factor from :math:`\\mathrm{pc\\,(km\\,s^{-1})^{-1}}` to Myr (~0.97779222).
PC_PER_KMS_IN_MYR: float = PC_CM / (KM_CM * MYR_S)

#: Purely solenoidal (divergence-free) turbulence forcing parameter :math:`b = 1/3`
#: (Federrath, Klessen & Schmidt 2008, ApJ, 688, L79).
B_FORCING_SOLENOIDAL: float = 1.0 / 3.0

#: Default mixed turbulence forcing parameter :math:`b = 0.4`
#: (Federrath et al. 2010, A&A, 512, A81).
B_FORCING_MIXED_DEFAULT: float = 0.4

#: Purely compressive (curl-free) turbulence forcing parameter :math:`b = 1.0`
#: (Federrath, Klessen & Schmidt 2008, ApJ, 688, L79).
B_FORCING_COMPRESSIVE: float = 1.0

#: Kolmogorov (1941) incompressible cascade velocity scaling exponent :math:`p = 1/3`.
KOLMOGOROV_EXPONENT: float = 1.0 / 3.0

#: Burgers supersonic shock-dominated cascade velocity scaling exponent :math:`p = 1/2`.
BURGERS_EXPONENT: float = 0.5

#: Larson (1981, MNRAS, 194, 809, Eq. 1) normalization [:math:`\\mathrm{km\\,s^{-1}}`].
LARSON81_COEFF_KMS: float = 1.10

#: Larson (1981, MNRAS, 194, 809, Eq. 1) power-law slope.
LARSON81_EXPONENT: float = 0.38

_INV_SQRT_2PI: float = 1.0 / math.sqrt(2.0 * math.pi)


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


def sonic_mach_number(v_turb_kms: float, c_s_kms: float) -> float:
    """Compute the turbulent sonic Mach number :math:`\\mathcal{M}_s = v_{\\mathrm{turb}} / c_s`.

    Parameters
    ----------
    v_turb_kms:
        Turbulent velocity dispersion (or 3D rms velocity)
        :math:`v_{\\mathrm{turb}}` in :math:`\\mathrm{km\\,s^{-1}}` (non-negative).
    c_s_kms:
        Isothermal or adiabatic sound speed :math:`c_s` in
        :math:`\\mathrm{km\\,s^{-1}}` (strictly positive).

    Returns
    -------
    float
        Dimensionless sonic Mach number :math:`\\mathcal{M}_s \\ge 0`.

    Raises
    ------
    ValueError
        If any argument is boolean, non-numeric, non-finite, or outside its
        physical domain.
    """
    v_turb = _validate_non_negative(v_turb_kms, "v_turb_kms")
    c_s = _validate_positive(c_s_kms, "c_s_kms")
    return v_turb / c_s


def alfvenic_mach_number(v_turb_kms: float, v_alfven_kms: float) -> float:
    """Compute the turbulent Alfvénic Mach number :math:`\\mathcal{M}_A = v_{\\mathrm{turb}} / v_A`.

    Parameters
    ----------
    v_turb_kms:
        Turbulent velocity dispersion :math:`v_{\\mathrm{turb}}` in
        :math:`\\mathrm{km\\,s^{-1}}` (non-negative).
    v_alfven_kms:
        Alfvén speed :math:`v_A = B / \\sqrt{4\\pi\\rho}` in
        :math:`\\mathrm{km\\,s^{-1}}` (strictly positive).

    Returns
    -------
    float
        Dimensionless Alfvénic Mach number :math:`\\mathcal{M}_A \\ge 0`.

    Raises
    ------
    ValueError
        If any argument is boolean, non-numeric, non-finite, or outside its
        physical domain.
    """
    v_turb = _validate_non_negative(v_turb_kms, "v_turb_kms")
    v_a = _validate_positive(v_alfven_kms, "v_alfven_kms")
    return v_turb / v_a


def lognormal_density_variance(
    mach_s: float,
    *,
    b_forcing: float = B_FORCING_MIXED_DEFAULT,
    beta_plasma: float | None = None,
) -> float:
    """Compute the logarithmic density variance :math:`\\sigma_s^2` of supersonic turbulence.

    Evaluates the Padoan, Nordlund & Jones (1997, MNRAS, 288, 145) and
    Molina et al. (2012, MNRAS, 423, 2680, Eq. 11) variance relation for
    :math:`s = \\ln(\\rho / \\rho_0)`:

    .. math::

        \\sigma_s^2 = \\ln\\!\\left(
            1 + b^2 \\mathcal{M}_s^2 \\frac{\\beta}{\\beta + 1}
        \\right),

    where :math:`\\beta = P_{\\mathrm{th}} / P_{\\mathrm{mag}}` is the plasma
    beta. When ``beta_plasma is None``, the unmagnetized hydrodynamic limit
    (:math:`\\beta \\to \\infty`, :math:`\\beta / (\\beta + 1) \\to 1`) is
    evaluated: :math:`\\sigma_s^2 = \\ln(1 + b^2 \\mathcal{M}_s^2)`.

    Typical values of the turbulence forcing parameter :math:`b` are
    :math:`1/3` (purely solenoidal), :math:`0.4` (natural mixed forcing),
    and :math:`1` (purely compressive) (Federrath et al. 2008, 2010).

    Parameters
    ----------
    mach_s:
        Turbulent sonic Mach number :math:`\\mathcal{M}_s` (non-negative).
    b_forcing:
        Forcing mode parameter :math:`b` (default ``0.4``, strictly positive).
    beta_plasma:
        Plasma beta :math:`\\beta = P_{\\mathrm{th}} / P_{\\mathrm{mag}}`
        (strictly positive), or ``None`` for the hydrodynamic limit
        :math:`\\beta \\to \\infty`.

    Returns
    -------
    float
        Logarithmic density variance :math:`\\sigma_s^2 \\ge 0`.

    Raises
    ------
    ValueError
        If any argument is boolean, non-numeric, non-finite, or outside its
        physical domain.
    """
    m_s = _validate_non_negative(mach_s, "mach_s")
    b = _validate_positive(b_forcing, "b_forcing")
    if beta_plasma is None:
        mag_factor = 1.0
    else:
        beta = _validate_positive(beta_plasma, "beta_plasma")
        mag_factor = (beta / (beta + 1.0)) if beta <= 1.0 else (1.0 / (1.0 + 1.0 / beta))

    bm = b * m_s
    return math.log1p((bm * bm) * mag_factor)


def lognormal_volume_pdf(s: float, sigma_s: float) -> float:
    """Evaluate the mass-conserving volume-weighted log-density PDF :math:`p_V(s)`.

    For :math:`s = \\ln(\\rho / \\rho_0)` in isothermal supersonic turbulence,
    mass conservation (:math:`\\langle \\rho \\rangle_V = \\rho_0`, i.e.
    :math:`\\int_{-\\infty}^{\\infty} e^s p_V(s)\\,ds = 1`) fixes the mean of
    the Gaussian in :math:`s` to :math:`s_0 = -\\sigma_s^2 / 2`:

    .. math::

        p_V(s) = \\frac{1}{\\sqrt{2\\pi}\\,\\sigma_s}
        \\exp\\!\\left(-\\frac{(s - s_0)^2}{2\\sigma_s^2}\\right),
        \\qquad s_0 = -\\frac{\\sigma_s^2}{2}.

    Parameters
    ----------
    s:
        Logarithmic density contrast :math:`s = \\ln(\\rho / \\rho_0)` (any
        finite real number).
    sigma_s:
        Standard deviation :math:`\\sigma_s` of :math:`s` (strictly positive).

    Returns
    -------
    float
        Probability density :math:`p_V(s) \\ge 0`.

    Raises
    ------
    ValueError
        If any argument is boolean, non-numeric, non-finite, or if
        ``sigma_s <= 0``.
    """
    s_val = _require_finite_float(s, "s")
    sig = _validate_positive(sigma_s, "sigma_s")
    s0 = -0.5 * sig * sig
    z = (s_val - s0) / sig
    return (_INV_SQRT_2PI / sig) * math.exp(-0.5 * z * z)


def eddy_turnover_time_myr(scale_pc: float, v_turb_kms: float) -> float:
    """Compute the turbulent eddy turnover timescale :math:`t_{\\mathrm{eddy}} = L / v_{\\mathrm{turb}}` in Myr.

    Parameters
    ----------
    scale_pc:
        Spatial scale (eddy or cloud size) :math:`L` in pc (non-negative).
    v_turb_kms:
        Turbulent velocity :math:`v_{\\mathrm{turb}}` at scale :math:`L` in
        :math:`\\mathrm{km\\,s^{-1}}` (strictly positive).

    Returns
    -------
    float
        Eddy turnover time :math:`t_{\\mathrm{eddy}}` in Myr.

    Raises
    ------
    ValueError
        If any argument is boolean, non-numeric, non-finite, or outside its
        physical domain.
    """
    scale = _validate_non_negative(scale_pc, "scale_pc")
    v_turb = _validate_positive(v_turb_kms, "v_turb_kms")
    return (scale * PC_PER_KMS_IN_MYR) / v_turb


def kolmogorov_cascade_velocity_kms(
    scale_pc: float,
    l_drive_pc: float,
    v_drive_kms: float,
    *,
    exponent: float = KOLMOGOROV_EXPONENT,
) -> float:
    """Compute turbulent cascade velocity :math:`v(l) = v_0 (l / L_0)^p` in :math:`\\mathrm{km\\,s^{-1}}`.

    Evaluates the inertial-range velocity-scale relation for a turbulent
    cascade driven at scale :math:`L_0` with velocity :math:`v_0`. Default
    ``exponent = 1/3`` corresponds to incompressible Kolmogorov (1941)
    turbulence; ``exponent = 1/2`` corresponds to supersonic shock-dominated
    Burgers turbulence.

    Parameters
    ----------
    scale_pc:
        Target spatial scale :math:`l` in pc (non-negative).
    l_drive_pc:
        Turbulence driving (injection) scale :math:`L_0` in pc
        (strictly positive).
    v_drive_kms:
        Turbulent velocity :math:`v_0` at the driving scale in
        :math:`\\mathrm{km\\,s^{-1}}` (non-negative).
    exponent:
        Cascade power-law exponent :math:`p` (default ``1.0 / 3.0``,
        strictly positive).

    Returns
    -------
    float
        Turbulent velocity :math:`v(l)` in :math:`\\mathrm{km\\,s^{-1}}`.

    Raises
    ------
    ValueError
        If any argument is boolean, non-numeric, non-finite, or outside its
        physical domain.
    """
    l_pc = _validate_non_negative(scale_pc, "scale_pc")
    l0_pc = _validate_positive(l_drive_pc, "l_drive_pc")
    v0_kms = _validate_non_negative(v_drive_kms, "v_drive_kms")
    p = _validate_positive(exponent, "exponent")
    if l_pc == 0.0 or v0_kms == 0.0:
        return 0.0
    return v0_kms * math.pow(l_pc / l0_pc, p)


def larson81_linewidth_kms(size_pc: float) -> float:
    """Compute GMC velocity dispersion via Larson's (1981) linewidth-size relation.

    Evaluates Larson (1981, MNRAS, 194, 809, Eq. 1):

    .. math::

        \\sigma_v = 1.10 \\left(\\frac{L}{1\\,\\mathrm{pc}}\\right)^{0.38}
        \\; [\\mathrm{km\\,s^{-1}}].

    Parameters
    ----------
    size_pc:
        Cloud or clump linear size :math:`L` in pc (non-negative).

    Returns
    -------
    float
        Three-dimensional internal velocity dispersion :math:`\\sigma_v` in
        :math:`\\mathrm{km\\,s^{-1}}`.

    Raises
    ------
    ValueError
        If ``size_pc`` is boolean, non-numeric, non-finite, or negative.
    """
    l_pc = _validate_non_negative(size_pc, "size_pc")
    if l_pc == 0.0:
        return 0.0
    return LARSON81_COEFF_KMS * math.pow(l_pc, LARSON81_EXPONENT)
