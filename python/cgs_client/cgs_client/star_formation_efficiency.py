"""Pure-Python turbulent molecular cloud star formation efficiency utilities.

Zero-dependency, offline utilities for giant molecular cloud (GMC) virial
analysis, isothermal molecular sound speeds, supersonic log-normal density PDF
statistics, dense gas mass fractions, and analytic / multi-free-fall star
formation efficiencies per free-fall time (:math:`\\epsilon_{\\mathrm{ff}}`)
without requiring ``astropy`` or ``scipy``.

Physical constants follow CODATA 2018 exact/recommended values and IAU 2015
Resolution B3 nominal solar values:

- :math:`G = 4.30091727003628 \\times 10^{-3}\\,\\mathrm{pc\\,km^2\\,s^{-2}\\,M_\\odot^{-1}}`
- :math:`k_B = 1.380649 \\times 10^{-16}\\,\\mathrm{erg\\,K^{-1}}`
- :math:`m_p = 1.67262192369 \\times 10^{-24}\\,\\mathrm{g}`

References
----------
- Bertoldi, F., & McKee, C. F. (1992), ApJ, 395, 140, Eq. 2.8a
  (cloud virial parameter :math:`\\alpha_{\\mathrm{vir}} = 5 \\sigma_{1\\mathrm{D}}^2 R / (G M)`).
- Krumholz, M. R., & McKee, C. F. (2005), ApJ, 630, 250, Eqs. 21 & 30
  (turbulence-regulated star formation efficiency per free-fall time
  :math:`\\epsilon_{\\mathrm{ff}}`).
- Padoan, P., & Nordlund, Å. (2011), ApJ, 730, 40
  (magnetized supersonic turbulence log-normal density variance).
- Hennebelle, P., & Chabrier, G. (2011), ApJ, 743, L29
  (multi-free-fall star formation rate formulation).
- Federrath, C., & Klessen, R. S. (2012), ApJ, 761, 156, Eq. 41
  (multi-free-fall :math:`\\epsilon_{\\mathrm{ff}}` and turbulent forcing
  parameter :math:`b`).
- Molina, F. Z., Glover, S. C. O., Federrath, C., & Klessen, R. S. (2012),
  MNRAS, 423, 2680 (plasma-:math:`\\beta` correction to :math:`\\sigma_s^2`).
- Krumholz, M. R., Dekel, A., & McKee, C. F. (2012), ApJ, 745, 69
  (universal volumetric star formation law :math:`\\mathrm{SFR} = \\epsilon_{\\mathrm{ff}} M_{\\mathrm{gas}} / t_{\\mathrm{ff}}`).
"""

from __future__ import annotations

from dataclasses import dataclass
import math
from typing import Any

__all__ = [
    "CM_PER_KM",
    "DEFAULT_EPS_CORE",
    "DEFAULT_FORCING_B",
    "DEFAULT_MFF_PHI_T",
    "DEFAULT_MOLECULAR_MU",
    "G_PC_KMS2_MSUN",
    "KM05_ALPHA_EXP",
    "KM05_ALPHA_REF",
    "KM05_EPS_FF_REF",
    "KM05_MACH_EXP",
    "KM05_MACH_REF",
    "KM05_PHI_T_DEFAULT",
    "K_B_CGS",
    "MAX_MFF_EXPONENT",
    "M_PROTON_G",
    "PC_PER_KMS_TO_MYR",
    "VIRIAL_BOUND_THRESHOLD",
    "YR_PER_MYR",
    "StarFormationEfficiencySummary",
    "TurbulentCloudState",
    "analyze_turbulent_cloud",
    "cloud_freefall_time_myr",
    "evaluate_cloud_sfe",
    "isothermal_sound_speed_kms",
    "krumholz_mckee05_eps_ff",
    "lognormal_dense_gas_mass_fraction",
    "multifreefall_eps_ff",
    "sfr_from_eps_ff_msun_yr",
    "turbulent_log_density_variance",
    "virial_parameter",
]

#: Gravitational constant in :math:`\\mathrm{pc\\,(km\\,s^{-1})^2\\,M_\\odot^{-1}}`
#: derived from IAU 2015 Resolution B3 nominal :math:`G M_\\odot`.
G_PC_KMS2_MSUN: float = 4.300_917_270_036_28e-3

#: Boltzmann constant in :math:`\\mathrm{erg\\,K^{-1}}` (CODATA 2018 exact).
K_B_CGS: float = 1.380_649e-16

#: Proton mass in :math:`\\mathrm{g}` (CODATA 2018).
M_PROTON_G: float = 1.672_621_923_69e-24

#: Centimeters per kilometer.
CM_PER_KM: float = 1.0e5

#: Years per megayear.
YR_PER_MYR: float = 1.0e6

#: Conversion factor from :math:`\\mathrm{pc\\,(km\\,s^{-1})^{-1}}` to Myr
#: (:math:`3.0856775814913673 \\times 10^{13}\\,\\mathrm{km} / 3.15576 \\times 10^{13}\\,\\mathrm{s}`).
PC_PER_KMS_TO_MYR: float = 3.085_677_581_491_367_3 / 3.155_76

#: Default mean molecular weight :math:`\\mu` for cold molecular gas (H2 + He).
DEFAULT_MOLECULAR_MU: float = 2.33

#: Default turbulent forcing parameter :math:`b` for a natural solenoidal/compressive
#: mixture (Federrath et al. 2010; Federrath & Klessen 2012).
DEFAULT_FORCING_B: float = 0.4

#: Virial parameter threshold below which a spherical cloud is gravitationally
#: bound (:math:`\\alpha_{\\mathrm{vir}} < 2`; Bertoldi & McKee 1992).
VIRIAL_BOUND_THRESHOLD: float = 2.0

#: Krumholz & McKee (2005, ApJ 630, 250, Eq. 30) fiducial :math:`\\epsilon_{\\mathrm{ff}}`
#: at :math:`\\alpha_{\\mathrm{vir}} = 1.3`, :math:`\\mathcal{M}_s = 100`, :math:`\\phi_t = 1.91`.
KM05_EPS_FF_REF: float = 0.014

#: Krumholz & McKee (2005, Eq. 30) reference virial parameter.
KM05_ALPHA_REF: float = 1.3

#: Krumholz & McKee (2005, Eq. 30) reference sonic Mach number.
KM05_MACH_REF: float = 100.0

#: Krumholz & McKee (2005, Eq. 21 & 30) fiducial timescale factor :math:`\\phi_t`.
KM05_PHI_T_DEFAULT: float = 1.91

#: Krumholz & McKee (2005, Eq. 30) power-law exponent on :math:`\\alpha_{\\mathrm{vir}}`.
KM05_ALPHA_EXP: float = -0.68

#: Krumholz & McKee (2005, Eq. 30) power-law exponent on :math:`\\mathcal{M}_s`.
KM05_MACH_EXP: float = -0.32

#: Default core-to-star efficiency factor :math:`\\epsilon_{\\mathrm{core}}`
#: (Federrath & Klessen 2012).
DEFAULT_EPS_CORE: float = 0.5

#: Default multi-free-fall timescale factor :math:`\\phi_t`
#: (Federrath & Klessen 2012, Eq. 41).
DEFAULT_MFF_PHI_T: float = 0.5

#: Maximum allowed value of :math:`\\frac{3}{8}\\sigma_s^2` in
#: :func:`multifreefall_eps_ff` to prevent IEEE-754 float64 overflow in ``math.exp``.
MAX_MFF_EXPONENT: float = 700.0

_SQRT2: float = math.sqrt(2.0)
_SQRT3: float = math.sqrt(3.0)
_PI_OVER_SQRT8: float = math.pi / math.sqrt(8.0)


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


def _validate_unit_interval_open_left(value: float, name: str) -> float:
    out = _require_finite_float(value, name)
    if not (0.0 < out <= 1.0):
        raise ValueError(f"{name} must lie in (0, 1], got {value!r}")
    return out


@dataclass(frozen=True)
class TurbulentCloudState:
    """Physical and turbulent state of an isothermal molecular cloud.

    Attributes
    ----------
    mass_msun:
        Total cloud gas mass :math:`M` in :math:`M_\\odot`.
    radius_pc:
        Cloud radius :math:`R` in pc.
    sigma_1d_kms:
        One-dimensional velocity dispersion :math:`\\sigma_{1\\mathrm{D}}` in
        :math:`\\mathrm{km\\,s^{-1}}`.
    temp_k:
        Kinetic gas temperature :math:`T` in K.
    sound_speed_kms:
        Isothermal sound speed :math:`c_s` in :math:`\\mathrm{km\\,s^{-1}}`.
    mach_sonic:
        Three-dimensional turbulent sonic Mach number
        :math:`\\mathcal{M}_s = \\sqrt{3}\\,\\sigma_{1\\mathrm{D}} / c_s`.
    alpha_vir:
        Bertoldi & McKee (1992) virial parameter :math:`\\alpha_{\\mathrm{vir}}`.
    is_bound:
        ``True`` if :math:`\\alpha_{\\mathrm{vir}} < 2` (gravitationally bound).
    sigma_s_sq:
        Log-normal density PDF variance :math:`\\sigma_s^2`.
    sigma_s:
        Log-normal density PDF standard deviation :math:`\\sigma_s`.
    forcing_b:
        Turbulent forcing mode parameter :math:`b \\in (0, 1]`.
    plasma_beta:
        Thermal-to-magnetic pressure ratio :math:`\\beta`, or ``None`` for the
        hydrodynamic (:math:`\\beta \\to \\infty`) limit.
    t_ff_myr:
        Mean spherical cloud free-fall time :math:`t_{\\mathrm{ff}}` in Myr.
    """

    mass_msun: float
    radius_pc: float
    sigma_1d_kms: float
    temp_k: float
    sound_speed_kms: float
    mach_sonic: float
    alpha_vir: float
    is_bound: bool
    sigma_s_sq: float
    sigma_s: float
    forcing_b: float
    plasma_beta: float | None
    t_ff_myr: float


@dataclass(frozen=True)
class StarFormationEfficiencySummary:
    """Combined star formation efficiency and SFR predictions for a cloud.

    Attributes
    ----------
    alpha_vir:
        Cloud virial parameter :math:`\\alpha_{\\mathrm{vir}}`.
    mach_sonic:
        Three-dimensional sonic Mach number :math:`\\mathcal{M}_s`.
    sigma_s:
        Log-normal density standard deviation :math:`\\sigma_s`.
    s_crit:
        Critical log-overdensity threshold :math:`s_{\\mathrm{crit}} = \\ln(\\rho_{\\mathrm{crit}}/\\rho_0)`.
    dense_gas_mass_fraction:
        Mass fraction above :math:`s_{\\mathrm{crit}}`.
    eps_ff_km05:
        Krumholz & McKee (2005, Eq. 30) efficiency per free-fall time.
    eps_ff_multifreefall:
        Hennebelle & Chabrier (2011) / Federrath & Klessen (2012, Eq. 41)
        multi-free-fall efficiency per free-fall time.
    t_ff_myr:
        Mean cloud free-fall time in Myr.
    sfr_km05_msun_yr:
        Star formation rate using :attr:`eps_ff_km05` in :math:`M_\\odot\\,\\mathrm{yr}^{-1}`.
    sfr_multifreefall_msun_yr:
        Star formation rate using :attr:`eps_ff_multifreefall` in :math:`M_\\odot\\,\\mathrm{yr}^{-1}`.
    """

    alpha_vir: float
    mach_sonic: float
    sigma_s: float
    s_crit: float
    dense_gas_mass_fraction: float
    eps_ff_km05: float
    eps_ff_multifreefall: float
    t_ff_myr: float
    sfr_km05_msun_yr: float
    sfr_multifreefall_msun_yr: float


def virial_parameter(
    sigma_1d_kms: float,
    radius_pc: float,
    mass_msun: float,
) -> float:
    """Compute the Bertoldi & McKee (1992) cloud virial parameter :math:`\\alpha_{\\mathrm{vir}}`.

    Evaluates Bertoldi & McKee (1992, ApJ, 395, 140, Eq. 2.8a):

    .. math::

        \\alpha_{\\mathrm{vir}} = \\frac{5 \\sigma_{1\\mathrm{D}}^2 R}{G M}.

    For a uniform-density sphere without surface pressure or magnetic support,
    :math:`\\alpha_{\\mathrm{vir}} = 1` corresponds to virial equilibrium
    (:math:`2 K = |U|`) and :math:`\\alpha_{\\mathrm{vir}} < 2` indicates a
    gravitationally bound cloud (:math:`K < |U|`).

    Parameters
    ----------
    sigma_1d_kms:
        One-dimensional velocity dispersion :math:`\\sigma_{1\\mathrm{D}}`
        in :math:`\\mathrm{km\\,s^{-1}}` (strictly positive).
    radius_pc:
        Cloud radius :math:`R` in pc (strictly positive).
    mass_msun:
        Cloud gas mass :math:`M` in :math:`M_\\odot` (strictly positive).

    Returns
    -------
    float
        Dimensionless virial parameter :math:`\\alpha_{\\mathrm{vir}}`.

    Raises
    ------
    ValueError
        If any input is boolean, non-numeric, non-finite, or non-positive.
    """
    sigma = _validate_positive(sigma_1d_kms, "sigma_1d_kms")
    radius = _validate_positive(radius_pc, "radius_pc")
    mass = _validate_positive(mass_msun, "mass_msun")
    result = (5.0 * sigma * sigma * radius) / (G_PC_KMS2_MSUN * mass)
    if not math.isfinite(result):
        raise ValueError("virial_parameter computation overflowed float64 range")
    return result


def isothermal_sound_speed_kms(
    temp_k: float,
    *,
    mu: float = DEFAULT_MOLECULAR_MU,
) -> float:
    """Compute the isothermal sound speed :math:`c_s` of molecular gas in :math:`\\mathrm{km\\,s^{-1}}`.

    Evaluates:

    .. math::

        c_s = \\sqrt{\\frac{k_B T}{\\mu m_p}} \\times 10^{-5}\\;[\\mathrm{km\\,s^{-1}}].

    For cold molecular gas at :math:`T = 10\\,\\mathrm{K}` and :math:`\\mu = 2.33`,
    :math:`c_s \\approx 0.188\\,\\mathrm{km\\,s^{-1}}`.

    Parameters
    ----------
    temp_k:
        Kinetic gas temperature :math:`T` in K (strictly positive).
    mu:
        Mean molecular weight per free particle (strictly positive; default
        ``2.33`` for cold :math:`\\mathrm{H}_2` + He molecular gas).

    Returns
    -------
    float
        Isothermal sound speed :math:`c_s` in :math:`\\mathrm{km\\,s^{-1}}`.

    Raises
    ------
    ValueError
        If ``temp_k`` or ``mu`` is boolean, non-numeric, non-finite, or non-positive.
    """
    temp = _validate_positive(temp_k, "temp_k")
    mu_val = _validate_positive(mu, "mu")
    cs_cms = math.sqrt((K_B_CGS * temp) / (mu_val * M_PROTON_G))
    return cs_cms / CM_PER_KM


def turbulent_log_density_variance(
    mach_sonic: float,
    *,
    forcing_b: float = DEFAULT_FORCING_B,
    plasma_beta: float | None = None,
) -> float:
    """Compute the log-normal density PDF variance :math:`\\sigma_s^2` of supersonic turbulence.

    Evaluates Padoan & Nordlund (2011, ApJ, 730, 40) and Molina et al.
    (2012, MNRAS, 423, 2680):

    .. math::

        \\sigma_s^2 = \\ln\\!\\left(1 + b^2 \\mathcal{M}_s^2
        \\frac{\\beta}{\\beta + 1}\\right),

    where :math:`s = \\ln(\\rho / \\rho_0)` is the logarithmic overdensity,
    :math:`b \\in (0, 1]` encodes turbulent forcing (:math:`b = 1/3` purely
    solenoidal, :math:`b = 1` purely compressive, :math:`b \\approx 0.4` mixed),
    and :math:`\\beta = P_{\\mathrm{th}} / P_{\\mathrm{mag}}` is the plasma beta.
    Setting ``plasma_beta=None`` evaluates the hydrodynamic limit
    (:math:`\\beta \\to \\infty`), :math:`\\sigma_s^2 = \\ln(1 + b^2 \\mathcal{M}_s^2)`.

    Parameters
    ----------
    mach_sonic:
        Turbulent sonic Mach number :math:`\\mathcal{M}_s` (non-negative).
    forcing_b:
        Turbulent forcing parameter :math:`b` in :math:`(0, 1]` (default ``0.4``).
    plasma_beta:
        Thermal-to-magnetic pressure ratio :math:`\\beta` (strictly positive),
        or ``None`` for the unmagnetized hydrodynamic limit.

    Returns
    -------
    float
        Dimensionless logarithmic density variance :math:`\\sigma_s^2 \\ge 0`.

    Raises
    ------
    ValueError
        If ``mach_sonic < 0``, ``forcing_b`` is outside ``(0, 1]``,
        ``plasma_beta`` is non-positive, or any input is boolean/non-finite.
    """
    mach = _validate_non_negative(mach_sonic, "mach_sonic")
    b_val = _validate_unit_interval_open_left(forcing_b, "forcing_b")
    if plasma_beta is None:
        beta_factor = 1.0
    else:
        beta = _validate_positive(plasma_beta, "plasma_beta")
        beta_factor = beta / (beta + 1.0)
    term = b_val * b_val * mach * mach * beta_factor
    if not math.isfinite(term):
        raise ValueError("turbulent_log_density_variance argument overflowed float64 range")
    return math.log1p(term)


def lognormal_dense_gas_mass_fraction(
    s_crit: float,
    sigma_s: float,
) -> float:
    """Compute the dense gas mass fraction above log-overdensity :math:`s_{\\mathrm{crit}}`.

    For a volume-weighted log-normal density PDF with mean :math:`-\\sigma_s^2/2`
    and standard deviation :math:`\\sigma_s`, the mass-weighted PDF in
    :math:`s = \\ln(\\rho/\\rho_0)` is normal with mean :math:`+\\sigma_s^2/2`
    and standard deviation :math:`\\sigma_s`. The cumulative mass fraction above
    :math:`s_{\\mathrm{crit}}` is exact:

    .. math::

        f_{\\mathrm{mass}}(> s_{\\mathrm{crit}})
        = \\frac{1}{2}\\,\\mathrm{erfc}\\!\\left(
          \\frac{s_{\\mathrm{crit}} - \\sigma_s^2 / 2}{\\sqrt{2}\\,\\sigma_s}
        \\right).

    Parameters
    ----------
    s_crit:
        Critical logarithmic overdensity threshold
        :math:`s_{\\mathrm{crit}} = \\ln(\\rho_{\\mathrm{crit}} / \\rho_0)`
        (any finite real number).
    sigma_s:
        Standard deviation :math:`\\sigma_s` of the log-normal density PDF
        (strictly positive).

    Returns
    -------
    float
        Mass fraction :math:`f_{\\mathrm{mass}}(> s_{\\mathrm{crit}}) \\in [0, 1]`.

    Raises
    ------
    ValueError
        If ``s_crit`` is non-finite/boolean, or ``sigma_s`` is non-positive/boolean.
    """
    sc = _require_finite_float(s_crit, "s_crit")
    sig = _validate_positive(sigma_s, "sigma_s")
    arg = (sc - 0.5 * sig * sig) / (_SQRT2 * sig)
    return 0.5 * math.erfc(arg)


def krumholz_mckee05_eps_ff(
    alpha_vir: float,
    mach_sonic: float,
    *,
    phi_t: float = KM05_PHI_T_DEFAULT,
) -> float:
    """Compute the Krumholz & McKee (2005) analytic star formation efficiency :math:`\\epsilon_{\\mathrm{ff}}`.

    Evaluates Krumholz & McKee (2005, ApJ, 630, 250, Eq. 30), including the
    explicit :math:`\\phi_t^{-1}` scaling from Eq. 21 normalized to their
    fiducial :math:`\\phi_t = 1.91`:

    .. math::

        \\epsilon_{\\mathrm{ff}}
        = 0.014 \\left(\\frac{1.91}{\\phi_t}\\right)
        \\left(\\frac{\\alpha_{\\mathrm{vir}}}{1.3}\\right)^{-0.68}
        \\left(\\frac{\\mathcal{M}_s}{100}\\right)^{-0.32}.

    Parameters
    ----------
    alpha_vir:
        Cloud virial parameter :math:`\\alpha_{\\mathrm{vir}}` (strictly positive).
    mach_sonic:
        Turbulent sonic Mach number :math:`\\mathcal{M}_s` (strictly positive).
    phi_t:
        Dimensionless timescale factor :math:`\\phi_t` relating the collapse
        timescale to :math:`t_{\\mathrm{ff}}` (strictly positive; default ``1.91``).

    Returns
    -------
    float
        Dimensionless star formation efficiency per free-fall time
        :math:`\\epsilon_{\\mathrm{ff}}`.

    Raises
    ------
    ValueError
        If any input is boolean, non-numeric, non-finite, or non-positive.
    """
    alpha = _validate_positive(alpha_vir, "alpha_vir")
    mach = _validate_positive(mach_sonic, "mach_sonic")
    phi = _validate_positive(phi_t, "phi_t")
    result = (
        KM05_EPS_FF_REF
        * (KM05_PHI_T_DEFAULT / phi)
        * math.pow(alpha / KM05_ALPHA_REF, KM05_ALPHA_EXP)
        * math.pow(mach / KM05_MACH_REF, KM05_MACH_EXP)
    )
    if not math.isfinite(result):
        raise ValueError("krumholz_mckee05_eps_ff computation overflowed float64 range")
    return result


def multifreefall_eps_ff(
    s_crit: float,
    sigma_s: float,
    *,
    eps_core: float = DEFAULT_EPS_CORE,
    phi_t: float = DEFAULT_MFF_PHI_T,
) -> float:
    """Compute the multi-free-fall star formation efficiency :math:`\\epsilon_{\\mathrm{ff}}`.

    Evaluates the Hennebelle & Chabrier (2011, ApJ, 743, L29) / Federrath &
    Klessen (2012, ApJ, 761, 156, Eq. 41) multi-free-fall integral:

    .. math::

        \\epsilon_{\\mathrm{ff}}
        = \\frac{\\epsilon_{\\mathrm{core}}}{2 \\phi_t}
        \\exp\\!\\left(\\frac{3}{8} \\sigma_s^2\\right)
        \\mathrm{erfc}\\!\\left(
          \\frac{s_{\\mathrm{crit}} - \\sigma_s^2}{\\sqrt{2}\\,\\sigma_s}
        \\right),

    where denser gas above :math:`s_{\\mathrm{crit}}` collapses on its shorter
    local free-fall time :math:`t_{\\mathrm{ff}}(\\rho) \\propto \\rho^{-1/2}`.
    An explicit overflow guard on :math:`\\frac{3}{8} \\sigma_s^2 > 700` prevents
    uncontrolled ``OverflowError`` in ``math.exp``.

    Parameters
    ----------
    s_crit:
        Critical logarithmic overdensity threshold
        :math:`s_{\\mathrm{crit}} = \\ln(\\rho_{\\mathrm{crit}} / \\rho_0)`
        (any finite real number).
    sigma_s:
        Standard deviation :math:`\\sigma_s` of the log-normal density PDF
        (strictly positive).
    eps_core:
        Core-to-star efficiency factor :math:`\\epsilon_{\\mathrm{core}} \\in (0, 1]`
        (default ``0.5``).
    phi_t:
        Dimensionless multi-free-fall timescale factor :math:`\\phi_t`
        (strictly positive; default ``0.5``).

    Returns
    -------
    float
        Multi-free-fall star formation efficiency per mean cloud free-fall time
        :math:`\\epsilon_{\\mathrm{ff}} \\ge 0`.

    Raises
    ------
    ValueError
        If inputs fail validation, or if :math:`\\frac{3}{8}\\sigma_s^2 > 700`
        (or the product overflows float64).
    """
    sc = _require_finite_float(s_crit, "s_crit")
    sig = _validate_positive(sigma_s, "sigma_s")
    core_eff = _validate_unit_interval_open_left(eps_core, "eps_core")
    phi = _validate_positive(phi_t, "phi_t")

    exponent = 0.375 * sig * sig
    if exponent > MAX_MFF_EXPONENT:
        raise ValueError(
            f"multifreefall_eps_ff exponent 3/8 * sigma_s^2 = {exponent:.2f} "
            f"exceeds safe float64 limit ({MAX_MFF_EXPONENT})"
        )

    arg = (sc - sig * sig) / (_SQRT2 * sig)
    result = (core_eff / (2.0 * phi)) * math.exp(exponent) * math.erfc(arg)
    if not math.isfinite(result):
        raise ValueError("multifreefall_eps_ff computation overflowed float64 range")
    return result


def sfr_from_eps_ff_msun_yr(
    gas_mass_msun: float,
    t_ff_myr: float,
    eps_ff: float,
) -> float:
    """Compute the star formation rate from :math:`\\epsilon_{\\mathrm{ff}}` in :math:`M_\\odot\\,\\mathrm{yr}^{-1}`.

    Evaluates the volumetric star formation law (Krumholz, Dekel & McKee 2012,
    ApJ, 745, 69):

    .. math::

        \\mathrm{SFR} = \\epsilon_{\\mathrm{ff}} \\frac{M_{\\mathrm{gas}}}{t_{\\mathrm{ff}}}
        = \\epsilon_{\\mathrm{ff}} \\frac{M_{\\mathrm{gas}}}{t_{\\mathrm{ff,Myr}} \\times 10^6}
        \\;[M_\\odot\\,\\mathrm{yr}^{-1}].

    Parameters
    ----------
    gas_mass_msun:
        Molecular gas mass :math:`M_{\\mathrm{gas}}` in :math:`M_\\odot`
        (strictly positive).
    t_ff_myr:
        Mean cloud free-fall time :math:`t_{\\mathrm{ff}}` in Myr
        (strictly positive).
    eps_ff:
        Dimensionless star formation efficiency per free-fall time
        :math:`\\epsilon_{\\mathrm{ff}}` (non-negative).

    Returns
    -------
    float
        Star formation rate in :math:`M_\\odot\\,\\mathrm{yr}^{-1}`.

    Raises
    ------
    ValueError
        If ``gas_mass_msun`` or ``t_ff_myr`` is non-positive, ``eps_ff < 0``,
        or any input is boolean/non-finite.
    """
    mass = _validate_positive(gas_mass_msun, "gas_mass_msun")
    t_ff = _validate_positive(t_ff_myr, "t_ff_myr")
    eff = _validate_non_negative(eps_ff, "eps_ff")
    result = eff * mass / (t_ff * YR_PER_MYR)
    if not math.isfinite(result):
        raise ValueError("sfr_from_eps_ff_msun_yr computation overflowed float64 range")
    return result


def cloud_freefall_time_myr(
    mass_msun: float,
    radius_pc: float,
) -> float:
    """Compute the mean free-fall time :math:`t_{\\mathrm{ff}}` of a spherical cloud in Myr.

    For a uniform sphere of mass :math:`M` and radius :math:`R`
    (:math:`\\bar{\\rho} = 3 M / (4 \\pi R^3)`):

    .. math::

        t_{\\mathrm{ff}} = \\sqrt{\\frac{3\\pi}{32 G \\bar{\\rho}}}
        = \\frac{\\pi}{\\sqrt{8}} \\sqrt{\\frac{R^3}{G M}}.

    Parameters
    ----------
    mass_msun:
        Cloud mass :math:`M` in :math:`M_\\odot` (strictly positive).
    radius_pc:
        Cloud radius :math:`R` in pc (strictly positive).

    Returns
    -------
    float
        Mean cloud free-fall time :math:`t_{\\mathrm{ff}}` in Myr.

    Raises
    ------
    ValueError
        If ``mass_msun`` or ``radius_pc`` is boolean, non-numeric, non-finite,
        or non-positive.
    """
    mass = _validate_positive(mass_msun, "mass_msun")
    radius = _validate_positive(radius_pc, "radius_pc")
    t_dyn_pc_per_kms = math.sqrt((radius * radius * radius) / (G_PC_KMS2_MSUN * mass))
    result = _PI_OVER_SQRT8 * t_dyn_pc_per_kms * PC_PER_KMS_TO_MYR
    if not math.isfinite(result):
        raise ValueError("cloud_freefall_time_myr computation overflowed float64 range")
    return result


def analyze_turbulent_cloud(
    mass_msun: float,
    radius_pc: float,
    sigma_1d_kms: float,
    temp_k: float,
    *,
    mu: float = DEFAULT_MOLECULAR_MU,
    forcing_b: float = DEFAULT_FORCING_B,
    plasma_beta: float | None = None,
) -> TurbulentCloudState:
    """Build a :class:`TurbulentCloudState` summary for an isothermal molecular cloud.

    Computes the isothermal sound speed :math:`c_s`, 3D sonic Mach number
    :math:`\\mathcal{M}_s = \\sqrt{3}\\,\\sigma_{1\\mathrm{D}} / c_s`, virial
    parameter :math:`\\alpha_{\\mathrm{vir}}`, log-normal density variance
    :math:`\\sigma_s^2`, and mean free-fall time :math:`t_{\\mathrm{ff}}`.

    Parameters
    ----------
    mass_msun:
        Cloud gas mass in :math:`M_\\odot` (strictly positive).
    radius_pc:
        Cloud radius in pc (strictly positive).
    sigma_1d_kms:
        One-dimensional velocity dispersion in :math:`\\mathrm{km\\,s^{-1}}`
        (strictly positive).
    temp_k:
        Kinetic gas temperature in K (strictly positive).
    mu:
        Mean molecular weight (strictly positive; default ``2.33``).
    forcing_b:
        Turbulent forcing parameter in :math:`(0, 1]` (default ``0.4``).
    plasma_beta:
        Thermal-to-magnetic pressure ratio (strictly positive), or ``None`` for
        the hydrodynamic limit.

    Returns
    -------
    TurbulentCloudState
        Frozen dataclass containing all derived cloud turbulence quantities.
    """
    mass = _validate_positive(mass_msun, "mass_msun")
    radius = _validate_positive(radius_pc, "radius_pc")
    sigma_1d = _validate_positive(sigma_1d_kms, "sigma_1d_kms")
    temp = _validate_positive(temp_k, "temp_k")
    b_val = _validate_unit_interval_open_left(forcing_b, "forcing_b")
    beta_val = None if plasma_beta is None else _validate_positive(plasma_beta, "plasma_beta")

    cs = isothermal_sound_speed_kms(temp, mu=mu)
    mach_3d = (_SQRT3 * sigma_1d) / cs
    alpha = virial_parameter(sigma_1d, radius, mass)
    sig_sq = turbulent_log_density_variance(
        mach_3d,
        forcing_b=b_val,
        plasma_beta=beta_val,
    )
    t_ff = cloud_freefall_time_myr(mass, radius)

    return TurbulentCloudState(
        mass_msun=mass,
        radius_pc=radius,
        sigma_1d_kms=sigma_1d,
        temp_k=temp,
        sound_speed_kms=cs,
        mach_sonic=mach_3d,
        alpha_vir=alpha,
        is_bound=alpha < VIRIAL_BOUND_THRESHOLD,
        sigma_s_sq=sig_sq,
        sigma_s=math.sqrt(sig_sq),
        forcing_b=b_val,
        plasma_beta=beta_val,
        t_ff_myr=t_ff,
    )


def evaluate_cloud_sfe(
    cloud: TurbulentCloudState,
    s_crit: float,
    *,
    phi_t_km05: float = KM05_PHI_T_DEFAULT,
    eps_core: float = DEFAULT_EPS_CORE,
    phi_t_mff: float = DEFAULT_MFF_PHI_T,
) -> StarFormationEfficiencySummary:
    """Evaluate KM05 and multi-free-fall star formation efficiencies for a cloud.

    Parameters
    ----------
    cloud:
        A :class:`TurbulentCloudState` describing the molecular cloud.
    s_crit:
        Critical logarithmic overdensity threshold
        :math:`s_{\\mathrm{crit}} = \\ln(\\rho_{\\mathrm{crit}} / \\rho_0)`.
    phi_t_km05:
        Timescale factor :math:`\\phi_t` for :func:`krumholz_mckee05_eps_ff`
        (default ``1.91``).
    eps_core:
        Core-to-star efficiency for :func:`multifreefall_eps_ff` (default ``0.5``).
    phi_t_mff:
        Timescale factor :math:`\\phi_t` for :func:`multifreefall_eps_ff`
        (default ``0.5``).

    Returns
    -------
    StarFormationEfficiencySummary
        Frozen dataclass containing dense gas fraction, :math:`\\epsilon_{\\mathrm{ff}}`
        estimates, and implied star formation rates.
    """
    if not isinstance(cloud, TurbulentCloudState):
        raise ValueError(f"cloud must be a TurbulentCloudState, got {type(cloud).__name__}")
    sc = _require_finite_float(s_crit, "s_crit")

    f_dense = lognormal_dense_gas_mass_fraction(sc, cloud.sigma_s)
    eps_km05 = krumholz_mckee05_eps_ff(cloud.alpha_vir, cloud.mach_sonic, phi_t=phi_t_km05)
    eps_mff = multifreefall_eps_ff(sc, cloud.sigma_s, eps_core=eps_core, phi_t=phi_t_mff)
    sfr_km05 = sfr_from_eps_ff_msun_yr(cloud.mass_msun, cloud.t_ff_myr, eps_km05)
    sfr_mff = sfr_from_eps_ff_msun_yr(cloud.mass_msun, cloud.t_ff_myr, eps_mff)

    return StarFormationEfficiencySummary(
        alpha_vir=cloud.alpha_vir,
        mach_sonic=cloud.mach_sonic,
        sigma_s=cloud.sigma_s,
        s_crit=sc,
        dense_gas_mass_fraction=f_dense,
        eps_ff_km05=eps_km05,
        eps_ff_multifreefall=eps_mff,
        t_ff_myr=cloud.t_ff_myr,
        sfr_km05_msun_yr=sfr_km05,
        sfr_multifreefall_msun_yr=sfr_mff,
    )
