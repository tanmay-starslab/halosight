"""Pure-Python spectral Doppler velocity conventions, redshift composition, and line widths.

Zero-dependency, offline utilities for astronomical spectroscopy and FITS WCS-III
velocity conventions without requiring ``astropy`` or ``scipy``:

- FITS WCS-III optical (:math:`v_{\\mathrm{opt}} = c z`), radio
  (:math:`v_{\\mathrm{rad}} = c z / (1 + z)`), and exact special-relativistic
  (:math:`v_{\\mathrm{rel}} = c [(1 + z)^2 - 1] / [(1 + z)^2 + 1]`) Doppler
  velocity conversions and their exact inverses (Greisen et al. 2006;
  Condon & Ransom 2016).
- Exact cosmological and peculiar redshift composition
  :math:`(1 + z_{\\mathrm{obs}}) = (1 + z_{\\mathrm{cos}})(1 + z_{\\mathrm{pec}})`
  and its exact inverse (Davis & Lineweaver 2004, Eq. 11; Hogg 1999).
- Rest-frame optical velocity shift and antisymmetric special-relativistic
  relative velocity between two redshifts :math:`(z_1, z_2)`.
- Gaussian line-width conversions among FWHM, dispersion :math:`\\sigma`, and
  absorption-line Doppler broadening parameter :math:`b = \\sqrt{2}\\,\\sigma`.

References
----------
- Greisen, E. W., Calabretta, M. R., Valdes, F. G., & Allen, S. L. (2006),
  A&A, 446, 747 ("Representations of spectral coordinates in FITS", FITS Paper
  III; Table 1 and Section 5 for optical, radio, and relativistic velocity
  definitions ``VOPT``, ``VRAD``, and ``VELO``).
- Davis, T. M., & Lineweaver, C. H. (2004), PASA, 21, 97, Eq. 11 (exact
  multiplicative composition of cosmological and peculiar redshifts).
- Condon, J. J., & Ransom, S. M. (2016), *Essential Radio Astronomy* (Princeton
  Univ. Press), Ch. 7 (radio vs. optical velocity conventions in spectral-line
  radio astronomy).
- Hogg, D. W. (1999), arXiv:astro-ph/9905116 ("Distance measures in cosmology";
  redshift and special-relativistic Doppler conventions).
"""

from __future__ import annotations

import math
from dataclasses import dataclass
from typing import Any

__all__ = [
    "C_KMS",
    "FWHM_PER_DOPPLER_B",
    "FWHM_PER_SIGMA",
    "DopplerVelocitySummary",
    "LineWidthSummary",
    "compose_cosmological_and_peculiar_z",
    "doppler_b_from_fwhm_kms",
    "fwhm_from_doppler_b_kms",
    "gaussian_fwhm_to_sigma",
    "gaussian_sigma_to_fwhm",
    "optical_velocity_from_z_kms",
    "peculiar_velocity_from_redshifts_kms",
    "radio_velocity_from_z_kms",
    "relativistic_relative_velocity_kms",
    "relativistic_velocity_from_z_kms",
    "summarize_doppler_velocities",
    "summarize_line_width",
    "velocity_shift_between_redshifts_kms",
    "z_from_optical_velocity_kms",
    "z_from_radio_velocity_kms",
    "z_from_relativistic_velocity_kms",
]

#: Exact SI speed of light in vacuum [km s^-1] (299,792,458 m s^-1).
C_KMS: float = 299_792.458

#: Exact Gaussian FWHM-to-sigma ratio :math:`2\\sqrt{2 \\ln 2} \\approx 2.354820045`.
FWHM_PER_SIGMA: float = 2.0 * math.sqrt(2.0 * math.log(2.0))

#: Exact Gaussian FWHM-to-Doppler-b ratio :math:`2\\sqrt{\\ln 2} \\approx 1.665109222`.
FWHM_PER_DOPPLER_B: float = 2.0 * math.sqrt(math.log(2.0))

#: Threshold on (1 + z) above which (1 + z)^2 would risk IEEE-754 float64 overflow.
_LARGE_ONE_PLUS_Z: float = 1e150


@dataclass(frozen=True)
class DopplerVelocitySummary:
    """Comparison of FITS WCS-III Doppler velocities at a given redshift.

    Attributes
    ----------
    redshift : float
        Spectroscopic redshift :math:`z > -1`.
    v_opt_kms : float
        FITS WCS-III optical velocity :math:`v_{\\mathrm{opt}} = c z`
        in :math:`\\mathrm{km\\,s^{-1}}`.
    v_rad_kms : float
        FITS WCS-III radio velocity :math:`v_{\\mathrm{rad}} = c z / (1 + z)`
        in :math:`\\mathrm{km\\,s^{-1}}`.
    v_rel_kms : float
        Exact special-relativistic Doppler velocity
        :math:`v_{\\mathrm{rel}} = c [(1 + z)^2 - 1] / [(1 + z)^2 + 1]`
        in :math:`\\mathrm{km\\,s^{-1}}`.
    beta : float
        Dimensionless relativistic velocity :math:`\\beta = v_{\\mathrm{rel}} / c`
        with :math:`|\\beta| < 1`.
    lorentz_gamma : float
        Relativistic Lorentz factor
        :math:`\\gamma = (1 - \\beta^2)^{-1/2} = 1 + z^2 / [2(1 + z)] \\ge 1`.
    """

    redshift: float
    v_opt_kms: float
    v_rad_kms: float
    v_rel_kms: float
    beta: float
    lorentz_gamma: float


@dataclass(frozen=True)
class LineWidthSummary:
    """Consistent Gaussian spectral line-width parameterization.

    Attributes
    ----------
    fwhm_kms : float
        Full width at half maximum (FWHM) in :math:`\\mathrm{km\\,s^{-1}}`.
    sigma_kms : float
        Gaussian velocity dispersion :math:`\\sigma = \\mathrm{FWHM} / (2\\sqrt{2\\ln 2})`
        in :math:`\\mathrm{km\\,s^{-1}}`.
    doppler_b_kms : float
        Absorption-line Doppler broadening parameter
        :math:`b = \\sqrt{2}\\,\\sigma = \\mathrm{FWHM} / (2\\sqrt{\\ln 2})`
        in :math:`\\mathrm{km\\,s^{-1}}`.
    """

    fwhm_kms: float
    sigma_kms: float
    doppler_b_kms: float


def _is_bool_like(value: Any) -> bool:
    return isinstance(value, bool) or type(value).__name__ == "bool_"


def _require_finite_float(value: Any, name: str) -> float:
    if _is_bool_like(value) or not isinstance(value, (int, float)):
        raise ValueError(f"{name} must be a finite real number, got {type(value).__name__}")
    out = float(value)
    if not math.isfinite(out):
        raise ValueError(f"{name} must be finite, got {value!r}")
    return out


def _validate_redshift(redshift: float, name: str = "redshift") -> float:
    z = _require_finite_float(redshift, name)
    if z <= -1.0:
        raise ValueError(f"{name} must satisfy z > -1, got {redshift!r}")
    return z


def _validate_positive(value: float, name: str) -> float:
    out = _require_finite_float(value, name)
    if out <= 0.0:
        raise ValueError(f"{name} must be strictly positive, got {value!r}")
    return out


def _validate_bool(value: Any, name: str) -> bool:
    if not isinstance(value, bool):
        raise ValueError(f"{name} must be a bool, got {type(value).__name__}")
    return value


def optical_velocity_from_z_kms(redshift: float) -> float:
    """Convert spectroscopic redshift to FITS WCS-III optical velocity.

    Uses the optical (wavelength) convention (Greisen et al. 2006, Table 1,
    ``VOPT``):

    .. math::

        v_{\\mathrm{opt}} = c\\,z = c\\,\\frac{\\lambda_{\\mathrm{obs}} - \\lambda_0}{\\lambda_0}

    Parameters
    ----------
    redshift : float
        Spectroscopic redshift :math:`z > -1`.

    Returns
    -------
    float
        Optical velocity :math:`v_{\\mathrm{opt}}` in :math:`\\mathrm{km\\,s^{-1}}`.
    """
    z = _validate_redshift(redshift, "redshift")
    v_opt = C_KMS * z
    if not math.isfinite(v_opt):
        raise ValueError(f"redshift={redshift!r} overflows optical velocity")
    return v_opt


def z_from_optical_velocity_kms(v_opt_kms: float) -> float:
    """Convert FITS WCS-III optical velocity to spectroscopic redshift.

    Exact inverse of :func:`optical_velocity_from_z_kms`:

    .. math::

        z = \\frac{v_{\\mathrm{opt}}}{c}

    Parameters
    ----------
    v_opt_kms : float
        Optical velocity :math:`v_{\\mathrm{opt}} > -c` in :math:`\\mathrm{km\\,s^{-1}}`.

    Returns
    -------
    float
        Spectroscopic redshift :math:`z > -1`.
    """
    v_opt = _require_finite_float(v_opt_kms, "v_opt_kms")
    if v_opt <= -C_KMS:
        raise ValueError(f"v_opt_kms must satisfy v_opt_kms > -c ({-C_KMS}), got {v_opt_kms!r}")
    z = v_opt / C_KMS
    if z <= -1.0:
        raise ValueError(f"v_opt_kms={v_opt_kms!r} is too close to -c to represent z > -1")
    return z


def radio_velocity_from_z_kms(redshift: float) -> float:
    """Convert spectroscopic redshift to FITS WCS-III radio velocity.

    Uses the radio (frequency) convention (Greisen et al. 2006, Table 1,
    ``VRAD``; Condon & Ransom 2016, Ch. 7):

    .. math::

        v_{\\mathrm{rad}} = c\\,\\frac{\\nu_0 - \\nu_{\\mathrm{obs}}}{\\nu_0}
        = c\\,\\frac{z}{1 + z}

    For all :math:`z > 0`, :math:`v_{\\mathrm{rad}} < v_{\\mathrm{rel}} < v_{\\mathrm{opt}}`,
    and :math:`v_{\\mathrm{rad}} \\to c` asymptotically as :math:`z \\to +\\infty`.

    Parameters
    ----------
    redshift : float
        Spectroscopic redshift :math:`z > -1`.

    Returns
    -------
    float
        Radio velocity :math:`v_{\\mathrm{rad}} < c` in :math:`\\mathrm{km\\,s^{-1}}`.
    """
    z = _validate_redshift(redshift, "redshift")
    one_plus_z = 1.0 + z
    v_rad = C_KMS * (z / one_plus_z)
    if not math.isfinite(v_rad):
        raise ValueError(f"redshift={redshift!r} overflows radio velocity")
    return v_rad


def z_from_radio_velocity_kms(v_rad_kms: float) -> float:
    """Convert FITS WCS-III radio velocity to spectroscopic redshift.

    Exact inverse of :func:`radio_velocity_from_z_kms` (Greisen et al. 2006,
    Table 1; Condon & Ransom 2016, Ch. 7):

    .. math::

        z = \\frac{v_{\\mathrm{rad}}}{c - v_{\\mathrm{rad}}}

    Parameters
    ----------
    v_rad_kms : float
        Radio velocity :math:`v_{\\mathrm{rad}} < c` in :math:`\\mathrm{km\\,s^{-1}}`.

    Returns
    -------
    float
        Spectroscopic redshift :math:`z > -1`.
    """
    v_rad = _require_finite_float(v_rad_kms, "v_rad_kms")
    if v_rad >= C_KMS:
        raise ValueError(f"v_rad_kms must satisfy v_rad_kms < c ({C_KMS}), got {v_rad_kms!r}")
    z = v_rad / (C_KMS - v_rad)
    if not math.isfinite(z) or z <= -1.0:
        raise ValueError(
            f"v_rad_kms={v_rad_kms!r} cannot be represented as a finite redshift z > -1"
        )
    return z


def relativistic_velocity_from_z_kms(redshift: float) -> float:
    """Convert spectroscopic redshift to exact special-relativistic Doppler velocity.

    Uses the cancellation-free algebraic form of the special-relativistic
    longitudinal Doppler formula (Greisen et al. 2006, Eq. 56; Hogg 1999):

    .. math::

        v_{\\mathrm{rel}} = c\\,\\frac{(1 + z)^2 - 1}{(1 + z)^2 + 1}
        = c\\,\\frac{z (2 + z)}{(1 + z)^2 + 1}

    Parameters
    ----------
    redshift : float
        Spectroscopic redshift :math:`z > -1`.

    Returns
    -------
    float
        Special-relativistic velocity :math:`|v_{\\mathrm{rel}}| < c` in
        :math:`\\mathrm{km\\,s^{-1}}`.
    """
    z = _validate_redshift(redshift, "redshift")
    one_plus_z = 1.0 + z
    if one_plus_z >= _LARGE_ONE_PLUS_Z:
        beta = math.tanh(math.log1p(z))
    else:
        beta = (z * (2.0 + z)) / (one_plus_z * one_plus_z + 1.0)
    return C_KMS * beta


def z_from_relativistic_velocity_kms(v_rel_kms: float) -> float:
    """Convert exact special-relativistic Doppler velocity to redshift.

    Exact inverse of :func:`relativistic_velocity_from_z_kms` evaluated via the
    cancellation-free identity (Hogg 1999; Davis & Lineweaver 2004):

    .. math::

        z = \\sqrt{\\frac{1 + \\beta}{1 - \\beta}} - 1
        = \\exp(\\operatorname{artanh} \\beta) - 1,
        \\qquad \\beta = \\frac{v_{\\mathrm{rel}}}{c}

    Parameters
    ----------
    v_rel_kms : float
        Special-relativistic velocity satisfying :math:`|v_{\\mathrm{rel}}| < c`
        in :math:`\\mathrm{km\\,s^{-1}}`.

    Returns
    -------
    float
        Spectroscopic redshift :math:`z > -1`.
    """
    v_rel = _require_finite_float(v_rel_kms, "v_rel_kms")
    if abs(v_rel) >= C_KMS:
        raise ValueError(f"v_rel_kms must satisfy |v_rel_kms| < c ({C_KMS}), got {v_rel_kms!r}")
    beta = v_rel / C_KMS
    if abs(beta) >= 1.0:
        raise ValueError(f"v_rel_kms={v_rel_kms!r} rounds to |beta| >= 1 in float64")
    return math.expm1(math.atanh(beta))


def compose_cosmological_and_peculiar_z(
    z_cosmo: float,
    v_pec_kms: float,
    *,
    relativistic: bool = True,
) -> float:
    """Compose cosmological redshift and line-of-sight peculiar velocity.

    Implements the exact multiplicative redshift composition relation
    (Davis & Lineweaver 2004, PASA, 21, 97, Eq. 11; Hogg 1999):

    .. math::

        (1 + z_{\\mathrm{obs}}) = (1 + z_{\\mathrm{cos}})(1 + z_{\\mathrm{pec}})
        \\implies z_{\\mathrm{obs}} = z_{\\mathrm{cos}} + z_{\\mathrm{pec}}
        + z_{\\mathrm{cos}}\\,z_{\\mathrm{pec}}

    Parameters
    ----------
    z_cosmo : float
        Cosmological (Hubble-flow) redshift :math:`z_{\\mathrm{cos}} > -1`.
    v_pec_kms : float
        Line-of-sight peculiar velocity in :math:`\\mathrm{km\\,s^{-1}}`
        (positive away from the observer). Must satisfy :math:`|v_{\\mathrm{pec}}| < c`
        when ``relativistic=True``, or :math:`v_{\\mathrm{pec}} > -c` when
        ``relativistic=False``.
    relativistic : bool, optional
        If ``True`` (default), compute :math:`z_{\\mathrm{pec}}` with the exact
        special-relativistic Doppler relation. If ``False``, use the linear
        optical approximation :math:`z_{\\mathrm{pec}} = v_{\\mathrm{pec}} / c`.

    Returns
    -------
    float
        Observed redshift :math:`z_{\\mathrm{obs}} > -1`.
    """
    z_c = _validate_redshift(z_cosmo, "z_cosmo")
    use_rel = _validate_bool(relativistic, "relativistic")
    if use_rel:
        z_p = z_from_relativistic_velocity_kms(v_pec_kms)
    else:
        z_p = z_from_optical_velocity_kms(v_pec_kms)
    z_obs = z_c + z_p + z_c * z_p
    if not math.isfinite(z_obs) or z_obs <= -1.0:
        raise ValueError(
            f"Composed redshift from z_cosmo={z_cosmo!r}, v_pec_kms={v_pec_kms!r} "
            "is not a finite redshift z > -1"
        )
    return z_obs


def peculiar_velocity_from_redshifts_kms(
    z_obs: float,
    z_cosmo: float,
    *,
    relativistic: bool = True,
) -> float:
    """Recover line-of-sight peculiar velocity from observed and cosmological redshifts.

    Exact inverse of :func:`compose_cosmological_and_peculiar_z`
    (Davis & Lineweaver 2004, Eq. 11):

    .. math::

        z_{\\mathrm{pec}} = \\frac{z_{\\mathrm{obs}} - z_{\\mathrm{cos}}}{1 + z_{\\mathrm{cos}}}

    Parameters
    ----------
    z_obs : float
        Observed spectroscopic redshift :math:`z_{\\mathrm{obs}} > -1`.
    z_cosmo : float
        Cosmological (Hubble-flow) redshift :math:`z_{\\mathrm{cos}} > -1`.
    relativistic : bool, optional
        If ``True`` (default), convert :math:`z_{\\mathrm{pec}}` to velocity via
        the exact special-relativistic Doppler formula. If ``False``, use the
        optical relation :math:`v_{\\mathrm{pec}} = c\\,z_{\\mathrm{pec}}`.

    Returns
    -------
    float
        Line-of-sight peculiar velocity in :math:`\\mathrm{km\\,s^{-1}}`.
    """
    z_o = _validate_redshift(z_obs, "z_obs")
    z_c = _validate_redshift(z_cosmo, "z_cosmo")
    use_rel = _validate_bool(relativistic, "relativistic")
    z_p = (z_o - z_c) / (1.0 + z_c)
    if not math.isfinite(z_p) or z_p <= -1.0:
        raise ValueError(
            f"Peculiar redshift from z_obs={z_obs!r}, z_cosmo={z_cosmo!r} "
            "is not a finite redshift z > -1"
        )
    if use_rel:
        return relativistic_velocity_from_z_kms(z_p)
    return optical_velocity_from_z_kms(z_p)


def velocity_shift_between_redshifts_kms(z1: float, z2: float) -> float:
    """Compute the rest-frame optical velocity shift from ``z1`` to ``z2``.

    Evaluates the standard spectroscopic rest-frame velocity offset of an
    absorber or companion at :math:`z_2` relative to a systemic redshift
    :math:`z_1` (Hogg 1999; Davis & Lineweaver 2004):

    .. math::

        v_{12} = c\\,\\frac{z_2 - z_1}{1 + z_1}

    Parameters
    ----------
    z1 : float
        Reference (systemic) redshift :math:`z_1 > -1`.
    z2 : float
        Target redshift :math:`z_2 > -1`.

    Returns
    -------
    float
        Rest-frame optical velocity shift :math:`v_{12}` in
        :math:`\\mathrm{km\\,s^{-1}}` (positive when :math:`z_2 > z_1`).
    """
    z_a = _validate_redshift(z1, "z1")
    z_b = _validate_redshift(z2, "z2")
    v_shift = C_KMS * ((z_b - z_a) / (1.0 + z_a))
    if not math.isfinite(v_shift):
        raise ValueError(f"Redshifts z1={z1!r}, z2={z2!r} overflow velocity shift")
    return v_shift


def relativistic_relative_velocity_kms(z1: float, z2: float) -> float:
    """Compute the antisymmetric special-relativistic relative velocity between ``z1`` and ``z2``.

    Evaluates the exact special-relativistic Doppler velocity corresponding to
    :math:`1 + z_{12} = (1 + z_2) / (1 + z_1)` using the explicitly
    antisymmetric, cancellation-free form:

    .. math::

        v_{\\mathrm{rel}}(z_1, z_2)
        = c\\,\\frac{(1 + z_2)^2 - (1 + z_1)^2}{(1 + z_2)^2 + (1 + z_1)^2}
        = c\\,\\frac{(z_2 - z_1)(2 + z_1 + z_2)}{(1 + z_1)^2 + (1 + z_2)^2}

    This satisfies :math:`v_{\\mathrm{rel}}(z_1, z_2) = -v_{\\mathrm{rel}}(z_2, z_1)`
    exactly and reduces to :func:`relativistic_velocity_from_z_kms` when
    :math:`z_1 = 0`.

    Parameters
    ----------
    z1 : float
        First redshift :math:`z_1 > -1`.
    z2 : float
        Second redshift :math:`z_2 > -1`.

    Returns
    -------
    float
        Special-relativistic relative velocity in :math:`\\mathrm{km\\,s^{-1}}`
        with :math:`|v_{\\mathrm{rel}}| < c` (positive when :math:`z_2 > z_1`).
    """
    z_a = _validate_redshift(z1, "z1")
    z_b = _validate_redshift(z2, "z2")
    if z_a == z_b:
        return 0.0
    one_plus_a = 1.0 + z_a
    one_plus_b = 1.0 + z_b
    if max(one_plus_a, one_plus_b) >= _LARGE_ONE_PLUS_Z:
        beta = math.tanh(math.log1p(z_b) - math.log1p(z_a))
    else:
        num = (z_b - z_a) * (2.0 + (z_a + z_b))
        den = one_plus_a * one_plus_a + one_plus_b * one_plus_b
        beta = num / den
    return C_KMS * beta


def gaussian_fwhm_to_sigma(fwhm: float) -> float:
    """Convert Gaussian FWHM to standard deviation :math:`\\sigma`.

    .. math::

        \\sigma = \\frac{\\mathrm{FWHM}}{2\\sqrt{2\\ln 2}}

    Parameters
    ----------
    fwhm : float
        Strictly positive Gaussian full width at half maximum (arbitrary linear
        units, e.g. :math:`\\mathrm{km\\,s^{-1}}` or :math:`\\mathrm{\\AA}`).

    Returns
    -------
    float
        Gaussian standard deviation :math:`\\sigma` in the same units as ``fwhm``.
    """
    w = _validate_positive(fwhm, "fwhm")
    return w / FWHM_PER_SIGMA


def gaussian_sigma_to_fwhm(sigma: float) -> float:
    """Convert Gaussian standard deviation :math:`\\sigma` to FWHM.

    Exact inverse of :func:`gaussian_fwhm_to_sigma`:

    .. math::

        \\mathrm{FWHM} = 2\\sqrt{2\\ln 2}\\,\\sigma

    Parameters
    ----------
    sigma : float
        Strictly positive Gaussian standard deviation (arbitrary linear units).

    Returns
    -------
    float
        Gaussian FWHM in the same units as ``sigma``.
    """
    s = _validate_positive(sigma, "sigma")
    return s * FWHM_PER_SIGMA


def doppler_b_from_fwhm_kms(fwhm_kms: float) -> float:
    """Convert Gaussian FWHM to absorption-line Doppler parameter :math:`b`.

    For a Gaussian optical-depth profile
    :math:`\\tau(v) \\propto \\exp[-(v / b)^2] = \\exp[-v^2 / (2\\sigma^2)]`:

    .. math::

        b = \\sqrt{2}\\,\\sigma = \\frac{\\mathrm{FWHM}}{2\\sqrt{\\ln 2}}

    Parameters
    ----------
    fwhm_kms : float
        Strictly positive Gaussian FWHM in :math:`\\mathrm{km\\,s^{-1}}`.

    Returns
    -------
    float
        Doppler broadening parameter :math:`b` in :math:`\\mathrm{km\\,s^{-1}}`.
    """
    w = _validate_positive(fwhm_kms, "fwhm_kms")
    return w / FWHM_PER_DOPPLER_B


def fwhm_from_doppler_b_kms(b_kms: float) -> float:
    """Convert absorption-line Doppler parameter :math:`b` to Gaussian FWHM.

    Exact inverse of :func:`doppler_b_from_fwhm_kms`:

    .. math::

        \\mathrm{FWHM} = 2\\sqrt{\\ln 2}\\,b

    Parameters
    ----------
    b_kms : float
        Strictly positive Doppler broadening parameter :math:`b` in
        :math:`\\mathrm{km\\,s^{-1}}`.

    Returns
    -------
    float
        Gaussian FWHM in :math:`\\mathrm{km\\,s^{-1}}`.
    """
    b = _validate_positive(b_kms, "b_kms")
    return b * FWHM_PER_DOPPLER_B


def summarize_doppler_velocities(redshift: float) -> DopplerVelocitySummary:
    """Compute a complete FITS WCS-III Doppler velocity summary at ``redshift``.

    Parameters
    ----------
    redshift : float
        Spectroscopic redshift :math:`z > -1`.

    Returns
    -------
    DopplerVelocitySummary
        Frozen summary containing optical, radio, and relativistic velocities,
        dimensionless :math:`\\beta = v_{\\mathrm{rel}} / c`, and Lorentz factor
        :math:`\\gamma`.
    """
    z = _validate_redshift(redshift, "redshift")
    v_opt = optical_velocity_from_z_kms(z)
    v_rad = radio_velocity_from_z_kms(z)
    v_rel = relativistic_velocity_from_z_kms(z)
    beta = v_rel / C_KMS
    one_plus_z = 1.0 + z
    if one_plus_z >= _LARGE_ONE_PLUS_Z:
        gamma = 0.5 * (one_plus_z + 1.0 / one_plus_z)
    else:
        gamma = 1.0 + (z * z) / (2.0 * one_plus_z)
    return DopplerVelocitySummary(
        redshift=z,
        v_opt_kms=v_opt,
        v_rad_kms=v_rad,
        v_rel_kms=v_rel,
        beta=beta,
        lorentz_gamma=gamma,
    )


def summarize_line_width(
    *,
    fwhm_kms: float | None = None,
    sigma_kms: float | None = None,
    doppler_b_kms: float | None = None,
) -> LineWidthSummary:
    """Build a consistent :class:`LineWidthSummary` from any one Gaussian width metric.

    Exactly one of ``fwhm_kms``, ``sigma_kms``, or ``doppler_b_kms`` must be
    provided.

    Parameters
    ----------
    fwhm_kms : float | None, optional
        Gaussian FWHM in :math:`\\mathrm{km\\,s^{-1}}`.
    sigma_kms : float | None, optional
        Gaussian dispersion :math:`\\sigma` in :math:`\\mathrm{km\\,s^{-1}}`.
    doppler_b_kms : float | None, optional
        Absorption-line Doppler parameter :math:`b` in :math:`\\mathrm{km\\,s^{-1}}`.

    Returns
    -------
    LineWidthSummary
        Frozen summary with consistent ``fwhm_kms``, ``sigma_kms``, and
        ``doppler_b_kms``.
    """
    provided = sum(x is not None for x in (fwhm_kms, sigma_kms, doppler_b_kms))
    if provided != 1:
        raise ValueError(
            "Provide exactly one of fwhm_kms, sigma_kms, or doppler_b_kms"
        )
    if fwhm_kms is not None:
        fwhm = _validate_positive(fwhm_kms, "fwhm_kms")
        sigma = gaussian_fwhm_to_sigma(fwhm)
        doppler_b = doppler_b_from_fwhm_kms(fwhm)
    elif sigma_kms is not None:
        sigma = _validate_positive(sigma_kms, "sigma_kms")
        fwhm = gaussian_sigma_to_fwhm(sigma)
        doppler_b = math.sqrt(2.0) * sigma
    else:
        assert doppler_b_kms is not None
        doppler_b = _validate_positive(doppler_b_kms, "doppler_b_kms")
        fwhm = fwhm_from_doppler_b_kms(doppler_b)
        sigma = doppler_b / math.sqrt(2.0)
    return LineWidthSummary(
        fwhm_kms=fwhm,
        sigma_kms=sigma,
        doppler_b_kms=doppler_b,
    )
