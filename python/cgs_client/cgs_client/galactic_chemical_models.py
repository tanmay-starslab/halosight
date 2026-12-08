"""Pure-Python analytical galactic chemical evolution models for HaloSight.

Zero-dependency, offline utilities implementing classical analytical single-zone
galactic chemical evolution (GCE) models under the instantaneous recycling
approximation (IRA), together with the effective-yield diagnostic and the
closed-box G-dwarf metallicity distribution:

- **Searle & Sargent (1972)**, ApJ, 173, 25: closed-box ISM metallicity
  :math:`Z = -y \\ln f_g` and mass-weighted mean stellar metallicity
  :math:`\\langle Z_\\star \\rangle`.
- **Larson (1972)**, Nature Physical Science, 236, 7: constant-gas-mass
  accreting-box model :math:`Z = Z_{\\rm in} + y (1 - e^{-M_\\star / M_g})`.
- **Edmunds (1990)**, MNRAS, 246, 678: analytical theorems on inflows,
  outflows, and the effective yield :math:`y_{\\rm eff} = Z / \\ln(1 / f_g)`.
- **Tremonti et al. (2004)**, ApJ, 613, 898: observational effective-yield
  diagnostics across the SDSS mass--metallicity relation.
- **Erb (2008)**, ApJ, 674, 151: outflow-regulated leaky-box enrichment
  :math:`Z = \\frac{y}{1 + \\eta} \\ln(1 / f_g)` at high redshift.
- **Pagel (2009)**, *Nucleosynthesis and Chemical Evolution of Galaxies*
  (2nd ed., Cambridge Univ. Press): closed-box G-dwarf cumulative metallicity
  distribution and chemical-evolution formalism.
"""

from __future__ import annotations

import math
from dataclasses import dataclass
from typing import Any

__all__ = [
    "ChemicalEvolutionModelResult",
    "ClosedBoxSummary",
    "SOLAR_METALLICITY_ASPLUND09",
    "TYPICAL_TRUE_YIELD",
    "accreting_box_metallicity",
    "closed_box_mean_stellar_metallicity",
    "closed_box_metallicity",
    "effective_yield",
    "evaluate_chemical_model",
    "evaluate_closed_box",
    "gdwarf_cumulative_fraction",
    "leaky_box_metallicity",
]

#: Solar metal mass fraction from Asplund et al. (2009, ARA&A, 47, 481).
SOLAR_METALLICITY_ASPLUND09: float = 0.0134

#: Canonical total metal true yield (Pagel 2009; order-of-magnitude reference).
TYPICAL_TRUE_YIELD: float = 0.01

#: Threshold on ``1 - gas_fraction`` below which the Taylor series is used in
#: :func:`closed_box_mean_stellar_metallicity` to avoid catastrophic cancellation.
_NEAR_UNITY_EPSILON: float = 1e-6

#: Valid model identifiers for :func:`evaluate_chemical_model`.
_VALID_MODELS: frozenset[str] = frozenset(
    {"closed_box", "leaky_box", "accreting_box"}
)


# ---------------------------------------------------------------------------
# Internal input validation helpers
# ---------------------------------------------------------------------------


def _is_bool_like(value: Any) -> bool:
    return isinstance(value, bool) or type(value).__name__ == "bool_"


def _require_finite_float(value: Any, name: str) -> float:
    if _is_bool_like(value) or not isinstance(value, (int, float)):
        raise ValueError(
            f"{name} must be a finite real number, got {type(value).__name__}"
        )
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


def _validate_gas_fraction_closed_upper(value: float, name: str = "gas_fraction") -> float:
    out = _require_finite_float(value, name)
    if out <= 0.0 or out > 1.0:
        raise ValueError(f"{name} must satisfy 0 < {name} <= 1, got {value!r}")
    return out


def _validate_gas_fraction_open(value: float, name: str = "gas_fraction") -> float:
    out = _require_finite_float(value, name)
    if out <= 0.0 or out >= 1.0:
        raise ValueError(f"{name} must satisfy 0 < {name} < 1, got {value!r}")
    return out


def _neg_ln_gas_fraction(fg: float) -> float:
    """Compute :math:`-\\ln f_g = \\ln(1 / f_g)` accurately near :math:`f_g = 1`."""
    if fg == 1.0:
        return 0.0
    if fg > 0.5:
        return -math.log1p(fg - 1.0)
    return -math.log(fg)


# ---------------------------------------------------------------------------
# Frozen diagnostic dataclasses
# ---------------------------------------------------------------------------


@dataclass(frozen=True)
class ClosedBoxSummary:
    """Immutable diagnostic bundle for the Searle & Sargent (1972) closed-box model.

    Attributes
    ----------
    gas_fraction : float
        Remaining gas mass fraction :math:`f_g = M_g / (M_g + M_\\star) \\in (0, 1)`.
    true_yield : float
        Nucleosynthetic true yield :math:`y > 0` (mass fraction of new metals
        returned per unit mass locked in long-lived stars and remnants).
    ism_metallicity : float
        Gas-phase ISM metallicity :math:`Z = -y \\ln f_g`.
    mean_stellar_metallicity : float
        Mass-weighted mean metallicity of all stars formed,
        :math:`\\langle Z_\\star \\rangle = y [1 + f_g \\ln f_g / (1 - f_g)]`.
    effective_yield_value : float
        Effective yield diagnostic :math:`y_{\\rm eff} = Z / \\ln(1 / f_g)`,
        equal to ``true_yield`` for an ideal closed box.
    stellar_mass_fraction : float
        Fraction of baryonic mass locked in stars, :math:`1 - f_g`.
    """

    gas_fraction: float
    true_yield: float
    ism_metallicity: float
    mean_stellar_metallicity: float
    effective_yield_value: float
    stellar_mass_fraction: float

    def __post_init__(self) -> None:
        _validate_gas_fraction_open(self.gas_fraction, "gas_fraction")
        _validate_positive(self.true_yield, "true_yield")
        _validate_non_negative(self.ism_metallicity, "ism_metallicity")
        _validate_non_negative(
            self.mean_stellar_metallicity, "mean_stellar_metallicity"
        )
        _validate_non_negative(
            self.effective_yield_value, "effective_yield_value"
        )
        _validate_gas_fraction_open(
            self.stellar_mass_fraction, "stellar_mass_fraction"
        )


@dataclass(frozen=True)
class ChemicalEvolutionModelResult:
    """Immutable result bundle for an analytical galactic chemical evolution model.

    Attributes
    ----------
    model : str
        Model identifier: ``"closed_box"``, ``"leaky_box"``, or
        ``"accreting_box"``.
    gas_fraction : float
        Gas mass fraction :math:`f_g = M_g / (M_g + M_\\star) \\in (0, 1]`.
    stellar_to_gas_ratio : float
        Stellar-to-gas mass ratio :math:`\\mu = M_\\star / M_g = (1 - f_g) / f_g`.
    true_yield : float
        Nucleosynthetic true yield :math:`y > 0`.
    ism_metallicity : float
        Predicted ISM gas-phase metallicity :math:`Z`.
    effective_yield_value : float | None
        Effective yield :math:`y_{\\rm eff} = Z / \\ln(1 / f_g)` when
        :math:`f_g < 1`, or ``None`` at :math:`f_g = 1` where
        :math:`\\ln(1 / f_g) = 0`.
    yield_retention_ratio : float | None
        Dimensionless ratio :math:`y_{\\rm eff} / y` when :math:`f_g < 1`,
        or ``None`` at :math:`f_g = 1`.
    mass_loading_eta : float
        Outflow mass-loading factor :math:`\\eta = \\dot{M}_{\\rm out} / \\mathrm{SFR}`
        (non-negative; ``0.0`` for closed-box and accreting-box models).
    z_infall : float
        Metallicity of accreting gas :math:`Z_{\\rm in}` (non-negative;
        ``0.0`` for closed-box and leaky-box models).
    """

    model: str
    gas_fraction: float
    stellar_to_gas_ratio: float
    true_yield: float
    ism_metallicity: float
    effective_yield_value: float | None
    yield_retention_ratio: float | None
    mass_loading_eta: float = 0.0
    z_infall: float = 0.0

    def __post_init__(self) -> None:
        if self.model not in _VALID_MODELS:
            raise ValueError(
                f"model must be one of {sorted(_VALID_MODELS)}, got {self.model!r}"
            )
        _validate_gas_fraction_closed_upper(self.gas_fraction, "gas_fraction")
        _validate_non_negative(
            self.stellar_to_gas_ratio, "stellar_to_gas_ratio"
        )
        _validate_positive(self.true_yield, "true_yield")
        _validate_non_negative(self.ism_metallicity, "ism_metallicity")
        if self.effective_yield_value is not None:
            _validate_non_negative(
                self.effective_yield_value, "effective_yield_value"
            )
        if self.yield_retention_ratio is not None:
            _validate_non_negative(
                self.yield_retention_ratio, "yield_retention_ratio"
            )
        _validate_non_negative(self.mass_loading_eta, "mass_loading_eta")
        _validate_non_negative(self.z_infall, "z_infall")


# ---------------------------------------------------------------------------
# Analytical chemical evolution functions
# ---------------------------------------------------------------------------


def closed_box_metallicity(gas_fraction: float, true_yield: float) -> float:
    """Closed-box ISM metallicity (Searle & Sargent 1972).

    Computes the gas-phase metallicity of a closed, well-mixed galaxy with
    initially pristine gas (:math:`Z_0 = 0`) under the instantaneous recycling
    approximation (Searle & Sargent 1972, ApJ, 173, 25; Pagel 2009, eq. 7.18):

    .. math::
        Z = -y \\ln f_g = y \\ln\\!\\left(\\frac{1}{f_g}\\right),

    where :math:`f_g = M_g / (M_g + M_\\star)` is the gas mass fraction and
    :math:`y` is the nucleosynthetic true yield.

    Parameters
    ----------
    gas_fraction : float
        Remaining gas mass fraction :math:`f_g`, satisfying :math:`0 < f_g \\le 1`.
    true_yield : float
        Nucleosynthetic true yield :math:`y > 0` (dimensionless mass fraction).

    Returns
    -------
    float
        ISM metallicity :math:`Z \\ge 0` (exact ``0.0`` at :math:`f_g = 1.0`).

    Raises
    ------
    ValueError
        If ``gas_fraction`` is not in :math:`(0, 1]` or ``true_yield <= 0``.
    """
    fg = _validate_gas_fraction_closed_upper(gas_fraction, "gas_fraction")
    y = _validate_positive(true_yield, "true_yield")
    if fg == 1.0:
        return 0.0
    return y * _neg_ln_gas_fraction(fg)


def closed_box_mean_stellar_metallicity(
    gas_fraction: float, true_yield: float
) -> float:
    """Mass-weighted mean stellar metallicity in a closed box (Searle & Sargent 1972).

    Evaluates the mass-weighted average metallicity of all long-lived stars
    formed up to gas fraction :math:`f_g` (Searle & Sargent 1972; Pagel 2009,
    eq. 7.21):

    .. math::
        \\langle Z_\\star \\rangle = y \\left[1 + \\frac{f_g \\ln f_g}{1 - f_g}\\right].

    For :math:`1 - f_g < 10^{-6}`, catastrophic cancellation between ``1`` and
    :math:`f_g \\ln f_g / (1 - f_g)` is avoided using the Taylor expansion in
    :math:`\\epsilon = 1 - f_g`:

    .. math::
        \\langle Z_\\star \\rangle = y \\left(
            \\frac{\\epsilon}{2} + \\frac{\\epsilon^2}{6} + \\frac{\\epsilon^3}{12}
        \\right),

    which approaches ``0.0`` smoothly as :math:`f_g \\to 1^-`. As
    :math:`f_g \\to 0^+`, :math:`\\langle Z_\\star \\rangle \\to y`.

    Parameters
    ----------
    gas_fraction : float
        Remaining gas mass fraction :math:`f_g`, satisfying :math:`0 < f_g < 1`.
    true_yield : float
        Nucleosynthetic true yield :math:`y > 0`.

    Returns
    -------
    float
        Mass-weighted mean stellar metallicity :math:`\\langle Z_\\star \\rangle`.

    Raises
    ------
    ValueError
        If ``gas_fraction`` is not in :math:`(0, 1)` or ``true_yield <= 0``.
    """
    fg = _validate_gas_fraction_open(gas_fraction, "gas_fraction")
    y = _validate_positive(true_yield, "true_yield")
    eps = 1.0 - fg
    if eps < _NEAR_UNITY_EPSILON:
        return y * eps * (0.5 + eps * (1.0 / 6.0 + eps / 12.0))
    return y * (1.0 + (fg * math.log(fg)) / eps)


def leaky_box_metallicity(
    gas_fraction: float, true_yield: float, mass_loading_eta: float
) -> float:
    """Outflow-regulated leaky-box ISM metallicity (Edmunds 1990; Erb 2008).

    Computes the gas-phase metallicity in a galaxy experiencing galactic
    outflows at a rate proportional to the star formation rate,
    :math:`\\dot{M}_{\\rm out} = \\eta \\, \\mathrm{SFR}`, with outflow
    metallicity equal to the ambient ISM metallicity (Edmunds 1990, MNRAS,
    246, 678; Erb 2008, ApJ, 674, 151; Pagel 2009):

    .. math::
        Z = \\frac{y}{1 + \\eta} \\ln\\!\\left(\\frac{1}{f_g}\\right).

    Reduces identically to :func:`closed_box_metallicity` when
    ``mass_loading_eta == 0.0``.

    Parameters
    ----------
    gas_fraction : float
        Remaining gas mass fraction :math:`f_g`, satisfying :math:`0 < f_g \\le 1`.
    true_yield : float
        Nucleosynthetic true yield :math:`y > 0`.
    mass_loading_eta : float
        Dimensionless outflow mass-loading factor :math:`\\eta \\ge 0`.

    Returns
    -------
    float
        ISM metallicity :math:`Z \\ge 0` (exact ``0.0`` at :math:`f_g = 1.0`).

    Raises
    ------
    ValueError
        If ``gas_fraction`` is not in :math:`(0, 1]`, ``true_yield <= 0``, or
        ``mass_loading_eta < 0``.
    """
    fg = _validate_gas_fraction_closed_upper(gas_fraction, "gas_fraction")
    y = _validate_positive(true_yield, "true_yield")
    eta = _validate_non_negative(mass_loading_eta, "mass_loading_eta")
    if fg == 1.0:
        return 0.0
    z_closed = y * _neg_ln_gas_fraction(fg)
    if eta == 0.0:
        return z_closed
    return z_closed / (1.0 + eta)


def accreting_box_metallicity(
    stellar_to_gas_ratio: float,
    true_yield: float,
    *,
    z_infall: float = 0.0,
) -> float:
    """Constant-gas-mass accreting-box ISM metallicity (Larson 1972).

    Computes the gas-phase metallicity when gas infall balances star formation
    such that the gas reservoir mass :math:`M_g` remains constant (Larson 1972,
    Nature Physical Science, 236, 7; Edmunds 1990; Pagel 2009, eq. 8.31):

    .. math::
        Z = Z_{\\rm in} + y \\left(1 - e^{-M_\\star / M_g}\\right),

    evaluated via ``-math.expm1(-stellar_to_gas_ratio)`` to preserve full
    floating-point accuracy at small :math:`M_\\star / M_g`. As
    :math:`M_\\star / M_g \\to \\infty`, the metallicity saturates
    asymptotically at :math:`Z_{\\rm in} + y`.

    Parameters
    ----------
    stellar_to_gas_ratio : float
        Ratio of stellar mass to gas mass :math:`\\mu = M_\\star / M_g \\ge 0`.
    true_yield : float
        Nucleosynthetic true yield :math:`y > 0`.
    z_infall : float, optional
        Metallicity of the accreting gas :math:`Z_{\\rm in} \\ge 0`
        (default ``0.0`` for pristine infall).

    Returns
    -------
    float
        ISM metallicity :math:`Z \\ge Z_{\\rm in}`.

    Raises
    ------
    ValueError
        If ``stellar_to_gas_ratio < 0``, ``true_yield <= 0``, or
        ``z_infall < 0``.
    """
    mu = _validate_non_negative(stellar_to_gas_ratio, "stellar_to_gas_ratio")
    y = _validate_positive(true_yield, "true_yield")
    z_in = _validate_non_negative(z_infall, "z_infall")
    return z_in + y * (-math.expm1(-mu))


def effective_yield(metallicity_z: float, gas_fraction: float) -> float:
    """Effective yield diagnostic (Edmunds 1990; Tremonti et al. 2004).

    Computes the closed-box-inverted effective yield (Edmunds 1990, MNRAS, 246,
    678; Tremonti et al. 2004, ApJ, 613, 898):

    .. math::
        y_{\\rm eff} = \\frac{Z}{\\ln(1 / f_g)}.

    For an ideal closed box, :math:`y_{\\rm eff} = y`. By Edmunds' (1990)
    theorems, both metal-bearing outflows and pristine inflows depress the
    effective yield below the true yield (:math:`y_{\\rm eff} < y`); for a
    leaky box with mass-loading factor :math:`\\eta`,
    :math:`y_{\\rm eff} = y / (1 + \\eta)`.

    Parameters
    ----------
    metallicity_z : float
        Observed gas-phase metallicity :math:`Z \\ge 0`.
    gas_fraction : float
        Observed gas mass fraction :math:`f_g`, satisfying :math:`0 < f_g < 1`.

    Returns
    -------
    float
        Effective yield :math:`y_{\\rm eff} \\ge 0`.

    Raises
    ------
    ValueError
        If ``metallicity_z < 0`` or ``gas_fraction`` is not in :math:`(0, 1)`.
    """
    z = _validate_non_negative(metallicity_z, "metallicity_z")
    fg = _validate_gas_fraction_open(gas_fraction, "gas_fraction")
    return z / _neg_ln_gas_fraction(fg)


def gdwarf_cumulative_fraction(
    metallicity_z: float,
    final_gas_fraction: float,
    true_yield: float,
) -> float:
    """Closed-box cumulative stellar metallicity distribution (G-dwarf problem).

    Computes the cumulative fraction of long-lived stars with metallicity
    :math:`\\le Z` in a closed-box system that has evolved from pristine gas to
    a final gas fraction :math:`f_g` (Searle & Sargent 1972; Pagel 2009,
    eq. 7.20):

    .. math::
        F(\\le Z) = \\frac{1 - e^{-Z / y}}{1 - f_g},

    evaluated with ``-math.expm1(-Z / y)`` for small-:math:`Z` precision and
    clamped cleanly to ``[0.0, 1.0]`` for :math:`Z \\ge Z_{\\rm final} = -y \\ln f_g`.

    Parameters
    ----------
    metallicity_z : float
        Metallicity threshold :math:`Z \\ge 0`.
    final_gas_fraction : float
        Final gas mass fraction :math:`f_g`, satisfying :math:`0 < f_g < 1`.
    true_yield : float
        Nucleosynthetic true yield :math:`y > 0`.

    Returns
    -------
    float
        Cumulative stellar fraction :math:`F(\\le Z) \\in [0, 1]`.

    Raises
    ------
    ValueError
        If ``metallicity_z < 0``, ``final_gas_fraction`` is not in
        :math:`(0, 1)`, or ``true_yield <= 0``.
    """
    z = _validate_non_negative(metallicity_z, "metallicity_z")
    fg = _validate_gas_fraction_open(final_gas_fraction, "final_gas_fraction")
    y = _validate_positive(true_yield, "true_yield")
    if z == 0.0:
        return 0.0
    raw = (-math.expm1(-z / y)) / (1.0 - fg)
    if raw >= 1.0:
        return 1.0
    if raw <= 0.0:
        return 0.0
    return raw


# ---------------------------------------------------------------------------
# High-level model evaluators
# ---------------------------------------------------------------------------


def evaluate_closed_box(
    gas_fraction: float, true_yield: float
) -> ClosedBoxSummary:
    """Evaluate a complete closed-box diagnostic summary at ``gas_fraction``.

    Parameters
    ----------
    gas_fraction : float
        Remaining gas mass fraction :math:`f_g \\in (0, 1)`.
    true_yield : float
        Nucleosynthetic true yield :math:`y > 0`.

    Returns
    -------
    ClosedBoxSummary
        Frozen summary containing ISM metallicity, mass-weighted mean stellar
        metallicity, effective yield, and stellar mass fraction.
    """
    fg = _validate_gas_fraction_open(gas_fraction, "gas_fraction")
    y = _validate_positive(true_yield, "true_yield")
    z_ism = closed_box_metallicity(fg, y)
    z_star = closed_box_mean_stellar_metallicity(fg, y)
    y_eff = effective_yield(z_ism, fg)
    return ClosedBoxSummary(
        gas_fraction=fg,
        true_yield=y,
        ism_metallicity=z_ism,
        mean_stellar_metallicity=z_star,
        effective_yield_value=y_eff,
        stellar_mass_fraction=1.0 - fg,
    )


def evaluate_chemical_model(
    model: str,
    gas_fraction: float,
    true_yield: float,
    *,
    mass_loading_eta: float = 0.0,
    z_infall: float = 0.0,
) -> ChemicalEvolutionModelResult:
    """Evaluate a named single-zone analytical chemical evolution model.

    Parameters
    ----------
    model : str
        One of ``"closed_box"``, ``"leaky_box"``, or ``"accreting_box"``.
    gas_fraction : float
        Gas mass fraction :math:`f_g = M_g / (M_g + M_\\star) \\in (0, 1]`.
    true_yield : float
        Nucleosynthetic true yield :math:`y > 0`.
    mass_loading_eta : float, optional
        Outflow mass-loading factor :math:`\\eta \\ge 0` (used by
        ``"leaky_box"``; must be ``0.0`` for other models).
    z_infall : float, optional
        Infall gas metallicity :math:`Z_{\\rm in} \\ge 0` (used by
        ``"accreting_box"``; must be ``0.0`` for other models).

    Returns
    -------
    ChemicalEvolutionModelResult
        Frozen result bundle with ISM metallicity, effective yield, and
        retention ratio :math:`y_{\\rm eff} / y`.

    Raises
    ------
    ValueError
        If ``model`` is unknown, inputs are out of domain, or parameters
        inapplicable to the chosen model are non-zero.
    """
    if model not in _VALID_MODELS:
        raise ValueError(
            f"model must be one of {sorted(_VALID_MODELS)}, got {model!r}"
        )
    fg = _validate_gas_fraction_closed_upper(gas_fraction, "gas_fraction")
    y = _validate_positive(true_yield, "true_yield")
    eta = _validate_non_negative(mass_loading_eta, "mass_loading_eta")
    z_in = _validate_non_negative(z_infall, "z_infall")

    mu = 0.0 if fg == 1.0 else (1.0 - fg) / fg

    if model == "closed_box":
        if eta != 0.0:
            raise ValueError(
                f"mass_loading_eta must be 0.0 for closed_box, got {mass_loading_eta!r}"
            )
        if z_in != 0.0:
            raise ValueError(
                f"z_infall must be 0.0 for closed_box, got {z_infall!r}"
            )
        z_ism = closed_box_metallicity(fg, y)
    elif model == "leaky_box":
        if z_in != 0.0:
            raise ValueError(
                f"z_infall must be 0.0 for leaky_box, got {z_infall!r}"
            )
        z_ism = leaky_box_metallicity(fg, y, eta)
    else:
        if eta != 0.0:
            raise ValueError(
                f"mass_loading_eta must be 0.0 for accreting_box, got {mass_loading_eta!r}"
            )
        z_ism = accreting_box_metallicity(mu, y, z_infall=z_in)

    y_eff: float | None
    retention: float | None
    if fg < 1.0:
        y_eff = effective_yield(z_ism, fg)
        retention = y_eff / y
    else:
        y_eff = None
        retention = None

    return ChemicalEvolutionModelResult(
        model=model,
        gas_fraction=fg,
        stellar_to_gas_ratio=mu,
        true_yield=y,
        ism_metallicity=z_ism,
        effective_yield_value=y_eff,
        yield_retention_ratio=retention,
        mass_loading_eta=eta,
        z_infall=z_in,
    )
