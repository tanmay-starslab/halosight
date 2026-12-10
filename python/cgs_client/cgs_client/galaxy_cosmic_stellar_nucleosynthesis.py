"""Pure-Python stellar nucleosynthesis yields and two-channel chemical equilibrium.

Zero-dependency, offline utilities for converting spectroscopic stellar
abundances to mass fractions and modeling analytical one-zone, two-channel
(core-collapse supernova + Type Ia supernova) galactic chemical evolution
following Weinberg, Andrews & Freudenburg (2017):

- Exact conversion between spectroscopic logarithmic number abundances
  :math:`A(X) = 12 + \\log_{10}(n_X / n_{\\mathrm{H}})` and elemental mass
  fractions :math:`Z_X = X_{\\mathrm{H}} \\, A_{\\mathrm{wt}}(X) \\, 10^{A(X) - 12}`
  on the Asplund et al. (2009) photospheric solar scale
  (:math:`X_\\odot = 0.7381`, :math:`Z_{\\mathrm{O},\\odot} \\approx 0.00578`,
  :math:`Z_{\\mathrm{Fe},\\odot} \\approx 0.00130`).
- Exact logarithmic bracket abundance transformations
  :math:`[X/\\mathrm{H}] = \\log_{10}(Z_X / Z_{X,\\odot})` and inverse.
- Weinberg, Andrews & Freudenburg (2017, ApJ, 837, 183) constant-SFR
  analytical chemical equilibrium mass fraction for pure core-collapse
  supernova (CCSN) elements (Eq. 12: :math:`Z_{\\mathrm{eq,CC}} = m_{\\mathrm{CC}} / (1 + \\eta - R)`),
  harmonic gas-processing enrichment timescale (Eq. 11:
  :math:`\\tau_* = t_{\\mathrm{dep}} / (1 + \\eta - R)`), and cancellation-free
  time evolution (Eq. 13: :math:`Z_{\\mathrm{CC}}(t) = Z_{\\mathrm{eq,CC}} (1 - e^{-t / \\tau_*})`).
- Pure-CCSN high-:math:`\\alpha` plateau :math:`[\\mathrm{O/Fe}]_{\\mathrm{CC}}`
  and equilibrium Type Ia supernova iron contribution fraction
  :math:`f_{\\mathrm{Fe,Ia}} = m_{\\mathrm{Fe,Ia}} / (m_{\\mathrm{Fe,CC}} + m_{\\mathrm{Fe,Ia}})`.

References
----------
- Asplund, M., Grevesse, N., Sauval, A. J., & Scott, P. (2009), ARA&A, 47, 481
  (photospheric solar chemical composition: :math:`X_\\odot = 0.7381`,
  :math:`A(\\mathrm{O})_\\odot = 8.69`, :math:`A(\\mathrm{Fe})_\\odot = 7.50`).
- Nomoto, K., Kobayashi, C., & Tominaga, N. (2013), ARA&A, 51, 457
  (nucleosynthesis yields of core-collapse and Type Ia supernovae across
  progenitor mass and metallicity).
- Weinberg, D. H., Andrews, B. H., & Freudenburg, J. (2017), ApJ, 837, 183
  (analytical two-channel galactic chemical evolution models for
  :math:`[\\mathrm{O/H}]` and :math:`[\\mathrm{O/Fe}]`, Eqs. 11--13).
- Kobayashi, C., Karakas, A. I., & Lugaro, M. (2020), ApJ, 900, 179
  (origin of elements from carbon to uranium in galactic chemical evolution;
  CCSN vs. Type Ia iron budgets).
"""

from __future__ import annotations

import math
from dataclasses import dataclass
from typing import Any

__all__ = [
    "ASPLUND09_A_FE_SOLAR",
    "ASPLUND09_A_O_SOLAR",
    "ASPLUND09_SOLAR_X_H",
    "ATOMIC_WEIGHT_FE",
    "ATOMIC_WEIGHT_O",
    "SolarElementAbundance",
    "TwoChannelEquilibriumSummary",
    "WEINBERG17_DEFAULT_RETURN_FRACTION",
    "WEINBERG17_FIDUCIAL_M_FE_CC",
    "WEINBERG17_FIDUCIAL_M_FE_IA",
    "WEINBERG17_FIDUCIAL_M_O_CC",
    "WEINBERG17_Z_FE_SOLAR",
    "WEINBERG17_Z_O_SOLAR",
    "bracket_abundance_from_mass_fraction",
    "evaluate_solar_element_abundance",
    "evaluate_two_channel_equilibrium",
    "mass_fraction_from_bracket_abundance",
    "snia_fe_fraction_at_equilibrium",
    "solar_mass_fraction_from_a_x",
    "weinberg17_cc_abundance_evolution",
    "weinberg17_equilibrium_z_cc",
    "weinberg17_harmonic_depletion_time_gyr",
    "weinberg17_o_fe_plateau_dex",
]

#: Photospheric solar hydrogen mass fraction X_H (Asplund et al. 2009, Table 4).
ASPLUND09_SOLAR_X_H: float = 0.7381

#: Photospheric solar oxygen abundance A(O) = 12 + log10(n_O / n_H) (Asplund et al. 2009).
ASPLUND09_A_O_SOLAR: float = 8.69

#: Photospheric solar iron abundance A(Fe) = 12 + log10(n_Fe / n_H) (Asplund et al. 2009).
ASPLUND09_A_FE_SOLAR: float = 7.50

#: Standard atomic weight of oxygen [u] (IUPAC).
ATOMIC_WEIGHT_O: float = 15.999

#: Standard atomic weight of iron [u] (IUPAC).
ATOMIC_WEIGHT_FE: float = 55.845

#: Fiducial solar oxygen mass fraction Z_{O,sun} (Asplund et al. 2009; Weinberg et al. 2017).
WEINBERG17_Z_O_SOLAR: float = 0.00578

#: Fiducial solar iron mass fraction Z_{Fe,sun} (Asplund et al. 2009; Weinberg et al. 2017).
WEINBERG17_Z_FE_SOLAR: float = 0.00130

#: Fiducial recycled gas return fraction R for a Kroupa IMF (Weinberg et al. 2017, Table 1).
WEINBERG17_DEFAULT_RETURN_FRACTION: float = 0.40

#: Fiducial IMF-averaged CCSN oxygen yield m_{O,CC} (Weinberg et al. 2017).
WEINBERG17_FIDUCIAL_M_O_CC: float = 0.015

#: Fiducial IMF-averaged CCSN iron yield m_{Fe,CC} (Weinberg et al. 2017).
WEINBERG17_FIDUCIAL_M_FE_CC: float = 0.0012

#: Fiducial IMF-averaged Type Ia supernova iron yield m_{Fe,Ia} (Weinberg et al. 2017).
WEINBERG17_FIDUCIAL_M_FE_IA: float = 0.0017


@dataclass(frozen=True)
class SolarElementAbundance:
    """Converted solar elemental mass fraction from spectroscopic :math:`A(X)`.

    Attributes
    ----------
    element : str
        Element symbol or label (e.g. ``"O"``, ``"Fe"``).
    a_x_12_log : float
        Spectroscopic abundance :math:`A(X) = 12 + \\log_{10}(n_X / n_{\\mathrm{H}})`.
    atomic_weight : float
        Standard atomic weight :math:`A_{\\mathrm{wt}}(X)` in unified atomic mass units.
    hydrogen_mass_fraction_x : float
        Hydrogen mass fraction :math:`X_{\\mathrm{H}}` in :math:`(0, 1]`.
    mass_fraction : float
        Resulting elemental mass fraction :math:`Z_X`.
    """

    element: str
    a_x_12_log: float
    atomic_weight: float
    hydrogen_mass_fraction_x: float
    mass_fraction: float


@dataclass(frozen=True)
class TwoChannelEquilibriumSummary:
    """Weinberg et al. (2017) constant-SFR two-channel chemical equilibrium summary.

    Attributes
    ----------
    mass_loading_eta : float
        Outflow mass-loading factor :math:`\\eta = \\dot{M}_{\\mathrm{out}} / \\mathrm{SFR}`.
    return_fraction_r : float
        IMF-averaged stellar mass return fraction :math:`R \\in [0, 1)`.
    t_dep_gyr : float
        Gas depletion time :math:`t_{\\mathrm{dep}} = M_g / \\mathrm{SFR}` in Gyr.
    tau_star_gyr : float
        Harmonic enrichment timescale :math:`\\tau_* = t_{\\mathrm{dep}} / (1 + \\eta - R)` in Gyr.
    z_o_eq : float
        Equilibrium oxygen mass fraction :math:`Z_{\\mathrm{O,eq}}`.
    z_fe_cc_eq : float
        Equilibrium CCSN iron mass fraction :math:`Z_{\\mathrm{Fe,CC,eq}}`.
    z_fe_ia_eq : float
        Equilibrium Type Ia iron mass fraction :math:`Z_{\\mathrm{Fe,Ia,eq}}`.
    z_fe_total_eq : float
        Total equilibrium iron mass fraction :math:`Z_{\\mathrm{Fe,eq}} = Z_{\\mathrm{Fe,CC,eq}} + Z_{\\mathrm{Fe,Ia,eq}}`.
    o_over_h_eq_dex : float
        Equilibrium oxygen abundance :math:`[\\mathrm{O/H}]_{\\mathrm{eq}}` in dex.
    fe_over_h_eq_dex : float
        Equilibrium total iron abundance :math:`[\\mathrm{Fe/H}]_{\\mathrm{eq}}` in dex.
    o_over_fe_plateau_dex : float
        Pure-CCSN high-:math:`\\alpha` plateau :math:`[\\mathrm{O/Fe}]_{\\mathrm{CC}}` in dex.
    o_over_fe_eq_dex : float
        Late-time equilibrium :math:`[\\mathrm{O/Fe}]_{\\mathrm{eq}}` in dex.
    snia_fe_fraction_eq : float
        Equilibrium Type Ia supernova fraction of total iron :math:`f_{\\mathrm{Fe,Ia}} \\in (0, 1)`.
    """

    mass_loading_eta: float
    return_fraction_r: float
    t_dep_gyr: float
    tau_star_gyr: float
    z_o_eq: float
    z_fe_cc_eq: float
    z_fe_ia_eq: float
    z_fe_total_eq: float
    o_over_h_eq_dex: float
    fe_over_h_eq_dex: float
    o_over_fe_plateau_dex: float
    o_over_fe_eq_dex: float
    snia_fe_fraction_eq: float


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


def _validate_return_fraction(return_fraction_r: float) -> float:
    r_val = _require_finite_float(return_fraction_r, "return_fraction_r")
    if r_val < 0.0 or r_val >= 1.0:
        raise ValueError(f"return_fraction_r must satisfy 0 <= return_fraction_r < 1, got {return_fraction_r!r}")
    return r_val


def _validate_hydrogen_mass_fraction(hydrogen_mass_fraction_x: float) -> float:
    x_h = _require_finite_float(hydrogen_mass_fraction_x, "hydrogen_mass_fraction_x")
    if x_h <= 0.0 or x_h > 1.0:
        raise ValueError(
            f"hydrogen_mass_fraction_x must satisfy 0 < hydrogen_mass_fraction_x <= 1, got {hydrogen_mass_fraction_x!r}"
        )
    return x_h


def solar_mass_fraction_from_a_x(
    a_x_12_log: float,
    atomic_weight: float,
    *,
    hydrogen_mass_fraction_x: float = ASPLUND09_SOLAR_X_H,
) -> float:
    """Convert spectroscopic abundance :math:`A(X)` to elemental mass fraction :math:`Z_X`.

    Given the standard astronomical abundance scale
    :math:`A(X) = 12 + \\log_{10}(n_X / n_{\\mathrm{H}})`, the mass fraction
    of element :math:`X` is (Asplund et al. 2009, ARA&A, 47, 481):

    .. math::
        Z_X = X_{\\mathrm{H}} \\, A_{\\mathrm{wt}}(X) \\, 10^{A(X) - 12}

    On the Asplund et al. (2009) photospheric solar scale
    (:math:`X_{\\mathrm{H}} = 0.7381`), oxygen (:math:`A(\\mathrm{O}) = 8.69`,
    :math:`A_{\\mathrm{wt}} = 15.999`) yields
    :math:`Z_{\\mathrm{O},\\odot} \\approx 0.00578`, and iron
    (:math:`A(\\mathrm{Fe}) = 7.50`, :math:`A_{\\mathrm{wt}} = 55.845`) yields
    :math:`Z_{\\mathrm{Fe},\\odot} \\approx 0.00130`.

    Parameters
    ----------
    a_x_12_log : float
        Spectroscopic logarithmic abundance
        :math:`A(X) = 12 + \\log_{10}(n_X / n_{\\mathrm{H}})`.
    atomic_weight : float
        Standard atomic weight :math:`A_{\\mathrm{wt}}(X)` in atomic mass units
        (:math:`> 0`).
    hydrogen_mass_fraction_x : float, optional
        Hydrogen mass fraction :math:`X_{\\mathrm{H}} \\in (0, 1]`.
        Defaults to ``0.7381`` (Asplund et al. 2009).

    Returns
    -------
    float
        Elemental mass fraction :math:`Z_X`.
    """
    a_x = _require_finite_float(a_x_12_log, "a_x_12_log")
    a_wt = _validate_positive(atomic_weight, "atomic_weight")
    x_h = _validate_hydrogen_mass_fraction(hydrogen_mass_fraction_x)

    try:
        z_x = x_h * a_wt * math.pow(10.0, a_x - 12.0)
    except OverflowError as exc:
        raise ValueError(f"a_x_12_log overflowed mass fraction calculation: {a_x_12_log!r}") from exc
    if not math.isfinite(z_x):
        raise ValueError(f"Computed mass fraction is non-finite for a_x_12_log={a_x_12_log!r}")
    return z_x


def evaluate_solar_element_abundance(
    element: str,
    a_x_12_log: float,
    atomic_weight: float,
    *,
    hydrogen_mass_fraction_x: float = ASPLUND09_SOLAR_X_H,
) -> SolarElementAbundance:
    """Build a :class:`SolarElementAbundance` record from spectroscopic :math:`A(X)`.

    Parameters
    ----------
    element : str
        Non-empty element name or symbol (e.g. ``"O"``, ``"Fe"``).
    a_x_12_log : float
        Spectroscopic abundance :math:`A(X) = 12 + \\log_{10}(n_X / n_{\\mathrm{H}})`.
    atomic_weight : float
        Standard atomic weight :math:`A_{\\mathrm{wt}}(X)` (:math:`> 0`).
    hydrogen_mass_fraction_x : float, optional
        Hydrogen mass fraction :math:`X_{\\mathrm{H}} \\in (0, 1]`.
        Defaults to ``0.7381`` (Asplund et al. 2009).

    Returns
    -------
    SolarElementAbundance
        Frozen summary containing the inputs and computed mass fraction.
    """
    if not isinstance(element, str) or not element.strip():
        raise ValueError("element must be a non-empty string")
    a_x = _require_finite_float(a_x_12_log, "a_x_12_log")
    a_wt = _validate_positive(atomic_weight, "atomic_weight")
    x_h = _validate_hydrogen_mass_fraction(hydrogen_mass_fraction_x)
    z_x = solar_mass_fraction_from_a_x(
        a_x,
        a_wt,
        hydrogen_mass_fraction_x=x_h,
    )
    return SolarElementAbundance(
        element=element.strip(),
        a_x_12_log=a_x,
        atomic_weight=a_wt,
        hydrogen_mass_fraction_x=x_h,
        mass_fraction=z_x,
    )


def bracket_abundance_from_mass_fraction(z_x: float, z_x_solar: float) -> float:
    """Compute logarithmic bracket abundance :math:`[X/\\mathrm{H}]` from mass fraction.

    Evaluates the standard logarithmic abundance relative to solar:

    .. math::
        [X/\\mathrm{H}] = \\log_{10}\\!\\left(\\frac{Z_X}{Z_{X,\\odot}}\\right)

    Parameters
    ----------
    z_x : float
        Elemental mass fraction :math:`Z_X` (:math:`> 0`).
    z_x_solar : float
        Solar reference mass fraction :math:`Z_{X,\\odot}` (:math:`> 0`).

    Returns
    -------
    float
        Logarithmic abundance :math:`[X/\\mathrm{H}]` in dex.
    """
    z_val = _validate_positive(z_x, "z_x")
    z_sol = _validate_positive(z_x_solar, "z_x_solar")
    return math.log10(z_val / z_sol)


def mass_fraction_from_bracket_abundance(x_over_h_dex: float, z_x_solar: float) -> float:
    """Invert :math:`[X/\\mathrm{H}]` in dex back to elemental mass fraction :math:`Z_X`.

    Evaluates the exact inverse of :func:`bracket_abundance_from_mass_fraction`:

    .. math::
        Z_X = Z_{X,\\odot} \\, 10^{[X/\\mathrm{H}]}

    Parameters
    ----------
    x_over_h_dex : float
        Logarithmic abundance :math:`[X/\\mathrm{H}]` in dex.
    z_x_solar : float
        Solar reference mass fraction :math:`Z_{X,\\odot}` (:math:`> 0`).

    Returns
    -------
    float
        Elemental mass fraction :math:`Z_X`.
    """
    x_dex = _require_finite_float(x_over_h_dex, "x_over_h_dex")
    z_sol = _validate_positive(z_x_solar, "z_x_solar")
    try:
        z_x = z_sol * math.pow(10.0, x_dex)
    except OverflowError as exc:
        raise ValueError(f"x_over_h_dex overflowed mass fraction calculation: {x_over_h_dex!r}") from exc
    if not math.isfinite(z_x):
        raise ValueError(f"Computed mass fraction is non-finite for x_over_h_dex={x_over_h_dex!r}")
    return z_x


def weinberg17_equilibrium_z_cc(
    m_o_cc_yield: float,
    mass_loading_eta: float,
    *,
    return_fraction_r: float = WEINBERG17_DEFAULT_RETURN_FRACTION,
) -> float:
    """Compute Weinberg et al. (2017, Eq. 12) equilibrium CCSN mass fraction.

    For a one-zone galactic chemical evolution model with constant star
    formation rate, constant gas depletion time, and instantaneous recycling,
    the asymptotic equilibrium mass fraction of a pure core-collapse supernova
    element (such as O or Mg) is (Weinberg, Andrews & Freudenburg 2017, ApJ,
    837, 183, Eq. 12):

    .. math::
        Z_{\\mathrm{eq,CC}} = \\frac{m_{\\mathrm{CC}}}{1 + \\eta - R}

    Parameters
    ----------
    m_o_cc_yield : float
        IMF-averaged net core-collapse supernova yield :math:`m_{\\mathrm{CC}}`
        (mass of element produced per unit mass of stars formed, :math:`> 0`).
    mass_loading_eta : float
        Outflow mass-loading factor :math:`\\eta = \\dot{M}_{\\mathrm{out}} / \\mathrm{SFR}`
        (:math:`\\ge 0`).
    return_fraction_r : float, optional
        Stellar mass return fraction :math:`R \\in [0, 1)`.
        Defaults to ``0.40`` (Kroupa IMF; Weinberg et al. 2017).

    Returns
    -------
    float
        Equilibrium mass fraction :math:`Z_{\\mathrm{eq,CC}}`.
    """
    m_cc = _validate_positive(m_o_cc_yield, "m_o_cc_yield")
    eta = _validate_non_negative(mass_loading_eta, "mass_loading_eta")
    r_val = _validate_return_fraction(return_fraction_r)
    return m_cc / (1.0 + eta - r_val)


def weinberg17_harmonic_depletion_time_gyr(
    t_dep_gyr: float,
    mass_loading_eta: float,
    *,
    return_fraction_r: float = WEINBERG17_DEFAULT_RETURN_FRACTION,
) -> float:
    """Compute Weinberg et al. (2017, Eq. 11) gas-processing enrichment timescale.

    The characteristic e-folding timescale :math:`\\tau_*` over which the ISM
    approaches chemical equilibrium under star formation, recycling, and
    outflows is (Weinberg, Andrews & Freudenburg 2017, ApJ, 837, 183, Eq. 11):

    .. math::
        \\tau_* = \\frac{t_{\\mathrm{dep}}}{1 + \\eta - R}

    Parameters
    ----------
    t_dep_gyr : float
        Gas depletion timescale :math:`t_{\\mathrm{dep}} = M_g / \\mathrm{SFR}`
        in Gyr (:math:`> 0`).
    mass_loading_eta : float
        Outflow mass-loading factor :math:`\\eta` (:math:`\\ge 0`).
    return_fraction_r : float, optional
        Stellar mass return fraction :math:`R \\in [0, 1)`.
        Defaults to ``0.40`` (Weinberg et al. 2017).

    Returns
    -------
    float
        Harmonic enrichment timescale :math:`\\tau_*` in Gyr.
    """
    t_dep = _validate_positive(t_dep_gyr, "t_dep_gyr")
    eta = _validate_non_negative(mass_loading_eta, "mass_loading_eta")
    r_val = _validate_return_fraction(return_fraction_r)
    return t_dep / (1.0 + eta - r_val)


def weinberg17_cc_abundance_evolution(
    t_gyr: float,
    m_cc_yield: float,
    t_dep_gyr: float,
    mass_loading_eta: float,
    *,
    return_fraction_r: float = WEINBERG17_DEFAULT_RETURN_FRACTION,
) -> float:
    """Compute Weinberg et al. (2017, Eq. 13) constant-SFR CCSN abundance evolution.

    For pristine initial gas (:math:`Z_{\\mathrm{CC}}(0) = 0`) and constant SFR,
    the mass fraction of a pure core-collapse element evolves as
    (Weinberg, Andrews & Freudenburg 2017, ApJ, 837, 183, Eq. 13):

    .. math::
        Z_{\\mathrm{CC}}(t) = Z_{\\mathrm{eq,CC}} \\left(1 - e^{-t / \\tau_*}\\right)

    Evaluated via ``-math.expm1(-t / tau_star)`` to avoid catastrophic
    cancellation at early times (:math:`t \\ll \\tau_*`).

    Parameters
    ----------
    t_gyr : float
        Elapsed time :math:`t` in Gyr (:math:`\\ge 0`).
    m_cc_yield : float
        IMF-averaged core-collapse supernova yield :math:`m_{\\mathrm{CC}}`
        (:math:`> 0`).
    t_dep_gyr : float
        Gas depletion timescale :math:`t_{\\mathrm{dep}}` in Gyr (:math:`> 0`).
    mass_loading_eta : float
        Outflow mass-loading factor :math:`\\eta` (:math:`\\ge 0`).
    return_fraction_r : float, optional
        Stellar mass return fraction :math:`R \\in [0, 1)`.
        Defaults to ``0.40`` (Weinberg et al. 2017).

    Returns
    -------
    float
        CCSN elemental mass fraction :math:`Z_{\\mathrm{CC}}(t)` at time :math:`t`.
    """
    t_val = _validate_non_negative(t_gyr, "t_gyr")
    z_eq = weinberg17_equilibrium_z_cc(
        m_cc_yield,
        mass_loading_eta,
        return_fraction_r=return_fraction_r,
    )
    tau_star = weinberg17_harmonic_depletion_time_gyr(
        t_dep_gyr,
        mass_loading_eta,
        return_fraction_r=return_fraction_r,
    )
    if t_val == 0.0:
        return 0.0
    return z_eq * (-math.expm1(-t_val / tau_star))


def weinberg17_o_fe_plateau_dex(
    m_o_cc: float,
    m_fe_cc: float,
    *,
    z_o_solar: float = WEINBERG17_Z_O_SOLAR,
    z_fe_solar: float = WEINBERG17_Z_FE_SOLAR,
) -> float:
    """Compute the pure-CCSN high-:math:`\\alpha` plateau :math:`[\\mathrm{O/Fe}]_{\\mathrm{CC}}`.

    At early times before Type Ia supernovae contribute significantly to iron
    enrichment, both oxygen and iron originate solely from core-collapse
    supernovae, producing a constant abundance ratio plateau
    (Nomoto, Kobayashi & Tominaga 2013; Weinberg et al. 2017; Kobayashi,
    Karakas & Lugaro 2020):

    .. math::
        [\\mathrm{O/Fe}]_{\\mathrm{CC}} = \\log_{10}\\!\\left(
            \\frac{m_{\\mathrm{O,CC}} / m_{\\mathrm{Fe,CC}}}{Z_{\\mathrm{O},\\odot} / Z_{\\mathrm{Fe},\\odot}}
        \\right)

    For fiducial Weinberg et al. (2017) yields
    (:math:`m_{\\mathrm{O,CC}} = 0.015`, :math:`m_{\\mathrm{Fe,CC}} = 0.0012`),
    :math:`[\\mathrm{O/Fe}]_{\\mathrm{CC}} \\approx +0.45\\,\\mathrm{dex}`.

    Parameters
    ----------
    m_o_cc : float
        IMF-averaged CCSN oxygen yield :math:`m_{\\mathrm{O,CC}}` (:math:`> 0`).
    m_fe_cc : float
        IMF-averaged CCSN iron yield :math:`m_{\\mathrm{Fe,CC}}` (:math:`> 0`).
    z_o_solar : float, optional
        Solar oxygen mass fraction :math:`Z_{\\mathrm{O},\\odot}` (:math:`> 0`).
        Defaults to ``0.00578``.
    z_fe_solar : float, optional
        Solar iron mass fraction :math:`Z_{\\mathrm{Fe},\\odot}` (:math:`> 0`).
        Defaults to ``0.00130``.

    Returns
    -------
    float
        Pure-CCSN plateau abundance ratio :math:`[\\mathrm{O/Fe}]_{\\mathrm{CC}}` in dex.
    """
    mo = _validate_positive(m_o_cc, "m_o_cc")
    mfe = _validate_positive(m_fe_cc, "m_fe_cc")
    zo_sol = _validate_positive(z_o_solar, "z_o_solar")
    zfe_sol = _validate_positive(z_fe_solar, "z_fe_solar")
    return math.log10((mo / mfe) / (zo_sol / zfe_sol))


def snia_fe_fraction_at_equilibrium(m_fe_cc: float, m_fe_ia: float) -> float:
    """Compute the equilibrium fraction of iron produced by Type Ia supernovae.

    At late-time chemical equilibrium (:math:`t \\gg \\tau_*, \\tau_{\\mathrm{Ia}}`),
    the fraction of total ISM iron contributed by the delayed Type Ia supernova
    channel is (Weinberg et al. 2017; Kobayashi, Karakas & Lugaro 2020):

    .. math::
        f_{\\mathrm{Fe,Ia}} = \\frac{m_{\\mathrm{Fe,Ia}}}{m_{\\mathrm{Fe,CC}} + m_{\\mathrm{Fe,Ia}}}
        \\in (0, 1)

    Parameters
    ----------
    m_fe_cc : float
        IMF-averaged CCSN iron yield :math:`m_{\\mathrm{Fe,CC}}` (:math:`> 0`).
    m_fe_ia : float
        IMF-averaged Type Ia supernova iron yield :math:`m_{\\mathrm{Fe,Ia}}`
        (:math:`> 0`).

    Returns
    -------
    float
        Equilibrium Type Ia iron fraction :math:`f_{\\mathrm{Fe,Ia}} \\in (0, 1)`.
    """
    fe_cc = _validate_positive(m_fe_cc, "m_fe_cc")
    fe_ia = _validate_positive(m_fe_ia, "m_fe_ia")
    return fe_ia / (fe_cc + fe_ia)


def evaluate_two_channel_equilibrium(
    m_o_cc: float,
    m_fe_cc: float,
    m_fe_ia: float,
    t_dep_gyr: float,
    mass_loading_eta: float,
    *,
    return_fraction_r: float = WEINBERG17_DEFAULT_RETURN_FRACTION,
    z_o_solar: float = WEINBERG17_Z_O_SOLAR,
    z_fe_solar: float = WEINBERG17_Z_FE_SOLAR,
) -> TwoChannelEquilibriumSummary:
    """Evaluate the full Weinberg et al. (2017) two-channel equilibrium state.

    Combines the prompt core-collapse supernova channel (O and CCSN Fe) with
    the delayed Type Ia supernova channel (SN Ia Fe) at late-time chemical
    equilibrium under constant SFR.

    Parameters
    ----------
    m_o_cc : float
        IMF-averaged CCSN oxygen yield :math:`m_{\\mathrm{O,CC}}` (:math:`> 0`).
    m_fe_cc : float
        IMF-averaged CCSN iron yield :math:`m_{\\mathrm{Fe,CC}}` (:math:`> 0`).
    m_fe_ia : float
        IMF-averaged Type Ia supernova iron yield :math:`m_{\\mathrm{Fe,Ia}}`
        (:math:`> 0`).
    t_dep_gyr : float
        Gas depletion timescale :math:`t_{\\mathrm{dep}}` in Gyr (:math:`> 0`).
    mass_loading_eta : float
        Outflow mass-loading factor :math:`\\eta` (:math:`\\ge 0`).
    return_fraction_r : float, optional
        Stellar mass return fraction :math:`R \\in [0, 1)`.
        Defaults to ``0.40``.
    z_o_solar : float, optional
        Solar oxygen mass fraction :math:`Z_{\\mathrm{O},\\odot}` (:math:`> 0`).
        Defaults to ``0.00578``.
    z_fe_solar : float, optional
        Solar iron mass fraction :math:`Z_{\\mathrm{Fe},\\odot}` (:math:`> 0`).
        Defaults to ``0.00130``.

    Returns
    -------
    TwoChannelEquilibriumSummary
        Frozen summary of equilibrium mass fractions, bracket abundances,
        high-:math:`\\alpha` plateau, and Type Ia iron budget.
    """
    eta = _validate_non_negative(mass_loading_eta, "mass_loading_eta")
    r_val = _validate_return_fraction(return_fraction_r)
    t_dep = _validate_positive(t_dep_gyr, "t_dep_gyr")
    mo = _validate_positive(m_o_cc, "m_o_cc")
    mfe_cc = _validate_positive(m_fe_cc, "m_fe_cc")
    mfe_ia = _validate_positive(m_fe_ia, "m_fe_ia")
    zo_sol = _validate_positive(z_o_solar, "z_o_solar")
    zfe_sol = _validate_positive(z_fe_solar, "z_fe_solar")

    tau_star = weinberg17_harmonic_depletion_time_gyr(
        t_dep,
        eta,
        return_fraction_r=r_val,
    )
    z_o_eq = weinberg17_equilibrium_z_cc(mo, eta, return_fraction_r=r_val)
    z_fe_cc_eq = weinberg17_equilibrium_z_cc(mfe_cc, eta, return_fraction_r=r_val)
    z_fe_ia_eq = weinberg17_equilibrium_z_cc(mfe_ia, eta, return_fraction_r=r_val)
    z_fe_total_eq = z_fe_cc_eq + z_fe_ia_eq

    o_over_h_eq = bracket_abundance_from_mass_fraction(z_o_eq, zo_sol)
    fe_over_h_eq = bracket_abundance_from_mass_fraction(z_fe_total_eq, zfe_sol)
    plateau_dex = weinberg17_o_fe_plateau_dex(
        mo,
        mfe_cc,
        z_o_solar=zo_sol,
        z_fe_solar=zfe_sol,
    )
    o_over_fe_eq = o_over_h_eq - fe_over_h_eq
    f_fe_ia = snia_fe_fraction_at_equilibrium(mfe_cc, mfe_ia)

    return TwoChannelEquilibriumSummary(
        mass_loading_eta=eta,
        return_fraction_r=r_val,
        t_dep_gyr=t_dep,
        tau_star_gyr=tau_star,
        z_o_eq=z_o_eq,
        z_fe_cc_eq=z_fe_cc_eq,
        z_fe_ia_eq=z_fe_ia_eq,
        z_fe_total_eq=z_fe_total_eq,
        o_over_h_eq_dex=o_over_h_eq,
        fe_over_h_eq_dex=fe_over_h_eq,
        o_over_fe_plateau_dex=plateau_dex,
        o_over_fe_eq_dex=o_over_fe_eq,
        snia_fe_fraction_eq=f_fe_ia,
    )
