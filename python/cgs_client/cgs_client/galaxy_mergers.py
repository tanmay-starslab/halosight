"""Pure-Python galaxy merger timescales, close-pair observability, and impulse flyby physics.

Zero-dependency, offline utilities implementing canonical dynamical-friction
galaxy merger timescale fits, close-pair merger observability timescales,
distant tidal-impulse velocity perturbations, orbital binding-energy
dissipation, and mass-ratio merger classification without requiring
``astropy`` or ``scipy``:

- **Boylan-Kolchin, Ma & Quataert (2008, MNRAS, 383, 93, Eq. 5)**:
  :math:`t_{\\mathrm{merge}} = A (M_{\\mathrm{host}}/M_{\\mathrm{sat}})^b
  \\exp(c\\,\\eta)\\,(r_c/r_{\\mathrm{vir}})^d\\,t_{\\mathrm{dyn}} /
  \\ln(1 + M_{\\mathrm{host}}/M_{\\mathrm{sat}})`
  with :math:`A=0.216`, :math:`b=1.3`, :math:`c=1.9`, :math:`d=1.0`.
- **Jiang et al. (2008, ApJ, 675, 1095, Eq. 5)**:
  :math:`t_{\\mathrm{merge}} = \\frac{0.94\\,\\epsilon^{0.60} + 0.60}{2 C}
  (M_{\\mathrm{host}}/M_{\\mathrm{sat}})\\,t_{\\mathrm{dyn}} /
  \\ln(1 + M_{\\mathrm{host}}/M_{\\mathrm{sat}})`
  with :math:`C = 0.43`.
- **Kitzbichler & White (2008, MNRAS, 391, 1489, Eq. 10)**:
  :math:`T_{\\mathrm{obs}} = 2.2\\,\\mathrm{Gyr}\\,(r_p / 50\\,\\mathrm{kpc})
  (M_\\star / [4\\times 10^{10}\\,h^{-1}\\,M_\\odot])^{-0.3}
  (1 + z / 8)`.
- **Spitzer (1958) / Binney & Tremaine (2008, Eq. 8.51)** tidal impulse
  approximation: :math:`\\Delta v \\approx \\frac{2 G M_p r_\\star}{v_{\\mathrm{rel}} b^2}`
  for distant, high-speed flyby encounters (:math:`b \\gg r_\\star`).
- **Orbital binding-energy dissipation**:
  :math:`\\Delta E = \\frac{G M_1 M_2}{2}\\left(\\frac{1}{r_f} - \\frac{1}{r_i}\\right)`
  in erg for an inspiraling pair (:math:`0 < r_f < r_i`).
- **Canonical merger mass-ratio classification**:
  ``"major"`` (:math:`\\mu \\ge 0.25`), ``"minor"`` (:math:`0.1 \\le \\mu < 0.25`),
  and ``"mini"`` (:math:`\\mu < 0.1`), where
  :math:`\\mu = \\min(M_1, M_2) / \\max(M_1, M_2)`.

All physical constants follow CODATA 2018 / SI 2019 CGS values and IAU
2012/2015 astronomical definitions.

References
----------
- Boylan-Kolchin, M., Ma, C.-P., & Quataert, E. (2008), MNRAS, 383, 93.
- Jiang, C. Y., Jing, Y. P., Faltenbacher, A., Lin, W. P., & Li, C. (2008),
  ApJ, 675, 1095.
- Kitzbichler, M. G., & White, S. D. M. (2008), MNRAS, 391, 1489.
- Spitzer, L., Jr. (1958), ApJ, 127, 17.
- Binney, J., & Tremaine, S. (2008), *Galactic Dynamics*, 2nd ed., Princeton
  University Press, Ch. 8.
"""

from __future__ import annotations

from dataclasses import dataclass
import math
from typing import Any

__all__ = [
    "AU_CM",
    "BK08_A",
    "BK08_B",
    "BK08_C",
    "BK08_D",
    "GM_SUN_CGS",
    "G_CGS",
    "G_KPC_KMS2_MSUN",
    "JIANG08_C",
    "JIANG08_CIRCULARITY_COEFF",
    "JIANG08_CIRCULARITY_EXP",
    "JIANG08_CIRCULARITY_OFFSET",
    "KPC_CM",
    "KW08_MASS_EXPONENT",
    "KW08_MSTAR_PIVOT_HINV_MSUN",
    "KW08_RPROJ_PIVOT_KPC",
    "KW08_T0_GYR",
    "KW08_Z_SCALE",
    "MAJOR_MERGER_THRESHOLD",
    "MINOR_MERGER_THRESHOLD",
    "MSUN_G",
    "PC_CM",
    "ImpulseFlybyResult",
    "MergerTimescaleSummary",
    "boylan_kolchin08_merger_time_gyr",
    "jiang08_merger_time_gyr",
    "kitzbichler_white08_pair_timescale_gyr",
    "major_merger_classification",
    "merger_energy_dissipation_erg",
    "spitzer_impulse_velocity_kms",
]

# ---------------------------------------------------------------------------
# Physical & astronomical constants (CODATA 2018 / IAU 2012 & 2015)
# ---------------------------------------------------------------------------

#: Newtonian gravitational constant G [cm^3 g^-1 s^-2] (CODATA 2018).
G_CGS: float = 6.674_30e-8

#: Nominal solar mass parameter (GM)_sun [cm^3 s^-2] (IAU 2015 Resolution B3).
GM_SUN_CGS: float = 1.327_124_4e26

#: Solar mass [g] derived from (GM)_sun / G_CGS.
MSUN_G: float = GM_SUN_CGS / G_CGS

#: Exact astronomical unit [cm] (IAU 2012 Resolution B2).
AU_CM: float = 1.495_978_707e13

#: Parsec [cm] defined as (648000 / pi) au (IAU 2015 Resolution B2).
PC_CM: float = (648_000.0 / math.pi) * AU_CM

#: Kiloparsec [cm] (10^3 pc).
KPC_CM: float = 1.0e3 * PC_CM

#: Gravitational constant G in kpc (km/s)^2 Msun^-1 (IAU 2015 / CODATA),
#: matching ``cgs_client.orbital_dynamics.G_KPC_KMS2_MSUN``.
G_KPC_KMS2_MSUN: float = 4.300_917_270_036_28e-6

# ---------------------------------------------------------------------------
# Literature fit constants
# ---------------------------------------------------------------------------

#: Boylan-Kolchin, Ma & Quataert (2008, Eq. 5) prefactor A.
BK08_A: float = 0.216

#: Boylan-Kolchin, Ma & Quataert (2008, Eq. 5) mass-ratio exponent b.
BK08_B: float = 1.3

#: Boylan-Kolchin, Ma & Quataert (2008, Eq. 5) orbital-circularity exponent c.
BK08_C: float = 1.9

#: Boylan-Kolchin, Ma & Quataert (2008, Eq. 5) energy/radius exponent d.
BK08_D: float = 1.0

#: Jiang et al. (2008, Eq. 5) calibration constant C.
JIANG08_C: float = 0.43

#: Jiang et al. (2008, Eq. 5) circularity power-law coefficient.
JIANG08_CIRCULARITY_COEFF: float = 0.94

#: Jiang et al. (2008, Eq. 5) circularity power-law exponent.
JIANG08_CIRCULARITY_EXP: float = 0.60

#: Jiang et al. (2008, Eq. 5) circularity additive offset.
JIANG08_CIRCULARITY_OFFSET: float = 0.60

#: Kitzbichler & White (2008, Eq. 10) baseline observability timescale [Gyr].
KW08_T0_GYR: float = 2.2

#: Kitzbichler & White (2008, Eq. 10) projected-separation pivot [kpc].
KW08_RPROJ_PIVOT_KPC: float = 50.0

#: Kitzbichler & White (2008, Eq. 10) stellar-mass pivot [h^-1 Msun].
KW08_MSTAR_PIVOT_HINV_MSUN: float = 4.0e10

#: Kitzbichler & White (2008, Eq. 10) stellar-mass power-law exponent.
KW08_MASS_EXPONENT: float = -0.3

#: Kitzbichler & White (2008, Eq. 10) redshift scaling denominator in (1 + z / 8).
KW08_Z_SCALE: float = 8.0

#: Canonical major-merger mass-ratio threshold (1:4).
MAJOR_MERGER_THRESHOLD: float = 0.25

#: Canonical minor-merger mass-ratio threshold (1:10).
MINOR_MERGER_THRESHOLD: float = 0.1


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


def _validate_circularity(value: float, name: str = "circularity") -> float:
    out = _require_finite_float(value, name)
    if out <= 0.0 or out > 1.0:
        raise ValueError(f"{name} must lie in (0, 1], got {value!r}")
    return out


# ---------------------------------------------------------------------------
# Dynamical-friction merger timescales
# ---------------------------------------------------------------------------


def boylan_kolchin08_merger_time_gyr(
    m_host_msun: float,
    m_sat_msun: float,
    t_dyn_gyr: float,
    *,
    circularity: float = 0.5,
    r_circ_over_rvir: float = 1.0,
) -> float:
    """Dynamical-friction merger timescale from Boylan-Kolchin, Ma & Quataert (2008).

    Implements Eq. 5 of Boylan-Kolchin, Ma & Quataert (2008, MNRAS, 383, 93):

    .. math::
        t_{\\mathrm{merge}} = A
        \\frac{(M_{\\mathrm{host}} / M_{\\mathrm{sat}})^b}
             {\\ln(1 + M_{\\mathrm{host}} / M_{\\mathrm{sat}})}
        \\exp(c\\,\\eta)
        \\left(\\frac{r_c}{r_{\\mathrm{vir}}}\\right)^d
        t_{\\mathrm{dyn}}

    with :math:`A = 0.216`, :math:`b = 1.3`, :math:`c = 1.9`, and
    :math:`d = 1.0`.

    Parameters
    ----------
    m_host_msun:
        Host halo mass :math:`M_{\\mathrm{host}} > 0` [:math:`M_\\odot`].
    m_sat_msun:
        Satellite halo mass :math:`0 < M_{\\mathrm{sat}} \\le M_{\\mathrm{host}}`
        [:math:`M_\\odot`].
    t_dyn_gyr:
        Host halo dynamical time :math:`t_{\\mathrm{dyn}} > 0` [Gyr].
    circularity:
        Orbital circularity :math:`\\eta = J / J_{\\mathrm{circ}}(E) \\in (0, 1]`
        (default ``0.5``, typical cosmological infall median).
    r_circ_over_rvir:
        Ratio :math:`r_c(E) / r_{\\mathrm{vir}} > 0` of the circular radius
        matching the satellite's orbital energy to the host virial radius
        (default ``1.0``).

    Returns
    -------
    float
        Estimated merger timescale :math:`t_{\\mathrm{merge}}` [Gyr].
    """
    m_host = _validate_positive(m_host_msun, "m_host_msun")
    m_sat = _validate_positive(m_sat_msun, "m_sat_msun")
    if m_sat > m_host:
        raise ValueError(
            f"m_sat_msun must be <= m_host_msun, got m_sat_msun={m_sat_msun!r} > "
            f"m_host_msun={m_host_msun!r}"
        )
    t_dyn = _validate_positive(t_dyn_gyr, "t_dyn_gyr")
    eta = _validate_circularity(circularity, "circularity")
    rc_ratio = _validate_positive(r_circ_over_rvir, "r_circ_over_rvir")

    q = m_host / m_sat
    mass_term = math.pow(q, BK08_B) / math.log1p(q)
    return BK08_A * mass_term * math.exp(BK08_C * eta) * math.pow(rc_ratio, BK08_D) * t_dyn


def jiang08_merger_time_gyr(
    m_host_msun: float,
    m_sat_msun: float,
    t_dyn_gyr: float,
    *,
    circularity: float = 0.5,
) -> float:
    """Dynamical-friction merger timescale from Jiang et al. (2008).

    Implements Eq. 5 of Jiang et al. (2008, ApJ, 675, 1095):

    .. math::
        t_{\\mathrm{merge}} =
        \\frac{0.94\\,\\epsilon^{0.60} + 0.60}{2 C}
        \\frac{M_{\\mathrm{host}}}{M_{\\mathrm{sat}}}
        \\frac{1}{\\ln(1 + M_{\\mathrm{host}} / M_{\\mathrm{sat}})}
        t_{\\mathrm{dyn}}

    with calibration constant :math:`C = 0.43`.

    Parameters
    ----------
    m_host_msun:
        Host halo mass :math:`M_{\\mathrm{host}} > 0` [:math:`M_\\odot`].
    m_sat_msun:
        Satellite halo mass :math:`0 < M_{\\mathrm{sat}} \\le M_{\\mathrm{host}}`
        [:math:`M_\\odot`].
    t_dyn_gyr:
        Host halo dynamical time :math:`t_{\\mathrm{dyn}} > 0` [Gyr].
    circularity:
        Orbital circularity :math:`\\epsilon = J / J_{\\mathrm{circ}}(E) \\in (0, 1]`
        (default ``0.5``).

    Returns
    -------
    float
        Estimated merger timescale :math:`t_{\\mathrm{merge}}` [Gyr].
    """
    m_host = _validate_positive(m_host_msun, "m_host_msun")
    m_sat = _validate_positive(m_sat_msun, "m_sat_msun")
    if m_sat > m_host:
        raise ValueError(
            f"m_sat_msun must be <= m_host_msun, got m_sat_msun={m_sat_msun!r} > "
            f"m_host_msun={m_host_msun!r}"
        )
    t_dyn = _validate_positive(t_dyn_gyr, "t_dyn_gyr")
    eps = _validate_circularity(circularity, "circularity")

    q = m_host / m_sat
    circ_factor = (
        JIANG08_CIRCULARITY_COEFF * math.pow(eps, JIANG08_CIRCULARITY_EXP)
        + JIANG08_CIRCULARITY_OFFSET
    ) / (2.0 * JIANG08_C)
    return circ_factor * (q / math.log1p(q)) * t_dyn


# ---------------------------------------------------------------------------
# Close-pair observability timescale
# ---------------------------------------------------------------------------


def kitzbichler_white08_pair_timescale_gyr(
    m_star_msun: float,
    r_proj_kpc: float,
    *,
    redshift: float = 0.0,
    h: float = 0.7,
) -> float:
    """Close-pair merger observability timescale from Kitzbichler & White (2008).

    Implements Eq. 10 of Kitzbichler & White (2008, MNRAS, 391, 1489):

    .. math::
        T_{\\mathrm{obs}} = 2.2\\,\\mathrm{Gyr}
        \\left(\\frac{r_p}{50\\,\\mathrm{kpc}}\\right)
        \\left(\\frac{M_\\star}{4 \\times 10^{10}\\,h^{-1}\\,M_\\odot}\\right)^{-0.3}
        \\left(1 + \\frac{z}{8}\\right)

    The timescale increases linearly with projected separation :math:`r_p` and
    redshift :math:`z`, and decreases as :math:`M_\\star^{-0.3}` for more
    massive galaxy pairs.

    Parameters
    ----------
    m_star_msun:
        Characteristic galaxy stellar mass :math:`M_\\star > 0` [:math:`M_\\odot`].
    r_proj_kpc:
        Projected pair separation :math:`r_p > 0` [kpc].
    redshift:
        Pair redshift :math:`z \\ge 0` (default ``0.0``).
    h:
        Dimensionless Hubble parameter :math:`h = H_0 / (100\\,\\mathrm{km\\,s^{-1}\\,Mpc^{-1}}) > 0`
        (default ``0.7``).

    Returns
    -------
    float
        Average observability timescale :math:`T_{\\mathrm{obs}}` [Gyr].
    """
    m_star = _validate_positive(m_star_msun, "m_star_msun")
    r_proj = _validate_positive(r_proj_kpc, "r_proj_kpc")
    z = _validate_non_negative(redshift, "redshift")
    h_val = _validate_positive(h, "h")

    m_pivot_msun = KW08_MSTAR_PIVOT_HINV_MSUN / h_val
    return (
        KW08_T0_GYR
        * (r_proj / KW08_RPROJ_PIVOT_KPC)
        * math.pow(m_star / m_pivot_msun, KW08_MASS_EXPONENT)
        * (1.0 + z / KW08_Z_SCALE)
    )


# ---------------------------------------------------------------------------
# Tidal impulse flyby & orbital energy dissipation
# ---------------------------------------------------------------------------


def spitzer_impulse_velocity_kms(
    m_perturber_msun: float,
    impact_param_kpc: float,
    v_rel_kms: float,
    r_star_kpc: float,
) -> float:
    """Tidal impulse velocity kick in a distant, high-speed flyby encounter.

    Implements the Spitzer (1958, ApJ, 127, 17) / Binney & Tremaine (2008,
    Eq. 8.51) distant-tide impulse approximation:

    .. math::
        \\Delta v \\approx \\frac{2 G M_p r_\\star}{v_{\\mathrm{rel}} b^2}

    Strictly valid in the distant, fast-encounter regime (:math:`b \\gg r_\\star`
    and encounter duration :math:`b / v_{\\mathrm{rel}}` shorter than the
    internal crossing time of the perturbed system).

    Parameters
    ----------
    m_perturber_msun:
        Perturber mass :math:`M_p > 0` [:math:`M_\\odot`].
    impact_param_kpc:
        Impact parameter :math:`b > 0` [kpc].
    v_rel_kms:
        Relative flyby speed :math:`v_{\\mathrm{rel}} > 0` [km s^-1].
    r_star_kpc:
        Internal radius :math:`r_\\star > 0` of a star or fluid element from
        the perturbed galaxy's center [kpc].

    Returns
    -------
    float
        Characteristic tidal velocity kick :math:`\\Delta v` [km s^-1].
    """
    m_p = _validate_positive(m_perturber_msun, "m_perturber_msun")
    b = _validate_positive(impact_param_kpc, "impact_param_kpc")
    v_rel = _validate_positive(v_rel_kms, "v_rel_kms")
    r_star = _validate_positive(r_star_kpc, "r_star_kpc")

    return (2.0 * G_KPC_KMS2_MSUN * m_p * r_star) / (v_rel * b * b)


def merger_energy_dissipation_erg(
    m1_msun: float,
    m2_msun: float,
    r_init_kpc: float,
    r_final_kpc: float,
) -> float:
    """Orbital binding energy dissipated during galaxy inspiral in erg.

    Computes the positive energy released between initial separation
    :math:`r_i` and final separation :math:`r_f` (:math:`0 < r_f < r_i`)
    for two bound point masses in quasi-circular orbits (virialized
    orbital energy :math:`E = -G M_1 M_2 / (2 r)`):

    .. math::
        \\Delta E = \\frac{G M_1 M_2}{2}\\left(\\frac{1}{r_f} - \\frac{1}{r_i}\\right)

    Parameters
    ----------
    m1_msun:
        Primary galaxy/halo mass :math:`M_1 > 0` [:math:`M_\\odot`].
    m2_msun:
        Secondary galaxy/halo mass :math:`M_2 > 0` [:math:`M_\\odot`].
    r_init_kpc:
        Initial orbital separation :math:`r_i > r_f` [kpc].
    r_final_kpc:
        Final orbital separation :math:`0 < r_f < r_i` [kpc].

    Returns
    -------
    float
        Orbital binding energy dissipated :math:`\\Delta E > 0` [erg].
    """
    m1 = _validate_positive(m1_msun, "m1_msun")
    m2 = _validate_positive(m2_msun, "m2_msun")
    r_i = _validate_positive(r_init_kpc, "r_init_kpc")
    r_f = _validate_positive(r_final_kpc, "r_final_kpc")
    if r_f >= r_i:
        raise ValueError(
            f"r_final_kpc must be strictly less than r_init_kpc, got "
            f"r_final_kpc={r_final_kpc!r} >= r_init_kpc={r_init_kpc!r}"
        )

    inv_dr_kpc = (r_i - r_f) / (r_f * r_i)
    return 0.5 * GM_SUN_CGS * MSUN_G * m1 * m2 * (inv_dr_kpc / KPC_CM)


# ---------------------------------------------------------------------------
# Merger mass-ratio classification
# ---------------------------------------------------------------------------


def major_merger_classification(m1_msun: float, m2_msun: float) -> tuple[float, str]:
    """Compute symmetric merger mass ratio and canonical regime label.

    Defines :math:`\\mu = \\min(M_1, M_2) / \\max(M_1, M_2) \\in (0, 1]` and
    classifies the encounter into:

    - ``"major"`` for :math:`\\mu \\ge 0.25` (mass ratio 1:1 to 1:4),
    - ``"minor"`` for :math:`0.1 \\le \\mu < 0.25` (mass ratio 1:4 to 1:10),
    - ``"mini"`` for :math:`\\mu < 0.1` (mass ratio below 1:10).

    Parameters
    ----------
    m1_msun:
        First galaxy/halo mass :math:`M_1 > 0` [:math:`M_\\odot`].
    m2_msun:
        Second galaxy/halo mass :math:`M_2 > 0` [:math:`M_\\odot`].

    Returns
    -------
    tuple[float, str]
        ``(mu, merger_class)`` where ``mu`` lies in ``(0, 1]`` and
        ``merger_class`` is one of ``"major"``, ``"minor"``, or ``"mini"``.
    """
    m1 = _validate_positive(m1_msun, "m1_msun")
    m2 = _validate_positive(m2_msun, "m2_msun")
    mu = min(m1, m2) / max(m1, m2)
    if mu >= MAJOR_MERGER_THRESHOLD:
        label = "major"
    elif mu >= MINOR_MERGER_THRESHOLD:
        label = "minor"
    else:
        label = "mini"
    return (mu, label)


# ---------------------------------------------------------------------------
# Frozen summary dataclasses
# ---------------------------------------------------------------------------


@dataclass(frozen=True)
class MergerTimescaleSummary:
    """Immutable comparison summary of dynamical-friction merger timescales.

    Bundles the Boylan-Kolchin et al. (2008) and Jiang et al. (2008) merger
    timescale predictions together with the symmetric mass ratio and canonical
    merger classification for a host-satellite system.
    """

    m_host_msun: float
    m_sat_msun: float
    mass_ratio: float
    merger_class: str
    t_dyn_gyr: float
    circularity: float
    r_circ_over_rvir: float
    t_merge_bk08_gyr: float
    t_merge_jiang08_gyr: float

    def __post_init__(self) -> None:
        m_host = _validate_positive(self.m_host_msun, "m_host_msun")
        m_sat = _validate_positive(self.m_sat_msun, "m_sat_msun")
        if m_sat > m_host:
            raise ValueError(
                f"m_sat_msun must be <= m_host_msun, got m_sat_msun={self.m_sat_msun!r} > "
                f"m_host_msun={self.m_host_msun!r}"
            )
        _validate_circularity(self.mass_ratio, "mass_ratio")
        if self.merger_class not in {"major", "minor", "mini"}:
            raise ValueError(
                f"merger_class must be 'major', 'minor', or 'mini', got {self.merger_class!r}"
            )
        _validate_positive(self.t_dyn_gyr, "t_dyn_gyr")
        _validate_circularity(self.circularity, "circularity")
        _validate_positive(self.r_circ_over_rvir, "r_circ_over_rvir")
        _validate_positive(self.t_merge_bk08_gyr, "t_merge_bk08_gyr")
        _validate_positive(self.t_merge_jiang08_gyr, "t_merge_jiang08_gyr")

    @classmethod
    def from_system(
        cls,
        m_host_msun: float,
        m_sat_msun: float,
        t_dyn_gyr: float,
        *,
        circularity: float = 0.5,
        r_circ_over_rvir: float = 1.0,
    ) -> MergerTimescaleSummary:
        """Evaluate both merger timescale fits and construct a validated summary."""
        t_bk08 = boylan_kolchin08_merger_time_gyr(
            m_host_msun,
            m_sat_msun,
            t_dyn_gyr,
            circularity=circularity,
            r_circ_over_rvir=r_circ_over_rvir,
        )
        t_jiang08 = jiang08_merger_time_gyr(
            m_host_msun,
            m_sat_msun,
            t_dyn_gyr,
            circularity=circularity,
        )
        mu, merger_class = major_merger_classification(m_host_msun, m_sat_msun)
        return cls(
            m_host_msun=float(m_host_msun),
            m_sat_msun=float(m_sat_msun),
            mass_ratio=mu,
            merger_class=merger_class,
            t_dyn_gyr=float(t_dyn_gyr),
            circularity=float(circularity),
            r_circ_over_rvir=float(r_circ_over_rvir),
            t_merge_bk08_gyr=t_bk08,
            t_merge_jiang08_gyr=t_jiang08,
        )


@dataclass(frozen=True)
class ImpulseFlybyResult:
    """Immutable result container for a Spitzer (1958) tidal impulse flyby.

    Attributes
    ----------
    m_perturber_msun:
        Perturber mass [:math:`M_\\odot`].
    impact_param_kpc:
        Impact parameter :math:`b` [kpc].
    v_rel_kms:
        Relative encounter speed :math:`v_{\\mathrm{rel}}` [km s^-1].
    r_star_kpc:
        Internal radius :math:`r_\\star` [kpc].
    delta_v_kms:
        Tidal impulse velocity kick :math:`\\Delta v` [km s^-1].
    specific_heating_kms2:
        Specific tidal heating energy :math:`\\frac{1}{2}(\\Delta v)^2`
        [(km s^-1)^2].
    b_over_r_star:
        Dimensionless separation ratio :math:`b / r_\\star`.
    is_distant_regime:
        ``True`` when :math:`b / r_\\star \\ge 3.0`, indicating the distant
        tidal-impulse approximation is well separated from penetrating
        encounters.
    """

    m_perturber_msun: float
    impact_param_kpc: float
    v_rel_kms: float
    r_star_kpc: float
    delta_v_kms: float
    specific_heating_kms2: float
    b_over_r_star: float
    is_distant_regime: bool

    def __post_init__(self) -> None:
        _validate_positive(self.m_perturber_msun, "m_perturber_msun")
        _validate_positive(self.impact_param_kpc, "impact_param_kpc")
        _validate_positive(self.v_rel_kms, "v_rel_kms")
        _validate_positive(self.r_star_kpc, "r_star_kpc")
        _validate_positive(self.delta_v_kms, "delta_v_kms")
        _validate_positive(self.specific_heating_kms2, "specific_heating_kms2")
        _validate_positive(self.b_over_r_star, "b_over_r_star")
        if not isinstance(self.is_distant_regime, bool):
            raise ValueError(
                f"is_distant_regime must be a bool, got {type(self.is_distant_regime).__name__}"
            )

    @classmethod
    def from_encounter(
        cls,
        m_perturber_msun: float,
        impact_param_kpc: float,
        v_rel_kms: float,
        r_star_kpc: float,
    ) -> ImpulseFlybyResult:
        """Evaluate the Spitzer tidal impulse kick and return an immutable result."""
        dv = spitzer_impulse_velocity_kms(
            m_perturber_msun,
            impact_param_kpc,
            v_rel_kms,
            r_star_kpc,
        )
        b_ratio = float(impact_param_kpc) / float(r_star_kpc)
        return cls(
            m_perturber_msun=float(m_perturber_msun),
            impact_param_kpc=float(impact_param_kpc),
            v_rel_kms=float(v_rel_kms),
            r_star_kpc=float(r_star_kpc),
            delta_v_kms=dv,
            specific_heating_kms2=0.5 * dv * dv,
            b_over_r_star=b_ratio,
            is_distant_regime=b_ratio >= 3.0,
        )
