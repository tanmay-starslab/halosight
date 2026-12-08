"""Pure-Python strong-lensing time-delay cosmography utilities for HaloSight.

Zero-dependency, offline utilities implementing Refsdal (1964) time-delay
cosmography, Fermat arrival-time surfaces, exact Singular Isothermal Sphere
(SIS) and Schwarzschild point-mass arrival time delays, image positions and
magnifications, and mass-sheet transformation (MST) :math:`H_0` degeneracy
scaling without requiring ``astropy`` or ``scipy``:

- **Time-delay distance** :math:`D_{\\Delta t} = (1 + z_d) D_d D_s / D_{ds}`
  in Mpc (Refsdal 1964; Suyu et al. 2017; Wong et al. 2020).
- **Fermat arrival-time delay** :math:`\\Delta t = (D_{\\Delta t} / c) \\Delta\\phi`
  converting :math:`\\Delta\\phi` from :math:`\\mathrm{arcsec}^2` to
  :math:`\\mathrm{rad}^2` and :math:`D_{\\Delta t} / c` to days.
- **Singular Isothermal Sphere (SIS)** 1D Fermat potential
  :math:`\\phi(\\theta) = \\frac{1}{2}(\\theta - \\beta)^2 - \\theta_E |\\theta|`
  and exact two-image arrival time delay
  :math:`\\Delta\\phi = 2 \\theta_E \\beta` for :math:`0 \\le \\beta < \\theta_E`.
- **Schwarzschild point-mass lens** image positions :math:`\\theta_\\pm`,
  signed magnifications :math:`\\mu_\\pm` (with rationalized cancellation-free
  evaluation for :math:`\\mu_-`), 1D Fermat potential, and cancellation-free
  arrival time delay via :math:`2\\,\\mathrm{asinh}(u / 2)`.
- **Mass-sheet transformation (MST)** degeneracy scaling
  :math:`H_{0,\\mathrm{true}} = \\lambda_{\\mathrm{MST}} H_{0,\\mathrm{model}}`
  (Falco, Gorenstein & Shapiro 1985; Schneider & Sluse 2013).

All physical constants follow CODATA 2018 / SI 2019 and IAU 2012/2015
conventions, matching ``cgs_client.units`` and ``cgs_client.gravitational_lensing``.

References
----------
- Refsdal, S. (1964), MNRAS, 128, 307 (strong-lensing time delays as a
  one-step probe of the Hubble constant :math:`H_0`).
- Falco, E. E., Gorenstein, M. V., & Shapiro, I. I. (1985), ApJ, 289, L1
  (mass-sheet transformation degeneracy in gravitational lensing).
- Schneider, P., Ehlers, J., & Falco, E. E. (1992), *Gravitational Lenses*
  (Springer-Verlag, Berlin; Fermat potential and analytic lens time delays).
- Schneider, P., & Sluse, D. (2013), A&A, 559, A37 (source-position and
  mass-sheet transformations in time-delay cosmography).
- Treu, T., & Marshall, P. J. (2016), A&ARv, 24, 11 (time-delay cosmography
  review).
- Suyu, S. H., et al. (2017), MNRAS, 468, 2590 (H0LiCOW I: time-delay
  distance framework).
- Wong, K. C., et al. (2020), MNRAS, 498, 1420 (H0LiCOW XIII: a 2.4%
  measurement of :math:`H_0` from six strongly lensed quasars).
"""

from __future__ import annotations

import math
from dataclasses import dataclass
from typing import Any

__all__ = [
    "ARCSEC_PER_RAD",
    "AU_CM",
    "C_CM_S",
    "MPC_CM",
    "PC_CM",
    "RAD_PER_ARCSEC",
    "SECONDS_PER_DAY",
    "PointMassLensingSummary",
    "SISTimeDelaySummary",
    "mass_sheet_transformed_h0",
    "point_mass_fermat_potential_arcsec2",
    "point_mass_image_positions_arcsec",
    "point_mass_lensing_summary",
    "point_mass_magnifications",
    "point_mass_time_delay_days",
    "sis_fermat_potential_arcsec2",
    "sis_two_image_summary",
    "sis_two_image_time_delay_days",
    "time_delay_days_from_fermat",
    "time_delay_distance_mpc",
]

#: Exact speed of light in vacuum [cm s^-1] (SI 2019 / CODATA 2018).
C_CM_S: float = 2.997_924_58e10

#: Exact astronomical unit [cm] (IAU 2012 Resolution B2).
AU_CM: float = 1.495_978_707e13

#: Parsec [cm] defined as (648000 / pi) au (IAU 2015 Resolution B2).
PC_CM: float = (648_000.0 / math.pi) * AU_CM

#: Megaparsec [cm] (10^6 pc).
MPC_CM: float = 1.0e6 * PC_CM

#: Exact SI seconds per Julian day (24 * 3600 s).
SECONDS_PER_DAY: float = 86_400.0

#: Arcseconds per radian (180 * 3600 / pi).
ARCSEC_PER_RAD: float = (180.0 * 3600.0) / math.pi

#: Radians per arcsecond (pi / (180 * 3600)).
RAD_PER_ARCSEC: float = math.pi / (180.0 * 3600.0)


@dataclass(frozen=True)
class SISTimeDelaySummary:
    """Complete two-image arrival-time summary for a Singular Isothermal Sphere lens.

    Attributes
    ----------
    theta_plus_arcsec : float
        Leading image position :math:`\\theta_+ = \\theta_E + \\beta > 0`
        [arcsec] (Fermat potential minimum, arrives first).
    theta_minus_arcsec : float
        Trailing image position :math:`\\theta_- = \\beta - \\theta_E < 0`
        [arcsec] (Fermat potential saddle point, arrives later).
    phi_plus_arcsec2 : float
        Fermat potential :math:`\\phi(\\theta_+)` [:math:`\\mathrm{arcsec}^2`].
    phi_minus_arcsec2 : float
        Fermat potential :math:`\\phi(\\theta_-)` [:math:`\\mathrm{arcsec}^2`].
    delta_fermat_arcsec2 : float
        Fermat potential difference
        :math:`\\Delta\\phi = \\phi(\\theta_-) - \\phi(\\theta_+) = 2 \\theta_E \\beta`
        [:math:`\\mathrm{arcsec}^2`].
    time_delay_days : float
        Arrival time delay :math:`\\Delta t = t(\\theta_-) - t(\\theta_+) \\ge 0`
        [days].
    """

    theta_plus_arcsec: float
    theta_minus_arcsec: float
    phi_plus_arcsec2: float
    phi_minus_arcsec2: float
    delta_fermat_arcsec2: float
    time_delay_days: float


@dataclass(frozen=True)
class PointMassLensingSummary:
    """Complete two-image strong-lensing summary for a Schwarzschild point-mass lens.

    Attributes
    ----------
    theta_plus_arcsec : float
        Primary (positive-parity) image position :math:`\\theta_+ > 0` [arcsec].
    theta_minus_arcsec : float
        Secondary (negative-parity) image position :math:`\\theta_- < 0` [arcsec].
    mu_plus : float
        Signed magnification :math:`\\mu_+ > 1` of the primary image.
    mu_minus : float
        Signed magnification :math:`\\mu_- < 0` of the secondary image.
    total_magnification : float
        Total unsigned magnification :math:`|\\mu_+| + |\\mu_-| = \\mu_+ - \\mu_-`.
    delta_fermat_arcsec2 : float
        Fermat potential difference
        :math:`\\Delta\\phi = \\phi(\\theta_-) - \\phi(\\theta_+) > 0`
        [:math:`\\mathrm{arcsec}^2`].
    time_delay_days : float
        Arrival time delay :math:`\\Delta t = t(\\theta_-) - t(\\theta_+) > 0`
        [days].
    """

    theta_plus_arcsec: float
    theta_minus_arcsec: float
    mu_plus: float
    mu_minus: float
    total_magnification: float
    delta_fermat_arcsec2: float
    time_delay_days: float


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


def time_delay_distance_mpc(
    z_lens: float,
    d_d_mpc: float,
    d_s_mpc: float,
    d_ds_mpc: float,
) -> float:
    """Refsdal (1964) strong-lensing time-delay distance :math:`D_{\\Delta t}`.

    Computes

    .. math::
        D_{\\Delta t} = (1 + z_d) \\frac{D_d D_s}{D_{ds}} \\quad [\\mathrm{Mpc}],

    where :math:`z_d` is the deflector (lens) redshift and :math:`D_d`,
    :math:`D_s`, and :math:`D_{ds}` are the angular-diameter distances from
    observer to lens, observer to source, and lens to source, respectively.
    Because each angular-diameter distance scales as :math:`H_0^{-1}`,
    :math:`D_{\\Delta t} \\propto H_0^{-1}` directly anchors the Hubble
    constant independently of the local distance ladder (Refsdal 1964;
    Suyu et al. 2017; Wong et al. 2020).

    Parameters
    ----------
    z_lens : float
        Lens (deflector) redshift :math:`z_d \\ge 0`.
    d_d_mpc : float
        Observer-to-lens angular-diameter distance :math:`D_d > 0` [Mpc].
    d_s_mpc : float
        Observer-to-source angular-diameter distance :math:`D_s > 0` [Mpc].
    d_ds_mpc : float
        Lens-to-source angular-diameter distance :math:`D_{ds} > 0` [Mpc].

    Returns
    -------
    float
        Time-delay distance :math:`D_{\\Delta t}` [Mpc].

    Raises
    ------
    ValueError
        If ``z_lens < 0``, any distance is non-positive, or any input is
        boolean, non-numeric, NaN, or infinite.
    """
    z_d = _validate_non_negative(z_lens, "z_lens")
    d_d = _validate_positive(d_d_mpc, "d_d_mpc")
    d_s = _validate_positive(d_s_mpc, "d_s_mpc")
    d_ds = _validate_positive(d_ds_mpc, "d_ds_mpc")
    return (1.0 + z_d) * (d_d * d_s / d_ds)


def time_delay_days_from_fermat(
    d_dt_mpc: float,
    delta_fermat_arcsec2: float,
) -> float:
    """Convert a Fermat potential difference to an arrival time delay in days.

    Computes the exact Refsdal (1964) / Schneider, Ehlers & Falco (1992)
    arrival time delay

    .. math::
        \\Delta t = \\frac{D_{\\Delta t}}{c} \\Delta\\phi,

    converting :math:`\\Delta\\phi` from :math:`\\mathrm{arcsec}^2` to
    :math:`\\mathrm{rad}^2` via :math:`(\\pi / 648000)^2` and
    :math:`D_{\\Delta t} / c` from seconds to days via ``SECONDS_PER_DAY``.
    For :math:`D_{\\Delta t} = 1000\\,\\mathrm{Mpc}` and
    :math:`\\Delta\\phi = 1\\,\\mathrm{arcsec}^2`,
    :math:`\\Delta t \\approx 28.00\\,\\mathrm{days}`.

    Parameters
    ----------
    d_dt_mpc : float
        Time-delay distance :math:`D_{\\Delta t} > 0` [Mpc].
    delta_fermat_arcsec2 : float
        Fermat potential difference :math:`\\Delta\\phi` [:math:`\\mathrm{arcsec}^2`].
        May be positive, zero, or negative depending on image ordering.

    Returns
    -------
    float
        Arrival time delay :math:`\\Delta t` [days].

    Raises
    ------
    ValueError
        If ``d_dt_mpc <= 0`` or either input is boolean, non-numeric, NaN,
        or infinite.
    """
    d_dt = _validate_positive(d_dt_mpc, "d_dt_mpc")
    delta_phi = _require_finite_float(delta_fermat_arcsec2, "delta_fermat_arcsec2")
    delta_phi_rad2 = delta_phi * (RAD_PER_ARCSEC * RAD_PER_ARCSEC)
    d_dt_over_c_days = (d_dt * MPC_CM) / (C_CM_S * SECONDS_PER_DAY)
    return d_dt_over_c_days * delta_phi_rad2


def sis_fermat_potential_arcsec2(
    theta_arcsec: float,
    beta_arcsec: float,
    theta_e_arcsec: float,
) -> float:
    """Singular Isothermal Sphere (SIS) 1D Fermat potential :math:`\\phi(\\theta)`.

    Computes

    .. math::
        \\phi(\\theta) = \\frac{1}{2}(\\theta - \\beta)^2 - \\theta_E |\\theta|
        \\quad [\\mathrm{arcsec}^2],

    where the first term is the geometric path-length delay and
    :math:`\\psi(\\theta) = \\theta_E |\\theta|` is the SIS lensing deflection
    potential (Shapiro delay; Schneider, Ehlers & Falco 1992; Treu & Marshall
    2016).

    Parameters
    ----------
    theta_arcsec : float
        Signed image angular position :math:`\\theta` [arcsec].
    beta_arcsec : float
        Signed source angular position :math:`\\beta` [arcsec].
    theta_e_arcsec : float
        SIS Einstein radius :math:`\\theta_E > 0` [arcsec].

    Returns
    -------
    float
        Fermat potential :math:`\\phi(\\theta)` [:math:`\\mathrm{arcsec}^2`].

    Raises
    ------
    ValueError
        If ``theta_e_arcsec <= 0`` or any input is boolean, non-numeric, NaN,
        or infinite.
    """
    theta = _require_finite_float(theta_arcsec, "theta_arcsec")
    beta = _require_finite_float(beta_arcsec, "beta_arcsec")
    theta_e = _validate_positive(theta_e_arcsec, "theta_e_arcsec")
    diff = theta - beta
    return 0.5 * diff * diff - theta_e * abs(theta)


def sis_two_image_time_delay_days(
    d_dt_mpc: float,
    beta_arcsec: float,
    theta_e_arcsec: float,
) -> float:
    """Exact two-image arrival time delay for a Singular Isothermal Sphere lens.

    For an SIS lens with source impact parameter :math:`0 \\le \\beta < \\theta_E`,
    two images form at :math:`\\theta_+ = \\theta_E + \\beta` (leading minimum)
    and :math:`\\theta_- = \\beta - \\theta_E` (trailing saddle point). Their
    exact Fermat potential difference is

    .. math::
        \\Delta\\phi = \\phi(\\theta_-) - \\phi(\\theta_+) = 2 \\theta_E \\beta
        = \\frac{1}{2}\\left(\\theta_+^2 - \\theta_-^2\\right) \\ge 0,

    yielding arrival time delay :math:`\\Delta t = (D_{\\Delta t}/c)\\Delta\\phi`
    in days (Schneider, Ehlers & Falco 1992; Treu & Marshall 2016). At
    :math:`\\beta = 0` (Einstein ring), :math:`\\Delta t = 0` identically.

    Parameters
    ----------
    d_dt_mpc : float
        Time-delay distance :math:`D_{\\Delta t} > 0` [Mpc].
    beta_arcsec : float
        Source impact parameter :math:`0 \\le \\beta < \\theta_E` [arcsec].
    theta_e_arcsec : float
        SIS Einstein radius :math:`\\theta_E > 0` [arcsec].

    Returns
    -------
    float
        Arrival time delay :math:`\\Delta t = t(\\theta_-) - t(\\theta_+) \\ge 0`
        [days].

    Raises
    ------
    ValueError
        If ``d_dt_mpc <= 0``, ``theta_e_arcsec <= 0``,
        ``beta_arcsec < 0``, ``beta_arcsec >= theta_e_arcsec`` (single-image
        regime), or any input is boolean, non-numeric, NaN, or infinite.
    """
    d_dt = _validate_positive(d_dt_mpc, "d_dt_mpc")
    beta = _validate_non_negative(beta_arcsec, "beta_arcsec")
    theta_e = _validate_positive(theta_e_arcsec, "theta_e_arcsec")
    if beta >= theta_e:
        raise ValueError(
            "beta_arcsec must be strictly less than theta_e_arcsec for the "
            f"SIS two-image regime, got beta_arcsec={beta_arcsec!r}, "
            f"theta_e_arcsec={theta_e_arcsec!r}"
        )
    delta_fermat = 2.0 * theta_e * beta
    return time_delay_days_from_fermat(d_dt, delta_fermat)


def sis_two_image_summary(
    d_dt_mpc: float,
    beta_arcsec: float,
    theta_e_arcsec: float,
) -> SISTimeDelaySummary:
    """Compute a complete frozen summary of an SIS two-image lensing system.

    Parameters
    ----------
    d_dt_mpc : float
        Time-delay distance :math:`D_{\\Delta t} > 0` [Mpc].
    beta_arcsec : float
        Source impact parameter :math:`0 \\le \\beta < \\theta_E` [arcsec].
    theta_e_arcsec : float
        SIS Einstein radius :math:`\\theta_E > 0` [arcsec].

    Returns
    -------
    SISTimeDelaySummary
        Frozen dataclass containing image positions, Fermat potentials,
        :math:`\\Delta\\phi`, and arrival time delay in days.
    """
    d_dt = _validate_positive(d_dt_mpc, "d_dt_mpc")
    beta = _validate_non_negative(beta_arcsec, "beta_arcsec")
    theta_e = _validate_positive(theta_e_arcsec, "theta_e_arcsec")
    if beta >= theta_e:
        raise ValueError(
            "beta_arcsec must be strictly less than theta_e_arcsec for the "
            f"SIS two-image regime, got beta_arcsec={beta_arcsec!r}, "
            f"theta_e_arcsec={theta_e_arcsec!r}"
        )
    theta_plus = theta_e + beta
    theta_minus = beta - theta_e
    phi_plus = sis_fermat_potential_arcsec2(theta_plus, beta, theta_e)
    phi_minus = sis_fermat_potential_arcsec2(theta_minus, beta, theta_e)
    delta_fermat = 2.0 * theta_e * beta
    dt_days = time_delay_days_from_fermat(d_dt, delta_fermat)
    return SISTimeDelaySummary(
        theta_plus_arcsec=theta_plus,
        theta_minus_arcsec=theta_minus,
        phi_plus_arcsec2=phi_plus,
        phi_minus_arcsec2=phi_minus,
        delta_fermat_arcsec2=delta_fermat,
        time_delay_days=dt_days,
    )


def point_mass_image_positions_arcsec(
    beta_arcsec: float,
    theta_e_arcsec: float,
) -> tuple[float, float]:
    """Exact image positions :math:`(\\theta_+, \\theta_-)` for a point-mass lens.

    Solves the Schwarzschild point-mass lens equation
    :math:`\\theta^2 - \\beta\\theta - \\theta_E^2 = 0`:

    .. math::
        \\theta_\\pm = \\frac{1}{2}\\left(\\beta \\pm \\sqrt{\\beta^2 + 4\\theta_E^2}\\right),

    satisfying Vieta's identities :math:`\\theta_+ \\theta_- = -\\theta_E^2` and
    :math:`\\theta_+ + \\theta_- = \\beta` (Schneider, Ehlers & Falco 1992).
    Uses ``math.hypot`` and Vieta's product formula to avoid overflow and
    catastrophic cancellation when :math:`|\\beta| \\gg \\theta_E`.

    Parameters
    ----------
    beta_arcsec : float
        Signed source angular position :math:`\\beta` [arcsec].
    theta_e_arcsec : float
        Point-mass Einstein radius :math:`\\theta_E > 0` [arcsec].

    Returns
    -------
    tuple[float, float]
        ``(theta_plus_arcsec, theta_minus_arcsec)`` with
        :math:`\\theta_+ > 0` and :math:`\\theta_- < 0`.

    Raises
    ------
    ValueError
        If ``theta_e_arcsec <= 0`` or either input is boolean, non-numeric,
        NaN, or infinite.
    """
    beta = _require_finite_float(beta_arcsec, "beta_arcsec")
    theta_e = _validate_positive(theta_e_arcsec, "theta_e_arcsec")
    disc = math.hypot(beta, 2.0 * theta_e)
    if beta >= 0.0:
        theta_plus = 0.5 * (beta + disc)
        theta_minus = -(theta_e * theta_e) / theta_plus
    else:
        theta_minus = 0.5 * (beta - disc)
        theta_plus = -(theta_e * theta_e) / theta_minus
    return (theta_plus, theta_minus)


def point_mass_magnifications(
    beta_arcsec: float,
    theta_e_arcsec: float,
) -> tuple[float, float]:
    """Exact signed magnifications :math:`(\\mu_+, \\mu_-)` for a point-mass lens.

    With dimensionless source impact parameter :math:`u = \\beta / \\theta_E > 0`,
    the two images have signed magnifications

    .. math::
        \\mu_\\pm = \\frac{1}{2} \\pm \\frac{u^2 + 2}{2 u \\sqrt{u^2 + 4}},

    satisfying :math:`\\mu_+ + \\mu_- = 1` and total unsigned magnification
    :math:`|\\mu_+| + |\\mu_-| = (u^2 + 2) / (u \\sqrt{u^2 + 4})`
    (Schneider, Ehlers & Falco 1992). The minor-image magnification
    :math:`\\mu_- < 0` is evaluated using the algebraically rationalized form

    .. math::
        \\mu_- = \\frac{-2}{u\\sqrt{u^2 + 4}\\left(u\\sqrt{u^2 + 4} + u^2 + 2\\right)}

    to avoid catastrophic cancellation at large :math:`u \\gg 1`.

    Parameters
    ----------
    beta_arcsec : float
        Strictly positive source impact parameter :math:`\\beta > 0` [arcsec].
    theta_e_arcsec : float
        Point-mass Einstein radius :math:`\\theta_E > 0` [arcsec].

    Returns
    -------
    tuple[float, float]
        ``(mu_plus, mu_minus)`` with :math:`\\mu_+ > 1` and :math:`\\mu_- < 0`.

    Raises
    ------
    ValueError
        If ``beta_arcsec <= 0`` (divergent Einstein-ring magnification at
        :math:`\\beta = 0`), ``theta_e_arcsec <= 0``, or either input is
        boolean, non-numeric, NaN, or infinite.
    """
    beta = _validate_positive(beta_arcsec, "beta_arcsec")
    theta_e = _validate_positive(theta_e_arcsec, "theta_e_arcsec")
    u = beta / theta_e
    u_sqrt = u * math.hypot(u, 2.0)
    mu_minus = -2.0 / (u_sqrt * (u_sqrt + u * u + 2.0))
    mu_plus = 1.0 - mu_minus
    return (mu_plus, mu_minus)


def point_mass_fermat_potential_arcsec2(
    theta_arcsec: float,
    beta_arcsec: float,
    theta_e_arcsec: float,
) -> float:
    """Schwarzschild point-mass 1D Fermat potential :math:`\\phi(\\theta)`.

    Computes (up to an image-independent additive constant)

    .. math::
        \\phi(\\theta) = \\frac{1}{2}(\\theta - \\beta)^2
        - \\theta_E^2 \\ln\\!\\left(\\frac{|\\theta|}{\\theta_E}\\right)
        \\quad [\\mathrm{arcsec}^2],

    where :math:`\\psi(\\theta) = \\theta_E^2 \\ln(|\\theta|/\\theta_E)` is
    the point-mass lensing potential (Schneider, Ehlers & Falco 1992).

    Parameters
    ----------
    theta_arcsec : float
        Non-zero signed image angular position :math:`\\theta \\ne 0` [arcsec].
    beta_arcsec : float
        Signed source angular position :math:`\\beta` [arcsec].
    theta_e_arcsec : float
        Point-mass Einstein radius :math:`\\theta_E > 0` [arcsec].

    Returns
    -------
    float
        Fermat potential :math:`\\phi(\\theta)` [:math:`\\mathrm{arcsec}^2`].

    Raises
    ------
    ValueError
        If ``theta_arcsec == 0`` (logarithmic potential singularity),
        ``theta_e_arcsec <= 0``, or any input is boolean, non-numeric, NaN,
        or infinite.
    """
    theta = _require_finite_float(theta_arcsec, "theta_arcsec")
    if theta == 0.0:
        raise ValueError("theta_arcsec must be non-zero for a point-mass Fermat potential")
    beta = _require_finite_float(beta_arcsec, "beta_arcsec")
    theta_e = _validate_positive(theta_e_arcsec, "theta_e_arcsec")
    diff = theta - beta
    return 0.5 * diff * diff - (theta_e * theta_e) * math.log(abs(theta) / theta_e)


def _point_mass_delta_fermat_arcsec2(beta: float, theta_e: float) -> float:
    u = beta / theta_e
    geom_term = 0.5 * u * math.hypot(u, 2.0)
    shapiro_term = 2.0 * math.asinh(0.5 * u)
    return (theta_e * theta_e) * (geom_term + shapiro_term)


def point_mass_time_delay_days(
    d_dt_mpc: float,
    beta_arcsec: float,
    theta_e_arcsec: float,
) -> float:
    """Exact arrival time delay between the two images of a point-mass lens.

    With :math:`u = \\beta / \\theta_E \\ge 0`, the Fermat potential difference
    between the trailing secondary image :math:`\\theta_-` and the leading
    primary image :math:`\\theta_+` is

    .. math::
        \\Delta\\phi = \\phi(\\theta_-) - \\phi(\\theta_+)
        = \\theta_E^2 \\left[
            \\frac{u\\sqrt{u^2 + 4}}{2}
            + \\ln\\!\\left(\\frac{\\sqrt{u^2 + 4} + u}{\\sqrt{u^2 + 4} - u}\\right)
        \\right],

    where the logarithmic Shapiro term is evaluated via the exact,
    cancellation-free identity

    .. math::
        \\ln\\!\\left(\\frac{\\sqrt{u^2 + 4} + u}{\\sqrt{u^2 + 4} - u}\\right)
        = 2\\,\\mathrm{asinh}\\!\\left(\\frac{u}{2}\\right)

    (Schneider, Ehlers & Falco 1992). At :math:`\\beta = 0` (Einstein ring),
    :math:`\\Delta t = 0` identically.

    Parameters
    ----------
    d_dt_mpc : float
        Time-delay distance :math:`D_{\\Delta t} > 0` [Mpc].
    beta_arcsec : float
        Non-negative source impact parameter :math:`\\beta \\ge 0` [arcsec].
    theta_e_arcsec : float
        Point-mass Einstein radius :math:`\\theta_E > 0` [arcsec].

    Returns
    -------
    float
        Arrival time delay :math:`\\Delta t = t(\\theta_-) - t(\\theta_+) \\ge 0`
        [days].

    Raises
    ------
    ValueError
        If ``d_dt_mpc <= 0``, ``beta_arcsec < 0``, ``theta_e_arcsec <= 0``, or
        any input is boolean, non-numeric, NaN, or infinite.
    """
    d_dt = _validate_positive(d_dt_mpc, "d_dt_mpc")
    beta = _validate_non_negative(beta_arcsec, "beta_arcsec")
    theta_e = _validate_positive(theta_e_arcsec, "theta_e_arcsec")
    delta_fermat = _point_mass_delta_fermat_arcsec2(beta, theta_e)
    return time_delay_days_from_fermat(d_dt, delta_fermat)


def point_mass_lensing_summary(
    d_dt_mpc: float,
    beta_arcsec: float,
    theta_e_arcsec: float,
) -> PointMassLensingSummary:
    """Compute a complete frozen summary of a Schwarzschild point-mass lens.

    Parameters
    ----------
    d_dt_mpc : float
        Time-delay distance :math:`D_{\\Delta t} > 0` [Mpc].
    beta_arcsec : float
        Strictly positive source impact parameter :math:`\\beta > 0` [arcsec]
        (required for finite point-mass magnifications).
    theta_e_arcsec : float
        Point-mass Einstein radius :math:`\\theta_E > 0` [arcsec].

    Returns
    -------
    PointMassLensingSummary
        Frozen dataclass containing image positions, signed and total
        magnifications, :math:`\\Delta\\phi`, and arrival time delay in days.
    """
    d_dt = _validate_positive(d_dt_mpc, "d_dt_mpc")
    beta = _validate_positive(beta_arcsec, "beta_arcsec")
    theta_e = _validate_positive(theta_e_arcsec, "theta_e_arcsec")
    theta_plus, theta_minus = point_mass_image_positions_arcsec(beta, theta_e)
    mu_plus, mu_minus = point_mass_magnifications(beta, theta_e)
    delta_fermat = _point_mass_delta_fermat_arcsec2(beta, theta_e)
    dt_days = time_delay_days_from_fermat(d_dt, delta_fermat)
    return PointMassLensingSummary(
        theta_plus_arcsec=theta_plus,
        theta_minus_arcsec=theta_minus,
        mu_plus=mu_plus,
        mu_minus=mu_minus,
        total_magnification=abs(mu_plus) + abs(mu_minus),
        delta_fermat_arcsec2=delta_fermat,
        time_delay_days=dt_days,
    )


def mass_sheet_transformed_h0(
    h0_model_kms_mpc: float,
    lambda_mst: float,
) -> float:
    """Apply the mass-sheet transformation (MST) degeneracy scaling to :math:`H_0`.

    Under the mass-sheet transformation
    :math:`\\kappa_\\lambda(\\theta) = \\lambda_{\\mathrm{MST}} \\kappa(\\theta) + (1 - \\lambda_{\\mathrm{MST}})`
    and source rescaling :math:`\\beta_\\lambda = \\lambda_{\\mathrm{MST}} \\beta`,
    all dimensionless imaging observables remain invariant while the predicted
    time delay scales as :math:`\\Delta t_\\lambda = \\lambda_{\\mathrm{MST}} \\Delta t_{\\mathrm{model}}`
    and the inferred Hubble constant scales identically:

    .. math::
        H_{0,\\mathrm{true}} = \\lambda_{\\mathrm{MST}} H_{0,\\mathrm{model}}
        \\quad [\\mathrm{km\\,s^{-1}\\,Mpc^{-1}}]

    (Falco, Gorenstein & Shapiro 1985; Schneider & Sluse 2013; Treu & Marshall
    2016; Wong et al. 2020).

    Parameters
    ----------
    h0_model_kms_mpc : float
        Model-inferred Hubble constant :math:`H_{0,\\mathrm{model}} > 0`
        [:math:`\\mathrm{km\\,s^{-1}\\,Mpc^{-1}}`].
    lambda_mst : float
        Mass-sheet transformation factor :math:`\\lambda_{\\mathrm{MST}} > 0`
        (dimensionless; :math:`\\lambda_{\\mathrm{MST}} = 1` corresponds to
        no external mass sheet).

    Returns
    -------
    float
        Mass-sheet-transformed Hubble constant :math:`H_{0,\\mathrm{true}}`
        [:math:`\\mathrm{km\\,s^{-1}\\,Mpc^{-1}}`].

    Raises
    ------
    ValueError
        If ``h0_model_kms_mpc <= 0``, ``lambda_mst <= 0``, or either input is
        boolean, non-numeric, NaN, or infinite.
    """
    h0_model = _validate_positive(h0_model_kms_mpc, "h0_model_kms_mpc")
    lam = _validate_positive(lambda_mst, "lambda_mst")
    return lam * h0_model
