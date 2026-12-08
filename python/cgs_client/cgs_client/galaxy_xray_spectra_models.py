"""Pure-Python X-ray spectral diagnostics (K-correction, hardness, band ratios & C-stat).

Zero-dependency, offline utilities implementing standard extragalactic and
high-energy X-ray spectral diagnostics for AGN, galaxies, and hot halos:

- Power-law photon-index to energy-index conversion
  :math:`\\alpha_E = \\Gamma - 1` (Arnaud 1996).
- Multiplicative X-ray band :math:`K`-correction factor
  :math:`(1 + z)^{\\Gamma - 2}` and unabsorbed rest-frame band luminosity
  :math:`L_X = 4\\pi D_L^2 F_{\\mathrm{obs}} (1 + z)^{\\Gamma - 2}`
  (Brandt & Alexander 2015; Luo et al. 2017).
- Exact analytical power-law band-to-band energy flux conversion factor
  :math:`F([E_{1,\\mathrm{out}}, E_{2,\\mathrm{out}}]) / F([E_{1,\\mathrm{in}}, E_{2,\\mathrm{in}}])`
  with exact :math:`\\Gamma = 2` logarithmic limit and smooth ``math.expm1``
  evaluation near :math:`|\\Gamma - 2| < 10^{-7}`.
- Standard X-ray hardness ratio :math:`\\mathrm{HR} = (H - S) / (H + S)` and
  Poisson uncertainty propagation (Luo et al. 2017).
- Cash (1979) / Kaastra (2017) modified Poisson goodness-of-fit
  :math:`C`-statistic
  :math:`C = 2 \\sum_i [M_i - N_i + N_i \\ln(N_i / M_i)]` with the exact
  :math:`0 \\ln 0 = 0` convention for zero-count bins.

All astronomical length constants follow IAU 2012/2015 exact CGS definitions.

References
----------
- Cash, W. (1979), ApJ, 228, 939
  (parameter estimation in astronomy through application of the likelihood ratio;
  Poisson :math:`C`-statistic).
- Arnaud, K. A. (1996), ASP Conf. Ser., 101, 17
  (XSPEC X-ray spectral fitting package conventions for power-law spectra and
  the modified :math:`C`-statistic).
- Brandt, W. N., & Alexander, D. M. (2015), A&ARv, 23, 1
  (cosmic X-ray surveys of distant active galaxies; canonical unabsorbed AGN
  :math:`\\Gamma = 1.8` power-law :math:`K`-corrections).
- Kaastra, J. S. (2017), A&A, 605, A51
  (expected value and variance of the Cash / :math:`C`-statistic for Poisson
  spectral fitting).
- Luo, B., Brandt, W. N., Xue, Y. Q., et al. (2017), ApJS, 228, 2
  (Chandra Deep Field-South 7 Ms catalog; band conversions, hardness ratios,
  and rest-frame luminosity conventions).
"""

from __future__ import annotations

from dataclasses import dataclass
import math
from typing import Any, Sequence

__all__ = [
    "AU_CM",
    "DEFAULT_PHOTON_INDEX_GAMMA",
    "FLAT_SPECTRUM_GAMMA",
    "GAMMA_TWO_TRANSITION_TOL",
    "MPC_CM",
    "PC_CM",
    "CashStatisticResult",
    "XRayHardnessDiagnostic",
    "XRayPowerLawLuminosity",
    "cash79_c_statistic",
    "evaluate_cash79_c_statistic",
    "evaluate_xray_hardness",
    "evaluate_xray_powerlaw_luminosity",
    "xray_band_flux_conversion_factor",
    "xray_hardness_ratio",
    "xray_photon_to_energy_index",
    "xray_powerlaw_k_correction_factor",
    "xray_rest_luminosity_erg_s",
]

#: Exact astronomical unit in cm (IAU 2012 Resolution B2).
AU_CM: float = 1.495_978_707e13

#: Parsec in cm defined as ``(648000 / pi) * AU_CM`` (IAU 2015 Resolution B2).
PC_CM: float = (648_000.0 / math.pi) * AU_CM

#: Megaparsec in cm (``10^6 pc``).
MPC_CM: float = 1.0e6 * PC_CM

#: Canonical intrinsic unabsorbed AGN X-ray photon index :math:`\\Gamma = 1.8`
#: (Brandt & Alexander 2015; Luo et al. 2017).
DEFAULT_PHOTON_INDEX_GAMMA: float = 1.8

#: Flat energy-per-decade photon index :math:`\\Gamma = 2.0`
#: (:math:`\\alpha_E = 1`, where :math:`E F_E = \\mathrm{const}`).
FLAT_SPECTRUM_GAMMA: float = 2.0

#: Tolerance :math:`|\\Gamma - 2| < 10^{-7}` for the near-:math:`\\Gamma = 2`
#: continuous ``math.expm1`` transition in band flux conversions.
GAMMA_TWO_TRANSITION_TOL: float = 1.0e-7

#: Relative-difference threshold below which the Cash (1979) per-bin deviance
#: uses its exact positive-definite Taylor expansion to avoid catastrophic
#: cancellation.
_CASH_SMALL_DELTA_TOL: float = 1.0e-4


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


def _validate_positive_int(value: Any, name: str) -> int:
    if _is_bool_like(value) or not isinstance(value, int):
        raise ValueError(f"{name} must be a positive integer, got {type(value).__name__}")
    if value <= 0:
        raise ValueError(f"{name} must be strictly positive, got {value!r}")
    return value


def _validate_non_negative_int(value: Any, name: str) -> int:
    if _is_bool_like(value) or not isinstance(value, int):
        raise ValueError(f"{name} must be a non-negative integer, got {type(value).__name__}")
    if value < 0:
        raise ValueError(f"{name} must be non-negative, got {value!r}")
    return value


def _pow_checked(base: float, exponent: float, quantity: str) -> float:
    try:
        out = math.pow(base, exponent)
    except (OverflowError, ValueError) as exc:
        raise ValueError(f"{quantity} failed for base={base!r}, exponent={exponent!r}") from exc
    if not math.isfinite(out):
        raise ValueError(f"{quantity} is non-finite for base={base!r}, exponent={exponent!r}")
    return out


def _exp_checked(arg: float, quantity: str) -> float:
    try:
        out = math.exp(arg)
    except OverflowError as exc:
        raise ValueError(f"{quantity} overflowed for exponent={arg!r}") from exc
    if not math.isfinite(out):
        raise ValueError(f"{quantity} is non-finite for exponent={arg!r}")
    return out


def _validate_energy_band(
    e1_kev: Any,
    e2_kev: Any,
    e1_name: str,
    e2_name: str,
) -> tuple[float, float]:
    e1 = _validate_positive(e1_kev, e1_name)
    e2 = _validate_positive(e2_kev, e2_name)
    if e1 >= e2:
        raise ValueError(f"{e1_name} must be strictly less than {e2_name}, got {e1!r} >= {e2!r}")
    return e1, e2


def _validate_count_sequences(
    observed_counts: Sequence[float],
    model_counts: Sequence[float],
) -> tuple[list[float], list[float]]:
    if isinstance(observed_counts, (str, bytes, bytearray)):
        raise ValueError("observed_counts must be a sequence of finite real numbers, not text/bytes")
    if isinstance(model_counts, (str, bytes, bytearray)):
        raise ValueError("model_counts must be a sequence of finite real numbers, not text/bytes")
    if not isinstance(observed_counts, Sequence):
        raise ValueError(
            f"observed_counts must be a Sequence, got {type(observed_counts).__name__}"
        )
    if not isinstance(model_counts, Sequence):
        raise ValueError(f"model_counts must be a Sequence, got {type(model_counts).__name__}")
    if len(observed_counts) == 0:
        raise ValueError("observed_counts must be non-empty")
    if len(observed_counts) != len(model_counts):
        raise ValueError(
            "observed_counts and model_counts must have equal length, "
            f"got {len(observed_counts)} and {len(model_counts)}"
        )

    obs = [_validate_non_negative(n_val, f"observed_counts[{i}]") for i, n_val in enumerate(observed_counts)]
    mod = [_validate_positive(m_val, f"model_counts[{i}]") for i, m_val in enumerate(model_counts)]
    return obs, mod


@dataclass(frozen=True)
class XRayPowerLawLuminosity:
    """Rest-frame X-ray power-law band luminosity and K-correction summary.

    Attributes
    ----------
    flux_obs_cgs : float
        Observed-frame unabsorbed energy flux :math:`F_{\\mathrm{obs}}`
        in :math:`\\mathrm{erg\\,s^{-1}\\,cm^{-2}}`.
    luminosity_distance_mpc : float
        Luminosity distance :math:`D_L` in :math:`\\mathrm{Mpc}`.
    redshift : float
        Source cosmological redshift :math:`z \\ge 0`.
    photon_index_gamma : float
        Power-law photon index :math:`\\Gamma` in
        :math:`dN/dE \\propto E^{-\\Gamma}`.
    energy_index_alpha : float
        Energy spectral index :math:`\\alpha_E = \\Gamma - 1` in
        :math:`F_E \\propto E^{-\\alpha_E}`.
    k_correction_factor : float
        Multiplicative X-ray band :math:`K`-correction factor
        :math:`(1 + z)^{\\Gamma - 2}`.
    luminosity_rest_erg_s : float
        Rest-frame unabsorbed band luminosity
        :math:`L_X = 4\\pi D_L^2 F_{\\mathrm{obs}} (1 + z)^{\\Gamma - 2}`
        in :math:`\\mathrm{erg\\,s^{-1}}`.
    """

    flux_obs_cgs: float
    luminosity_distance_mpc: float
    redshift: float
    photon_index_gamma: float
    energy_index_alpha: float
    k_correction_factor: float
    luminosity_rest_erg_s: float

    def __post_init__(self) -> None:
        _validate_positive(self.flux_obs_cgs, "flux_obs_cgs")
        _validate_positive(self.luminosity_distance_mpc, "luminosity_distance_mpc")
        _validate_non_negative(self.redshift, "redshift")
        _require_finite_float(self.photon_index_gamma, "photon_index_gamma")
        _require_finite_float(self.energy_index_alpha, "energy_index_alpha")
        _validate_positive(self.k_correction_factor, "k_correction_factor")
        _validate_positive(self.luminosity_rest_erg_s, "luminosity_rest_erg_s")


@dataclass(frozen=True)
class XRayHardnessDiagnostic:
    """X-ray hardness ratio diagnostic with Poisson uncertainty.

    Attributes
    ----------
    hard_counts : float
        Net photon counts :math:`H \\ge 0` in the hard energy band.
    soft_counts : float
        Net photon counts :math:`S \\ge 0` in the soft energy band.
    total_counts : float
        Combined counts :math:`H + S > 0`.
    hardness_ratio : float
        Standard hardness ratio :math:`\\mathrm{HR} = (H - S) / (H + S)`
        in :math:`[-1, 1]`.
    hardness_uncertainty : float
        First-order Poisson uncertainty
        :math:`\\sigma_{\\mathrm{HR}} = 2\\sqrt{H S} / (H + S)^{3/2} \\ge 0`.
    """

    hard_counts: float
    soft_counts: float
    total_counts: float
    hardness_ratio: float
    hardness_uncertainty: float

    def __post_init__(self) -> None:
        _validate_non_negative(self.hard_counts, "hard_counts")
        _validate_non_negative(self.soft_counts, "soft_counts")
        _validate_positive(self.total_counts, "total_counts")
        hr = _require_finite_float(self.hardness_ratio, "hardness_ratio")
        if hr < -1.0 or hr > 1.0:
            raise ValueError(f"hardness_ratio must lie in [-1, 1], got {self.hardness_ratio!r}")
        _validate_non_negative(self.hardness_uncertainty, "hardness_uncertainty")


@dataclass(frozen=True)
class CashStatisticResult:
    """Summary of a Cash (1979) / Kaastra (2017) Poisson spectral fit evaluation.

    Attributes
    ----------
    c_statistic : float
        Modified Poisson :math:`C`-statistic :math:`C \\ge 0`.
    n_bins : int
        Number of spectral bins :math:`N_{\\mathrm{bins}} \\ge 1`.
    total_observed_counts : float
        Sum of observed counts :math:`\\sum_i N_i \\ge 0`.
    total_model_counts : float
        Sum of expected model counts :math:`\\sum_i M_i > 0`.
    n_zero_bins : int
        Number of bins with :math:`N_i = 0`.
    """

    c_statistic: float
    n_bins: int
    total_observed_counts: float
    total_model_counts: float
    n_zero_bins: int

    def __post_init__(self) -> None:
        _validate_non_negative(self.c_statistic, "c_statistic")
        n_bins = _validate_positive_int(self.n_bins, "n_bins")
        _validate_non_negative(self.total_observed_counts, "total_observed_counts")
        _validate_positive(self.total_model_counts, "total_model_counts")
        n_zero = _validate_non_negative_int(self.n_zero_bins, "n_zero_bins")
        if n_zero > n_bins:
            raise ValueError(f"n_zero_bins ({n_zero}) cannot exceed n_bins ({n_bins})")


def xray_photon_to_energy_index(photon_index_gamma: float) -> float:
    """Convert X-ray photon index :math:`\\Gamma` to energy index :math:`\\alpha_E`.

    For a power-law photon number spectrum :math:`dN/dE \\propto E^{-\\Gamma}`,
    the specific energy flux scales as :math:`F_E = E \\, dN/dE \\propto E^{-\\alpha_E}`
    with

    .. math::

        \\alpha_E = \\Gamma - 1

    (Arnaud 1996; Brandt & Alexander 2015).

    Parameters
    ----------
    photon_index_gamma : float
        Power-law photon index :math:`\\Gamma` (dimensionless).

    Returns
    -------
    float
        Energy spectral index :math:`\\alpha_E = \\Gamma - 1`.
    """
    gamma = _require_finite_float(photon_index_gamma, "photon_index_gamma")
    return gamma - 1.0


def xray_powerlaw_k_correction_factor(
    redshift: float,
    *,
    photon_index_gamma: float = DEFAULT_PHOTON_INDEX_GAMMA,
) -> float:
    """Multiplicative X-ray power-law :math:`K`-correction factor.

    Computes the factor :math:`(1 + z)^{\\Gamma - 2}` that converts an
    observed-frame energy-band flux :math:`F_{\\mathrm{obs}}` over
    :math:`[E_1, E_2]` to the same rest-frame energy band :math:`[E_1, E_2]`
    for a power-law photon spectrum :math:`dN/dE \\propto E^{-\\Gamma}`:

    .. math::

        L_{\\mathrm{rest}} = 4\\pi D_L^2 F_{\\mathrm{obs}} (1 + z)^{\\Gamma - 2}

    (Brandt & Alexander 2015; Luo et al. 2017). Returns exact ``1.0`` when
    :math:`z = 0` or :math:`\\Gamma = 2.0`.

    Parameters
    ----------
    redshift : float
        Cosmological redshift :math:`z \\ge 0`.
    photon_index_gamma : float, optional
        Power-law photon index :math:`\\Gamma` (default ``1.8``).

    Returns
    -------
    float
        Dimensionless multiplicative :math:`K`-correction factor
        :math:`(1 + z)^{\\Gamma - 2} > 0`.
    """
    z = _validate_non_negative(redshift, "redshift")
    gamma = _require_finite_float(photon_index_gamma, "photon_index_gamma")
    if z == 0.0 or gamma == FLAT_SPECTRUM_GAMMA:
        return 1.0
    return _pow_checked(1.0 + z, gamma - 2.0, "xray_powerlaw_k_correction_factor")


def xray_rest_luminosity_erg_s(
    flux_obs_cgs: float,
    luminosity_distance_mpc: float,
    redshift: float,
    *,
    photon_index_gamma: float = DEFAULT_PHOTON_INDEX_GAMMA,
) -> float:
    """Unabsorbed rest-frame X-ray band luminosity in :math:`\\mathrm{erg\\,s^{-1}}`.

    Computes

    .. math::

        L_X = 4\\pi D_L^2 F_{\\mathrm{obs}} (1 + z)^{\\Gamma - 2}

    converting the observed-frame band flux :math:`F_{\\mathrm{obs}}` to the
    corresponding rest-frame band luminosity assuming a power-law photon
    spectrum :math:`dN/dE \\propto E^{-\\Gamma}` (Brandt & Alexander 2015;
    Luo et al. 2017).

    Parameters
    ----------
    flux_obs_cgs : float
        Observed-frame unabsorbed X-ray flux in
        :math:`\\mathrm{erg\\,s^{-1}\\,cm^{-2}}` (strictly positive).
    luminosity_distance_mpc : float
        Luminosity distance :math:`D_L` in :math:`\\mathrm{Mpc}`
        (strictly positive).
    redshift : float
        Source redshift :math:`z \\ge 0`.
    photon_index_gamma : float, optional
        Power-law photon index :math:`\\Gamma` (default ``1.8``).

    Returns
    -------
    float
        Rest-frame X-ray band luminosity :math:`L_X` in
        :math:`\\mathrm{erg\\,s^{-1}}`.
    """
    flux = _validate_positive(flux_obs_cgs, "flux_obs_cgs")
    d_l_mpc = _validate_positive(luminosity_distance_mpc, "luminosity_distance_mpc")
    k_corr = xray_powerlaw_k_correction_factor(redshift, photon_index_gamma=photon_index_gamma)

    d_l_cm = d_l_mpc * MPC_CM
    l_x = 4.0 * math.pi * d_l_cm * d_l_cm * flux * k_corr
    if not math.isfinite(l_x) or l_x <= 0.0:
        raise ValueError(
            "xray_rest_luminosity_erg_s overflowed or underflowed to a non-positive/non-finite value"
        )
    return l_x


def xray_band_flux_conversion_factor(
    e1_in_kev: float,
    e2_in_kev: float,
    e1_out_kev: float,
    e2_out_kev: float,
    *,
    photon_index_gamma: float = DEFAULT_PHOTON_INDEX_GAMMA,
) -> float:
    """Analytical power-law band-to-band X-ray energy flux conversion factor.

    For a power-law photon spectrum :math:`dN/dE \\propto E^{-\\Gamma}`, the
    integrated energy flux across :math:`[E_1, E_2]` is

    .. math::

        F([E_1, E_2]) \\propto \\int_{E_1}^{E_2} E \\cdot E^{-\\Gamma}\\,dE
        = \\int_{E_1}^{E_2} E^{1 - \\Gamma}\\,dE.

    This function returns the exact ratio
    :math:`F([E_{1,\\mathrm{out}}, E_{2,\\mathrm{out}}]) / F([E_{1,\\mathrm{in}}, E_{2,\\mathrm{in}}])`:

    - For :math:`\\Gamma = 2`: exact
      :math:`\\ln(E_{2,\\mathrm{out}} / E_{1,\\mathrm{out}}) / \\ln(E_{2,\\mathrm{in}} / E_{1,\\mathrm{in}})`.
    - For :math:`\\Gamma \\ne 2` (including a smooth, cancellation-free
      ``math.expm1`` evaluation across :math:`|\\Gamma - 2| < 10^{-7}`):
      exact analytical ratio evaluated via non-positive ``math.expm1``
      arguments so neither cancellation near :math:`\\Gamma = 2` nor
      spurious overflow for steep slopes can occur.

    Parameters
    ----------
    e1_in_kev : float
        Lower bound of the input energy band in :math:`\\mathrm{keV}` (:math:`> 0`).
    e2_in_kev : float
        Upper bound of the input energy band in :math:`\\mathrm{keV}` (:math:`> E_{1,\\mathrm{in}}`).
    e1_out_kev : float
        Lower bound of the output energy band in :math:`\\mathrm{keV}` (:math:`> 0`).
    e2_out_kev : float
        Upper bound of the output energy band in :math:`\\mathrm{keV}` (:math:`> E_{1,\\mathrm{out}}`).
    photon_index_gamma : float, optional
        Power-law photon index :math:`\\Gamma` (default ``1.8``).

    Returns
    -------
    float
        Dimensionless multiplicative factor converting energy flux from
        :math:`[E_{1,\\mathrm{in}}, E_{2,\\mathrm{in}}]` to
        :math:`[E_{1,\\mathrm{out}}, E_{2,\\mathrm{out}}]`.
    """
    e1_in, e2_in = _validate_energy_band(e1_in_kev, e2_in_kev, "e1_in_kev", "e2_in_kev")
    e1_out, e2_out = _validate_energy_band(e1_out_kev, e2_out_kev, "e1_out_kev", "e2_out_kev")
    gamma = _require_finite_float(photon_index_gamma, "photon_index_gamma")

    if e1_in == e1_out and e2_in == e2_out:
        return 1.0

    log_width_in = math.log(e2_in / e1_in)
    log_width_out = math.log(e2_out / e1_out)

    p = 2.0 - gamma
    if p == 0.0:
        return log_width_out / log_width_in

    if abs(p) < GAMMA_TWO_TRANSITION_TOL:
        u_in = p * log_width_in
        u_out = p * log_width_out
        if u_in == 0.0 or u_out == 0.0:
            return log_width_out / log_width_in
        prefactor = _exp_checked(
            p * math.log(e1_out / e1_in),
            "xray_band_flux_conversion_factor",
        )
        return prefactor * (math.expm1(u_out) / math.expm1(u_in))

    # Factor out the dominant band edge so the expm1 argument is strictly negative,
    # preventing intermediate overflow for steep positive or negative slopes.
    if p > 0.0:
        log_anchor_ratio = math.log(e2_out / e2_in)
        q = -p
    else:
        log_anchor_ratio = math.log(e1_out / e1_in)
        q = p

    prefactor = _exp_checked(p * log_anchor_ratio, "xray_band_flux_conversion_factor")
    denom = math.expm1(q * log_width_in)
    numer = math.expm1(q * log_width_out)
    ratio = prefactor * (numer / denom)
    if not math.isfinite(ratio) or ratio <= 0.0:
        raise ValueError(
            "xray_band_flux_conversion_factor overflowed or underflowed to a non-positive/non-finite value"
        )
    return ratio


def xray_hardness_ratio(hard_counts: float, soft_counts: float) -> float:
    """Standard X-ray hardness ratio :math:`\\mathrm{HR} = (H - S) / (H + S)`.

    Defined over :math:`[-1, 1]` for non-negative hard-band counts :math:`H`
    and soft-band counts :math:`S` with :math:`H + S > 0` (Luo et al. 2017):

    - :math:`\\mathrm{HR} = +1.0` for purely hard emission (:math:`S = 0, H > 0`).
    - :math:`\\mathrm{HR} = -1.0` for purely soft emission (:math:`H = 0, S > 0`).
    - :math:`\\mathrm{HR} = 0.0` for equal hard and soft counts (:math:`H = S > 0`).

    Parameters
    ----------
    hard_counts : float
        Hard-band counts :math:`H \\ge 0`.
    soft_counts : float
        Soft-band counts :math:`S \\ge 0`.

    Returns
    -------
    float
        Hardness ratio :math:`\\mathrm{HR} \\in [-1, 1]`.
    """
    hard = _validate_non_negative(hard_counts, "hard_counts")
    soft = _validate_non_negative(soft_counts, "soft_counts")
    if hard == 0.0 and soft == 0.0:
        raise ValueError("hard_counts + soft_counts must be strictly positive, got both 0")
    if soft == 0.0:
        return 1.0
    if hard == 0.0:
        return -1.0
    if hard == soft:
        return 0.0

    scale = max(hard, soft)
    h_scaled = hard / scale
    s_scaled = soft / scale
    return (h_scaled - s_scaled) / (h_scaled + s_scaled)


def cash79_c_statistic(
    observed_counts: Sequence[float],
    model_counts: Sequence[float],
) -> float:
    """Cash (1979) / Kaastra (2017) modified Poisson :math:`C`-statistic.

    Computes the goodness-of-fit Poisson deviance statistic (Cash 1979,
    ApJ, 228, 939; Arnaud 1996; Kaastra 2017, A&A, 605, A51):

    .. math::

        C = 2 \\sum_{i} \\left(M_i - N_i + N_i \\ln\\frac{N_i}{M_i}\\right) \\ge 0

    using the exact :math:`0 \\ln 0 = 0` convention for zero-count bins
    (:math:`N_i = 0`, contributing :math:`2 M_i`). Exact ``0.0`` is returned
    when :math:`N_i = M_i` in every bin, and a positive-definite Taylor
    expansion is used for :math:`|N_i - M_i| / M_i < 10^{-4}` so tiny
    mismatches never cancel to zero or negative values.

    Parameters
    ----------
    observed_counts : Sequence[float]
        Non-empty sequence of observed counts :math:`N_i \\ge 0`.
    model_counts : Sequence[float]
        Sequence of expected model counts :math:`M_i > 0` with the same
        length as ``observed_counts``.

    Returns
    -------
    float
        Modified Poisson :math:`C`-statistic :math:`C \\ge 0`.
    """
    obs, mod = _validate_count_sequences(observed_counts, model_counts)

    terms: list[float] = []
    for n_i, m_i in zip(obs, mod):
        if n_i == 0.0:
            terms.append(m_i)
        elif n_i == m_i:
            terms.append(0.0)
        else:
            delta = (n_i - m_i) / m_i
            if abs(delta) < _CASH_SMALL_DELTA_TOL:
                # -delta + (1 + delta) * ln(1 + delta)
                # = delta^2/2 - delta^3/6 + delta^4/12 - delta^5/20 + ...
                d2 = delta * delta
                term = m_i * d2 * (0.5 - delta * (1.0 / 6.0 - delta * (1.0 / 12.0 - delta / 20.0)))
            else:
                term = m_i - n_i + n_i * math.log(n_i / m_i)
            terms.append(term)

    c_stat = 2.0 * math.fsum(terms)
    if not math.isfinite(c_stat):
        raise ValueError("cash79_c_statistic overflowed to a non-finite value")
    return c_stat


def evaluate_xray_powerlaw_luminosity(
    flux_obs_cgs: float,
    luminosity_distance_mpc: float,
    redshift: float,
    *,
    photon_index_gamma: float = DEFAULT_PHOTON_INDEX_GAMMA,
) -> XRayPowerLawLuminosity:
    """Evaluate rest-frame X-ray power-law luminosity and return a structured summary.

    Parameters
    ----------
    flux_obs_cgs : float
        Observed-frame unabsorbed energy flux in :math:`\\mathrm{erg\\,s^{-1}\\,cm^{-2}}`.
    luminosity_distance_mpc : float
        Luminosity distance :math:`D_L` in :math:`\\mathrm{Mpc}`.
    redshift : float
        Source redshift :math:`z \\ge 0`.
    photon_index_gamma : float, optional
        Power-law photon index :math:`\\Gamma` (default ``1.8``).

    Returns
    -------
    XRayPowerLawLuminosity
        Frozen dataclass containing inputs, :math:`\\alpha_E`, :math:`K`-correction
        factor, and rest-frame luminosity :math:`L_X`.
    """
    flux = _validate_positive(flux_obs_cgs, "flux_obs_cgs")
    d_l_mpc = _validate_positive(luminosity_distance_mpc, "luminosity_distance_mpc")
    z = _validate_non_negative(redshift, "redshift")
    gamma = _require_finite_float(photon_index_gamma, "photon_index_gamma")

    alpha_e = xray_photon_to_energy_index(gamma)
    k_corr = xray_powerlaw_k_correction_factor(z, photon_index_gamma=gamma)
    l_rest = xray_rest_luminosity_erg_s(flux, d_l_mpc, z, photon_index_gamma=gamma)
    return XRayPowerLawLuminosity(
        flux_obs_cgs=flux,
        luminosity_distance_mpc=d_l_mpc,
        redshift=z,
        photon_index_gamma=gamma,
        energy_index_alpha=alpha_e,
        k_correction_factor=k_corr,
        luminosity_rest_erg_s=l_rest,
    )


def evaluate_xray_hardness(
    hard_counts: float,
    soft_counts: float,
) -> XRayHardnessDiagnostic:
    """Evaluate X-ray hardness ratio and first-order Poisson uncertainty.

    For independent Poisson counts :math:`H` and :math:`S` with
    :math:`\\sigma_H = \\sqrt{H}` and :math:`\\sigma_S = \\sqrt{S}`, standard
    error propagation gives

    .. math::

        \\sigma_{\\mathrm{HR}} = \\frac{2\\sqrt{H S}}{(H + S)^{3/2}}.

    Parameters
    ----------
    hard_counts : float
        Hard-band counts :math:`H \\ge 0`.
    soft_counts : float
        Soft-band counts :math:`S \\ge 0`.

    Returns
    -------
    XRayHardnessDiagnostic
        Frozen dataclass containing counts, hardness ratio, and Poisson
        uncertainty.
    """
    hr = xray_hardness_ratio(hard_counts, soft_counts)
    hard = float(hard_counts)
    soft = float(soft_counts)
    total = hard + soft
    if not math.isfinite(total):
        raise ValueError("hard_counts + soft_counts overflowed to a non-finite value")
    if hard == 0.0 or soft == 0.0:
        sigma_hr = 0.0
    else:
        scale = max(hard, soft)
        h_s = hard / scale
        s_s = soft / scale
        t_s = h_s + s_s
        sigma_hr = (2.0 * math.sqrt(h_s * s_s) / (t_s * math.sqrt(t_s))) / math.sqrt(scale)
    return XRayHardnessDiagnostic(
        hard_counts=hard,
        soft_counts=soft,
        total_counts=total,
        hardness_ratio=hr,
        hardness_uncertainty=sigma_hr,
    )


def evaluate_cash79_c_statistic(
    observed_counts: Sequence[float],
    model_counts: Sequence[float],
) -> CashStatisticResult:
    """Evaluate the Cash (1979) :math:`C`-statistic and return a structured summary.

    Parameters
    ----------
    observed_counts : Sequence[float]
        Non-empty sequence of observed counts :math:`N_i \\ge 0`.
    model_counts : Sequence[float]
        Matching sequence of expected model counts :math:`M_i > 0`.

    Returns
    -------
    CashStatisticResult
        Frozen dataclass containing the :math:`C`-statistic, bin count,
        total observed and model counts, and zero-count bin tally.
    """
    obs, mod = _validate_count_sequences(observed_counts, model_counts)
    c_stat = cash79_c_statistic(obs, mod)
    total_obs = math.fsum(obs)
    total_mod = math.fsum(mod)
    if not math.isfinite(total_obs) or not math.isfinite(total_mod):
        raise ValueError("count totals overflowed to a non-finite value")
    n_zero = sum(1 for n_i in obs if n_i == 0.0)
    return CashStatisticResult(
        c_statistic=c_stat,
        n_bins=len(obs),
        total_observed_counts=total_obs,
        total_model_counts=total_mod,
        n_zero_bins=n_zero,
    )
