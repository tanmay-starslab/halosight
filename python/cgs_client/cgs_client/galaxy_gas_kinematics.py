"""Pure-Python IFU galaxy gas kinematics utilities.

Zero-dependency, offline utilities for integral-field unit (IFU) emission-line
kinematics of star-forming galaxies across cosmic time, covering Hubble (1926)
oblate-spheroid inclination estimation, line-of-sight rotation velocity
deprojection, quadrature instrumental/beam-smearing dispersion correction,
rotational support (:math:`v_{\\mathrm{rot}} / \\sigma_0`) classification,
Burkert et al. (2010) asymmetric-drift circular velocity correction for
pressure-supported turbulent exponential disks, Übler et al. (2019) KMOS3D
redshift evolution of ionized-gas intrinsic velocity dispersion, and
hydrostatic thick-disk scale-height aspect ratios without requiring
``astropy`` or ``scipy``.

References
----------
- Hubble, E. P. (1926), ApJ, 64, 321 (oblate-spheroid inclination from
  projected axis ratio :math:`q = b/a` and intrinsic thickness :math:`q_0`).
- Burkert, A., et al. (2010), ApJ, 725, 2324 (Eq. 11: asymmetric-drift
  correction for turbulent, pressure-supported exponential gas disks).
- Wisnioski, E., et al. (2015), ApJ, 799, 209 (KMOS3D survey: rotational
  support :math:`v/\\sigma_0`, disk fraction, and turbulent disk thickness).
- Genzel, R., et al. (2017), Nature, 543, 397 (strongly baryon-dominated
  high-redshift rotation curves and asymmetric-drift corrections).
- Förster Schreiber, N. M., et al. (2018), ApJS, 238, 21 (SINS/zC-SINF AO
  survey: IFU gas kinematics, beam smearing, and kinematic classification).
- Übler, H., et al. (2019), ApJ, 880, 48 (Eq. 1: KMOS3D redshift evolution of
  ionized-gas intrinsic velocity dispersion
  :math:`\\sigma_0(z) = 23.3 + 9.8\\,z\\,\\mathrm{km\\,s^{-1}}`).
"""

from __future__ import annotations

import math
from dataclasses import dataclass
from typing import Any

__all__ = [
    "DEFAULT_INTRINSIC_Q0",
    "ROTATION_DOMINATED_THRESHOLD",
    "TURBULENT_DISK_THRESHOLD",
    "UBLER19_IONIZED_INTERCEPT_KMS",
    "UBLER19_IONIZED_SLOPE_KMS",
    "GalaxyKinematicsSummary",
    "burkert10_asymmetric_drift_vc_kms",
    "deproject_rotation_velocity_kms",
    "inclination_from_axis_ratio_deg",
    "rotational_support_v_over_sigma",
    "summarize_galaxy_gas_kinematics",
    "turbulent_disk_aspect_ratio",
    "ubler19_ionized_sigma0_kms",
    "velocity_dispersion_beam_smearing_corrected_kms",
]

#: Default intrinsic oblate-spheroid thickness q_0 = c/a for star-forming disks
#: (e.g., Förster Schreiber et al. 2018; Übler et al. 2019).
DEFAULT_INTRINSIC_Q0: float = 0.20

#: Threshold v_rot / sigma_0 >= 3.0 separating rotation-dominated disks from
#: turbulent disks (e.g., Förster Schreiber et al. 2018; Wisnioski et al. 2015).
ROTATION_DOMINATED_THRESHOLD: float = 3.0

#: Threshold v_rot / sigma_0 >= 1.0 separating turbulent disks from
#: dispersion-dominated systems (e.g., Wisnioski et al. 2015).
TURBULENT_DISK_THRESHOLD: float = 1.0

#: Übler et al. (2019, ApJ 880, 48, Eq. 1) z = 0 ionized-gas dispersion
#: intercept [km s^-1].
UBLER19_IONIZED_INTERCEPT_KMS: float = 23.3

#: Übler et al. (2019, ApJ 880, 48, Eq. 1) ionized-gas dispersion redshift
#: slope [km s^-1 per unit redshift].
UBLER19_IONIZED_SLOPE_KMS: float = 9.8


@dataclass(frozen=True)
class GalaxyKinematicsSummary:
    """End-to-end IFU gas kinematic summary for a star-forming galaxy.

    Attributes
    ----------
    inclination_deg : float
        Disk inclination angle :math:`i` in degrees from Hubble (1926).
    v_rot_kms : float
        Inclination-deprojected rotation velocity :math:`v_{\\mathrm{rot}}`
        in :math:`\\mathrm{km\\,s^{-1}}`.
    sigma_int_kms : float
        Intrinsic gas velocity dispersion :math:`\\sigma_0` after quadrature
        instrumental/beam-smearing subtraction in :math:`\\mathrm{km\\,s^{-1}}`.
    v_over_sigma : float
        Rotational support ratio :math:`v_{\\mathrm{rot}} / \\sigma_0`.
    kinematic_class : str
        Kinematic regime: ``"rotation_dominated"``, ``"turbulent_disk"``, or
        ``"dispersion_dominated"``.
    v_circ_kms : float
        Burkert et al. (2010) asymmetric-drift corrected circular velocity
        :math:`v_c(r)` in :math:`\\mathrm{km\\,s^{-1}}`.
    disk_aspect_ratio : float
        Hydrostatic thick-disk scale-height ratio :math:`h_z / R = \\sigma_0 / v_{\\mathrm{rot}}`.
    expected_sigma0_kms : float | None
        Übler et al. (2019) redshift-expected ionized-gas dispersion
        :math:`\\sigma_0(z)` in :math:`\\mathrm{km\\,s^{-1}}`, or ``None`` if
        no redshift was supplied.
    """

    inclination_deg: float
    v_rot_kms: float
    sigma_int_kms: float
    v_over_sigma: float
    kinematic_class: str
    v_circ_kms: float
    disk_aspect_ratio: float
    expected_sigma0_kms: float | None = None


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
        raise ValueError(f"{name} must be strictly positive, got {out!r}")
    return out


def _validate_non_negative(value: float, name: str) -> float:
    out = _require_finite_float(value, name)
    if out < 0.0:
        raise ValueError(f"{name} must be non-negative, got {out!r}")
    return out


def deproject_rotation_velocity_kms(v_obs_kms: float, inclination_deg: float) -> float:
    """Deproject observed line-of-sight rotation velocity for disk inclination.

    Computes the intrinsic azimuthal rotation velocity:

    .. math::

        v_{\\mathrm{rot}} = \\frac{v_{\\mathrm{obs}}}{\\sin i}

    Parameters
    ----------
    v_obs_kms : float
        Observed line-of-sight rotation velocity amplitude
        :math:`v_{\\mathrm{obs}}` in :math:`\\mathrm{km\\,s^{-1}}` (must be
        finite and non-negative).
    inclination_deg : float
        Disk inclination angle :math:`i` in degrees, with
        :math:`0 < i \\le 90` (``90`` is edge-on; ``0`` is face-on and
        uninvertible).

    Returns
    -------
    float
        Inclination-corrected rotation velocity :math:`v_{\\mathrm{rot}}` in
        :math:`\\mathrm{km\\,s^{-1}}`. At ``inclination_deg == 90.0``, returns
        ``float(v_obs_kms)`` exactly.

    Raises
    ------
    ValueError
        If ``v_obs_kms < 0``, ``inclination_deg`` is outside ``(0, 90]``, or
        either argument is non-finite or boolean.
    """
    v_obs = _validate_non_negative(v_obs_kms, "v_obs_kms")
    inc = _require_finite_float(inclination_deg, "inclination_deg")
    if inc <= 0.0 or inc > 90.0:
        raise ValueError(f"inclination_deg must be in the interval (0, 90], got {inc!r}")
    if inc == 90.0:
        return v_obs
    return v_obs / math.sin(math.radians(inc))


def inclination_from_axis_ratio_deg(
    axis_ratio_q: float,
    *,
    intrinsic_q0: float = DEFAULT_INTRINSIC_Q0,
) -> float:
    """Estimate disk inclination from projected axis ratio using Hubble (1926).

    For an oblate spheroid of intrinsic thickness :math:`q_0 = c/a` and
    projected minor-to-major axis ratio :math:`q = b/a`:

    .. math::

        \\cos^2 i = \\frac{q^2 - q_0^2}{1 - q_0^2}

    Systems with :math:`q \\le q_0` are clamped to edge-on
    (:math:`i = 90^\\circ`), and circular projections :math:`q = 1` yield
    face-on (:math:`i = 0^\\circ`).

    Parameters
    ----------
    axis_ratio_q : float
        Projected minor-to-major axis ratio :math:`q = b/a`, with
        :math:`0 < q \\le 1`.
    intrinsic_q0 : float, optional
        Intrinsic oblate-spheroid thickness :math:`q_0 = c/a`, with
        :math:`0 \\le q_0 < 1` (default ``0.20``; Förster Schreiber et al.
        2018; Übler et al. 2019).

    Returns
    -------
    float
        Inclination angle :math:`i` in degrees in ``[0.0, 90.0]``.

    Raises
    ------
    ValueError
        If ``axis_ratio_q`` is outside ``(0, 1]``, ``intrinsic_q0`` is outside
        ``[0, 1)``, or either input is non-finite or boolean.
    """
    q = _require_finite_float(axis_ratio_q, "axis_ratio_q")
    if q <= 0.0 or q > 1.0:
        raise ValueError(f"axis_ratio_q must be in (0, 1], got {q!r}")
    q0 = _require_finite_float(intrinsic_q0, "intrinsic_q0")
    if q0 < 0.0 or q0 >= 1.0:
        raise ValueError(f"intrinsic_q0 must be in [0, 1), got {q0!r}")

    if q <= q0:
        return 90.0
    if q == 1.0:
        return 0.0

    cos2_i = (q * q - q0 * q0) / (1.0 - q0 * q0)
    cos2_i = min(1.0, max(0.0, cos2_i))
    return math.degrees(math.acos(math.sqrt(cos2_i)))


def rotational_support_v_over_sigma(
    v_rot_kms: float,
    sigma0_kms: float,
) -> tuple[float, str]:
    """Compute rotational support :math:`v_{\\mathrm{rot}} / \\sigma_0` and kinematic class.

    Follows standard IFU galaxy kinematic classifications (Wisnioski et al.
    2015; Förster Schreiber et al. 2018; Übler et al. 2019):

    - ``"rotation_dominated"`` if :math:`v_{\\mathrm{rot}} / \\sigma_0 \\ge 3.0`
    - ``"turbulent_disk"`` if :math:`1.0 \\le v_{\\mathrm{rot}} / \\sigma_0 < 3.0`
    - ``"dispersion_dominated"`` if :math:`v_{\\mathrm{rot}} / \\sigma_0 < 1.0`

    Parameters
    ----------
    v_rot_kms : float
        Intrinsic rotation velocity :math:`v_{\\mathrm{rot}}` in
        :math:`\\mathrm{km\\,s^{-1}}` (must be finite and non-negative).
    sigma0_kms : float
        Intrinsic gas velocity dispersion :math:`\\sigma_0` in
        :math:`\\mathrm{km\\,s^{-1}}` (must be finite and strictly positive).

    Returns
    -------
    tuple[float, str]
        ``(v_over_sigma, kinematic_class)``.

    Raises
    ------
    ValueError
        If ``v_rot_kms < 0``, ``sigma0_kms <= 0``, or either input is
        non-finite or boolean.
    """
    v_rot = _validate_non_negative(v_rot_kms, "v_rot_kms")
    sigma0 = _validate_positive(sigma0_kms, "sigma0_kms")
    ratio = v_rot / sigma0
    if ratio >= ROTATION_DOMINATED_THRESHOLD:
        label = "rotation_dominated"
    elif ratio >= TURBULENT_DISK_THRESHOLD:
        label = "turbulent_disk"
    else:
        label = "dispersion_dominated"
    return ratio, label


def burkert10_asymmetric_drift_vc_kms(
    v_rot_kms: float,
    sigma0_kms: float,
    r_kpc: float,
    r_disk_kpc: float,
) -> float:
    """Compute asymmetric-drift corrected circular velocity via Burkert et al. (2010).

    For a turbulent, pressure-supported exponential gas disk with radially
    constant isotropic velocity dispersion :math:`\\sigma_0` and disk scale
    length :math:`R_d` (Burkert et al. 2010, ApJ 725, 2324, Eq. 11; Genzel et
    al. 2017, Nature 543, 397):

    .. math::

        v_c(r) = \\sqrt{v_{\\mathrm{rot}}^2(r) + 2\\,\\sigma_0^2\\,\\frac{r}{R_d}}

    Parameters
    ----------
    v_rot_kms : float
        Intrinsic rotation velocity :math:`v_{\\mathrm{rot}}(r)` in
        :math:`\\mathrm{km\\,s^{-1}}` (finite, non-negative).
    sigma0_kms : float
        Intrinsic gas velocity dispersion :math:`\\sigma_0` in
        :math:`\\mathrm{km\\,s^{-1}}` (finite, non-negative).
    r_kpc : float
        Galactocentric radius :math:`r` in :math:`\\mathrm{kpc}` (finite,
        non-negative).
    r_disk_kpc : float
        Exponential disk scale length :math:`R_d` in :math:`\\mathrm{kpc}`
        (finite, strictly positive).

    Returns
    -------
    float
        Asymmetric-drift corrected circular velocity :math:`v_c(r)` in
        :math:`\\mathrm{km\\,s^{-1}}`. Guaranteed :math:`v_c \\ge v_{\\mathrm{rot}}`,
        with exact equality when ``sigma0_kms == 0.0`` or ``r_kpc == 0.0``.

    Raises
    ------
    ValueError
        If ``v_rot_kms < 0``, ``sigma0_kms < 0``, ``r_kpc < 0``,
        ``r_disk_kpc <= 0``, or any input is non-finite or boolean.
    """
    v_rot = _validate_non_negative(v_rot_kms, "v_rot_kms")
    sigma0 = _validate_non_negative(sigma0_kms, "sigma0_kms")
    radius = _validate_non_negative(r_kpc, "r_kpc")
    r_disk = _validate_positive(r_disk_kpc, "r_disk_kpc")

    if sigma0 == 0.0 or radius == 0.0:
        return v_rot

    pressure_term_kms = sigma0 * math.sqrt(2.0 * (radius / r_disk))
    return math.hypot(v_rot, pressure_term_kms)


def ubler19_ionized_sigma0_kms(
    redshift: float,
    *,
    intercept_kms: float = UBLER19_IONIZED_INTERCEPT_KMS,
    slope_kms: float = UBLER19_IONIZED_SLOPE_KMS,
) -> float:
    """Compute KMOS3D ionized-gas intrinsic velocity dispersion vs. redshift.

    Implements the linear redshift evolution relation from Übler et al. (2019,
    ApJ 880, 48, Eq. 1) for star-forming disk galaxies:

    .. math::

        \\sigma_0(z) = 23.3 + 9.8\\,z \\quad [\\mathrm{km\\,s^{-1}}]

    Parameters
    ----------
    redshift : float
        Cosmological redshift :math:`z \\ge 0` (finite real).
    intercept_kms : float, optional
        Local (:math:`z = 0`) velocity dispersion intercept in
        :math:`\\mathrm{km\\,s^{-1}}` (default ``23.3``; must be strictly
        positive).
    slope_kms : float, optional
        Redshift evolution slope :math:`\\mathrm{d}\\sigma_0 / \\mathrm{d}z`
        in :math:`\\mathrm{km\\,s^{-1}}` (default ``9.8``; must be
        non-negative).

    Returns
    -------
    float
        Expected ionized-gas intrinsic velocity dispersion
        :math:`\\sigma_0(z)` in :math:`\\mathrm{km\\,s^{-1}}`.

    Raises
    ------
    ValueError
        If ``redshift < 0``, ``intercept_kms <= 0``, ``slope_kms < 0``, or any
        input is non-finite or boolean.
    """
    z = _validate_non_negative(redshift, "redshift")
    intercept = _validate_positive(intercept_kms, "intercept_kms")
    slope = _validate_non_negative(slope_kms, "slope_kms")
    return intercept + slope * z


def turbulent_disk_aspect_ratio(sigma0_kms: float, v_rot_kms: float) -> float:
    """Compute hydrostatic thick-disk scale-height aspect ratio :math:`h_z / R`.

    For a vertically self-gravitating or hydrostatic turbulent gas disk
    (Burkert et al. 2010; Wisnioski et al. 2015; Förster Schreiber et al.
    2018):

    .. math::

        \\frac{h_z}{R} = \\frac{\\sigma_0}{v_{\\mathrm{rot}}}

    Parameters
    ----------
    sigma0_kms : float
        Intrinsic gas velocity dispersion :math:`\\sigma_0` in
        :math:`\\mathrm{km\\,s^{-1}}` (finite, non-negative).
    v_rot_kms : float
        Intrinsic rotation velocity :math:`v_{\\mathrm{rot}}` in
        :math:`\\mathrm{km\\,s^{-1}}` (finite, strictly positive).

    Returns
    -------
    float
        Dimensionless thick-disk aspect ratio :math:`h_z / R`.

    Raises
    ------
    ValueError
        If ``sigma0_kms < 0``, ``v_rot_kms <= 0``, or either input is
        non-finite or boolean.
    """
    sigma0 = _validate_non_negative(sigma0_kms, "sigma0_kms")
    v_rot = _validate_positive(v_rot_kms, "v_rot_kms")
    return sigma0 / v_rot


def velocity_dispersion_beam_smearing_corrected_kms(
    sigma_obs_kms: float,
    sigma_inst_kms: float,
) -> float:
    """Subtract instrumental or beam-smearing broadening in quadrature.

    Computes the intrinsic velocity dispersion:

    .. math::

        \\sigma_{\\mathrm{int}} =
        \\sqrt{\\max\\left(0,\\; \\sigma_{\\mathrm{obs}}^2 - \\sigma_{\\mathrm{inst}}^2\\right)}

    Returns ``0.0`` cleanly when the line is spectrally unresolved
    (:math:`\\sigma_{\\mathrm{obs}} \\le \\sigma_{\\mathrm{inst}}`).

    Parameters
    ----------
    sigma_obs_kms : float
        Observed emission-line velocity dispersion :math:`\\sigma_{\\mathrm{obs}}`
        in :math:`\\mathrm{km\\,s^{-1}}` (finite, non-negative).
    sigma_inst_kms : float
        Instrumental (or combined instrumental + beam-smearing) dispersion
        :math:`\\sigma_{\\mathrm{inst}}` in :math:`\\mathrm{km\\,s^{-1}}`
        (finite, non-negative).

    Returns
    -------
    float
        Intrinsic velocity dispersion :math:`\\sigma_{\\mathrm{int}}` in
        :math:`\\mathrm{km\\,s^{-1}}`, or ``0.0`` if unresolved.

    Raises
    ------
    ValueError
        If either input is negative, non-finite, or boolean.
    """
    sigma_obs = _validate_non_negative(sigma_obs_kms, "sigma_obs_kms")
    sigma_inst = _validate_non_negative(sigma_inst_kms, "sigma_inst_kms")
    if sigma_obs <= sigma_inst:
        return 0.0
    return math.sqrt((sigma_obs - sigma_inst) * (sigma_obs + sigma_inst))


def summarize_galaxy_gas_kinematics(
    *,
    v_obs_kms: float,
    sigma_obs_kms: float,
    sigma_inst_kms: float,
    axis_ratio_q: float,
    r_kpc: float,
    r_disk_kpc: float,
    redshift: float | None = None,
    intrinsic_q0: float = DEFAULT_INTRINSIC_Q0,
) -> GalaxyKinematicsSummary:
    """Compute a complete IFU gas kinematics summary for a single galaxy.

    Combines Hubble (1926) inclination, rotation-velocity deprojection,
    quadrature dispersion subtraction, rotational-support classification,
    Burkert et al. (2010) asymmetric-drift circular velocity, thick-disk
    scale-height aspect ratio, and (optionally) the Übler et al. (2019)
    redshift-expected velocity dispersion.

    Parameters
    ----------
    v_obs_kms : float
        Observed line-of-sight rotation velocity amplitude
        :math:`v_{\\mathrm{obs}}` in :math:`\\mathrm{km\\,s^{-1}}` (must be
        strictly positive so the thick-disk aspect ratio is well-defined).
    sigma_obs_kms : float
        Observed velocity dispersion :math:`\\sigma_{\\mathrm{obs}}` in
        :math:`\\mathrm{km\\,s^{-1}}`.
    sigma_inst_kms : float
        Instrumental / beam-smearing dispersion :math:`\\sigma_{\\mathrm{inst}}`
        in :math:`\\mathrm{km\\,s^{-1}}` (must satisfy
        ``sigma_obs_kms > sigma_inst_kms`` so the intrinsic dispersion is
        resolved).
    axis_ratio_q : float
        Projected minor-to-major axis ratio :math:`q = b/a` in ``(0, 1)``
        (strictly less than ``1`` so the disk is not face-on).
    r_kpc : float
        Measurement galactocentric radius :math:`r` in :math:`\\mathrm{kpc}`.
    r_disk_kpc : float
        Exponential disk scale length :math:`R_d` in :math:`\\mathrm{kpc}`.
    redshift : float | None, optional
        Optional galaxy redshift :math:`z \\ge 0` for computing the Übler et
        al. (2019) expected ionized-gas dispersion.
    intrinsic_q0 : float, optional
        Intrinsic oblate-spheroid thickness :math:`q_0` (default ``0.20``).

    Returns
    -------
    GalaxyKinematicsSummary
        Frozen summary dataclass containing all derived kinematic quantities.

    Raises
    ------
    ValueError
        If any physical input fails validation, the disk is face-on
        (``axis_ratio_q == 1.0``), ``v_obs_kms <= 0``, or the intrinsic
        velocity dispersion is unresolved (``sigma_obs_kms <= sigma_inst_kms``).
    """
    v_obs = _validate_positive(v_obs_kms, "v_obs_kms")
    inc_deg = inclination_from_axis_ratio_deg(axis_ratio_q, intrinsic_q0=intrinsic_q0)
    v_rot = deproject_rotation_velocity_kms(v_obs, inc_deg)
    sigma_int = velocity_dispersion_beam_smearing_corrected_kms(
        sigma_obs_kms,
        sigma_inst_kms,
    )
    if sigma_int <= 0.0:
        raise ValueError(
            "Intrinsic velocity dispersion is unresolved "
            f"(sigma_obs_kms={sigma_obs_kms!r} <= sigma_inst_kms={sigma_inst_kms!r})"
        )
    v_over_sigma, kinematic_class = rotational_support_v_over_sigma(v_rot, sigma_int)
    v_circ = burkert10_asymmetric_drift_vc_kms(v_rot, sigma_int, r_kpc, r_disk_kpc)
    aspect_ratio = turbulent_disk_aspect_ratio(sigma_int, v_rot)
    expected_sigma0 = ubler19_ionized_sigma0_kms(redshift) if redshift is not None else None
    return GalaxyKinematicsSummary(
        inclination_deg=inc_deg,
        v_rot_kms=v_rot,
        sigma_int_kms=sigma_int,
        v_over_sigma=v_over_sigma,
        kinematic_class=kinematic_class,
        v_circ_kms=v_circ,
        disk_aspect_ratio=aspect_ratio,
        expected_sigma0_kms=expected_sigma0,
    )
