"""Pure-Python 3D galaxy orientation, disk-plane projection & sightline geometry.

Zero-dependency, offline vector-geometry utilities for constructing 3D galaxy
reference frames, generating exact sightline endpoints ``(p0, p1)`` compatible
with ``CgsClient.hosted_raycast(p0=..., p1=...)``, measuring perpendicular
impact parameters, and computing standard observational CGM orientation
metrics (folded azimuthal angle and Hubble intrinsic-thickness inclination)
without requiring ``numpy``, ``scipy``, or ``astropy``.

Coordinate Conventions
----------------------
In the galaxy-centered Cartesian frame ``(x, y, z)`` used by
:func:`sightline_endpoints_for_impact_b`:

- The galaxy disk lies in the ``xy`` plane, with the projected major axis along
  ``+x`` and the disk polar / spin axis along ``+z``.
- An inclination ``inclination_deg = 0`` corresponds to a face-on view (line of
  sight along ``+z``); ``inclination_deg = 90`` corresponds to an edge-on view
  (line of sight along ``+y``), where the projected sky minor axis aligns with
  the galaxy's polar / bipolar-outflow axis.
- ``azimuth_deg = 0`` places the sightline's closest-approach point along the
  projected major axis (co-rotating disk plane), while ``azimuth_deg = 90``
  places it along the projected minor axis (polar / outflow cone).

References
----------
- Hubble, E. P. (1926), ApJ, 64, 321 (disk inclination from apparent axis ratio
  and intrinsic oblateness :math:`q_0`).
- Bordoloi, R., et al. (2011), ApJ, 743, 10 (azimuthal dependence of CGM
  absorption around star-forming galaxies).
- Kacprzak, G. G., Churchill, C. W., & Nielsen, N. M. (2012), ApJL, 760, L7
  (bimodal CGM azimuthal angle distribution :math:`\\Phi \\in [0^\\circ, 90^\\circ]`).
"""

from __future__ import annotations

from collections.abc import Sequence
import math
import numbers
from typing import Any

__all__ = [
    "DEFAULT_DISK_INTRINSIC_AXIS_RATIO",
    "DEFAULT_SIGHTLINE_HALF_LENGTH_KPC",
    "azimuthal_angle_from_major_axis_deg",
    "disk_inclination_from_axis_ratio_deg",
    "normalize_vec3",
    "orthonormal_basis_from_normal",
    "point_to_line_distance_kpc",
    "sightline_endpoints_for_impact_b",
]

#: Canonical intrinsic disk thickness ratio q0 for spiral galaxies (Hubble 1926).
DEFAULT_DISK_INTRINSIC_AXIS_RATIO: float = 0.2

#: Default sightline half-length [kpc] for raycast endpoint construction.
DEFAULT_SIGHTLINE_HALF_LENGTH_KPC: float = 150.0


def _is_bool_like(value: Any) -> bool:
    return isinstance(value, bool) or type(value).__name__ == "bool_"


def _require_finite_float(value: Any, name: str) -> float:
    if _is_bool_like(value) or not isinstance(value, numbers.Real):
        raise ValueError(f"{name} must be a finite real number, got {type(value).__name__}")
    out = float(value)
    if not math.isfinite(out):
        raise ValueError(f"{name} must be finite, got {value!r}")
    return out


def _require_vec3(value: Any, name: str) -> tuple[float, float, float]:
    if isinstance(value, (str, bytes, bytearray)) or not isinstance(value, Sequence):
        raise ValueError(f"{name} must be a 3-element sequence of finite real numbers, got {type(value).__name__}")
    if len(value) != 3:
        raise ValueError(f"{name} must have length 3, got length {len(value)}")
    x = _require_finite_float(value[0], f"{name}[0]")
    y = _require_finite_float(value[1], f"{name}[1]")
    z = _require_finite_float(value[2], f"{name}[2]")
    return (x, y, z)


def _vec3_cross(
    a: tuple[float, float, float],
    b: tuple[float, float, float],
) -> tuple[float, float, float]:
    return (
        a[1] * b[2] - a[2] * b[1],
        a[2] * b[0] - a[0] * b[2],
        a[0] * b[1] - a[1] * b[0],
    )


def normalize_vec3(v: tuple[float, float, float]) -> tuple[float, float, float]:
    """Return the Euclidean unit vector parallel to ``v``.

    Uses :func:`math.hypot` for overflow/underflow-safe norm computation and
    rejects zero-length, non-finite, boolean, or non-3D inputs.

    Parameters
    ----------
    v:
        3D Cartesian vector ``(x, y, z)`` of finite real numbers.

    Returns
    -------
    tuple[float, float, float]
        Unit vector ``v / ||v||`` with Euclidean norm 1.

    Raises
    ------
    ValueError
        If ``v`` is not a 3-element sequence of finite reals, or has zero norm.
    """
    x, y, z = _require_vec3(v, "v")
    norm = math.hypot(x, y, z)
    if norm == 0.0 or not math.isfinite(norm):
        raise ValueError(f"v must be a non-zero finite vector, got {v!r}")
    ux = x / norm
    uy = y / norm
    uz = z / norm
    if not (math.isfinite(ux) and math.isfinite(uy) and math.isfinite(uz)):
        raise ValueError(f"normalized vector is non-finite for input {v!r}")
    return (ux, uy, uz)


def orthonormal_basis_from_normal(
    normal: tuple[float, float, float],
) -> tuple[
    tuple[float, float, float],
    tuple[float, float, float],
    tuple[float, float, float],
]:
    """Construct a right-handed SO(3) orthonormal basis ``(e1, e2, e3)`` from a normal.

    ``e3`` equals ``normalize_vec3(normal)``. The tangent vectors ``e1`` and
    ``e2`` satisfy ``dot(e_i, e_j) = delta_ij``, ``||e_i|| = 1``, and
    ``det([e1, e2, e3]) = (e1 x e2) . e3 = +1``.

    The auxiliary reference axis is chosen along the coordinate axis with the
    smallest absolute component in ``e3`` (breaking ties in favor of ``+y``,
    then ``+x``, then ``+z`` so that ``normal = (0, 0, 1)`` maps to the
    canonical Cartesian basis ``((1, 0, 0), (0, 1, 0), (0, 0, 1))``).

    Parameters
    ----------
    normal:
        Non-zero 3D normal vector defining the ``e3`` axis.

    Returns
    -------
    tuple[tuple[float, float, float], tuple[float, float, float], tuple[float, float, float]]
        Right-handed orthonormal basis ``(e1, e2, e3)``.

    Raises
    ------
    ValueError
        If ``normal`` is degenerate, non-finite, or malformed.
    """
    e3 = normalize_vec3(normal)
    ax = abs(e3[0])
    ay = abs(e3[1])
    az = abs(e3[2])
    if ay <= ax and ay <= az:
        ref = (0.0, 1.0, 0.0)
    elif ax <= az:
        ref = (1.0, 0.0, 0.0)
    else:
        ref = (0.0, 0.0, 1.0)

    e1 = normalize_vec3(_vec3_cross(ref, e3))
    e2 = normalize_vec3(_vec3_cross(e3, e1))
    return (e1, e2, e3)


def sightline_endpoints_for_impact_b(
    impact_b_kpc: float,
    *,
    azimuth_deg: float = 0.0,
    inclination_deg: float = 0.0,
    half_length_kpc: float = DEFAULT_SIGHTLINE_HALF_LENGTH_KPC,
    center_kpc: tuple[float, float, float] = (0.0, 0.0, 0.0),
) -> tuple[tuple[float, float, float], tuple[float, float, float]]:
    """Compute exact 3D sightline endpoints ``(p0, p1)`` for a given impact parameter.

    The returned endpoints match the ``p0`` / ``p1`` convention of
    ``CgsClient.hosted_raycast(p0=..., p1=...)`` and guarantee:

    - Exact perpendicular distance ``point_to_line_distance_kpc(center_kpc, p0, p1) == impact_b_kpc``.
    - Exact segment length ``||p1 - p0|| == 2 * half_length_kpc``.
    - Closest approach occurs at the segment midpoint ``0.5 * (p0 + p1)``.

    Parameters
    ----------
    impact_b_kpc:
        Non-negative impact parameter :math:`b` [kpc] from ``center_kpc``.
    azimuth_deg:
        Azimuthal angle [deg] measured from the projected major axis
        ``(1, 0, 0)`` toward the projected minor axis ``(0, cos i, -sin i)``.
    inclination_deg:
        Galaxy disk inclination [deg] (``0`` = face-on along ``+z``,
        ``90`` = edge-on along ``+y``).
    half_length_kpc:
        Strictly positive half-length [kpc] of the sightline segment on each
        side of the closest-approach point.
    center_kpc:
        3D coordinates ``(x, y, z)`` [kpc] of the galaxy / halo center.

    Returns
    -------
    tuple[tuple[float, float, float], tuple[float, float, float]]
        Pair of 3D endpoint coordinates ``(p0, p1)`` in kpc.

    Raises
    ------
    ValueError
        If ``impact_b_kpc < 0``, ``half_length_kpc <= 0``, or any argument is
        boolean, non-finite, or malformed.
    """
    b = _require_finite_float(impact_b_kpc, "impact_b_kpc")
    if b < 0.0:
        raise ValueError(f"impact_b_kpc must be non-negative, got {impact_b_kpc!r}")
    az_rad = math.radians(_require_finite_float(azimuth_deg, "azimuth_deg"))
    inc_rad = math.radians(_require_finite_float(inclination_deg, "inclination_deg"))
    half_len = _require_finite_float(half_length_kpc, "half_length_kpc")
    if half_len <= 0.0:
        raise ValueError(f"half_length_kpc must be strictly positive, got {half_length_kpc!r}")
    cx, cy, cz = _require_vec3(center_kpc, "center_kpc")

    sin_inc = math.sin(inc_rad)
    cos_inc = math.cos(inc_rad)
    cos_az = math.cos(az_rad)
    sin_az = math.sin(az_rad)

    # Orthonormal observer frame:
    #   u_major = (1, 0, 0)
    #   u_minor = (0, cos i, -sin i)
    #   los     = (0, sin i,  cos i)
    mid_x = cx + b * cos_az
    mid_y = cy + b * sin_az * cos_inc
    mid_z = cz - b * sin_az * sin_inc

    dx = 0.0
    dy = half_len * sin_inc
    dz = half_len * cos_inc

    p0 = (mid_x - dx, mid_y - dy, mid_z - dz)
    p1 = (mid_x + dx, mid_y + dy, mid_z + dz)
    return (p0, p1)


def point_to_line_distance_kpc(
    point: tuple[float, float, float],
    p0: tuple[float, float, float],
    p1: tuple[float, float, float],
) -> float:
    """Compute the exact perpendicular distance from ``point`` to the line ``p0 -> p1``.

    Parameters
    ----------
    point:
        3D target point ``(x, y, z)`` [kpc] (typically the galaxy center).
    p0:
        First 3D endpoint ``(x, y, z)`` [kpc] defining the line.
    p1:
        Second 3D endpoint ``(x, y, z)`` [kpc] defining the line (must differ
        from ``p0``).

    Returns
    -------
    float
        Perpendicular impact parameter :math:`b \\ge 0` [kpc].

    Raises
    ------
    ValueError
        If any coordinate is invalid/non-finite or if ``p0 == p1``.
    """
    px, py, pz = _require_vec3(point, "point")
    x0, y0, z0 = _require_vec3(p0, "p0")
    x1, y1, z1 = _require_vec3(p1, "p1")

    direction = (x1 - x0, y1 - y0, z1 - z0)
    if math.hypot(direction[0], direction[1], direction[2]) == 0.0:
        raise ValueError("p0 and p1 must be distinct points to define a line")
    d_hat = normalize_vec3(direction)

    rel = (px - x0, py - y0, pz - z0)
    cross = _vec3_cross(rel, d_hat)
    return math.hypot(cross[0], cross[1], cross[2])


def azimuthal_angle_from_major_axis_deg(x_sky: float, y_sky: float) -> float:
    """Compute the folded CGM azimuthal angle :math:`\\Phi \\in [0^\\circ, 90^\\circ]`.

    Follows the observational CGM convention (Bordoloi et al. 2011; Kacprzak
    et al. 2012) where :math:`\\Phi = 0^\\circ` lies along the galaxy's
    projected major axis (co-rotating disk plane) and :math:`\\Phi = 90^\\circ`
    lies along the projected minor axis (bipolar outflow cone).

    Parameters
    ----------
    x_sky:
        Sky-plane coordinate along the galaxy major axis (any linear unit).
    y_sky:
        Sky-plane coordinate along the galaxy minor axis (same unit as ``x_sky``).

    Returns
    -------
    float
        Folded azimuthal angle :math:`\\Phi` in degrees within ``[0.0, 90.0]``.

    Raises
    ------
    ValueError
        If ``x_sky`` or ``y_sky`` is boolean/non-finite, or if both are zero.
    """
    x = _require_finite_float(x_sky, "x_sky")
    y = _require_finite_float(y_sky, "y_sky")
    if x == 0.0 and y == 0.0:
        raise ValueError("azimuthal angle is undefined at the origin (x_sky=0, y_sky=0)")
    return math.degrees(math.atan2(abs(y), abs(x)))


def disk_inclination_from_axis_ratio_deg(
    b_over_a: float,
    *,
    q0: float = DEFAULT_DISK_INTRINSIC_AXIS_RATIO,
) -> float:
    """Compute disk inclination [deg] via the Hubble (1926) intrinsic-thickness formula.

    .. math::

        \\cos^2 i = \\frac{(b/a)^2 - q_0^2}{1 - q_0^2}

    Returns ``90.0`` (edge-on) when ``b_over_a <= q0`` and ``0.0`` (face-on)
    when ``b_over_a == 1.0``.

    Parameters
    ----------
    b_over_a:
        Observed minor-to-major axis ratio :math:`b/a \\in [0, 1]`.
    q0:
        Intrinsic edge-on disk thickness ratio :math:`q_0 \\in [0, 1)`
        (default ``0.2``).

    Returns
    -------
    float
        Disk inclination :math:`i` in degrees within ``[0.0, 90.0]``.

    Raises
    ------
    ValueError
        If ``b_over_a`` is outside ``[0, 1]``, ``q0`` is outside ``[0, 1)``,
        or either input is boolean or non-finite.
    """
    ba = _require_finite_float(b_over_a, "b_over_a")
    q = _require_finite_float(q0, "q0")
    if ba < 0.0 or ba > 1.0:
        raise ValueError(f"b_over_a must be in [0, 1], got {b_over_a!r}")
    if q < 0.0 or q >= 1.0:
        raise ValueError(f"q0 must be in [0, 1), got {q0!r}")
    if ba <= q:
        return 90.0
    if ba == 1.0:
        return 0.0
    cos2_i = (ba * ba - q * q) / (1.0 - q * q)
    cos2_i = min(1.0, max(0.0, cos2_i))
    return math.degrees(math.acos(math.sqrt(cos2_i)))
