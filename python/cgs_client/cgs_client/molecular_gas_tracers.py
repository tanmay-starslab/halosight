"""Pure-Python molecular gas tracer diagnostics (CO, [C II] 158 um, and [C I]).

Zero-dependency, offline utilities for extragalactic and Galactic molecular gas
observations: CO line luminosities :math:`L'_{\\mathrm{CO}}` and
:math:`L_{\\mathrm{CO}}`, metallicity-dependent CO-to-H2 conversion factor
:math:`\\alpha_{\\mathrm{CO}}(Z)`, exact :math:`\\alpha_{\\mathrm{CO}}`
:math:`\\leftrightarrow` :math:`X_{\\mathrm{CO}}` conversions,
De Looze et al. (2014) [C II] 158 :math:`\\mu\\mathrm{m}` star-formation rate
calibrations, and optically thin [C I] :math:`(1\\text{--}0)` molecular gas
mass estimates without requiring ``astropy`` or ``scipy``.

Physical constants follow CODATA 2018 / SI 2019 exact values and IAU 2015
Resolution B3 nominal solar parameters.

References
----------
- Solomon, P. M., & Vanden Bout, P. A. (2005), ARA&A, 43, 677, Eqs. 1 & 3
  (:math:`L'_{\\mathrm{CO}}` and :math:`L_{\\mathrm{CO}}` line luminosities).
- Bolatto, A. D., Wolfire, M., & Leroy, A. K. (2013), ARA&A, 51, 207
  (Milky Way :math:`\\alpha_{\\mathrm{CO}}` and :math:`X_{\\mathrm{CO}}`
  conversion factors and helium mass correction).
- Genzel, R., Tacconi, L. J., Combes, F., et al. (2012), ApJ, 746, 69;
  Schruba, A., Leroy, A. K., Walter, F., et al. (2012), AJ, 143, 138
  (metallicity-dependent power-law scaling of :math:`\\alpha_{\\mathrm{CO}}(Z)`).
- De Looze, I., Cormier, D., Lebouteiller, V., et al. (2014), A&A, 568, A62,
  Table 3 ([C II] 158 :math:`\\mu\\mathrm{m}` SFR calibrations).
- Papadopoulos, P. P., Thi, W.-F., & Viti, S. (2004), MNRAS, 351, 147, Eq. 12
  & Appendix A (optically thin [C I] :math:`^3P_1 \\to {}^3P_0` excitation
  factor :math:`Q_{10}` and molecular gas mass estimator).
"""

from __future__ import annotations

from dataclasses import dataclass
import math
from typing import Any, Literal

__all__ = [
    "ALPHA_CO_MW_DEFAULT",
    "ALPHA_CO_Z_SLOPE_DEFAULT",
    "CI10_A_EINSTEIN_S_INV",
    "CI10_FREQ_REST_GHZ",
    "CI10_Q10_DEFAULT",
    "CI10_T1_K",
    "CI10_T2_K",
    "CI10_X_CI_DEFAULT",
    "CII_158UM_FREQ_REST_GHZ",
    "CO10_FREQ_REST_GHZ",
    "C_CGS",
    "DELOOZE14_CII_CALIBRATIONS",
    "HELIUM_MASS_FACTOR_DEFAULT",
    "H_PLANCK_CGS",
    "KB_CGS",
    "KM_CM",
    "M_CARBON_G",
    "M_H2_G",
    "M_HYDROGEN_G",
    "MSUN_G",
    "PC_CM",
    "SOLOMON05_L_CO_COEFF",
    "SOLOMON05_L_FROM_LPRIME_COEFF",
    "SOLOMON05_L_PRIME_COEFF",
    "X_CO_MW_DEFAULT",
    "CiTracerSummary",
    "CiiSample",
    "CoLineSummary",
    "DeLooze14Calibration",
    "alpha_co_from_x_co",
    "alpha_co_metallicity_scaling",
    "ci_excitation_factor_q10",
    "co_line_luminosity_lsun",
    "co_line_luminosity_prime",
    "delooze14_sfr_from_cii_msun_yr",
    "evaluate_ci_tracer",
    "evaluate_co_tracer",
    "molecular_gas_mass_from_ci10_msun",
    "molecular_gas_mass_from_co_msun",
    "x_co_from_alpha_co",
]

CiiSample = Literal["entire", "starburst", "metal_poor"]

#: Solomon & Vanden Bout (2005, ARA&A, 43, 677, Eq. 3) prefactor for
#: :math:`L'_{\\mathrm{CO}}` [:math:`\\mathrm{K\\,km\\,s^{-1}\\,pc^2}`].
SOLOMON05_L_PRIME_COEFF: float = 3.25e7

#: Solomon & Vanden Bout (2005, ARA&A, 43, 677, Eq. 1) prefactor for
#: :math:`L_{\\mathrm{CO}}` [:math:`L_\\odot`].
SOLOMON05_L_CO_COEFF: float = 1.04e-3

#: Exact ratio of Solomon & Vanden Bout (2005) Eq. 1 to Eq. 3:
#: :math:`L_{\\mathrm{CO}} / L'_{\\mathrm{CO}} = 3.2 \\times 10^{-11} (\\nu_{\\mathrm{rest}}/\\mathrm{GHz})^3`.
#: Yields :math:`L_{\\mathrm{CO}}(1\\text{--}0) = 4.901 \\times 10^{-5} L'_{\\mathrm{CO}}`
#: at :math:`\\nu_{\\mathrm{rest}} = 115.271\\,\\mathrm{GHz}` (within 0.1% of the
#: fundamental-constant value :math:`8\\pi k_B / c^3`).
SOLOMON05_L_FROM_LPRIME_COEFF: float = SOLOMON05_L_CO_COEFF / SOLOMON05_L_PRIME_COEFF

#: Rest frequency of :math:`^{12}\\mathrm{CO}(1\\text{--}0)` [GHz].
CO10_FREQ_REST_GHZ: float = 115.2712018

#: Rest frequency of [C II] 158 :math:`\\mu\\mathrm{m}` (:math:`^2P_{3/2} \\to {}^2P_{1/2}`) [GHz].
CII_158UM_FREQ_REST_GHZ: float = 1900.5369

#: Rest frequency of [C I] :math:`(1\\text{--}0)` (:math:`^3P_1 \\to {}^3P_0`) [GHz].
CI10_FREQ_REST_GHZ: float = 492.160651

#: Einstein :math:`A_{10}` coefficient for [C I] :math:`(^3P_1 \\to {}^3P_0)` [:math:`\\mathrm{s}^{-1}`]
#: (Papadopoulos, Thi & Viti 2004, MNRAS, 351, 147).
CI10_A_EINSTEIN_S_INV: float = 7.93e-8

#: Upper-level energy :math:`E_1 / k_B` of [C I] :math:`^3P_1` [K].
CI10_T1_K: float = 23.6

#: Upper-level energy :math:`E_2 / k_B` of [C I] :math:`^3P_2` [K].
CI10_T2_K: float = 62.5

#: Canonical [C I] abundance :math:`X_{\\mathrm{CI}} = n(\\mathrm{C\\,I}) / n(\\mathrm{H}_2)`
#: (Papadopoulos et al. 2004; Weiss et al. 2005).
CI10_X_CI_DEFAULT: float = 3.0e-5

#: Fiducial [C I] :math:`(1\\text{--}0)` excitation factor :math:`Q_{10}`
#: (Papadopoulos et al. 2004).
CI10_Q10_DEFAULT: float = 0.48

#: Milky Way CO-to-H2 mass conversion factor :math:`\\alpha_{\\mathrm{CO,MW}}`
#: [:math:`M_\\odot\\,(\\mathrm{K\\,km\\,s^{-1}\\,pc^2})^{-1}`], including a
#: factor of 1.36 for helium (Bolatto, Wolfire & Leroy 2013, ARA&A, 51, 207).
ALPHA_CO_MW_DEFAULT: float = 4.35

#: Milky Way CO-to-H2 column density conversion factor :math:`X_{\\mathrm{CO,MW}}`
#: [:math:`\\mathrm{cm^{-2}\\,(K\\,km\\,s^{-1})^{-1}}`]
#: (Bolatto, Wolfire & Leroy 2013, ARA&A, 51, 207).
X_CO_MW_DEFAULT: float = 2.0e20

#: Default metallicity power-law slope :math:`\\chi` for
#: :math:`\\alpha_{\\mathrm{CO}}(Z) = \\alpha_{\\mathrm{CO,MW}} (Z/Z_\\odot)^\\chi`
#: (Genzel et al. 2012, ApJ, 746, 69; Schruba et al. 2012, AJ, 143, 138).
ALPHA_CO_Z_SLOPE_DEFAULT: float = -1.6

#: Default helium mass correction factor relative to pure :math:`\\mathrm{H}_2`.
HELIUM_MASS_FACTOR_DEFAULT: float = 1.36

#: Speed of light :math:`c` (SI 2019 exact) [:math:`\\mathrm{cm\\,s}^{-1}`].
C_CGS: float = 2.997_924_58e10

#: Planck constant :math:`h` (SI 2019 exact) [:math:`\\mathrm{erg\\,s}`].
H_PLANCK_CGS: float = 6.626_070_15e-27

#: Boltzmann constant :math:`k_B` (SI 2019 exact) [:math:`\\mathrm{erg\\,K}^{-1}`].
KB_CGS: float = 1.380_649e-16

#: Centimeters per kilometer.
KM_CM: float = 1.0e5

#: Centimeters per parsec (IAU 2012 exact AU definition).
PC_CM: float = 3.085_677_581_491_367_3e18

#: Nominal solar mass :math:`M_\\odot` [g] (IAU 2015 Resolution B3).
MSUN_G: float = 1.988_409_870_698_051e33

#: Atomic hydrogen mass :math:`m_{\\mathrm{H}}` [g] (CODATA 2018).
M_HYDROGEN_G: float = 1.673_557_5e-24

#: Molecular hydrogen mass :math:`m_{\\mathrm{H}_2} = 2 m_{\\mathrm{H}}` [g].
M_H2_G: float = 2.0 * M_HYDROGEN_G

#: Atomic carbon-12 mass :math:`m_{\\mathrm{C}} = 12\\,u` [g] (CODATA 2018).
M_CARBON_G: float = 12.0 * 1.660_539_066_60e-24

#: Exact physical conversion factor :math:`m_{\\mathrm{H}_2}\\,\\mathrm{pc}^2 / M_\\odot`
#: [:math:`M_\\odot\\,\\mathrm{cm}^2\\,\\mathrm{pc}^{-2}`] relating pure-:math:`\\mathrm{H}_2`
#: :math:`\\alpha_{\\mathrm{CO}}` to :math:`X_{\\mathrm{CO}}`.
_ALPHA_PER_X_CO_PURE_H2: float = M_H2_G * (PC_CM * PC_CM) / MSUN_G

#: Exact optically thin [C I] :math:`(1\\text{--}0)` prefactor
#: :math:`(8\\pi k_B \\nu_{10}^2 / (h c^3 A_{10})) (\\mathrm{pc}^2\\,\\mathrm{km\\,s}^{-1} / M_\\odot)`
#: in units of [:math:`M_\\odot\\,\\mathrm{g}^{-1}\\,(\\mathrm{K\\,km\\,s^{-1}\\,pc^2})^{-1}`].
_CI10_MASS_PER_PARTICLE_COEFF: float = (
    8.0
    * math.pi
    * KB_CGS
    * ((CI10_FREQ_REST_GHZ * 1.0e9) ** 2)
    / (H_PLANCK_CGS * (C_CGS**3) * CI10_A_EINSTEIN_S_INV)
    * (PC_CM * PC_CM * KM_CM)
    / MSUN_G
)


@dataclass(frozen=True)
class DeLooze14Calibration:
    """Parameters of a De Looze et al. (2014, A&A, 568, A62, Table 3) [C II] SFR relation.

    Represents the log-linear calibration

    .. math::

        \\log_{10}\\!\\left(\\frac{\\mathrm{SFR}}{M_\\odot\\,\\mathrm{yr}^{-1}}\\right)
        = \\alpha \\log_{10}\\!\\left(\\frac{L_{\\mathrm{[CII]}}}{L_\\odot}\\right) + \\beta.
    """

    sample: CiiSample
    alpha: float
    beta: float
    scatter_dex: float


#: De Looze et al. (2014, A&A, 568, A62, Table 3) [C II] 158 :math:`\\mu\\mathrm{m}`
#: SFR calibrations keyed by sample name.
DELOOZE14_CII_CALIBRATIONS: dict[str, DeLooze14Calibration] = {
    "entire": DeLooze14Calibration(sample="entire", alpha=1.01, beta=-6.99, scatter_dex=0.42),
    "starburst": DeLooze14Calibration(sample="starburst", alpha=1.00, beta=-7.06, scatter_dex=0.27),
    "metal_poor": DeLooze14Calibration(sample="metal_poor", alpha=0.80, beta=-5.73, scatter_dex=0.32),
}


@dataclass(frozen=True)
class CoLineSummary:
    """Consolidated CO line luminosity and molecular gas mass diagnostic state."""

    freq_rest_ghz: float
    freq_obs_ghz: float
    redshift: float
    luminosity_distance_mpc: float
    s_dv_jy_kms: float
    l_prime_k_kms_pc2: float
    l_line_lsun: float
    alpha_co: float
    x_co_cm2_k_kms: float
    line_ratio_r_j1: float
    molecular_gas_mass_msun: float


@dataclass(frozen=True)
class CiTracerSummary:
    """Consolidated [C I] :math:`(1\\text{--}0)` excitation and molecular gas mass state."""

    l_prime_ci10_k_kms_pc2: float
    t_ex_k: float
    q_10: float
    x_ci: float
    he_factor: float
    ci_mass_msun: float
    molecular_gas_mass_msun: float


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


def _validate_unit_interval_positive(value: Any, name: str) -> float:
    out = _validate_positive(value, name)
    if out > 1.0:
        raise ValueError(f"{name} must be in (0, 1], got {value!r}")
    return out


def _validate_he_factor(value: Any, name: str = "he_factor") -> float:
    out = _require_finite_float(value, name)
    if out < 1.0:
        raise ValueError(f"{name} must be >= 1.0, got {value!r}")
    return out


def co_line_luminosity_prime(
    s_dv_jy_kms: float,
    freq_obs_ghz: float,
    luminosity_distance_mpc: float,
    redshift: float,
) -> float:
    """Compute CO line luminosity :math:`L'_{\\mathrm{CO}}` in :math:`\\mathrm{K\\,km\\,s^{-1}\\,pc^2}`.

    Evaluates Solomon & Vanden Bout (2005, ARA&A, 43, 677, Eq. 3):

    .. math::

        L'_{\\mathrm{CO}} = 3.25 \\times 10^7 \\, (S_{\\mathrm{CO}} \\Delta v) \\,
        \\nu_{\\mathrm{obs}}^{-2} \\, D_L^2 \\, (1 + z)^{-3}
        \\; [\\mathrm{K\\,km\\,s^{-1}\\,pc^2}].

    Parameters
    ----------
    s_dv_jy_kms : float
        Velocity-integrated CO line flux :math:`S_{\\mathrm{CO}} \\Delta v`
        [:math:`\\mathrm{Jy\\,km\\,s^{-1}}`]. Must be strictly positive.
    freq_obs_ghz : float
        Observed line frequency :math:`\\nu_{\\mathrm{obs}}` [GHz].
        Must be strictly positive.
    luminosity_distance_mpc : float
        Luminosity distance :math:`D_L` [Mpc]. Must be strictly positive.
    redshift : float
        Source redshift :math:`z \\ge 0`.

    Returns
    -------
    float
        Areal-integrated brightness-temperature line luminosity
        :math:`L'_{\\mathrm{CO}}` [:math:`\\mathrm{K\\,km\\,s^{-1}\\,pc^2}`].

    Raises
    ------
    ValueError
        If any argument is boolean, non-finite, out of physical domain, or
        overflows floating-point representation.
    """
    flux = _validate_positive(s_dv_jy_kms, "s_dv_jy_kms")
    nu_obs = _validate_positive(freq_obs_ghz, "freq_obs_ghz")
    d_l = _validate_positive(luminosity_distance_mpc, "luminosity_distance_mpc")
    z = _validate_non_negative(redshift, "redshift")

    result = SOLOMON05_L_PRIME_COEFF * flux * (d_l / nu_obs) ** 2 / ((1.0 + z) ** 3)
    if not math.isfinite(result):
        raise ValueError("co_line_luminosity_prime overflowed finite float range")
    return result


def co_line_luminosity_lsun(
    l_prime_k_kms_pc2: float,
    freq_rest_ghz: float,
) -> float:
    """Convert :math:`L'_{\\mathrm{CO}}` to bolometric line luminosity :math:`L_{\\mathrm{CO}}` in :math:`L_\\odot`.

    Uses the exact ratio of Solomon & Vanden Bout (2005, ARA&A, 43, 677)
    Eq. 1 and Eq. 3:

    .. math::

        \\frac{L_{\\mathrm{CO}}}{L_\\odot} = 3.2 \\times 10^{-11}
        \\left(\\frac{\\nu_{\\mathrm{rest}}}{\\mathrm{GHz}}\\right)^3 L'_{\\mathrm{CO}},

    (quoted as :math:`\\approx 3 \\times 10^{-11}` in Solomon & Vanden Bout 2005
    text, with :math:`L_{\\mathrm{CO}}(1\\text{--}0) \\approx 4.9 \\times 10^{-5} L'_{\\mathrm{CO}}`
    at :math:`\\nu_{\\mathrm{rest}} = 115.271\\,\\mathrm{GHz}`).

    Parameters
    ----------
    l_prime_k_kms_pc2 : float
        CO line luminosity :math:`L'_{\\mathrm{CO}}`
        [:math:`\\mathrm{K\\,km\\,s^{-1}\\,pc^2}`]. Must be strictly positive.
    freq_rest_ghz : float
        Rest-frame line frequency :math:`\\nu_{\\mathrm{rest}}` [GHz].
        Must be strictly positive.

    Returns
    -------
    float
        Line luminosity :math:`L_{\\mathrm{CO}}` [:math:`L_\\odot`].

    Raises
    ------
    ValueError
        If any argument is boolean, non-finite, non-positive, or overflows.
    """
    l_prime = _validate_positive(l_prime_k_kms_pc2, "l_prime_k_kms_pc2")
    nu_rest = _validate_positive(freq_rest_ghz, "freq_rest_ghz")

    result = SOLOMON05_L_FROM_LPRIME_COEFF * (nu_rest**3) * l_prime
    if not math.isfinite(result):
        raise ValueError("co_line_luminosity_lsun overflowed finite float range")
    return result


def molecular_gas_mass_from_co_msun(
    l_prime_co10: float,
    *,
    alpha_co: float = ALPHA_CO_MW_DEFAULT,
    line_ratio_r_j1: float = 1.0,
) -> float:
    """Compute total molecular gas mass :math:`M_{\\mathrm{mol}}` in :math:`M_\\odot` from CO.

    Evaluates

    .. math::

        M_{\\mathrm{mol}} = \\alpha_{\\mathrm{CO}} \\,
        \\frac{L'_{\\mathrm{CO}(J \\to J-1)}}{r_{J1}},

    where :math:`r_{J1} = L'_{\\mathrm{CO}(J \\to J-1)} / L'_{\\mathrm{CO}(1\\text{--}0)}`
    converts higher-:math:`J` CO transitions to :math:`\\mathrm{CO}(1\\text{--}0)`
    (:math:`r_{11} = 1.0`). The default Milky Way value
    :math:`\\alpha_{\\mathrm{CO}} = 4.35\\,M_\\odot\\,(\\mathrm{K\\,km\\,s^{-1}\\,pc^2})^{-1}`
    includes the 1.36 helium mass factor (Bolatto, Wolfire & Leroy 2013, ARA&A, 51, 207).

    Parameters
    ----------
    l_prime_co10 : float
        CO line luminosity :math:`L'_{\\mathrm{CO}}`
        [:math:`\\mathrm{K\\,km\\,s^{-1}\\,pc^2}`] (either :math:`\\mathrm{CO}(1\\text{--}0)`
        with ``line_ratio_r_j1=1.0` or a higher-:math:`J` transition with its
        corresponding :math:`r_{J1}`). Must be strictly positive.
    alpha_co : float, optional
        CO-to-molecular-gas mass conversion factor
        [:math:`M_\\odot\\,(\\mathrm{K\\,km\\,s^{-1}\\,pc^2})^{-1}`].
        Defaults to ``4.35``.
    line_ratio_r_j1 : float, optional
        Brightness-temperature line ratio :math:`r_{J1} = L'_{\\mathrm{CO}(J \\to J-1)} / L'_{\\mathrm{CO}(1\\text{--}0)}`.
        Defaults to ``1.0``.

    Returns
    -------
    float
        Total molecular gas mass :math:`M_{\\mathrm{mol}}` [:math:`M_\\odot`].

    Raises
    ------
    ValueError
        If any argument is boolean, non-finite, non-positive, or overflows.
    """
    l_prime = _validate_positive(l_prime_co10, "l_prime_co10")
    alpha = _validate_positive(alpha_co, "alpha_co")
    r_j1 = _validate_positive(line_ratio_r_j1, "line_ratio_r_j1")

    result = alpha * (l_prime / r_j1)
    if not math.isfinite(result):
        raise ValueError("molecular_gas_mass_from_co_msun overflowed finite float range")
    return result


def alpha_co_metallicity_scaling(
    z_solar: float,
    *,
    alpha_co_mw: float = ALPHA_CO_MW_DEFAULT,
    slope_chi: float = ALPHA_CO_Z_SLOPE_DEFAULT,
) -> float:
    """Compute metallicity-dependent :math:`\\alpha_{\\mathrm{CO}}(Z)` power-law scaling.

    Evaluates Genzel et al. (2012, ApJ, 746, 69) / Schruba et al. (2012, AJ, 143, 138):

    .. math::

        \\alpha_{\\mathrm{CO}}(Z) = \\alpha_{\\mathrm{CO,MW}}
        \\left(\\frac{Z}{Z_\\odot}\\right)^{\\chi}.

    With the default negative slope :math:`\\chi = -1.6`, :math:`\\alpha_{\\mathrm{CO}}`
    rises steeply at low metallicity due to reduced dust shielding and increased
    CO photodissociation, and equals ``alpha_co_mw`` identically at :math:`Z / Z_\\odot = 1`.

    Parameters
    ----------
    z_solar : float
        Gas-phase metallicity relative to solar :math:`Z / Z_\\odot`.
        Must be strictly positive.
    alpha_co_mw : float, optional
        Solar-metallicity normalization :math:`\\alpha_{\\mathrm{CO,MW}}`
        [:math:`M_\\odot\\,(\\mathrm{K\\,km\\,s^{-1}\\,pc^2})^{-1}`].
        Defaults to ``4.35``.
    slope_chi : float, optional
        Power-law exponent :math:`\\chi`. Defaults to ``-1.6``.

    Returns
    -------
    float
        Metallicity-scaled conversion factor :math:`\\alpha_{\\mathrm{CO}}(Z)`
        [:math:`M_\\odot\\,(\\mathrm{K\\,km\\,s^{-1}\\,pc^2})^{-1}`].

    Raises
    ------
    ValueError
        If ``z_solar`` or ``alpha_co_mw`` is non-positive, any input is boolean
        or non-finite, or the result overflows.
    """
    z_val = _validate_positive(z_solar, "z_solar")
    alpha_mw = _validate_positive(alpha_co_mw, "alpha_co_mw")
    chi = _require_finite_float(slope_chi, "slope_chi")

    if z_val == 1.0:
        return alpha_mw
    try:
        result = alpha_mw * math.pow(z_val, chi)
    except OverflowError as exc:
        raise ValueError("alpha_co_metallicity_scaling overflowed finite float range") from exc
    if not math.isfinite(result):
        raise ValueError("alpha_co_metallicity_scaling overflowed finite float range")
    return result


def x_co_from_alpha_co(
    alpha_co: float,
    *,
    he_factor: float = HELIUM_MASS_FACTOR_DEFAULT,
) -> float:
    """Convert :math:`\\alpha_{\\mathrm{CO}}` to column-density conversion factor :math:`X_{\\mathrm{CO}}`.

    Uses the exact physical relation (Bolatto, Wolfire & Leroy 2013, ARA&A, 51, 207):

    .. math::

        X_{\\mathrm{CO}} = \\frac{\\alpha_{\\mathrm{CO}}}{f_{\\mathrm{He}} \\, m_{\\mathrm{H}_2}}
        \\frac{M_\\odot}{\\mathrm{pc}^2}
        \\; [\\mathrm{cm^{-2}\\,(K\\,km\\,s^{-1})^{-1}}],

    where :math:`f_{\\mathrm{He}} = 1.36` accounts for helium mass by default
    (:math:`\\alpha_{\\mathrm{CO}} \\approx 4.35 \\iff X_{\\mathrm{CO}} \\approx 2.0 \\times 10^{20}`).

    Parameters
    ----------
    alpha_co : float
        Mass conversion factor :math:`\\alpha_{\\mathrm{CO}}`
        [:math:`M_\\odot\\,(\\mathrm{K\\,km\\,s^{-1}\\,pc^2})^{-1}`].
        Must be strictly positive.
    he_factor : float, optional
        Helium mass correction factor :math:`f_{\\mathrm{He}} \\ge 1.0`
        (``1.0`` for pure :math:`\\mathrm{H}_2`, ``1.36`` including helium).
        Defaults to ``1.36``.

    Returns
    -------
    float
        Column density conversion factor :math:`X_{\\mathrm{CO}}`
        [:math:`\\mathrm{cm^{-2}\\,(K\\,km\\,s^{-1})^{-1}}`].

    Raises
    ------
    ValueError
        If ``alpha_co <= 0``, ``he_factor < 1.0``, or any input is boolean or non-finite.
    """
    alpha = _validate_positive(alpha_co, "alpha_co")
    he = _validate_he_factor(he_factor)

    result = alpha / (he * _ALPHA_PER_X_CO_PURE_H2)
    if not math.isfinite(result):
        raise ValueError("x_co_from_alpha_co overflowed finite float range")
    return result


def alpha_co_from_x_co(
    x_co_cm2_k_kms: float,
    *,
    he_factor: float = HELIUM_MASS_FACTOR_DEFAULT,
) -> float:
    """Convert :math:`X_{\\mathrm{CO}}` to mass conversion factor :math:`\\alpha_{\\mathrm{CO}}`.

    Exact inverse of :func:`x_co_from_alpha_co` (Bolatto, Wolfire & Leroy 2013,
    ARA&A, 51, 207):

    .. math::

        \\alpha_{\\mathrm{CO}} = f_{\\mathrm{He}} \\, m_{\\mathrm{H}_2} \\,
        X_{\\mathrm{CO}} \\frac{\\mathrm{pc}^2}{M_\\odot}
        \\; [M_\\odot\\,(\\mathrm{K\\,km\\,s^{-1}\\,pc^2})^{-1}].

    For :math:`X_{\\mathrm{CO}} = 2.0 \\times 10^{20}\\,\\mathrm{cm^{-2}\\,(K\\,km\\,s^{-1})^{-1}}`
    and :math:`f_{\\mathrm{He}} = 1.36`, this yields
    :math:`\\alpha_{\\mathrm{CO}} \\approx 4.359\\,M_\\odot\\,(\\mathrm{K\\,km\\,s^{-1}\\,pc^2})^{-1}`.

    Parameters
    ----------
    x_co_cm2_k_kms : float
        Column density conversion factor :math:`X_{\\mathrm{CO}}`
        [:math:`\\mathrm{cm^{-2}\\,(K\\,km\\,s^{-1})^{-1}}`].
        Must be strictly positive.
    he_factor : float, optional
        Helium mass correction factor :math:`f_{\\mathrm{He}} \\ge 1.0`.
        Defaults to ``1.36``.

    Returns
    -------
    float
        Mass conversion factor :math:`\\alpha_{\\mathrm{CO}}`
        [:math:`M_\\odot\\,(\\mathrm{K\\,km\\,s^{-1}\\,pc^2})^{-1}`].

    Raises
    ------
    ValueError
        If ``x_co_cm2_k_kms <= 0``, ``he_factor < 1.0``, or any input is boolean or non-finite.
    """
    x_co = _validate_positive(x_co_cm2_k_kms, "x_co_cm2_k_kms")
    he = _validate_he_factor(he_factor)

    result = he * _ALPHA_PER_X_CO_PURE_H2 * x_co
    if not math.isfinite(result):
        raise ValueError("alpha_co_from_x_co overflowed finite float range")
    return result


def delooze14_sfr_from_cii_msun_yr(
    l_cii_lsun: float,
    *,
    sample: str = "entire",
) -> float:
    """Estimate star-formation rate from [C II] 158 :math:`\\mu\\mathrm{m}` luminosity.

    Evaluates the De Looze et al. (2014, A&A, 568, A62, Table 3) calibration:

    .. math::

        \\log_{10}\\!\\left(\\frac{\\mathrm{SFR}}{M_\\odot\\,\\mathrm{yr}^{-1}}\\right)
        = \\alpha \\log_{10}\\!\\left(\\frac{L_{\\mathrm{[CII]}}}{L_\\odot}\\right) + \\beta,

    with sample-dependent coefficients:

    - ``"entire"``: :math:`\\alpha = 1.01,\\; \\beta = -6.99`
    - ``"starburst"``: :math:`\\alpha = 1.00,\\; \\beta = -7.06`
    - ``"metal_poor"``: :math:`\\alpha = 0.80,\\; \\beta = -5.73`

    Parameters
    ----------
    l_cii_lsun : float
        [C II] 158 :math:`\\mu\\mathrm{m}` line luminosity :math:`L_{\\mathrm{[CII]}}`
        [:math:`L_\\odot`]. Must be strictly positive.
    sample : str, optional
        Calibration sample key: ``"entire"``, ``"starburst"``, or ``"metal_poor"``.
        Defaults to ``"entire"``.

    Returns
    -------
    float
        Star-formation rate [:math:`M_\\odot\\,\\mathrm{yr}^{-1}`].

    Raises
    ------
    ValueError
        If ``l_cii_lsun`` is boolean, non-finite, or non-positive, or if
        ``sample`` is not one of the supported De Looze et al. (2014) samples.
    """
    l_cii = _validate_positive(l_cii_lsun, "l_cii_lsun")
    if not isinstance(sample, str) or sample not in DELOOZE14_CII_CALIBRATIONS:
        valid = ", ".join(sorted(DELOOZE14_CII_CALIBRATIONS))
        raise ValueError(f"sample must be one of ({valid}), got {sample!r}")

    cal = DELOOZE14_CII_CALIBRATIONS[sample]
    log10_sfr = cal.alpha * math.log10(l_cii) + cal.beta
    try:
        result = math.pow(10.0, log10_sfr)
    except OverflowError as exc:
        raise ValueError("delooze14_sfr_from_cii_msun_yr overflowed finite float range") from exc
    if not math.isfinite(result):
        raise ValueError("delooze14_sfr_from_cii_msun_yr overflowed finite float range")
    return result


def ci_excitation_factor_q10(t_ex_k: float) -> float:
    """Compute LTE [C I] :math:`(1\\text{--}0)` excitation factor :math:`Q_{10}(T_{\\mathrm{ex}})`.

    Evaluates the three-level fine-structure ground-term partition function of
    neutral atomic carbon (:math:`^3P_0, {}^3P_1, {}^3P_2` with statistical
    weights :math:`1, 3, 5` and level energies :math:`T_1 = 23.6\\,\\mathrm{K}`,
    :math:`T_2 = 62.5\\,\\mathrm{K}`; Papadopoulos, Thi & Viti 2004, MNRAS, 351,
    147, Appendix A):

    .. math::

        Q_{10}(T_{\\mathrm{ex}}) =
        \\frac{3 e^{-T_1 / T_{\\mathrm{ex}}}}
             {1 + 3 e^{-T_1 / T_{\\mathrm{ex}}} + 5 e^{-T_2 / T_{\\mathrm{ex}}}}.

    Parameters
    ----------
    t_ex_k : float
        Excitation temperature :math:`T_{\\mathrm{ex}}` [K].
        Must be strictly positive.

    Returns
    -------
    float
        Dimensionless upper-level population fraction :math:`Q_{10} \\in (0, 1)`.

    Raises
    ------
    ValueError
        If ``t_ex_k`` is boolean, non-finite, or non-positive.
    """
    t_ex = _validate_positive(t_ex_k, "t_ex_k")
    e1 = math.exp(-CI10_T1_K / t_ex)
    e2 = math.exp(-CI10_T2_K / t_ex)
    return (3.0 * e1) / (1.0 + 3.0 * e1 + 5.0 * e2)


def molecular_gas_mass_from_ci10_msun(
    l_prime_ci10_k_kms_pc2: float,
    *,
    x_ci: float = CI10_X_CI_DEFAULT,
    q_10: float = CI10_Q10_DEFAULT,
    he_factor: float = HELIUM_MASS_FACTOR_DEFAULT,
) -> float:
    """Compute optically thin molecular gas mass from [C I] :math:`(1\\text{--}0)` luminosity.

    Evaluates Papadopoulos, Thi & Viti (2004, MNRAS, 351, 147, Eq. 12) from
    fundamental constants in the optically thin limit:

    .. math::

        M_{\\mathrm{mol}} = f_{\\mathrm{He}} \\,
        \\frac{8\\pi k_B \\nu_{10}^2}{h c^3 A_{10}} \\,
        \\frac{m_{\\mathrm{H}_2}}{X_{\\mathrm{CI}} \\, Q_{10}} \\,
        \\frac{\\mathrm{pc}^2\\,\\mathrm{km\\,s}^{-1}}{M_\\odot} \\,
        L'_{\\mathrm{[CI](1\\text{--}0)}}.

    Parameters
    ----------
    l_prime_ci10_k_kms_pc2 : float
        [C I] :math:`(1\\text{--}0)` line luminosity
        :math:`L'_{\\mathrm{[CI](1\\text{--}0)}}`
        [:math:`\\mathrm{K\\,km\\,s^{-1}\\,pc^2}`]. Must be strictly positive.
    x_ci : float, optional
        Atomic carbon abundance :math:`X_{\\mathrm{CI}} = n(\\mathrm{C\\,I}) / n(\\mathrm{H}_2)`
        in :math:`(0, 1]`. Defaults to ``3.0e-5``.
    q_10 : float, optional
        [C I] :math:`(1\\text{--}0)` excitation factor :math:`Q_{10} \\in (0, 1]`.
        Defaults to ``0.48``.
    he_factor : float, optional
        Helium mass correction factor :math:`f_{\\mathrm{He}} \\ge 1.0`.
        Defaults to ``1.36``.

    Returns
    -------
    float
        Total molecular gas mass :math:`M_{\\mathrm{mol}}` [:math:`M_\\odot`].

    Raises
    ------
    ValueError
        If any argument is boolean, non-finite, or outside its physical domain.
    """
    l_prime = _validate_positive(l_prime_ci10_k_kms_pc2, "l_prime_ci10_k_kms_pc2")
    abundance = _validate_unit_interval_positive(x_ci, "x_ci")
    q10 = _validate_unit_interval_positive(q_10, "q_10")
    he = _validate_he_factor(he_factor)

    result = he * _CI10_MASS_PER_PARTICLE_COEFF * M_H2_G * l_prime / (abundance * q10)
    if not math.isfinite(result):
        raise ValueError("molecular_gas_mass_from_ci10_msun overflowed finite float range")
    return result


def evaluate_co_tracer(
    s_dv_jy_kms: float,
    freq_rest_ghz: float,
    luminosity_distance_mpc: float,
    redshift: float,
    *,
    alpha_co: float = ALPHA_CO_MW_DEFAULT,
    line_ratio_r_j1: float = 1.0,
    he_factor: float = HELIUM_MASS_FACTOR_DEFAULT,
) -> CoLineSummary:
    """Evaluate a complete CO line luminosity and molecular gas mass budget.

    Computes the observed frequency :math:`\\nu_{\\mathrm{obs}} = \\nu_{\\mathrm{rest}} / (1 + z)`,
    :math:`L'_{\\mathrm{CO}}`, :math:`L_{\\mathrm{CO}}`, :math:`X_{\\mathrm{CO}}`,
    and :math:`M_{\\mathrm{mol}}` in one immutable summary record.

    Parameters
    ----------
    s_dv_jy_kms : float
        Velocity-integrated CO line flux [:math:`\\mathrm{Jy\\,km\\,s^{-1}}`].
    freq_rest_ghz : float
        Rest-frame line frequency :math:`\\nu_{\\mathrm{rest}}` [GHz].
    luminosity_distance_mpc : float
        Luminosity distance :math:`D_L` [Mpc].
    redshift : float
        Source redshift :math:`z \\ge 0`.
    alpha_co : float, optional
        CO-to-molecular-gas mass conversion factor
        [:math:`M_\\odot\\,(\\mathrm{K\\,km\\,s^{-1}\\,pc^2})^{-1}`].
        Defaults to ``4.35``.
    line_ratio_r_j1 : float, optional
        Line ratio :math:`r_{J1}`. Defaults to ``1.0``.
    he_factor : float, optional
        Helium mass correction factor :math:`f_{\\mathrm{He}} \\ge 1.0`.
        Defaults to ``1.36``.

    Returns
    -------
    CoLineSummary
        Frozen summary dataclass of CO tracer quantities.
    """
    nu_rest = _validate_positive(freq_rest_ghz, "freq_rest_ghz")
    z = _validate_non_negative(redshift, "redshift")
    nu_obs = nu_rest / (1.0 + z)

    l_prime = co_line_luminosity_prime(s_dv_jy_kms, nu_obs, luminosity_distance_mpc, z)
    l_line = co_line_luminosity_lsun(l_prime, nu_rest)
    m_mol = molecular_gas_mass_from_co_msun(
        l_prime,
        alpha_co=alpha_co,
        line_ratio_r_j1=line_ratio_r_j1,
    )
    x_co = x_co_from_alpha_co(alpha_co, he_factor=he_factor)

    return CoLineSummary(
        freq_rest_ghz=nu_rest,
        freq_obs_ghz=nu_obs,
        redshift=z,
        luminosity_distance_mpc=_validate_positive(
            luminosity_distance_mpc,
            "luminosity_distance_mpc",
        ),
        s_dv_jy_kms=_validate_positive(s_dv_jy_kms, "s_dv_jy_kms"),
        l_prime_k_kms_pc2=l_prime,
        l_line_lsun=l_line,
        alpha_co=_validate_positive(alpha_co, "alpha_co"),
        x_co_cm2_k_kms=x_co,
        line_ratio_r_j1=_validate_positive(line_ratio_r_j1, "line_ratio_r_j1"),
        molecular_gas_mass_msun=m_mol,
    )


def evaluate_ci_tracer(
    l_prime_ci10_k_kms_pc2: float,
    *,
    t_ex_k: float = 30.0,
    x_ci: float = CI10_X_CI_DEFAULT,
    he_factor: float = HELIUM_MASS_FACTOR_DEFAULT,
) -> CiTracerSummary:
    """Evaluate a complete [C I] :math:`(1\\text{--}0)` tracer budget in LTE.

    Computes :math:`Q_{10}(T_{\\mathrm{ex}})`, neutral carbon mass
    :math:`M(\\mathrm{C\\,I})`, and total molecular gas mass
    :math:`M_{\\mathrm{mol}}` in one immutable summary record.

    Parameters
    ----------
    l_prime_ci10_k_kms_pc2 : float
        [C I] :math:`(1\\text{--}0)` line luminosity
        [:math:`\\mathrm{K\\,km\\,s^{-1}\\,pc^2}`].
    t_ex_k : float, optional
        LTE excitation temperature :math:`T_{\\mathrm{ex}}` [K].
        Defaults to ``30.0``.
    x_ci : float, optional
        Atomic carbon abundance :math:`X_{\\mathrm{CI}} = n(\\mathrm{C\\,I}) / n(\\mathrm{H}_2)`.
        Defaults to ``3.0e-5``.
    he_factor : float, optional
        Helium mass correction factor :math:`f_{\\mathrm{He}} \\ge 1.0`.
        Defaults to ``1.36``.

    Returns
    -------
    CiTracerSummary
        Frozen summary dataclass of [C I] :math:`(1\\text{--}0)` tracer quantities.
    """
    l_prime = _validate_positive(l_prime_ci10_k_kms_pc2, "l_prime_ci10_k_kms_pc2")
    t_ex = _validate_positive(t_ex_k, "t_ex_k")
    abundance = _validate_unit_interval_positive(x_ci, "x_ci")
    he = _validate_he_factor(he_factor)

    q_10 = ci_excitation_factor_q10(t_ex)
    if q_10 <= 0.0:
        raise ValueError(f"t_ex_k={t_ex_k!r} is too low: LTE excitation factor Q10 underflowed to 0")
    ci_mass = _CI10_MASS_PER_PARTICLE_COEFF * M_CARBON_G * l_prime / q_10
    if not math.isfinite(ci_mass):
        raise ValueError("evaluate_ci_tracer overflowed finite float range")
    m_mol = molecular_gas_mass_from_ci10_msun(
        l_prime,
        x_ci=abundance,
        q_10=q_10,
        he_factor=he,
    )

    return CiTracerSummary(
        l_prime_ci10_k_kms_pc2=l_prime,
        t_ex_k=t_ex,
        q_10=q_10,
        x_ci=abundance,
        he_factor=he,
        ci_mass_msun=ci_mass,
        molecular_gas_mass_msun=m_mol,
    )
