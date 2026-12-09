"""Pure-Python galaxy rotation curves, Baryonic Tully-Fisher, and Oort constants.

Zero-dependency, offline utilities implementing canonical multi-component galaxy
rotation curve models, the Baryonic Tully-Fisher Relation (BTFR), and local
galactic kinematics (Oort constants and epicyclic frequency) without requiring
``astropy`` or ``scipy``:

- **Hernquist (1990) spherical bulge**: exact circular velocity
  :math:`v_c(r) = \\sqrt{G M_b r} / (r + a)`, peaking at :math:`r = a` with
  :math:`v_{\\max} = \\frac{1}{2}\\sqrt{G M_b / a}`.
- **Navarro, Frenk & White (1996) dark-matter halo**: exact circular velocity
  :math:`v_c(r) = \\sqrt{(G M_{200} / r) \\, f(c r / r_{200}) / f(c)}` where
  :math:`f(x) = \\ln(1 + x) - x / (1 + x)`, using ``math.log1p`` and a small-
  :math:`x` Taylor expansion to avoid catastrophic cancellation.
- **Freeman (1970) thin exponential disk**: exact circular velocity
  :math:`v_{\\mathrm{disk}}^2(r) = (2 G M_d / R_d) \\, y^2 [I_0(y) K_0(y) - I_1(y) K_1(y)]`
  with :math:`y = r / (2 R_d)`, evaluated via Abramowitz & Stegun (1964, §9.8)
  exponentially scaled Chebyshev polynomial approximations for :math:`y < 10`
  and the exact Hankel asymptotic expansion for :math:`y \\ge 10` so that
  :math:`I_n(y) K_n(y)` never overflows or suffers cancellation at large radii.
- **Baryonic Tully-Fisher Relation (BTFR)**: forward and inverse power-law
  scaling :math:`M_{\\mathrm{bar}} = A \\, v_{\\mathrm{flat}}^{\\alpha}` calibrated
  to the SPARC sample (McGaugh et al. 2000; Lelli et al. 2019).
- **Oort constants and epicyclic frequency**: local differential-rotation
  parameters :math:`(A, B, \\kappa)` from :math:`(v_c, r, dv_c/dr)` (Binney &
  Tremaine 2008).

References
----------
- Abramowitz, M. & Stegun, I. A. (1964), *Handbook of Mathematical Functions*,
  National Bureau of Standards, §9.7–9.8.
- Binney, J. & Tremaine, S. (2008), *Galactic Dynamics*, 2nd ed., Princeton
  University Press.
- Freeman, K. C. (1970), ApJ, 160, 811.
- Hernquist, L. (1990), ApJ, 356, 359.
- Lelli, F., McGaugh, S. S., Schombert, J. M., Desmond, H., & Katz, H. (2019),
  MNRAS, 484, 3267.
- McGaugh, S. S., Schombert, J. M., Bothun, G. D., & de Blok, W. J. G. (2000),
  ApJ, 533, L99.
- Navarro, J. F., Frenk, C. S., & White, S. D. M. (1996), ApJ, 462, 563.
"""

from __future__ import annotations

from dataclasses import dataclass
import math
from typing import Any

__all__ = [
    "DEFAULT_BTFR_A",
    "DEFAULT_BTFR_SLOPE",
    "G_KPC_KMS2_MSUN",
    "GalaxyMassModel",
    "RotationCurvePoint",
    "baryonic_tully_fisher_mass_msun",
    "baryonic_tully_fisher_vflat_kms",
    "evaluate_rotation_curve",
    "freeman70_disk_velocity_kms",
    "hernquist_circular_velocity_kms",
    "nfw_circular_velocity_kms",
    "oort_constants_kms_kpc",
    "total_circular_velocity_kms",
]

#: Gravitational constant G in kpc (km/s)^2 Msun^-1 (IAU 2015 / CODATA),
#: matching ``cgs_client.cosmology_utils.G_KPC_KMS2_MSUN``.
G_KPC_KMS2_MSUN: float = 4.300_917_270_036_28e-6

#: Default SPARC Baryonic Tully-Fisher normalization A [Msun (km/s)^-alpha]
#: (Lelli et al. 2019, MNRAS, 484, 3267).
DEFAULT_BTFR_A: float = 50.0

#: Default SPARC Baryonic Tully-Fisher power-law slope alpha
#: (Lelli et al. 2019, MNRAS, 484, 3267).
DEFAULT_BTFR_SLOPE: float = 3.85

#: Threshold below which the NFW mass function uses its Taylor series to avoid
#: catastrophic cancellation in ``log1p(x) - x / (1 + x)``.
_NFW_SMALL_X_THRESHOLD: float = 1.0e-4

#: Threshold above which the Freeman (1970) disk factor switches from scaled
#: Abramowitz & Stegun (§9.8) Bessel polynomials to the exact Hankel asymptotic
#: expansion of ``I_0(y) K_0(y) - I_1(y) K_1(y)``.
_FREEMAN_ASYMPTOTIC_Y: float = 10.0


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


# ---------------------------------------------------------------------------
# Frozen dataclasses for multi-component rotation curves
# ---------------------------------------------------------------------------


@dataclass(frozen=True)
class RotationCurvePoint:
    """Decomposed circular-velocity evaluation at a single galactocentric radius.

    Attributes
    ----------
    r_kpc : float
        Galactocentric radius in kpc (:math:`\\ge 0`).
    v_disk_kms : float
        Freeman (1970) thin exponential disk contribution in km/s.
    v_bulge_kms : float
        Hernquist (1990) spherical bulge contribution in km/s.
    v_halo_kms : float
        NFW (1996) dark-matter halo contribution in km/s.
    v_total_kms : float
        Total circular velocity :math:`\\sqrt{v_d^2 + v_b^2 + v_h^2}` in km/s.
    """

    r_kpc: float
    v_disk_kms: float
    v_bulge_kms: float
    v_halo_kms: float
    v_total_kms: float

    def __post_init__(self) -> None:
        object.__setattr__(self, "r_kpc", _validate_non_negative(self.r_kpc, "r_kpc"))
        object.__setattr__(self, "v_disk_kms", _validate_non_negative(self.v_disk_kms, "v_disk_kms"))
        object.__setattr__(self, "v_bulge_kms", _validate_non_negative(self.v_bulge_kms, "v_bulge_kms"))
        object.__setattr__(self, "v_halo_kms", _validate_non_negative(self.v_halo_kms, "v_halo_kms"))
        object.__setattr__(self, "v_total_kms", _validate_non_negative(self.v_total_kms, "v_total_kms"))


@dataclass(frozen=True)
class GalaxyMassModel:
    """Three-component galaxy mass model (Freeman disk + Hernquist bulge + NFW halo).

    Attributes
    ----------
    m_disk_msun : float
        Exponential disk mass in solar masses (:math:`> 0`).
    r_d_kpc : float
        Exponential disk scale length :math:`R_d` in kpc (:math:`> 0`).
    m_bulge_msun : float
        Hernquist bulge mass in solar masses (:math:`> 0`).
    a_bulge_kpc : float
        Hernquist bulge scale radius :math:`a` in kpc (:math:`> 0`).
    m200_msun : float
        NFW halo virial mass :math:`M_{200}` in solar masses (:math:`> 0`).
    r200_kpc : float
        NFW halo virial radius :math:`r_{200}` in kpc (:math:`> 0`).
    c200 : float
        NFW halo concentration :math:`c_{200} = r_{200} / r_s` (:math:`> 0`).
    """

    m_disk_msun: float
    r_d_kpc: float
    m_bulge_msun: float
    a_bulge_kpc: float
    m200_msun: float
    r200_kpc: float
    c200: float

    def __post_init__(self) -> None:
        object.__setattr__(self, "m_disk_msun", _validate_positive(self.m_disk_msun, "m_disk_msun"))
        object.__setattr__(self, "r_d_kpc", _validate_positive(self.r_d_kpc, "r_d_kpc"))
        object.__setattr__(self, "m_bulge_msun", _validate_positive(self.m_bulge_msun, "m_bulge_msun"))
        object.__setattr__(self, "a_bulge_kpc", _validate_positive(self.a_bulge_kpc, "a_bulge_kpc"))
        object.__setattr__(self, "m200_msun", _validate_positive(self.m200_msun, "m200_msun"))
        object.__setattr__(self, "r200_kpc", _validate_positive(self.r200_kpc, "r200_kpc"))
        object.__setattr__(self, "c200", _validate_positive(self.c200, "c200"))

    def velocity_at(self, r_kpc: float) -> RotationCurvePoint:
        """Evaluate all velocity components and total circular velocity at ``r_kpc``."""
        return evaluate_rotation_curve(r_kpc, self)


# ---------------------------------------------------------------------------
# Hernquist (1990) spherical bulge
# ---------------------------------------------------------------------------


def hernquist_circular_velocity_kms(
    r_kpc: float,
    m_bulge_msun: float,
    a_scale_kpc: float,
) -> float:
    """Exact Hernquist (1990) spherical bulge circular velocity in km/s.

    Implements Hernquist (1990, ApJ, 356, 359, Eq. 16):

    .. math::
        v_c(r) = \\frac{\\sqrt{G M_b r}}{r + a}

    The curve rises as :math:`r^{1/2}` near the center, peaks at :math:`r = a`
    with :math:`v_{\\max} = \\frac{1}{2}\\sqrt{G M_b / a}`, and approaches the
    Keplerian limit :math:`\\sqrt{G M_b / r}` for :math:`r \\gg a`.

    Parameters
    ----------
    r_kpc : float
        Galactocentric radius in kpc (:math:`\\ge 0`).
    m_bulge_msun : float
        Total bulge mass :math:`M_b` in solar masses (:math:`> 0`).
    a_scale_kpc : float
        Hernquist scale radius :math:`a` in kpc (:math:`> 0`).

    Returns
    -------
    float
        Circular velocity in km/s (``0.0`` at ``r_kpc == 0.0``).
    """
    r = _validate_non_negative(r_kpc, "r_kpc")
    m_bulge = _validate_positive(m_bulge_msun, "m_bulge_msun")
    a = _validate_positive(a_scale_kpc, "a_scale_kpc")

    if r == 0.0:
        return 0.0

    return math.sqrt(G_KPC_KMS2_MSUN * m_bulge * r) / (r + a)


# ---------------------------------------------------------------------------
# Navarro, Frenk & White (1996) dark-matter halo
# ---------------------------------------------------------------------------


def _nfw_mass_function(x: float) -> float:
    """Evaluate :math:`f(x) = \\ln(1 + x) - x / (1 + x)` stably for all :math:`x > 0`."""
    if x < _NFW_SMALL_X_THRESHOLD:
        # Exact Taylor series: sum_{k>=2} (-1)^k ((k-1)/k) x^k, rel error < 1e-16 for x < 1e-4
        return x * x * (0.5 + x * (-2.0 / 3.0 + x * (0.75 + x * (-0.8 + x * (5.0 / 6.0)))))
    return math.log1p(x) - x / (1.0 + x)


def nfw_circular_velocity_kms(
    r_kpc: float,
    m200_msun: float,
    r200_kpc: float,
    c200: float,
) -> float:
    """Exact NFW (1996) dark-matter halo circular velocity in km/s.

    Implements Navarro, Frenk & White (1996, ApJ, 462, 563):

    .. math::
        v_c(r) = \\sqrt{\\frac{G M_{200}}{r} \\frac{f(x)}{f(c_{200})}},
        \\qquad x = \\frac{c_{200} r}{r_{200}},
        \\qquad f(x) = \\ln(1 + x) - \\frac{x}{1 + x}.

    At :math:`r = r_{200}` this evaluates identically to
    :math:`v_{200} = \\sqrt{G M_{200} / r_{200}}`, and the profile peaks at
    :math:`x_{\\max} \\approx 2.16258` (:math:`r_{\\max} \\approx 2.16258 \\, r_s`).

    Parameters
    ----------
    r_kpc : float
        Galactocentric radius in kpc (:math:`\\ge 0`).
    m200_msun : float
        Halo virial mass :math:`M_{200}` enclosed within :math:`r_{200}` in solar
        masses (:math:`> 0`).
    r200_kpc : float
        Halo virial radius :math:`r_{200}` in kpc (:math:`> 0`).
    c200 : float
        Halo concentration :math:`c_{200} = r_{200} / r_s` (:math:`> 0`).

    Returns
    -------
    float
        Circular velocity in km/s (``0.0`` at ``r_kpc == 0.0``).
    """
    r = _validate_non_negative(r_kpc, "r_kpc")
    m200 = _validate_positive(m200_msun, "m200_msun")
    r200 = _validate_positive(r200_kpc, "r200_kpc")
    c = _validate_positive(c200, "c200")

    if r == 0.0:
        return 0.0

    x = c * (r / r200)
    fx = _nfw_mass_function(x)
    fc = _nfw_mass_function(c)
    return math.sqrt((G_KPC_KMS2_MSUN * m200 / r) * (fx / fc))


# ---------------------------------------------------------------------------
# Freeman (1970) razor-thin exponential disk
# ---------------------------------------------------------------------------


def _bessel_i0_unscaled(y: float) -> float:
    """Modified Bessel function :math:`I_0(y)` for :math:`0 \\le y \\le 3.75` (A&S 9.8.1)."""
    u = y / 3.75
    t = u * u
    return 1.0 + t * (
        3.5156229
        + t * (3.0899424 + t * (1.2067492 + t * (0.2659732 + t * (0.0360768 + t * 0.0045813))))
    )


def _bessel_i1_unscaled(y: float) -> float:
    """Modified Bessel function :math:`I_1(y)` for :math:`0 \\le y \\le 3.75` (A&S 9.8.3)."""
    u = y / 3.75
    t = u * u
    return y * (
        0.5
        + t
        * (
            0.87890594
            + t * (0.51498869 + t * (0.15084934 + t * (0.02658733 + t * (0.00301532 + t * 0.00032411))))
        )
    )


def _bessel_i0_scaled(y: float) -> float:
    """Exponentially scaled :math:`e^{-y} I_0(y)` via Abramowitz & Stegun (1964, 9.8.1–9.8.2)."""
    if y <= 3.75:
        return _bessel_i0_unscaled(y) * math.exp(-y)
    t = 3.75 / y
    poly = 0.39894228 + t * (
        0.01328592
        + t
        * (
            0.00225319
            + t
            * (
                -0.00157565
                + t
                * (
                    0.00916281
                    + t * (-0.02057706 + t * (0.02635537 + t * (-0.01647633 + t * 0.00392377)))
                )
            )
        )
    )
    return poly / math.sqrt(y)


def _bessel_i1_scaled(y: float) -> float:
    """Exponentially scaled :math:`e^{-y} I_1(y)` via Abramowitz & Stegun (1964, 9.8.3–9.8.4)."""
    if y <= 3.75:
        return _bessel_i1_unscaled(y) * math.exp(-y)
    t = 3.75 / y
    poly = 0.39894228 + t * (
        -0.03988024
        + t
        * (
            -0.00362018
            + t
            * (
                0.00163801
                + t
                * (
                    -0.01031555
                    + t * (0.02282967 + t * (-0.02895312 + t * (0.01787654 - t * 0.00420059)))
                )
            )
        )
    )
    return poly / math.sqrt(y)


def _bessel_k0_scaled(y: float) -> float:
    """Exponentially scaled :math:`e^{y} K_0(y)` via Abramowitz & Stegun (1964, 9.8.5–9.8.6)."""
    if y <= 2.0:
        u = y / 2.0
        t = u * u
        val = -math.log(u) * _bessel_i0_unscaled(y) + (
            -0.57721566
            + t
            * (
                0.42278420
                + t * (0.23069756 + t * (0.03488590 + t * (0.00262698 + t * (0.00010750 + t * 0.00000740))))
            )
        )
        return val * math.exp(y)
    t = 2.0 / y
    poly = 1.25331414 + t * (
        -0.07832358
        + t * (0.02189568 + t * (-0.01062446 + t * (0.00587872 + t * (-0.00251540 + t * 0.00053208))))
    )
    return poly / math.sqrt(y)


def _bessel_k1_scaled(y: float) -> float:
    """Exponentially scaled :math:`e^{y} K_1(y)` via Abramowitz & Stegun (1964, 9.8.7–9.8.8)."""
    if y <= 2.0:
        u = y / 2.0
        t = u * u
        val = math.log(u) * _bessel_i1_unscaled(y) + (
            1.0
            + t
            * (
                0.15443144
                + t * (-0.67278579 + t * (-0.18156897 + t * (-0.01919402 + t * (-0.00110404 - t * 0.00004686))))
            )
        ) / y
        return val * math.exp(y)
    t = 2.0 / y
    poly = 1.25331414 + t * (
        0.23498619
        + t * (-0.03655620 + t * (0.01504268 + t * (-0.00780353 + t * (0.00325614 - t * 0.00068245))))
    )
    return poly / math.sqrt(y)


def _freeman_dimensionless_v2(y: float) -> float:
    """Compute :math:`2 y^2 [I_0(y) K_0(y) - I_1(y) K_1(y)]` without overflow or cancellation."""
    if y < 1.0e-150:
        return 0.0
    if y >= _FREEMAN_ASYMPTOTIC_Y:
        # Exact Hankel asymptotic expansion (A&S §9.7):
        # I_0(y) K_0(y) - I_1(y) K_1(y) ~ (1 / (4 y^3)) * (1 + 9/(8 y^2) + 675/(128 y^4) + 55125/(1024 y^6))
        inv_y = 1.0 / y
        inv_y2 = inv_y * inv_y
        return (0.5 * inv_y) * (1.0 + inv_y2 * (1.125 + inv_y2 * (5.2734375 + inv_y2 * 53.8330078125)))

    bessel_diff = _bessel_i0_scaled(y) * _bessel_k0_scaled(y) - _bessel_i1_scaled(y) * _bessel_k1_scaled(y)
    return 2.0 * y * y * max(0.0, bessel_diff)


def freeman70_disk_velocity_kms(
    r_kpc: float,
    m_disk_msun: float,
    r_d_kpc: float,
) -> float:
    """Exact Freeman (1970) razor-thin exponential disk circular velocity in km/s.

    Implements Freeman (1970, ApJ, 160, 811, Eq. 11) and Binney & Tremaine
    (2008, Eq. 2.165):

    .. math::
        v_{\\mathrm{disk}}^2(r) = \\frac{2 G M_d}{R_d} \\, y^2
        \\left[I_0(y) K_0(y) - I_1(y) K_1(y)\\right],
        \\qquad y = \\frac{r}{2 R_d}.

    Uses Abramowitz & Stegun (1964, §9.8) exponentially scaled polynomial
    approximations for :math:`I_0, I_1, K_0, K_1` at :math:`y < 10`, and the
    exact Hankel asymptotic expansion for :math:`y \\ge 10` so that the result
    never overflows and recovers the exact Keplerian asymptote
    :math:`\\sqrt{G M_d / r}` for arbitrarily large :math:`r / R_d`. The curve
    peaks at :math:`r \\approx 2.150 R_d` with
    :math:`v_{\\max} \\approx 0.6221 \\sqrt{G M_d / R_d}`.

    Parameters
    ----------
    r_kpc : float
        Galactocentric cylindrical radius in kpc (:math:`\\ge 0`).
    m_disk_msun : float
        Total exponential disk mass :math:`M_d` in solar masses (:math:`> 0`).
    r_d_kpc : float
        Exponential disk scale length :math:`R_d` in kpc (:math:`> 0`).

    Returns
    -------
    float
        Circular velocity in km/s (``0.0`` at ``r_kpc == 0.0``).
    """
    r = _validate_non_negative(r_kpc, "r_kpc")
    m_disk = _validate_positive(m_disk_msun, "m_disk_msun")
    r_d = _validate_positive(r_d_kpc, "r_d_kpc")

    if r == 0.0:
        return 0.0

    y = r / (2.0 * r_d)
    v2 = (G_KPC_KMS2_MSUN * m_disk / r_d) * _freeman_dimensionless_v2(y)
    return math.sqrt(v2)


# ---------------------------------------------------------------------------
# Quadrature combination & model evaluation
# ---------------------------------------------------------------------------


def total_circular_velocity_kms(
    v_disk_kms: float,
    v_bulge_kms: float,
    v_halo_kms: float,
) -> float:
    """Quadrature sum of disk, bulge, and halo circular velocities in km/s.

    Computes :math:`v_{\\mathrm{tot}} = \\sqrt{v_d^2 + v_b^2 + v_h^2}` using
    :func:`math.hypot` for overflow- and underflow-safe precision.

    Parameters
    ----------
    v_disk_kms : float
        Disk circular velocity contribution in km/s (:math:`\\ge 0`).
    v_bulge_kms : float
        Bulge circular velocity contribution in km/s (:math:`\\ge 0`).
    v_halo_kms : float
        Dark-matter halo circular velocity contribution in km/s (:math:`\\ge 0`).

    Returns
    -------
    float
        Combined circular velocity in km/s.
    """
    v_d = _validate_non_negative(v_disk_kms, "v_disk_kms")
    v_b = _validate_non_negative(v_bulge_kms, "v_bulge_kms")
    v_h = _validate_non_negative(v_halo_kms, "v_halo_kms")
    return math.hypot(v_d, v_b, v_h)


def evaluate_rotation_curve(
    r_kpc: float,
    model: GalaxyMassModel,
) -> RotationCurvePoint:
    """Evaluate a three-component :class:`GalaxyMassModel` at radius ``r_kpc``.

    Parameters
    ----------
    r_kpc : float
        Galactocentric radius in kpc (:math:`\\ge 0`).
    model : GalaxyMassModel
        Frozen three-component galaxy mass model.

    Returns
    -------
    RotationCurvePoint
        Frozen dataclass containing disk, bulge, halo, and total circular
        velocities in km/s.
    """
    if not isinstance(model, GalaxyMassModel):
        raise TypeError(f"model must be a GalaxyMassModel, got {type(model).__name__}")
    r = _validate_non_negative(r_kpc, "r_kpc")
    v_disk = freeman70_disk_velocity_kms(r, model.m_disk_msun, model.r_d_kpc)
    v_bulge = hernquist_circular_velocity_kms(r, model.m_bulge_msun, model.a_bulge_kpc)
    v_halo = nfw_circular_velocity_kms(r, model.m200_msun, model.r200_kpc, model.c200)
    v_tot = total_circular_velocity_kms(v_disk, v_bulge, v_halo)
    return RotationCurvePoint(
        r_kpc=r,
        v_disk_kms=v_disk,
        v_bulge_kms=v_bulge,
        v_halo_kms=v_halo,
        v_total_kms=v_tot,
    )


# ---------------------------------------------------------------------------
# Baryonic Tully-Fisher Relation (McGaugh et al. 2000; Lelli et al. 2019)
# ---------------------------------------------------------------------------


def baryonic_tully_fisher_mass_msun(
    v_flat_kms: float,
    *,
    a_btfr: float = DEFAULT_BTFR_A,
    slope: float = DEFAULT_BTFR_SLOPE,
) -> float:
    """Total baryonic mass from flat rotation velocity via the SPARC BTFR.

    Implements the Baryonic Tully-Fisher Relation (McGaugh et al. 2000, ApJ,
    533, L99; Lelli et al. 2019, MNRAS, 484, 3267):

    .. math::
        M_{\\mathrm{bar}} = A \\, v_{\\mathrm{flat}}^{\\alpha}

    Parameters
    ----------
    v_flat_kms : float
        Asymptotic flat circular velocity :math:`v_{\\mathrm{flat}}` in km/s (:math:`> 0`).
    a_btfr : float, optional
        Normalization :math:`A` in :math:`M_\\odot \\, (\\mathrm{km/s})^{-\\alpha}`
        (default ``50.0``).
    slope : float, optional
        Power-law exponent :math:`\\alpha` (default ``3.85``).

    Returns
    -------
    float
        Total baryonic mass (stars + atomic/molecular gas) in solar masses.
    """
    v_flat = _validate_positive(v_flat_kms, "v_flat_kms")
    a = _validate_positive(a_btfr, "a_btfr")
    alpha = _validate_positive(slope, "slope")
    return a * math.pow(v_flat, alpha)


def baryonic_tully_fisher_vflat_kms(
    m_baryon_msun: float,
    *,
    a_btfr: float = DEFAULT_BTFR_A,
    slope: float = DEFAULT_BTFR_SLOPE,
) -> float:
    """Flat rotation velocity from total baryonic mass via the inverse BTFR.

    Exact analytical inverse of :func:`baryonic_tully_fisher_mass_msun`
    (McGaugh et al. 2000; Lelli et al. 2019):

    .. math::
        v_{\\mathrm{flat}} = \\left(\\frac{M_{\\mathrm{bar}}}{A}\\right)^{1 / \\alpha}

    Parameters
    ----------
    m_baryon_msun : float
        Total baryonic mass :math:`M_{\\mathrm{bar}}` in solar masses (:math:`> 0`).
    a_btfr : float, optional
        Normalization :math:`A` in :math:`M_\\odot \\, (\\mathrm{km/s})^{-\\alpha}`
        (default ``50.0``).
    slope : float, optional
        Power-law exponent :math:`\\alpha` (default ``3.85``).

    Returns
    -------
    float
        Asymptotic flat circular velocity in km/s.
    """
    m_bar = _validate_positive(m_baryon_msun, "m_baryon_msun")
    a = _validate_positive(a_btfr, "a_btfr")
    alpha = _validate_positive(slope, "slope")
    return math.pow(m_bar / a, 1.0 / alpha)


# ---------------------------------------------------------------------------
# Oort constants and epicyclic frequency (Binney & Tremaine 2008)
# ---------------------------------------------------------------------------


def oort_constants_kms_kpc(
    v_circ_kms: float,
    r_kpc: float,
    dv_dr_kms_kpc: float,
) -> tuple[float, float, float]:
    """Local Oort constants :math:`(A, B)` and epicyclic frequency :math:`\\kappa`.

    Implements Binney & Tremaine (2008, *Galactic Dynamics*, 2nd ed.,
    Eqs. 3.83–3.85):

    .. math::
        A = \\frac{1}{2}\\left(\\frac{v_c}{r} - \\frac{dv_c}{dr}\\right), \\qquad
        B = -\\frac{1}{2}\\left(\\frac{v_c}{r} + \\frac{dv_c}{dr}\\right), \\qquad
        \\kappa = \\sqrt{-4 B (A - B)}.

    Special cases (with angular speed :math:`\\Omega = v_c / r = A - B`):

    - Flat rotation curve (:math:`dv_c/dr = 0`): :math:`A = \\Omega/2`,
      :math:`B = -\\Omega/2`, :math:`\\kappa = \\sqrt{2}\\,\\Omega`.
    - Keplerian curve (:math:`dv_c/dr = -v_c / (2 r)`): :math:`A = 3\\Omega/4`,
      :math:`B = -\\Omega/4`, :math:`\\kappa = \\Omega`.
    - Solid-body rotation (:math:`dv_c/dr = v_c / r`): :math:`A = 0`,
      :math:`B = -\\Omega`, :math:`\\kappa = 2\\Omega`.

    Parameters
    ----------
    v_circ_kms : float
        Circular velocity :math:`v_c` in km/s (:math:`> 0`).
    r_kpc : float
        Galactocentric radius :math:`r` in kpc (:math:`> 0`).
    dv_dr_kms_kpc : float
        Radial velocity gradient :math:`dv_c/dr` in :math:`\\mathrm{km\\,s^{-1}\\,kpc^{-1}}`.
        Must satisfy the Rayleigh stability criterion :math:`dv_c/dr \\ge -v_c / r`
        so that :math:`\\kappa^2 \\ge 0`.

    Returns
    -------
    tuple[float, float, float]
        ``(oort_a, oort_b, epicyclic_kappa)`` in :math:`\\mathrm{km\\,s^{-1}\\,kpc^{-1}}`.
    """
    v_c = _validate_positive(v_circ_kms, "v_circ_kms")
    r = _validate_positive(r_kpc, "r_kpc")
    dv_dr = _require_finite_float(dv_dr_kms_kpc, "dv_dr_kms_kpc")

    omega = v_c / r
    oort_a = 0.5 * (omega - dv_dr)
    oort_b = -0.5 * (omega + dv_dr)
    kappa_sq = -4.0 * oort_b * (oort_a - oort_b)

    if kappa_sq < 0.0:
        raise ValueError(
            "Rayleigh-unstable rotation curve (kappa^2 < 0): "
            f"dv_dr_kms_kpc ({dv_dr!r}) must be >= -v_circ_kms / r_kpc ({-omega!r})"
        )

    return (oort_a, oort_b, math.sqrt(kappa_sq))
