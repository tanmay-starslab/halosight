"""Pure-Python extragalactic close-pair fraction and major merger rate evolution.

Zero-dependency, offline utilities implementing canonical observational and
simulation-calibrated formalisms for the cosmic evolution of galaxy close-pair
fractions, merger observability timescales, per-galaxy and volumetric major
merger rates, cumulative merger histories, and ex-situ stellar mass growth:

- Power-law close-pair fraction evolution
  :math:`f_{\\mathrm{pair}}(z) = f_0 (1 + z)^m` with optional physical
  clamping to :math:`[0, 1]` (Conselice 2006; Man, Zirm & Toft 2016;
  Mundy et al. 2017; Duncan et al. 2019).
- Snyder et al. (2017) & Duncan et al. (2019) redshift-evolving close-pair
  observability timescale :math:`T_{\\mathrm{obs}}(z) = T_0 (1 + z)^\\alpha`
  in Gyr, capturing the shortening of dynamical and orbital decay timescales
  at high redshift (:math:`T_0 = 2.4\\,\\mathrm{Gyr}`, :math:`\\alpha = -2.0`).
- Lotz et al. (2011) major merger rate per galaxy
  :math:`\\mathcal{R} = C_{\\mathrm{merg}} f_{\\mathrm{pair}} / T_{\\mathrm{obs}}`
  in :math:`\\mathrm{Gyr}^{-1}`, where :math:`C_{\\mathrm{merg}} \\approx 0.6`
  accounts for the fraction of projected close pairs that merge rather than
  undergoing fly-bys or chance projections.
- Comoving volumetric major merger rate
  :math:`\\Gamma_{\\mathrm{merg}} = n_{\\mathrm{gal}} \\mathcal{R}` in
  :math:`\\mathrm{Gyr}^{-1}\\,\\mathrm{Mpc}^{-3}`.
- Cumulative average number of major mergers experienced by a galaxy between
  redshifts :math:`z_{\\mathrm{low}}` and :math:`z_{\\mathrm{high}}`,
  :math:`N_{\\mathrm{merg}}(z_{\\mathrm{low}}, z_{\\mathrm{high}}) =
  \\int_{z_{\\mathrm{low}}}^{z_{\\mathrm{high}}} \\mathcal{R}(z)\\,|dt/dz|\\,dz`,
  evaluated via composite 16-point Gauss-Legendre quadrature in
  :math:`u = \\ln(1 + z)` with exact splitting at any pair-fraction
  saturation redshift.
- Fractional ex-situ stellar mass growth from major mergers
  :math:`\\Delta M_\\star / M_\\star = N_{\\mathrm{merg}} \\bar{\\mu}`.

References
----------
- Conselice, C. J. (2006), ApJ, 638, 686 (galaxy merger fraction power-law
  evolution and merger rate formalisms).
- Lotz, J. M., Jonsson, P., Cox, T. J., Croton, D., Primack, J. R.,
  Somerville, R. S., & Stewart, K. (2011), ApJ, 742, 103 (hydrodynamic
  calibration of pair observability timescales and :math:`C_{\\mathrm{merg}}
  \\approx 0.6`).
- Man, A. W. S., Zirm, A. W., & Toft, S. (2016), ApJ, 830, 89 (reconciling
  flux-ratio and stellar-mass-ratio galaxy close-pair fractions at
  :math:`0 < z < 3`).
- Mundy, C. J., Conselice, C. J., Duncan, K. J., Almaini, O., Haussler, B.,
  Hartley, W. G., Maltby, D. T., & Mortlock, A. (2017), MNRAS, 470, 3507
  (consistent measurement of the major merger rate across
  :math:`0.005 < z < 3.5`).
- Snyder, G. F., Lotz, J. M., Rodriguez-Gomez, V., Guimaraes, R. d. S.,
  Torrey, P., & Hernquist, L. (2017), MNRAS, 468, 207 (Illustris calibration
  of redshift-evolving close-pair observability timescale
  :math:`T_{\\mathrm{obs}}(z) \\propto (1 + z)^{-2}`).
- Duncan, K., Conselice, C. J., Mundy, C., et al. (2019), ApJ, 876, 110
  (observational constraints on major galaxy pair fractions and merger rates
  out to :math:`z \\approx 6` with :math:`T_{\\mathrm{obs}}(z) = 2.4 (1 + z)^{-2}`
  Gyr).
- Planck Collaboration, Aghanim, N., Akrami, Y., et al. (2020), A&A, 641, A6
  (Planck 2018 cosmological parameters: TT,TE,EE+lowE+lensing+BAO).
"""

from __future__ import annotations

from dataclasses import dataclass
import math
from typing import Any, Callable

__all__ = [
    "DEFAULT_MEAN_MASS_RATIO_MU",
    "DEFAULT_MERGER_PROBABILITY_C_MERG",
    "DEFAULT_PAIR_FRACTION_F0",
    "DEFAULT_PAIR_FRACTION_SLOPE_M",
    "DEFAULT_SNYDER17_SLOPE_ALPHA",
    "DEFAULT_SNYDER17_T0_GYR",
    "GYR_S",
    "JULIAN_YEAR_S",
    "MPC_KM",
    "MPC_M",
    "PLANCK20_H0_KMS_MPC",
    "PLANCK20_OMEGA_LAMBDA",
    "PLANCK20_OMEGA_M",
    "CosmicMergerEpochState",
    "CumulativeMergerSummary",
    "MergerEvolutionCosmology",
    "PairFractionModel",
    "cosmic_dt_dz_gyr",
    "cosmic_merger_epoch_state",
    "cumulative_merger_summary",
    "cumulative_mergers_between_redshifts",
    "merger_mass_accretion_fraction",
    "merger_rate_per_galaxy_gyr_inv",
    "powerlaw_pair_fraction",
    "snyder17_pair_observability_time_gyr",
    "volumetric_merger_rate_gyr_mpc3",
]

#: Exact megaparsec [m] (IAU 2012 Resolution B2).
MPC_M: float = 3.085_677_581_491_367_3e22

#: Exact megaparsec [km] (IAU 2012 Resolution B2).
MPC_KM: float = MPC_M * 1.0e-3

#: Exact Julian year [s] (365.25 * 86400 s).
JULIAN_YEAR_S: float = 365.25 * 86_400.0

#: Exact gigayear [s] (10^9 Julian years).
GYR_S: float = 1.0e9 * JULIAN_YEAR_S

#: Planck Collaboration (2020) TT,TE,EE+lowE+lensing+BAO Hubble constant
#: :math:`H_0` [km s^-1 Mpc^-1].
PLANCK20_H0_KMS_MPC: float = 67.66

#: Planck Collaboration (2020) total matter density parameter :math:`\Omega_m`.
PLANCK20_OMEGA_M: float = 0.3111

#: Planck Collaboration (2020) dark-energy density parameter :math:`\Omega_\Lambda`.
PLANCK20_OMEGA_LAMBDA: float = 0.6889

#: Fiducial local (:math:`z = 0`) major close-pair fraction :math:`f_0`
#: (Conselice 2006; Mundy et al. 2017; Duncan et al. 2019).
DEFAULT_PAIR_FRACTION_F0: float = 0.025

#: Fiducial power-law redshift evolution slope :math:`m` of
#: :math:`f_{\mathrm{pair}}(z) = f_0 (1 + z)^m`.
DEFAULT_PAIR_FRACTION_SLOPE_M: float = 2.0

#: Snyder et al. (2017) & Duncan et al. (2019) :math:`z = 0` close-pair
#: observability timescale normalization :math:`T_0` [Gyr].
DEFAULT_SNYDER17_T0_GYR: float = 2.4

#: Snyder et al. (2017) & Duncan et al. (2019) redshift scaling exponent
#: :math:`\alpha` of :math:`T_{\mathrm{obs}}(z) = T_0 (1 + z)^\alpha`.
DEFAULT_SNYDER17_SLOPE_ALPHA: float = -2.0

#: Lotz et al. (2011) fraction :math:`C_{\mathrm{merg}}` of projected close
#: pairs that ultimately merge.
DEFAULT_MERGER_PROBABILITY_C_MERG: float = 0.6

#: Fiducial mean stellar mass ratio :math:`\bar{\mu}` for major mergers
#: (:math:`1/4 \le \mu \le 1`).
DEFAULT_MEAN_MASS_RATIO_MU: float = 0.5

#: Upper safe natural-log exponent before IEEE-754 float64 overflow.
_MAX_LN_FLOAT64: float = 709.782_712_893_384

#: Lower natural-log exponent below which IEEE-754 float64 underflows to 0.0.
_MIN_LN_FLOAT64: float = -745.0

#: Positive half of 16-point Gauss-Legendre quadrature nodes on [-1, 1].
_GL16_HALF_X: tuple[float, ...] = (
    0.095_012_509_837_637_44,
    0.281_603_550_779_258_9,
    0.458_016_777_657_227_4,
    0.617_876_244_402_643_8,
    0.755_404_408_355_003,
    0.865_631_202_387_831_8,
    0.944_575_023_073_232_6,
    0.989_400_934_991_649_9,
)

#: Corresponding 16-point Gauss-Legendre quadrature weights on [-1, 1].
_GL16_HALF_W: tuple[float, ...] = (
    0.189_450_610_455_068_5,
    0.182_603_415_044_923_58,
    0.169_156_519_395_002_54,
    0.149_595_988_816_576_74,
    0.124_628_971_255_533_88,
    0.095_158_511_682_492_79,
    0.062_253_523_938_647_894,
    0.027_152_459_411_754_096,
)

#: Minimum number of composite 16-point Gauss-Legendre panels per smooth sub-interval.
_MIN_COMPOSITE_PANELS: int = 16


def _is_bool_like(value: Any) -> bool:
    return isinstance(value, bool) or type(value).__name__ == "bool_"


def _require_finite_float(value: Any, name: str) -> float:
    if _is_bool_like(value) or not isinstance(value, (int, float)):
        raise ValueError(f"{name} must be a finite real number, got {type(value).__name__}")
    out = float(value)
    if not math.isfinite(out):
        raise ValueError(f"{name} must be finite, got {value!r}")
    return out


def _validate_non_negative(value: Any, name: str) -> float:
    out = _require_finite_float(value, name)
    if out < 0.0:
        raise ValueError(f"{name} must be non-negative, got {value!r}")
    return out


def _validate_positive(value: Any, name: str) -> float:
    out = _require_finite_float(value, name)
    if out <= 0.0:
        raise ValueError(f"{name} must be strictly positive, got {value!r}")
    return out


def _validate_unit_interval_closed(value: Any, name: str) -> float:
    out = _require_finite_float(value, name)
    if out < 0.0 or out > 1.0:
        raise ValueError(f"{name} must lie in [0, 1], got {value!r}")
    return out


def _validate_unit_interval_half_open(value: Any, name: str) -> float:
    out = _require_finite_float(value, name)
    if out <= 0.0 or out > 1.0:
        raise ValueError(f"{name} must lie in (0, 1], got {value!r}")
    return out


def _validate_bool(value: Any, name: str) -> bool:
    if not isinstance(value, bool):
        raise ValueError(f"{name} must be a bool, got {type(value).__name__}")
    return value


def _hubble_time_gyr(h0_kms_mpc: float) -> float:
    """Return Hubble time :math:`t_H = 1 / H_0` in Gyr."""
    return MPC_KM / (h0_kms_mpc * GYR_S)


def _ln_hubble_e_from_u(
    u: float,
    omega_m: float,
    omega_k: float,
    omega_lambda: float,
) -> float:
    """Overflow-safe :math:`\\ln E(z)` from :math:`u = \\ln(1 + z)` for :math:`\\Omega_m > 0`."""
    inv_a = math.exp(-u)
    inv_a3 = inv_a * inv_a * inv_a
    scaled_e2 = omega_m + omega_k * inv_a + omega_lambda * inv_a3
    if not math.isfinite(scaled_e2) or scaled_e2 <= 0.0:
        raise ValueError(
            "Cosmological E(z)^2 must be strictly positive over the redshift range; "
            f"got E^2/(1+z)^3={scaled_e2!r} at ln(1+z)={u!r}"
        )
    return 1.5 * u + 0.5 * math.log(scaled_e2)


def _gl16_composite_integrate(
    func: Callable[[float], float],
    a: float,
    b: float,
    n_panels: int,
) -> float:
    """Composite 16-point Gauss-Legendre quadrature on ``[a, b]``."""
    step = (b - a) / n_panels
    half_step = 0.5 * step
    total = 0.0
    for i in range(n_panels):
        mid = a + (i + 0.5) * step
        panel_sum = 0.0
        for x_node, w_node in zip(_GL16_HALF_X, _GL16_HALF_W):
            dx = half_step * x_node
            panel_sum += w_node * (func(mid - dx) + func(mid + dx))
        total += half_step * panel_sum
    return total


@dataclass(frozen=True)
class MergerEvolutionCosmology:
    """Flat or curved :math:`\\Lambda`CDM cosmology for merger rate integration.

    Defaults correspond to Planck Collaboration (2020, A&A, 641, A6, Table 2,
    TT,TE,EE+lowE+lensing+BAO).

    Attributes
    ----------
    h0_kms_mpc : float
        Hubble constant :math:`H_0` in :math:`\\mathrm{km\\,s^{-1}\\,Mpc^{-1}}`.
    omega_m : float
        Present-day total matter density parameter :math:`\\Omega_m > 0`.
    omega_lambda : float
        Present-day dark-energy density parameter :math:`\\Omega_\\Lambda \\ge 0`.
    """

    h0_kms_mpc: float = PLANCK20_H0_KMS_MPC
    omega_m: float = PLANCK20_OMEGA_M
    omega_lambda: float = PLANCK20_OMEGA_LAMBDA

    def __post_init__(self) -> None:
        h0 = _validate_positive(self.h0_kms_mpc, "h0_kms_mpc")
        om = _validate_positive(self.omega_m, "omega_m")
        ol = _validate_non_negative(self.omega_lambda, "omega_lambda")
        object.__setattr__(self, "h0_kms_mpc", h0)
        object.__setattr__(self, "omega_m", om)
        object.__setattr__(self, "omega_lambda", ol)

    @property
    def omega_k(self) -> float:
        """Spatial curvature density parameter :math:`\\Omega_k = 1 - \\Omega_m - \\Omega_\\Lambda`."""
        return 1.0 - self.omega_m - self.omega_lambda


@dataclass(frozen=True)
class PairFractionModel:
    """Parametric close-pair fraction and merger observability model.

    Combines a power-law close-pair fraction :math:`f_{\\mathrm{pair}}(z) =
    f_0 (1 + z)^m` (Conselice 2006; Mundy et al. 2017; Duncan et al. 2019),
    a redshift-evolving observability timescale :math:`T_{\\mathrm{obs}}(z) =
    T_0 (1 + z)^\\alpha` (Snyder et al. 2017; Duncan et al. 2019), and a
    merger probability factor :math:`C_{\\mathrm{merg}}` (Lotz et al. 2011).

    Attributes
    ----------
    f0 : float
        Local (:math:`z = 0`) close-pair fraction normalization :math:`f_0 > 0`.
    slope_m : float
        Power-law redshift evolution exponent :math:`m`.
    t0_gyr : float
        Local (:math:`z = 0`) pair observability timescale :math:`T_0 > 0` in Gyr.
    t_slope_alpha : float
        Redshift scaling exponent :math:`\\alpha` of :math:`T_{\\mathrm{obs}}(z)`.
    c_merg : float
        Fraction of projected close pairs that merge, :math:`C_{\\mathrm{merg}} \\in (0, 1]`.
    clamp_pair_fraction : bool
        If ``True``, clamp :math:`f_{\\mathrm{pair}}(z)` to :math:`[0, 1]`.
    """

    f0: float = DEFAULT_PAIR_FRACTION_F0
    slope_m: float = DEFAULT_PAIR_FRACTION_SLOPE_M
    t0_gyr: float = DEFAULT_SNYDER17_T0_GYR
    t_slope_alpha: float = DEFAULT_SNYDER17_SLOPE_ALPHA
    c_merg: float = DEFAULT_MERGER_PROBABILITY_C_MERG
    clamp_pair_fraction: bool = True

    def __post_init__(self) -> None:
        f0_val = _validate_positive(self.f0, "f0")
        m_val = _require_finite_float(self.slope_m, "slope_m")
        t0_val = _validate_positive(self.t0_gyr, "t0_gyr")
        alpha_val = _require_finite_float(self.t_slope_alpha, "t_slope_alpha")
        c_val = _validate_unit_interval_half_open(self.c_merg, "c_merg")
        clamp_val = _validate_bool(self.clamp_pair_fraction, "clamp_pair_fraction")
        object.__setattr__(self, "f0", f0_val)
        object.__setattr__(self, "slope_m", m_val)
        object.__setattr__(self, "t0_gyr", t0_val)
        object.__setattr__(self, "t_slope_alpha", alpha_val)
        object.__setattr__(self, "c_merg", c_val)
        object.__setattr__(self, "clamp_pair_fraction", clamp_val)


@dataclass(frozen=True)
class CosmicMergerEpochState:
    """Instantaneous close-pair and major merger diagnostics at redshift :math:`z`.

    Attributes
    ----------
    redshift : float
        Evaluation redshift :math:`z \\ge 0`.
    pair_fraction : float
        Close-pair fraction :math:`f_{\\mathrm{pair}}(z)`.
    t_obs_gyr : float
        Close-pair observability timescale :math:`T_{\\mathrm{obs}}(z)` in Gyr.
    merger_rate_gyr_inv : float
        Major merger rate per galaxy :math:`\\mathcal{R}(z)` in :math:`\\mathrm{Gyr}^{-1}`.
    n_gal_mpc3 : float
        Comoving galaxy number density :math:`n_{\\mathrm{gal}}` in :math:`\\mathrm{Mpc}^{-3}`.
    volumetric_merger_rate_gyr_mpc3 : float
        Comoving volumetric merger rate :math:`\\Gamma_{\\mathrm{merg}}(z)` in
        :math:`\\mathrm{Gyr}^{-1}\\,\\mathrm{Mpc}^{-3}`.
    c_merg : float
        Merger probability factor :math:`C_{\\mathrm{merg}} \\in (0, 1]`.
    f0 : float
        Local (:math:`z = 0`) pair-fraction normalization :math:`f_0`.
    slope_m : float
        Pair-fraction redshift slope :math:`m`.
    t0_gyr : float
        Local (:math:`z = 0`) observability timescale :math:`T_0` in Gyr.
    t_slope_alpha : float
        Observability timescale redshift slope :math:`\\alpha`.
    """

    redshift: float
    pair_fraction: float
    t_obs_gyr: float
    merger_rate_gyr_inv: float
    n_gal_mpc3: float
    volumetric_merger_rate_gyr_mpc3: float
    c_merg: float
    f0: float
    slope_m: float
    t0_gyr: float
    t_slope_alpha: float


@dataclass(frozen=True)
class CumulativeMergerSummary:
    """Integrated major merger history and ex-situ stellar mass growth over ``[z_low, z_high]``.

    Attributes
    ----------
    z_low : float
        Lower redshift bound :math:`z_{\\mathrm{low}} \\ge 0`.
    z_high : float
        Upper redshift bound :math:`z_{\\mathrm{high}} \\ge z_{\\mathrm{low}}`.
    n_mergers : float
        Average cumulative number of major mergers :math:`N_{\\mathrm{merg}}`.
    mean_mass_ratio_mu : float
        Mean major-merger stellar mass ratio :math:`\\bar{\\mu} \\in (0, 1]`.
    mass_accretion_fraction : float
        Fractional ex-situ stellar mass growth :math:`\\Delta M_\\star / M_\\star =
        N_{\\mathrm{merg}} \\bar{\\mu}`.
    lookback_delta_t_gyr : float
        Elapsed cosmic time :math:`\\Delta t` between :math:`z_{\\mathrm{high}}` and
        :math:`z_{\\mathrm{low}}` in Gyr.
    mean_merger_rate_gyr_inv : float
        Time-averaged merger rate :math:`N_{\\mathrm{merg}} / \\Delta t` in
        :math:`\\mathrm{Gyr}^{-1}` (``0.0`` when :math:`z_{\\mathrm{low}} = z_{\\mathrm{high}}`).
    """

    z_low: float
    z_high: float
    n_mergers: float
    mean_mass_ratio_mu: float
    mass_accretion_fraction: float
    lookback_delta_t_gyr: float
    mean_merger_rate_gyr_inv: float


def powerlaw_pair_fraction(
    redshift: float,
    *,
    f0: float = DEFAULT_PAIR_FRACTION_F0,
    slope_m: float = DEFAULT_PAIR_FRACTION_SLOPE_M,
    clamp: bool = True,
) -> float:
    """Compute the power-law galaxy close-pair fraction :math:`f_{\\mathrm{pair}}(z)`.

    Evaluates

    .. math::

        f_{\\mathrm{pair}}(z) = f_0 (1 + z)^m

    following Conselice (2006), Man, Zirm & Toft (2016), Mundy et al. (2017),
    and Duncan et al. (2019). When ``clamp=True`` (the default), the returned
    fraction is clamped cleanly to :math:`[0, 1]` without overflowing even at
    very high redshift. At :math:`z = 0`, returns ``min(1.0, f0)`` when clamped
    (exact ``f0`` for all physical :math:`f_0 \\le 1`) and exact ``f0`` when
    unclamped.

    Parameters
    ----------
    redshift : float
        Cosmological redshift :math:`z \\ge 0`.
    f0 : float, optional
        Local (:math:`z = 0`) close-pair fraction normalization :math:`f_0 > 0`.
        Default is ``0.025``.
    slope_m : float, optional
        Power-law redshift evolution slope :math:`m`. Default is ``2.0``.
    clamp : bool, optional
        Whether to clamp the result to :math:`[0, 1]`. Default is ``True``.

    Returns
    -------
    float
        Close-pair fraction :math:`f_{\\mathrm{pair}}(z)` (dimensionless).

    Raises
    ------
    ValueError
        If ``redshift`` is negative or non-finite, ``f0`` is non-positive or
        non-finite, ``slope_m`` is non-finite, ``clamp`` is not a ``bool``,
        any numeric argument is boolean-like, or an unclamped evaluation
        overflows IEEE-754 float64.
    """
    z = _validate_non_negative(redshift, "redshift")
    f0_val = _validate_positive(f0, "f0")
    m_val = _require_finite_float(slope_m, "slope_m")
    clamp_val = _validate_bool(clamp, "clamp")

    if z == 0.0:
        return min(1.0, f0_val) if clamp_val else f0_val

    ln_val = math.log(f0_val) + m_val * math.log1p(z)
    if clamp_val:
        if ln_val >= 0.0:
            return 1.0
        if ln_val < _MIN_LN_FLOAT64:
            return 0.0
        return min(1.0, max(0.0, math.exp(ln_val)))

    if ln_val > _MAX_LN_FLOAT64:
        raise ValueError(
            f"Unclamped powerlaw_pair_fraction overflows float64 at z={z!r}, f0={f0_val!r}, slope_m={m_val!r}"
        )
    if ln_val < _MIN_LN_FLOAT64:
        return 0.0
    return math.exp(ln_val)


def snyder17_pair_observability_time_gyr(
    redshift: float,
    *,
    t0_gyr: float = DEFAULT_SNYDER17_T0_GYR,
    slope_alpha: float = DEFAULT_SNYDER17_SLOPE_ALPHA,
) -> float:
    """Compute the Snyder et al. (2017) / Duncan et al. (2019) pair observability timescale.

    Evaluates the redshift-evolving close-pair observability timescale

    .. math::

        T_{\\mathrm{obs}}(z) = T_0 (1 + z)^\\alpha

    in Gyr, calibrated from the Illustris cosmological hydrodynamic simulation
    by Snyder et al. (2017, MNRAS, 468, 207) and adopted by Duncan et al.
    (2019, ApJ, 876, 110) with :math:`T_0 = 2.4\\,\\mathrm{Gyr}` and
    :math:`\\alpha = -2.0`. Because halo dynamical times decrease toward higher
    redshift, :math:`T_{\\mathrm{obs}}(z)` shortens rapidly with increasing
    :math:`z` for :math:`\\alpha < 0`.

    Parameters
    ----------
    redshift : float
        Cosmological redshift :math:`z \\ge 0`.
    t0_gyr : float, optional
        Local (:math:`z = 0`) observability timescale :math:`T_0 > 0` in Gyr.
        Default is ``2.4``.
    slope_alpha : float, optional
        Power-law redshift scaling exponent :math:`\\alpha`. Default is ``-2.0``.

    Returns
    -------
    float
        Close-pair observability timescale :math:`T_{\\mathrm{obs}}(z)` in Gyr.

    Raises
    ------
    ValueError
        If ``redshift`` is negative or non-finite, ``t0_gyr`` is non-positive
        or non-finite, ``slope_alpha`` is non-finite, any argument is
        boolean-like, or the evaluated timescale overflows or underflows to
        non-positive float64.
    """
    z = _validate_non_negative(redshift, "redshift")
    t0_val = _validate_positive(t0_gyr, "t0_gyr")
    alpha_val = _require_finite_float(slope_alpha, "slope_alpha")

    if z == 0.0:
        return t0_val

    ln_val = math.log(t0_val) + alpha_val * math.log1p(z)
    if ln_val > _MAX_LN_FLOAT64:
        raise ValueError(
            f"snyder17_pair_observability_time_gyr overflows float64 at z={z!r}, "
            f"t0_gyr={t0_val!r}, slope_alpha={alpha_val!r}"
        )
    out = math.exp(ln_val)
    if out <= 0.0 or not math.isfinite(out):
        raise ValueError(f"snyder17_pair_observability_time_gyr underflowed to non-positive value at z={z!r}")
    return out


def merger_rate_per_galaxy_gyr_inv(
    pair_fraction: float,
    t_obs_gyr: float,
    *,
    c_merg: float = DEFAULT_MERGER_PROBABILITY_C_MERG,
) -> float:
    """Compute the Lotz et al. (2011) major merger rate per galaxy :math:`\\mathcal{R}`.

    Evaluates

    .. math::

        \\mathcal{R} = \\frac{C_{\\mathrm{merg}}\\,f_{\\mathrm{pair}}}{T_{\\mathrm{obs}}}

    in :math:`\\mathrm{Gyr}^{-1}`, where :math:`C_{\\mathrm{merg}} \\approx 0.6`
    is the fraction of projected close pairs that merge (Lotz et al. 2011, ApJ,
    742, 103; Mundy et al. 2017; Duncan et al. 2019).

    Parameters
    ----------
    pair_fraction : float
        Close-pair fraction :math:`f_{\\mathrm{pair}} \\in [0, 1]`.
    t_obs_gyr : float
        Pair observability timescale :math:`T_{\\mathrm{obs}} > 0` in Gyr.
    c_merg : float, optional
        Fraction of projected close pairs that actually merge,
        :math:`C_{\\mathrm{merg}} \\in (0, 1]`. Default is ``0.6``.

    Returns
    -------
    float
        Major merger rate per galaxy :math:`\\mathcal{R}` in :math:`\\mathrm{Gyr}^{-1}`.

    Raises
    ------
    ValueError
        If ``pair_fraction`` is outside ``[0, 1]``, ``t_obs_gyr`` is
        non-positive, ``c_merg`` is outside ``(0, 1]``, or any input is
        non-finite or boolean-like.
    """
    f_pair = _validate_unit_interval_closed(pair_fraction, "pair_fraction")
    t_obs = _validate_positive(t_obs_gyr, "t_obs_gyr")
    c_val = _validate_unit_interval_half_open(c_merg, "c_merg")

    if f_pair == 0.0:
        return 0.0
    out = (c_val * f_pair) / t_obs
    if not math.isfinite(out):
        raise ValueError(
            f"merger_rate_per_galaxy_gyr_inv overflowed float64 for "
            f"pair_fraction={f_pair!r}, t_obs_gyr={t_obs!r}, c_merg={c_val!r}"
        )
    return out


def volumetric_merger_rate_gyr_mpc3(
    n_gal_mpc3: float,
    merger_rate_gyr_inv: float,
) -> float:
    """Compute the comoving volumetric galaxy merger rate :math:`\\Gamma_{\\mathrm{merg}}`.

    Evaluates

    .. math::

        \\Gamma_{\\mathrm{merg}} = n_{\\mathrm{gal}}\\,\\mathcal{R}

    in :math:`\\mathrm{Gyr}^{-1}\\,\\mathrm{Mpc}^{-3}` (Lotz et al. 2011;
    Mundy et al. 2017; Duncan et al. 2019).

    Parameters
    ----------
    n_gal_mpc3 : float
        Comoving galaxy number density :math:`n_{\\mathrm{gal}} > 0` in
        :math:`\\mathrm{Mpc}^{-3}`.
    merger_rate_gyr_inv : float
        Major merger rate per galaxy :math:`\\mathcal{R} \\ge 0` in
        :math:`\\mathrm{Gyr}^{-1}`.

    Returns
    -------
    float
        Comoving volumetric merger rate :math:`\\Gamma_{\\mathrm{merg}}` in
        :math:`\\mathrm{Gyr}^{-1}\\,\\mathrm{Mpc}^{-3}`.

    Raises
    ------
    ValueError
        If ``n_gal_mpc3`` is non-positive, ``merger_rate_gyr_inv`` is negative,
        or any input is non-finite or boolean-like.
    """
    n_gal = _validate_positive(n_gal_mpc3, "n_gal_mpc3")
    rate = _validate_non_negative(merger_rate_gyr_inv, "merger_rate_gyr_inv")

    if rate == 0.0:
        return 0.0
    out = n_gal * rate
    if not math.isfinite(out):
        raise ValueError(
            f"volumetric_merger_rate_gyr_mpc3 overflowed float64 for n_gal_mpc3={n_gal!r}, merger_rate_gyr_inv={rate!r}"
        )
    return out


def cosmic_dt_dz_gyr(
    redshift: float,
    *,
    h0_kms_mpc: float = PLANCK20_H0_KMS_MPC,
    omega_m: float = PLANCK20_OMEGA_M,
    omega_lambda: float = PLANCK20_OMEGA_LAMBDA,
) -> float:
    """Compute the cosmic lookback-time derivative :math:`|dt / dz|` in Gyr.

    Evaluates

    .. math::

        \\left|\\frac{dt}{dz}\\right| = \\frac{1}{(1 + z)\\,H_0\\,E(z)}

    with :math:`E(z) = \\sqrt{\\Omega_m (1 + z)^3 + \\Omega_k (1 + z)^2 + \\Omega_\\Lambda}`
    and :math:`\\Omega_k = 1 - \\Omega_m - \\Omega_\\Lambda`.

    Parameters
    ----------
    redshift : float
        Cosmological redshift :math:`z \\ge 0`.
    h0_kms_mpc : float, optional
        Hubble constant :math:`H_0 > 0` in :math:`\\mathrm{km\\,s^{-1}\\,Mpc^{-1}}`.
        Default is Planck (2020) ``67.66``.
    omega_m : float, optional
        Present-day matter density parameter :math:`\\Omega_m > 0`.
        Default is Planck (2020) ``0.3111``.
    omega_lambda : float, optional
        Present-day dark-energy density parameter :math:`\\Omega_\\Lambda \\ge 0`.
        Default is Planck (2020) ``0.6889``.

    Returns
    -------
    float
        Cosmic time derivative :math:`|dt / dz|` in Gyr.

    Raises
    ------
    ValueError
        If inputs fail domain validation or :math:`E(z)^2 \\le 0`.
    """
    z = _validate_non_negative(redshift, "redshift")
    h0 = _validate_positive(h0_kms_mpc, "h0_kms_mpc")
    om = _validate_positive(omega_m, "omega_m")
    ol = _validate_non_negative(omega_lambda, "omega_lambda")
    ok = 1.0 - om - ol

    u = math.log1p(z)
    ln_e = _ln_hubble_e_from_u(u, om, ok, ol)
    t_h = _hubble_time_gyr(h0)
    return t_h * math.exp(-(u + ln_e))


def _integrate_lookback_delta_t_gyr(
    u_low: float,
    u_high: float,
    h0_kms_mpc: float,
    omega_m: float,
    omega_k: float,
    omega_lambda: float,
) -> float:
    """Integrate elapsed cosmic time :math:`\\Delta t = \\int_{u_{\\rm low}}^{u_{\\rm high}} (t_H / E(u))\\,du`."""
    if u_low == u_high:
        return 0.0
    t_h = _hubble_time_gyr(h0_kms_mpc)

    def integrand(u: float) -> float:
        ln_e = _ln_hubble_e_from_u(u, omega_m, omega_k, omega_lambda)
        return t_h * math.exp(-ln_e)

    n_panels = max(_MIN_COMPOSITE_PANELS, int(math.ceil((u_high - u_low) * 16.0)))
    return _gl16_composite_integrate(integrand, u_low, u_high, n_panels)


def cumulative_mergers_between_redshifts(
    z_low: float,
    z_high: float,
    *,
    f0: float = DEFAULT_PAIR_FRACTION_F0,
    slope_m: float = DEFAULT_PAIR_FRACTION_SLOPE_M,
    t0_gyr: float = DEFAULT_SNYDER17_T0_GYR,
    t_slope_alpha: float = DEFAULT_SNYDER17_SLOPE_ALPHA,
    c_merg: float = DEFAULT_MERGER_PROBABILITY_C_MERG,
    h0_kms_mpc: float = PLANCK20_H0_KMS_MPC,
    omega_m: float = PLANCK20_OMEGA_M,
    omega_lambda: float = PLANCK20_OMEGA_LAMBDA,
    clamp_pair_fraction: bool = True,
) -> float:
    """Integrate the average cumulative number of major mergers between ``z_low`` and ``z_high``.

    Evaluates

    .. math::

        N_{\\mathrm{merg}}(z_{\\mathrm{low}}, z_{\\mathrm{high}})
        = \\int_{z_{\\mathrm{low}}}^{z_{\\mathrm{high}}}
          \\mathcal{R}(z)\\,\\left|\\frac{dt}{dz}\\right|\\,dz
        = \\int_{\\ln(1 + z_{\\mathrm{low}})}^{\\ln(1 + z_{\\mathrm{high}})}
          \\frac{C_{\\mathrm{merg}}\\,f_{\\mathrm{pair}}(u)}{T_{\\mathrm{obs}}(u)}
          \\frac{t_H}{E(u)}\\,du

    where :math:`u = \\ln(1 + z)` and :math:`t_H = 1 / H_0` in Gyr (Conselice
    2006; Lotz et al. 2011; Mundy et al. 2017; Snyder et al. 2017; Duncan et
    al. 2019). Integration uses composite 16-point Gauss-Legendre quadrature
    with exact sub-interval splitting at any pair-fraction saturation point
    :math:`u_{\\mathrm{sat}} = -\\ln(f_0) / m`, ensuring machine-level
    additivity :math:`N(z_1, z_2) + N(z_2, z_3) = N(z_1, z_3)`.

    Parameters
    ----------
    z_low : float
        Lower redshift bound :math:`z_{\\mathrm{low}} \\ge 0`.
    z_high : float
        Upper redshift bound :math:`z_{\\mathrm{high}} \\ge z_{\\mathrm{low}}`.
    f0 : float, optional
        Local (:math:`z = 0`) close-pair fraction normalization :math:`f_0 > 0`.
        Default is ``0.025``.
    slope_m : float, optional
        Power-law redshift slope :math:`m` of :math:`f_{\\mathrm{pair}}(z)`.
        Default is ``2.0``.
    t0_gyr : float, optional
        Local (:math:`z = 0`) pair observability timescale :math:`T_0 > 0` in Gyr.
        Default is ``2.4``.
    t_slope_alpha : float, optional
        Redshift scaling exponent :math:`\\alpha` of :math:`T_{\\mathrm{obs}}(z)`.
        Default is ``-2.0``.
    c_merg : float, optional
        Fraction of projected close pairs that merge, :math:`C_{\\mathrm{merg}} \\in (0, 1]`.
        Default is ``0.6``.
    h0_kms_mpc : float, optional
        Hubble constant :math:`H_0 > 0` in :math:`\\mathrm{km\\,s^{-1}\\,Mpc^{-1}}`.
        Default is Planck (2020) ``67.66``.
    omega_m : float, optional
        Present-day matter density parameter :math:`\\Omega_m > 0`.
        Default is Planck (2020) ``0.3111``.
    omega_lambda : float, optional
        Present-day dark-energy density parameter :math:`\\Omega_\\Lambda \\ge 0`.
        Default is Planck (2020) ``0.6889``.
    clamp_pair_fraction : bool, optional
        Whether to clamp :math:`f_{\\mathrm{pair}}(z)` to :math:`[0, 1]` inside
        the integrand. Default is ``True``.

    Returns
    -------
    float
        Average cumulative number of major mergers :math:`N_{\\mathrm{merg}}`
        between ``z_low`` and ``z_high`` (exact ``0.0`` when ``z_low == z_high``).

    Raises
    ------
    ValueError
        If ``z_low > z_high``, any redshift is negative, any parameter fails
        domain validation, any argument is non-finite or boolean-like, or
        :math:`E(z)^2 \\le 0` on the integration interval.
    """
    zl = _validate_non_negative(z_low, "z_low")
    zh = _validate_non_negative(z_high, "z_high")
    if zl > zh:
        raise ValueError(f"z_low must be <= z_high, got z_low={z_low!r}, z_high={z_high!r}")

    f0_val = _validate_positive(f0, "f0")
    m_val = _require_finite_float(slope_m, "slope_m")
    t0_val = _validate_positive(t0_gyr, "t0_gyr")
    alpha_val = _require_finite_float(t_slope_alpha, "t_slope_alpha")
    c_val = _validate_unit_interval_half_open(c_merg, "c_merg")
    h0 = _validate_positive(h0_kms_mpc, "h0_kms_mpc")
    om = _validate_positive(omega_m, "omega_m")
    ol = _validate_non_negative(omega_lambda, "omega_lambda")
    clamp_val = _validate_bool(clamp_pair_fraction, "clamp_pair_fraction")

    ok = 1.0 - om - ol
    u_low = math.log1p(zl)
    u_high = math.log1p(zh)

    # Validate cosmology positivity at the endpoints even when zl == zh.
    _ln_hubble_e_from_u(u_low, om, ok, ol)
    if zl == zh:
        return 0.0
    _ln_hubble_e_from_u(u_high, om, ok, ol)

    t_h = _hubble_time_gyr(h0)
    ln_prefactor_unclamped = math.log(c_val) + math.log(f0_val) - math.log(t0_val) + math.log(t_h)
    ln_prefactor_clamped = math.log(c_val) - math.log(t0_val) + math.log(t_h)
    ln_f0 = math.log(f0_val)

    def integrand(u: float) -> float:
        ln_e = _ln_hubble_e_from_u(u, om, ok, ol)
        if clamp_val and (ln_f0 + m_val * u >= 0.0):
            ln_term = ln_prefactor_clamped - alpha_val * u - ln_e
        else:
            ln_term = ln_prefactor_unclamped + (m_val - alpha_val) * u - ln_e
        if ln_term > _MAX_LN_FLOAT64:
            raise ValueError(f"Merger-rate integrand overflows float64 at ln(1+z)={u!r}")
        if ln_term < _MIN_LN_FLOAT64:
            return 0.0
        return math.exp(ln_term)

    # Split at the pair-fraction clamping kink u_sat = -ln(f0) / m if interior
    # so every Gauss-Legendre sub-interval has a C^infinity smooth integrand.
    breakpoints: list[float] = [u_low]
    if clamp_val and m_val != 0.0:
        u_sat = -ln_f0 / m_val
        if u_low < u_sat < u_high:
            breakpoints.append(u_sat)
    breakpoints.append(u_high)

    total = 0.0
    for seg_start, seg_end in zip(breakpoints, breakpoints[1:]):
        n_panels = max(_MIN_COMPOSITE_PANELS, int(math.ceil((seg_end - seg_start) * 16.0)))
        total += _gl16_composite_integrate(integrand, seg_start, seg_end, n_panels)

    if not math.isfinite(total):
        raise ValueError("cumulative_mergers_between_redshifts produced a non-finite result")
    return total


def merger_mass_accretion_fraction(
    n_mergers: float,
    mean_mass_ratio_mu: float = DEFAULT_MEAN_MASS_RATIO_MU,
) -> float:
    """Compute the fractional ex-situ stellar mass growth from major mergers.

    Evaluates

    .. math::

        \\frac{\\Delta M_\\star}{M_\\star} = N_{\\mathrm{merg}}\\,\\bar{\\mu}

    where :math:`N_{\\mathrm{merg}}` is the cumulative average number of major
    mergers and :math:`\\bar{\\mu} = \\langle M_{\\star,2} / M_{\\star,1} \\rangle`
    is the mean stellar mass ratio of merging companions (Man, Zirm & Toft
    2016; Mundy et al. 2017; Duncan et al. 2019).

    Parameters
    ----------
    n_mergers : float
        Cumulative number of mergers :math:`N_{\\mathrm{merg}} \\ge 0`.
    mean_mass_ratio_mu : float, optional
        Mean merger mass ratio :math:`\\bar{\\mu} \\in (0, 1]`. Default is ``0.5``.

    Returns
    -------
    float
        Fractional stellar mass growth :math:`\\Delta M_\\star / M_\\star`.

    Raises
    ------
    ValueError
        If ``n_mergers`` is negative, ``mean_mass_ratio_mu`` is outside
        ``(0, 1]``, or any input is non-finite or boolean-like.
    """
    n_val = _validate_non_negative(n_mergers, "n_mergers")
    mu_val = _validate_unit_interval_half_open(mean_mass_ratio_mu, "mean_mass_ratio_mu")

    if n_val == 0.0:
        return 0.0
    out = n_val * mu_val
    if not math.isfinite(out):
        raise ValueError(
            f"merger_mass_accretion_fraction overflowed float64 for n_mergers={n_val!r}, mean_mass_ratio_mu={mu_val!r}"
        )
    return out


def cosmic_merger_epoch_state(
    redshift: float,
    n_gal_mpc3: float,
    *,
    f0: float = DEFAULT_PAIR_FRACTION_F0,
    slope_m: float = DEFAULT_PAIR_FRACTION_SLOPE_M,
    t0_gyr: float = DEFAULT_SNYDER17_T0_GYR,
    t_slope_alpha: float = DEFAULT_SNYDER17_SLOPE_ALPHA,
    c_merg: float = DEFAULT_MERGER_PROBABILITY_C_MERG,
    clamp_pair_fraction: bool = True,
) -> CosmicMergerEpochState:
    """Evaluate all instantaneous close-pair and major merger quantities at redshift :math:`z`.

    Parameters
    ----------
    redshift : float
        Cosmological redshift :math:`z \\ge 0`.
    n_gal_mpc3 : float
        Comoving galaxy number density :math:`n_{\\mathrm{gal}} > 0` in
        :math:`\\mathrm{Mpc}^{-3}`.
    f0 : float, optional
        Local (:math:`z = 0`) pair-fraction normalization :math:`f_0 > 0`.
    slope_m : float, optional
        Power-law pair-fraction slope :math:`m`.
    t0_gyr : float, optional
        Local (:math:`z = 0`) pair observability timescale :math:`T_0 > 0` in Gyr.
    t_slope_alpha : float, optional
        Observability timescale redshift scaling exponent :math:`\\alpha`.
    c_merg : float, optional
        Merger probability factor :math:`C_{\\mathrm{merg}} \\in (0, 1]`.
    clamp_pair_fraction : bool, optional
        Whether to clamp :math:`f_{\\mathrm{pair}}(z)` to :math:`[0, 1]`.
        Default is ``True``.

    Returns
    -------
    CosmicMergerEpochState
        Frozen snapshot of close-pair fraction, observability timescale,
        per-galaxy merger rate, and volumetric merger rate at ``redshift``.
    """
    z = _validate_non_negative(redshift, "redshift")
    n_gal = _validate_positive(n_gal_mpc3, "n_gal_mpc3")
    model = PairFractionModel(
        f0=f0,
        slope_m=slope_m,
        t0_gyr=t0_gyr,
        t_slope_alpha=t_slope_alpha,
        c_merg=c_merg,
        clamp_pair_fraction=clamp_pair_fraction,
    )
    f_pair = powerlaw_pair_fraction(
        z,
        f0=model.f0,
        slope_m=model.slope_m,
        clamp=model.clamp_pair_fraction,
    )
    t_obs = snyder17_pair_observability_time_gyr(
        z,
        t0_gyr=model.t0_gyr,
        slope_alpha=model.t_slope_alpha,
    )
    rate = merger_rate_per_galaxy_gyr_inv(f_pair, t_obs, c_merg=model.c_merg)
    vol_rate = volumetric_merger_rate_gyr_mpc3(n_gal, rate)
    return CosmicMergerEpochState(
        redshift=z,
        pair_fraction=f_pair,
        t_obs_gyr=t_obs,
        merger_rate_gyr_inv=rate,
        n_gal_mpc3=n_gal,
        volumetric_merger_rate_gyr_mpc3=vol_rate,
        c_merg=model.c_merg,
        f0=model.f0,
        slope_m=model.slope_m,
        t0_gyr=model.t0_gyr,
        t_slope_alpha=model.t_slope_alpha,
    )


def cumulative_merger_summary(
    z_low: float,
    z_high: float,
    *,
    mean_mass_ratio_mu: float = DEFAULT_MEAN_MASS_RATIO_MU,
    f0: float = DEFAULT_PAIR_FRACTION_F0,
    slope_m: float = DEFAULT_PAIR_FRACTION_SLOPE_M,
    t0_gyr: float = DEFAULT_SNYDER17_T0_GYR,
    t_slope_alpha: float = DEFAULT_SNYDER17_SLOPE_ALPHA,
    c_merg: float = DEFAULT_MERGER_PROBABILITY_C_MERG,
    h0_kms_mpc: float = PLANCK20_H0_KMS_MPC,
    omega_m: float = PLANCK20_OMEGA_M,
    omega_lambda: float = PLANCK20_OMEGA_LAMBDA,
    clamp_pair_fraction: bool = True,
) -> CumulativeMergerSummary:
    """Compute integrated major merger count, elapsed time, and ex-situ mass growth.

    Parameters
    ----------
    z_low : float
        Lower redshift bound :math:`z_{\\mathrm{low}} \\ge 0`.
    z_high : float
        Upper redshift bound :math:`z_{\\mathrm{high}} \\ge z_{\\mathrm{low}}`.
    mean_mass_ratio_mu : float, optional
        Mean merger mass ratio :math:`\\bar{\\mu} \\in (0, 1]`. Default is ``0.5``.
    f0 : float, optional
        Local (:math:`z = 0`) pair-fraction normalization :math:`f_0 > 0`.
    slope_m : float, optional
        Power-law pair-fraction slope :math:`m`.
    t0_gyr : float, optional
        Local (:math:`z = 0`) observability timescale :math:`T_0 > 0` in Gyr.
    t_slope_alpha : float, optional
        Observability timescale redshift scaling exponent :math:`\\alpha`.
    c_merg : float, optional
        Merger probability factor :math:`C_{\\mathrm{merg}} \\in (0, 1]`.
    h0_kms_mpc : float, optional
        Hubble constant :math:`H_0 > 0` in :math:`\\mathrm{km\\,s^{-1}\\,Mpc^{-1}}`.
    omega_m : float, optional
        Present-day matter density parameter :math:`\\Omega_m > 0`.
    omega_lambda : float, optional
        Present-day dark-energy density parameter :math:`\\Omega_\\Lambda \\ge 0`.
    clamp_pair_fraction : bool, optional
        Whether to clamp :math:`f_{\\mathrm{pair}}(z)` to :math:`[0, 1]`.
        Default is ``True``.

    Returns
    -------
    CumulativeMergerSummary
        Frozen summary of cumulative mergers, fractional stellar mass growth,
        elapsed cosmic time, and time-averaged merger rate over ``[z_low, z_high]``.
    """
    zl = _validate_non_negative(z_low, "z_low")
    zh = _validate_non_negative(z_high, "z_high")
    mu_val = _validate_unit_interval_half_open(mean_mass_ratio_mu, "mean_mass_ratio_mu")
    cosmo = MergerEvolutionCosmology(
        h0_kms_mpc=h0_kms_mpc,
        omega_m=omega_m,
        omega_lambda=omega_lambda,
    )
    n_merg = cumulative_mergers_between_redshifts(
        zl,
        zh,
        f0=f0,
        slope_m=slope_m,
        t0_gyr=t0_gyr,
        t_slope_alpha=t_slope_alpha,
        c_merg=c_merg,
        h0_kms_mpc=cosmo.h0_kms_mpc,
        omega_m=cosmo.omega_m,
        omega_lambda=cosmo.omega_lambda,
        clamp_pair_fraction=clamp_pair_fraction,
    )
    delta_t = _integrate_lookback_delta_t_gyr(
        math.log1p(zl),
        math.log1p(zh),
        cosmo.h0_kms_mpc,
        cosmo.omega_m,
        cosmo.omega_k,
        cosmo.omega_lambda,
    )
    mass_frac = merger_mass_accretion_fraction(n_merg, mean_mass_ratio_mu=mu_val)
    mean_rate = n_merg / delta_t if delta_t > 0.0 else 0.0
    return CumulativeMergerSummary(
        z_low=zl,
        z_high=zh,
        n_mergers=n_merg,
        mean_mass_ratio_mu=mu_val,
        mass_accretion_fraction=mass_frac,
        lookback_delta_t_gyr=delta_t,
        mean_merger_rate_gyr_inv=mean_rate,
    )
