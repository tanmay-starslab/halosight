"""Pure-Python galaxy environment density and virial group dynamics utilities.

Zero-dependency, offline utilities implementing canonical environmental
density estimators and dynamical group/cluster mass observables without
requiring ``astropy``, ``numpy``, or ``scipy``:

- **Projected N-th nearest-neighbor surface density** (Dressler 1980;
  Baldry et al. 2006):
  :math:`\\Sigma_N = \\frac{N}{\\pi d_N^2}` in :math:`\\mathrm{Mpc}^{-2}`.
- **Dimensionless local overdensity contrast**:
  :math:`\\delta = (\\rho - \\bar{\\rho}) / \\bar{\\rho} \\ge -1`.
- **Beers, Flynn & Gebhardt (1990, Eq. 5) gapper velocity dispersion**:
  order-statistic robust scale estimator :math:`\\sigma_G` for small galaxy
  groups (:math:`N \\ge 2`), unbiased for Gaussian velocity distributions and
  resistant to small-sample bias.
- **Projected mean harmonic radius** (Heisler, Tremaine & Bahcall 1985):
  :math:`R_H = \\left(\\frac{1}{N_{\\mathrm{pairs}}} \\sum_{i < j} r_{ij}^{-1}\\right)^{-1}`
  in Mpc.
- **Heisler, Tremaine & Bahcall (1985) projected virial group mass**:
  :math:`M_{\\mathrm{vir}} = \\frac{3\\pi}{2} \\frac{\\sigma_v^2 R_H}{G}`
  in :math:`M_\\odot`.
- **Group crossing time**:
  :math:`t_c = R_H / \\sigma_v` converted to Gyr.
- **Abell (1958) cluster richness classification**:
  standard richness classes ``0`` through ``5`` (and ``-1`` for poor groups
  with :math:`N_{\\mathrm{gal}} < 30`).

All physical constants follow CODATA 2018 / SI 2019 and IAU 2012/2015
conventions, consistent with the rest of ``cgs_client``.

References
----------
- Abell, G. O. (1958), ApJS, 3, 211 (Table 5: cluster richness classes).
- Dressler, A. (1980), ApJ, 236, 351 (morphology-density relation and
  projected N-th nearest-neighbor galaxy surface density).
- Heisler, J., Tremaine, S., & Bahcall, J. N. (1985), ApJ, 298, 8
  (virial mass estimator and projected mean harmonic radius for galaxy groups).
- Beers, T. C., Flynn, K., & Gebhardt, K. (1990), AJ, 100, 32
  (Eq. 5: gapper velocity dispersion estimator for small galaxy samples).
- Baldry, I. K., Balogh, M. L., Bower, R. G., Glazebrook, K., Nichol, R. C.,
  Bamford, S. P., & Budavari, T. (2006), MNRAS, 373, 469
  (galaxy environment density :math:`\\Sigma_N` in SDSS).
"""

from __future__ import annotations

from dataclasses import dataclass
import math
from typing import Any, Sequence

__all__ = [
    "ABELL_RICHNESS_THRESHOLDS",
    "G_MPC_KMS2_MSUN",
    "MPC_PER_KMS_TO_GYR",
    "EnvironmentDensitySummary",
    "GroupDynamicsSummary",
    "abell_richness_class",
    "crossing_time_group_gyr",
    "gapper_velocity_dispersion_kms",
    "nth_neighbor_surface_density_mpc2",
    "overdensity_delta",
    "projected_harmonic_radius_mpc",
    "virial_group_mass_msun",
]

#: Gravitational constant G in Mpc (km/s)^2 Msun^-1 (IAU 2015 / CODATA),
#: matching ``1e-3 * cgs_client.cosmology_utils.G_KPC_KMS2_MSUN``.
G_MPC_KMS2_MSUN: float = 4.300_917_270_036_28e-9

#: Exact astronomical unit [km] (IAU 2012 Resolution B2).
_AU_KM: float = 149_597_870.7

#: Parsec [km] defined as (648000 / pi) au (IAU 2015 Resolution B2).
_PC_KM: float = (648_000.0 / math.pi) * _AU_KM

#: Megaparsec [km] (10^6 pc).
_MPC_KM: float = 1.0e6 * _PC_KM

#: Exact gigayear [s] (10^9 Julian years of 365.25 * 86400 s, IAU).
_GYR_S: float = 3.155_76e16

#: Conversion factor from Mpc / (km s^-1) to Gyr (~977.79222168 Gyr).
MPC_PER_KMS_TO_GYR: float = _MPC_KM / _GYR_S

#: Lower galaxy-count bounds for Abell (1958, Table 5) richness classes 0..5.
ABELL_RICHNESS_THRESHOLDS: tuple[tuple[int, int], ...] = (
    (300, 5),
    (200, 4),
    (130, 3),
    (80, 2),
    (50, 1),
    (30, 0),
)

_VALID_ABELL_CLASSES: frozenset[int] = frozenset((-1, 0, 1, 2, 3, 4, 5))


# ---------------------------------------------------------------------------
# Internal input validation helpers
# ---------------------------------------------------------------------------


def _is_bool_like(value: Any) -> bool:
    return isinstance(value, bool) or type(value).__name__ == "bool_"


def _require_finite_float(value: Any, name: str) -> float:
    if _is_bool_like(value) or not isinstance(value, (int, float)):
        raise ValueError(f"{name} must be a finite real number, got {type(value).__name__}")
    out = float(value)
    if not math.isfinite(out):
        raise ValueError(f"{name} must be finite, got {value!r}")
    return out


def _validate_positive(value: Any, name: str) -> float:
    out = _require_finite_float(value, name)
    if out <= 0.0:
        raise ValueError(f"{name} must be strictly positive, got {value!r}")
    return out


def _validate_non_negative(value: Any, name: str) -> float:
    out = _require_finite_float(value, name)
    if out < 0.0:
        raise ValueError(f"{name} must be non-negative, got {value!r}")
    return out


def _validate_min_int(value: Any, name: str, minimum: int) -> int:
    if _is_bool_like(value) or not isinstance(value, int):
        raise ValueError(f"{name} must be an integer >= {minimum}, got {type(value).__name__}")
    if value < minimum:
        raise ValueError(f"{name} must be >= {minimum}, got {value!r}")
    return value


def _validate_float_sequence(
    values: Sequence[float],
    name: str,
    *,
    min_len: int = 1,
    strictly_positive: bool = False,
) -> list[float]:
    if isinstance(values, (str, bytes, bytearray)) or not isinstance(values, Sequence):
        raise ValueError(
            f"{name} must be a sequence of finite real numbers, got {type(values).__name__}"
        )
    if len(values) < min_len:
        raise ValueError(f"{name} must contain at least {min_len} element(s), got {len(values)}")
    if strictly_positive:
        return [_validate_positive(v, f"{name}[{i}]") for i, v in enumerate(values)]
    return [_require_finite_float(v, f"{name}[{i}]") for i, v in enumerate(values)]


# ---------------------------------------------------------------------------
# Projected environment density and overdensity
# ---------------------------------------------------------------------------


def nth_neighbor_surface_density_mpc2(
    d_n_mpc: float,
    *,
    n_neighbors: int = 5,
) -> float:
    """Projected N-th nearest-neighbor galaxy surface density :math:`\\Sigma_N` [Mpc^-2].

    Computes the standard projected aperture surface density estimator
    (Dressler 1980, ApJ 236, 351; Baldry et al. 2006, MNRAS 373, 469):

    .. math::
        \\Sigma_N = \\frac{N}{\\pi d_N^2}

    Parameters
    ----------
    d_n_mpc:
        Projected distance :math:`d_N > 0` to the N-th nearest neighbor [Mpc].
    n_neighbors:
        Neighbor rank :math:`N \\ge 1` (default ``5`` for :math:`\\Sigma_5`).

    Returns
    -------
    float
        Projected surface density :math:`\\Sigma_N` in :math:`\\mathrm{Mpc}^{-2}`.

    Raises
    ------
    ValueError
        If ``d_n_mpc`` is not a strictly positive finite real number or
        ``n_neighbors`` is not an integer :math:`\\ge 1`.
    """
    d_n = _validate_positive(d_n_mpc, "d_n_mpc")
    n = _validate_min_int(n_neighbors, "n_neighbors", 1)
    return n / (math.pi * d_n * d_n)


def overdensity_delta(local_density: float, mean_density: float) -> float:
    """Dimensionless galaxy overdensity contrast :math:`\\delta = (\\rho - \\bar{\\rho}) / \\bar{\\rho}`.

    Returns ``-1.0`` for an empty void (:math:`\\rho = 0`) and ``0.0`` at the
    cosmic/survey mean density (:math:`\\rho = \\bar{\\rho}`).

    Parameters
    ----------
    local_density:
        Local number or surface density :math:`\\rho \\ge 0` (any consistent units).
    mean_density:
        Reference mean density :math:`\\bar{\\rho} > 0` (same units as ``local_density``).

    Returns
    -------
    float
        Dimensionless overdensity :math:`\\delta \\ge -1`.

    Raises
    ------
    ValueError
        If ``local_density < 0``, ``mean_density <= 0``, or either input is
        non-finite or boolean.
    """
    rho = _validate_non_negative(local_density, "local_density")
    rho_bar = _validate_positive(mean_density, "mean_density")
    return (rho - rho_bar) / rho_bar


# ---------------------------------------------------------------------------
# Group kinematics and dynamical mass estimators
# ---------------------------------------------------------------------------


def gapper_velocity_dispersion_kms(velocities_kms: Sequence[float]) -> float:
    """Beers, Flynn & Gebhardt (1990) robust gapper velocity dispersion [km s^-1].

    Implements the order-statistic gapper scale estimator (Beers, Flynn &
    Gebhardt 1990, AJ 100, 32, Eq. 5), recommended for small galaxy groups
    (:math:`N \\lesssim 15`) where the classical sample standard deviation
    suffers from small-sample bias and outlier sensitivity:

    .. math::
        \\sigma_G = \\frac{\\sqrt{\\pi}}{n (n - 1)} \\sum_{i=1}^{n-1} w_i g_i,
        \\qquad w_i = i (n - i), \\qquad g_i = v_{(i+1)} - v_{(i)}

    where :math:`v_{(1)} \\le v_{(2)} \\le \\dots \\le v_{(n)}` are the sorted
    line-of-sight velocities.

    Parameters
    ----------
    velocities_kms:
        Sequence of at least 2 finite galaxy line-of-sight velocities [km s^-1].

    Returns
    -------
    float
        Gapper velocity dispersion :math:`\\sigma_G \\ge 0` [km s^-1].

    Raises
    ------
    ValueError
        If ``velocities_kms`` is not a sequence, has fewer than 2 elements, or
        contains non-finite / boolean entries.
    """
    vals = _validate_float_sequence(velocities_kms, "velocities_kms", min_len=2)
    sorted_v = sorted(vals)
    n = len(sorted_v)
    weighted_gap_sum = math.fsum(
        (i * (n - i)) * (sorted_v[i] - sorted_v[i - 1])
        for i in range(1, n)
    )
    return (math.sqrt(math.pi) / (n * (n - 1))) * weighted_gap_sum


def projected_harmonic_radius_mpc(projected_separations_mpc: Sequence[float]) -> float:
    """Projected mean harmonic radius :math:`R_H` [Mpc] (Heisler, Tremaine & Bahcall 1985).

    Computes the harmonic mean of pairwise projected galaxy separations:

    .. math::
        R_H = \\left(\\frac{1}{N_{\\mathrm{pairs}}} \\sum_{k=1}^{N_{\\mathrm{pairs}}}
        r_k^{-1}\\right)^{-1}

    Parameters
    ----------
    projected_separations_mpc:
        Non-empty sequence of strictly positive pairwise projected separations
        :math:`r_{ij} > 0` [Mpc].

    Returns
    -------
    float
        Projected mean harmonic radius :math:`R_H > 0` [Mpc].

    Raises
    ------
    ValueError
        If ``projected_separations_mpc`` is empty, not a sequence, or contains
        non-positive, non-finite, or boolean values.
    """
    seps = _validate_float_sequence(
        projected_separations_mpc,
        "projected_separations_mpc",
        min_len=1,
        strictly_positive=True,
    )
    inv_sum = math.fsum(1.0 / r for r in seps)
    return len(seps) / inv_sum


def virial_group_mass_msun(sigma_v_kms: float, r_harmonic_mpc: float) -> float:
    """Heisler, Tremaine & Bahcall (1985) projected virial group mass [:math:`M_\\odot`].

    Implements the standard projected virial mass estimator for a self-gravitating
    galaxy group or cluster (Heisler, Tremaine & Bahcall 1985, ApJ 298, 8):

    .. math::
        M_{\\mathrm{vir}} = \\frac{3\\pi}{2} \\frac{\\sigma_v^2 R_H}{G}

    Parameters
    ----------
    sigma_v_kms:
        Line-of-sight velocity dispersion :math:`\\sigma_v \\ge 0` [km s^-1].
    r_harmonic_mpc:
        Projected mean harmonic radius :math:`R_H > 0` [Mpc].

    Returns
    -------
    float
        Virial mass estimate :math:`M_{\\mathrm{vir}} \\ge 0` [:math:`M_\\odot`].

    Raises
    ------
    ValueError
        If ``sigma_v_kms < 0``, ``r_harmonic_mpc <= 0``, or either input is
        non-finite or boolean.
    """
    sigma_v = _validate_non_negative(sigma_v_kms, "sigma_v_kms")
    r_h = _validate_positive(r_harmonic_mpc, "r_harmonic_mpc")
    return (1.5 * math.pi) * (sigma_v * sigma_v * r_h) / G_MPC_KMS2_MSUN


def crossing_time_group_gyr(r_harmonic_mpc: float, sigma_v_kms: float) -> float:
    """Dynamical group crossing time :math:`t_c = R_H / \\sigma_v` [Gyr].

    Converts :math:`R_H / \\sigma_v` from :math:`\\mathrm{Mpc}/(\\mathrm{km\\,s^{-1}})`
    to gigayears using the exact IAU parsec and Julian-year definitions
    (:math:`t_c \\approx 0.9778\\,\\mathrm{Gyr}` for :math:`R_H = 1\\,\\mathrm{Mpc}`
    and :math:`\\sigma_v = 1000\\,\\mathrm{km\\,s^{-1}}`).

    Parameters
    ----------
    r_harmonic_mpc:
        Projected mean harmonic radius :math:`R_H > 0` [Mpc].
    sigma_v_kms:
        Line-of-sight velocity dispersion :math:`\\sigma_v > 0` [km s^-1].

    Returns
    -------
    float
        Group crossing time :math:`t_c > 0` [Gyr].

    Raises
    ------
    ValueError
        If either input is non-positive, non-finite, or boolean.
    """
    r_h = _validate_positive(r_harmonic_mpc, "r_harmonic_mpc")
    sigma_v = _validate_positive(sigma_v_kms, "sigma_v_kms")
    return (r_h / sigma_v) * MPC_PER_KMS_TO_GYR


def abell_richness_class(n_galaxies: int) -> int:
    """Standard Abell (1958, Table 5) galaxy cluster richness class.

    Maps the Abell galaxy count :math:`N_{\\mathrm{gal}}` (galaxies within
    the magnitude range :math:`m_3` to :math:`m_3 + 2` inside one Abell radius)
    to its integer richness class:

    - ``-1``: :math:`0 \\le N_{\\mathrm{gal}} < 30` (poor group)
    - ``0``: :math:`30 \\le N_{\\mathrm{gal}} \\le 49`
    - ``1``: :math:`50 \\le N_{\\mathrm{gal}} \\le 79`
    - ``2``: :math:`80 \\le N_{\\mathrm{gal}} \\le 129`
    - ``3``: :math:`130 \\le N_{\\mathrm{gal}} \\le 199`
    - ``4``: :math:`200 \\le N_{\\mathrm{gal}} \\le 299`
    - ``5``: :math:`N_{\\mathrm{gal}} \\ge 300`

    Parameters
    ----------
    n_galaxies:
        Non-negative integer galaxy count :math:`N_{\\mathrm{gal}} \\ge 0`.

    Returns
    -------
    int
        Abell richness class in ``{-1, 0, 1, 2, 3, 4, 5}``.

    Raises
    ------
    ValueError
        If ``n_galaxies`` is not a non-negative integer (booleans rejected).
    """
    n = _validate_min_int(n_galaxies, "n_galaxies", 0)
    for threshold, richness in ABELL_RICHNESS_THRESHOLDS:
        if n >= threshold:
            return richness
    return -1


# ---------------------------------------------------------------------------
# Frozen summary dataclasses
# ---------------------------------------------------------------------------


@dataclass(frozen=True)
class EnvironmentDensitySummary:
    """Immutable summary of projected N-th nearest-neighbor galaxy environment.

    Attributes
    ----------
    n_neighbors:
        Neighbor rank :math:`N \\ge 1`.
    d_n_mpc:
        Projected distance to the N-th nearest neighbor [Mpc].
    sigma_n_mpc2:
        Projected surface density :math:`\\Sigma_N` [Mpc^-2].
    mean_density_mpc2:
        Optional reference mean surface density :math:`\\bar{\\Sigma}` [Mpc^-2].
    overdensity_delta:
        Optional dimensionless overdensity contrast :math:`\\delta \\ge -1`
        (present if and only if ``mean_density_mpc2`` is provided).
    """

    n_neighbors: int
    d_n_mpc: float
    sigma_n_mpc2: float
    mean_density_mpc2: float | None = None
    overdensity_delta: float | None = None

    def __post_init__(self) -> None:
        _validate_min_int(self.n_neighbors, "n_neighbors", 1)
        _validate_positive(self.d_n_mpc, "d_n_mpc")
        _validate_positive(self.sigma_n_mpc2, "sigma_n_mpc2")
        if self.mean_density_mpc2 is None:
            if self.overdensity_delta is not None:
                raise ValueError(
                    "overdensity_delta must be None when mean_density_mpc2 is None"
                )
        else:
            _validate_positive(self.mean_density_mpc2, "mean_density_mpc2")
            if self.overdensity_delta is None:
                raise ValueError(
                    "overdensity_delta must be provided when mean_density_mpc2 is set"
                )
            delta = _require_finite_float(self.overdensity_delta, "overdensity_delta")
            if delta < -1.0:
                raise ValueError(
                    f"overdensity_delta must be >= -1.0, got {self.overdensity_delta!r}"
                )

    @classmethod
    def from_neighbor_distance(
        cls,
        d_n_mpc: float,
        *,
        n_neighbors: int = 5,
        mean_density_mpc2: float | None = None,
    ) -> EnvironmentDensitySummary:
        """Compute :math:`\\Sigma_N` (and optional :math:`\\delta`) from neighbor distance."""
        sigma_n = nth_neighbor_surface_density_mpc2(d_n_mpc, n_neighbors=n_neighbors)
        delta: float | None = None
        mean_val: float | None = None
        if mean_density_mpc2 is not None:
            mean_val = _validate_positive(mean_density_mpc2, "mean_density_mpc2")
            delta = overdensity_delta(sigma_n, mean_val)
        return cls(
            n_neighbors=int(n_neighbors),
            d_n_mpc=float(d_n_mpc),
            sigma_n_mpc2=sigma_n,
            mean_density_mpc2=mean_val,
            overdensity_delta=delta,
        )


@dataclass(frozen=True)
class GroupDynamicsSummary:
    """Immutable dynamical summary for a galaxy group or cluster.

    Bundles the Beers, Flynn & Gebhardt (1990) gapper velocity dispersion,
    Heisler, Tremaine & Bahcall (1985) projected harmonic radius and virial
    mass, dynamical crossing time, and Abell (1958) richness class.

    Attributes
    ----------
    n_members:
        Number of spectroscopic group members (:math:`\\ge 2`).
    sigma_v_kms:
        Gapper velocity dispersion :math:`\\sigma_G` [km s^-1].
    r_harmonic_mpc:
        Projected mean harmonic radius :math:`R_H` [Mpc].
    virial_mass_msun:
        Projected virial mass :math:`M_{\\mathrm{vir}}` [:math:`M_\\odot`].
    crossing_time_gyr:
        Dynamical crossing time :math:`t_c = R_H / \\sigma_v` [Gyr], or
        ``None`` when :math:`\\sigma_v = 0`.
    abell_richness:
        Abell (1958) richness class in ``{-1, 0, 1, 2, 3, 4, 5}``.
    """

    n_members: int
    sigma_v_kms: float
    r_harmonic_mpc: float
    virial_mass_msun: float
    crossing_time_gyr: float | None
    abell_richness: int

    def __post_init__(self) -> None:
        _validate_min_int(self.n_members, "n_members", 2)
        sigma_v = _validate_non_negative(self.sigma_v_kms, "sigma_v_kms")
        _validate_positive(self.r_harmonic_mpc, "r_harmonic_mpc")
        _validate_non_negative(self.virial_mass_msun, "virial_mass_msun")
        if sigma_v == 0.0:
            if self.crossing_time_gyr is not None:
                raise ValueError(
                    "crossing_time_gyr must be None when sigma_v_kms is 0.0"
                )
        else:
            if self.crossing_time_gyr is None:
                raise ValueError(
                    "crossing_time_gyr must be provided when sigma_v_kms > 0.0"
                )
            _validate_positive(self.crossing_time_gyr, "crossing_time_gyr")
        if _is_bool_like(self.abell_richness) or not isinstance(self.abell_richness, int):
            raise ValueError(
                f"abell_richness must be an integer, got {type(self.abell_richness).__name__}"
            )
        if self.abell_richness not in _VALID_ABELL_CLASSES:
            raise ValueError(
                f"abell_richness must be in {{-1, 0, 1, 2, 3, 4, 5}}, got {self.abell_richness!r}"
            )

    @classmethod
    def from_group_observables(
        cls,
        velocities_kms: Sequence[float],
        projected_separations_mpc: Sequence[float],
        *,
        n_richness_galaxies: int | None = None,
    ) -> GroupDynamicsSummary:
        """Compute group kinematics, virial mass, crossing time, and Abell richness."""
        sigma_v = gapper_velocity_dispersion_kms(velocities_kms)
        r_h = projected_harmonic_radius_mpc(projected_separations_mpc)
        m_vir = virial_group_mass_msun(sigma_v, r_h)
        t_c = crossing_time_group_gyr(r_h, sigma_v) if sigma_v > 0.0 else None
        n_members = len(velocities_kms)
        n_rich = n_members if n_richness_galaxies is None else n_richness_galaxies
        richness = abell_richness_class(n_rich)
        return cls(
            n_members=n_members,
            sigma_v_kms=sigma_v,
            r_harmonic_mpc=r_h,
            virial_mass_msun=m_vir,
            crossing_time_gyr=t_c,
            abell_richness=richness,
        )
