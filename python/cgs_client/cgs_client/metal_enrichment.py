"""Pure-Python CGM/ISM metal budgets, dust depletion, and [alpha/Fe] enrichment.

Zero-dependency, offline utilities implementing canonical empirical and
analytical metal-enrichment diagnostics for the circumgalactic and
interstellar medium without requiring ``astropy`` or ``scipy``:

- **Jenkins (2009) empirical dust depletion** :math:`F_*`:
  linear gas-phase depletion relation
  :math:`[X_{\\mathrm{gas}}/\\mathrm{H}] = B_X + A_X (F_* - z_X)` using exact
  Table 4 best-fit parameters for canonical CGM/ISM elements
  (C, N, O, Mg, Si, S, Fe, Zn, Ni, Ti), gas/dust phase fractions, and
  dust-corrected total metallicities.
- **Peeples et al. (2014) galaxy metal budget**:
  nucleosynthetic metal production :math:`M_{Z,\\mathrm{prod}} = y_Z M_\\star`
  and accounting across stars, ISM gas, dust, CGM, and unaccounted/IGM-ejected
  reservoirs.
- **Dust-to-gas mass ratio**:
  :math:`\\mathrm{DTG} = \\mathrm{DTM} \\cdot Z` referenced to the Asplund et al.
  (2009) solar metallicity :math:`Z_\\odot = 0.0134` and Rémy-Ruyer et al.
  (2014) dust-to-metals scaling.
- **Two-component** :math:`[\\alpha/\\mathrm{Fe}]` **supernova mixing**:
  core-collapse vs. Type Ia Fe contribution fraction :math:`f_{\\mathrm{CC}}`
  from linear abundance-ratio mixing.

References
----------
- Jenkins, E. B. (2009), ApJ, 700, 1299, Table 4 & Eq. (10)
  (unified representation of gas-phase element depletions in the ISM).
- Peeples, M. S., Werk, J. K., Tumlinson, J., et al. (2014), ApJ, 786, 54
  (budget of metals in star-forming galaxies and their circumgalactic medium).
- Asplund, M., Grevesse, N., Sauval, A. J., & Scott, P. (2009), ARA&A, 47, 481
  (chemical composition of the Sun; :math:`Z_\\odot = 0.0134`).
- Rémy-Ruyer, A., Madden, S. C., Galliano, F., et al. (2014), A&A, 563, A31
  (gas-to-dust mass ratios in local galaxies over a 2 dex metallicity range).
"""

from __future__ import annotations

import math
from dataclasses import dataclass

__all__ = [
    "DEFAULT_ALPHA_FE_CCSN_DEX",
    "DEFAULT_ALPHA_FE_SNIA_DEX",
    "DEFAULT_DUST_TO_METALS_RATIO",
    "DEFAULT_METAL_YIELD_PEEPLES14",
    "JENKINS09_ELEMENTS",
    "JENKINS09_TABLE4",
    "SOLAR_METALLICITY_ASPLUND09",
    "Jenkins09DepletionParams",
    "MetalBudgetSummary",
    "ccsn_fraction_from_alpha_fe",
    "dust_corrected_metallicity_dex",
    "dust_phase_fraction_from_depletion",
    "dust_to_gas_ratio",
    "gas_phase_fraction_from_depletion",
    "jenkins09_depletion_dex",
    "peeples14_metal_budget",
]

#: Solar metal mass fraction Z_sun (Asplund et al. 2009, ARA&A, 47, 481).
SOLAR_METALLICITY_ASPLUND09: float = 0.0134

#: Canonical Milky Way / local-galaxy dust-to-metals mass ratio (Rémy-Ruyer et al. 2014).
DEFAULT_DUST_TO_METALS_RATIO: float = 0.45

#: Fiducial net nucleosynthetic metal yield y_Z = M_Z,prod / M_* (Peeples et al. 2014).
DEFAULT_METAL_YIELD_PEEPLES14: float = 0.030

#: Fiducial core-collapse supernova plateau [alpha/Fe]_CC [dex].
DEFAULT_ALPHA_FE_CCSN_DEX: float = 0.45

#: Fiducial Type Ia supernova [alpha/Fe]_Ia end-member [dex].
DEFAULT_ALPHA_FE_SNIA_DEX: float = -0.30

_LN10: float = math.log(10.0)


@dataclass(frozen=True)
class Jenkins09DepletionParams:
    """Best-fit depletion parameters from Jenkins (2009, ApJ, 700, 1299, Table 4).

    Parameterizes the gas-phase depletion in dex as:

    .. math::
        [X_{\\mathrm{gas}}/\\mathrm{H}] = B_X + A_X (F_* - z_X)

    Attributes
    ----------
    element:
        IUPAC chemical symbol (e.g. ``"Fe"``, ``"Si"``, ``"O"``).
    a_x:
        Depletion slope :math:`A_X = d[X_{\\mathrm{gas}}/\\mathrm{H}]/dF_*` [dex].
    b_x:
        Depletion value :math:`B_X` at the pivot :math:`F_* = z_X` [dex].
    z_x:
        Error-uncorrelated pivot point :math:`z_X` in :math:`F_*`.
    """

    element: str
    a_x: float
    b_x: float
    z_x: float


@dataclass(frozen=True)
class MetalBudgetSummary:
    """Galaxy + CGM metal budget summary following Peeples et al. (2014).

    Attributes
    ----------
    m_star_msun:
        Galaxy stellar mass :math:`M_\\star` [:math:`M_\\odot`].
    yield_y:
        Effective nucleosynthetic metal yield :math:`y_Z` (dimensionless).
    m_z_produced_msun:
        Total metals synthesized :math:`M_{Z,\\mathrm{prod}} = y_Z M_\\star`
        [:math:`M_\\odot`].
    m_z_galaxy_msun:
        Metals retained inside the galaxy
        :math:`M_{Z,\\mathrm{gal}} = M_{Z,\\star} + M_{Z,\\mathrm{ISM}} + M_{Z,\\mathrm{dust}}`
        [:math:`M_\\odot`].
    m_z_cgm_msun:
        Metals residing in the circumgalactic medium :math:`M_{Z,\\mathrm{CGM}}`
        [:math:`M_\\odot`].
    m_z_missing_msun:
        Unaccounted or IGM-ejected metal mass
        :math:`M_{Z,\\mathrm{missing}} = M_{Z,\\mathrm{prod}} - M_{Z,\\mathrm{gal}} - M_{Z,\\mathrm{CGM}}`
        [:math:`M_\\odot`].
    f_galaxy:
        Fraction of produced metals retained in the galaxy
        :math:`f_{\\mathrm{gal}} = M_{Z,\\mathrm{gal}} / M_{Z,\\mathrm{prod}}`.
    f_cgm:
        Fraction of produced metals in the CGM
        :math:`f_{\\mathrm{CGM}} = M_{Z,\\mathrm{CGM}} / M_{Z,\\mathrm{prod}}`.
    f_missing:
        Unaccounted / IGM-ejected metal fraction
        :math:`f_{\\mathrm{missing}} = 1 - f_{\\mathrm{gal}} - f_{\\mathrm{CGM}}`.
    """

    m_star_msun: float
    yield_y: float
    m_z_produced_msun: float
    m_z_galaxy_msun: float
    m_z_cgm_msun: float
    m_z_missing_msun: float
    f_galaxy: float
    f_cgm: float
    f_missing: float


#: Immutable table of Jenkins (2009, ApJ, 700, 1299, Table 4) best-fit
#: depletion parameters ``(A_X, B_X, z_X)`` for canonical CGM/ISM elements.
JENKINS09_TABLE4: tuple[Jenkins09DepletionParams, ...] = (
    Jenkins09DepletionParams(element="C", a_x=-0.101, b_x=-0.193, z_x=0.803),
    Jenkins09DepletionParams(element="N", a_x=0.000, b_x=-0.109, z_x=0.550),
    Jenkins09DepletionParams(element="O", a_x=-0.225, b_x=-0.145, z_x=0.598),
    Jenkins09DepletionParams(element="Mg", a_x=-0.997, b_x=-0.800, z_x=0.531),
    Jenkins09DepletionParams(element="Si", a_x=-1.136, b_x=-0.570, z_x=0.305),
    Jenkins09DepletionParams(element="S", a_x=-0.879, b_x=-0.091, z_x=0.290),
    Jenkins09DepletionParams(element="Fe", a_x=-1.285, b_x=-1.513, z_x=0.437),
    Jenkins09DepletionParams(element="Zn", a_x=-0.610, b_x=-0.279, z_x=0.555),
    Jenkins09DepletionParams(element="Ni", a_x=-1.490, b_x=-1.829, z_x=0.599),
    Jenkins09DepletionParams(element="Ti", a_x=-2.048, b_x=-1.957, z_x=0.430),
)

#: Supported element symbols in :data:`JENKINS09_TABLE4`.
JENKINS09_ELEMENTS: tuple[str, ...] = tuple(p.element for p in JENKINS09_TABLE4)

_JENKINS09_BY_ELEMENT: dict[str, Jenkins09DepletionParams] = {p.element: p for p in JENKINS09_TABLE4}


def _require_finite_float(value: object, name: str) -> float:
    if isinstance(value, bool) or type(value).__name__ == "bool_":
        raise ValueError(f"{name} must be a finite real number, got {type(value).__name__}")
    if not isinstance(value, (int, float)):
        raise ValueError(f"{name} must be a finite real number, got {type(value).__name__}")
    out = float(value)
    if not math.isfinite(out):
        raise ValueError(f"{name} must be finite, got {value!r}")
    return out


def _validate_positive(value: object, name: str) -> float:
    out = _require_finite_float(value, name)
    if out <= 0.0:
        raise ValueError(f"{name} must be strictly positive, got {value!r}")
    return out


def _validate_non_negative(value: object, name: str) -> float:
    out = _require_finite_float(value, name)
    if out < 0.0:
        raise ValueError(f"{name} must be non-negative, got {value!r}")
    return out


def _validate_unit_interval(value: object, name: str) -> float:
    out = _require_finite_float(value, name)
    if out < 0.0 or out > 1.0:
        raise ValueError(f"{name} must be in [0, 1], got {value!r}")
    return out


def _validate_element(element: object) -> Jenkins09DepletionParams:
    if not isinstance(element, str):
        raise ValueError(f"element must be a string symbol, got {type(element).__name__}")
    params = _JENKINS09_BY_ELEMENT.get(element)
    if params is None:
        supported = ", ".join(JENKINS09_ELEMENTS)
        raise ValueError(f"Unknown element {element!r}; supported elements: {supported}")
    return params


# ---------------------------------------------------------------------------
# Jenkins (2009) empirical dust depletion
# ---------------------------------------------------------------------------


def jenkins09_depletion_dex(element: str, f_star: float) -> float:
    """Empirical gas-phase depletion :math:`[X_{\\mathrm{gas}}/\\mathrm{H}]` [dex].

    Evaluates Eq. (10) of Jenkins (2009, ApJ, 700, 1299) using the Table 4
    best-fit parameters :math:`(A_X, B_X, z_X)`:

    .. math::
        [X_{\\mathrm{gas}}/\\mathrm{H}] = B_X + A_X (F_* - z_X)

    More negative values indicate stronger depletion onto dust grains.
    Refractory elements (e.g. Ti, Ni, Fe) have steep negative slopes
    :math:`A_X`, whereas volatile elements (e.g. N, C, O, Zn) deplete much
    more weakly with increasing line-of-sight depletion strength :math:`F_*`.

    Parameters
    ----------
    element:
        Canonical element symbol in :data:`JENKINS09_ELEMENTS`
        (``"C"``, ``"N"``, ``"O"``, ``"Mg"``, ``"Si"``, ``"S"``, ``"Fe"``,
        ``"Zn"``, ``"Ni"``, ``"Ti"``).
    f_star:
        Line-of-sight collective depletion strength :math:`F_*` (typically
        :math:`0` for low-depletion halo/warm neutral sightlines to
        :math:`1` for cold dense ISM sightlines; finite real number).

    Returns
    -------
    float
        Gas-phase depletion :math:`[X_{\\mathrm{gas}}/\\mathrm{H}]` [dex].
    """
    params = _validate_element(element)
    f_val = _require_finite_float(f_star, "f_star")
    return params.b_x + params.a_x * (f_val - params.z_x)


def gas_phase_fraction_from_depletion(depletion_dex: float) -> float:
    """Fraction of an element remaining in the gas phase from its depletion.

    Computes :math:`f_{\\mathrm{gas}} = 10^{[X_{\\mathrm{gas}}/\\mathrm{H}]_{\\mathrm{dep}}} \\in (0, 1]`
    for non-positive depletion :math:`[X_{\\mathrm{gas}}/\\mathrm{H}]_{\\mathrm{dep}} \\le 0`.

    Parameters
    ----------
    depletion_dex:
        Gas-phase depletion :math:`[X_{\\mathrm{gas}}/\\mathrm{H}]_{\\mathrm{dep}} \\le 0` [dex].

    Returns
    -------
    float
        Gas-phase fraction :math:`f_{\\mathrm{gas}} \\in (0, 1]` (or ``0.0``
        on floating-point underflow for extreme negative depletions).
    """
    dep = _require_finite_float(depletion_dex, "depletion_dex")
    if dep > 0.0:
        raise ValueError(f"depletion_dex must be <= 0.0, got {depletion_dex!r}")
    return math.pow(10.0, dep)


def dust_phase_fraction_from_depletion(depletion_dex: float) -> float:
    """Fraction of an element locked in dust grains from its depletion.

    Computes :math:`f_{\\mathrm{dust}} = 1 - 10^{[X_{\\mathrm{gas}}/\\mathrm{H}]_{\\mathrm{dep}}} \\in [0, 1)`
    using :func:`math.expm1` to avoid catastrophic cancellation near zero
    depletion.

    Parameters
    ----------
    depletion_dex:
        Gas-phase depletion :math:`[X_{\\mathrm{gas}}/\\mathrm{H}]_{\\mathrm{dep}} \\le 0` [dex].

    Returns
    -------
    float
        Dust-phase fraction :math:`f_{\\mathrm{dust}} \\in [0, 1)`.
    """
    dep = _require_finite_float(depletion_dex, "depletion_dex")
    if dep > 0.0:
        raise ValueError(f"depletion_dex must be <= 0.0, got {depletion_dex!r}")
    if dep == 0.0:
        return 0.0
    return -math.expm1(dep * _LN10)


def dust_corrected_metallicity_dex(
    observed_x_over_h_dex: float,
    element: str,
    f_star: float,
) -> float:
    """Total (gas + dust) metallicity corrected for Jenkins (2009) depletion [dex].

    Restores the dust-depleted fraction of element :math:`X`:

    .. math::
        [X/\\mathrm{H}]_{\\mathrm{tot}} = [X/\\mathrm{H}]_{\\mathrm{gas}}
        - [X_{\\mathrm{gas}}/\\mathrm{H}]_{\\mathrm{dep}}(F_*)

    Parameters
    ----------
    observed_x_over_h_dex:
        Observed gas-phase abundance :math:`[X/\\mathrm{H}]_{\\mathrm{gas}}` [dex].
    element:
        Canonical element symbol in :data:`JENKINS09_ELEMENTS`.
    f_star:
        Line-of-sight collective depletion strength :math:`F_*`.

    Returns
    -------
    float
        Dust-corrected total metallicity :math:`[X/\\mathrm{H}]_{\\mathrm{tot}}` [dex].
    """
    obs = _require_finite_float(observed_x_over_h_dex, "observed_x_over_h_dex")
    dep = jenkins09_depletion_dex(element, f_star)
    return obs - dep


# ---------------------------------------------------------------------------
# Peeples et al. (2014) galaxy + CGM metal budget
# ---------------------------------------------------------------------------


def peeples14_metal_budget(
    m_star_msun: float,
    m_z_stars_msun: float,
    m_z_ism_msun: float,
    m_z_dust_msun: float,
    m_z_cgm_msun: float,
    *,
    yield_y: float = DEFAULT_METAL_YIELD_PEEPLES14,
) -> MetalBudgetSummary:
    """Peeples et al. (2014) galaxy and CGM metal-budget accounting.

    Computes total nucleosynthetic metal production
    :math:`M_{Z,\\mathrm{prod}} = y_Z M_\\star` and partitions it into the
    galaxy-retained reservoir (:math:`M_{Z,\\star} + M_{Z,\\mathrm{ISM}} + M_{Z,\\mathrm{dust}}`),
    the circumgalactic medium (:math:`M_{Z,\\mathrm{CGM}}`), and the remaining
    unaccounted / IGM-ejected fraction
    :math:`f_{\\mathrm{missing}} = 1 - f_{\\mathrm{gal}} - f_{\\mathrm{CGM}}`
    (Peeples et al. 2014, ApJ, 786, 54).

    Parameters
    ----------
    m_star_msun:
        Galaxy stellar mass :math:`M_\\star > 0` [:math:`M_\\odot`].
    m_z_stars_msun:
        Metal mass locked in stars :math:`M_{Z,\\star} \\ge 0` [:math:`M_\\odot`].
    m_z_ism_msun:
        Metal mass in ISM gas :math:`M_{Z,\\mathrm{ISM}} \\ge 0` [:math:`M_\\odot`].
    m_z_dust_msun:
        Metal mass in interstellar dust :math:`M_{Z,\\mathrm{dust}} \\ge 0` [:math:`M_\\odot`].
    m_z_cgm_msun:
        Metal mass in the circumgalactic medium :math:`M_{Z,\\mathrm{CGM}} \\ge 0` [:math:`M_\\odot`].
    yield_y:
        Net nucleosynthetic metal yield :math:`y_Z > 0` (default ``0.030``).

    Returns
    -------
    MetalBudgetSummary
        Frozen summary of metal masses and produced-metal fractions.
    """
    m_star = _validate_positive(m_star_msun, "m_star_msun")
    y_val = _validate_positive(yield_y, "yield_y")
    mz_stars = _validate_non_negative(m_z_stars_msun, "m_z_stars_msun")
    mz_ism = _validate_non_negative(m_z_ism_msun, "m_z_ism_msun")
    mz_dust = _validate_non_negative(m_z_dust_msun, "m_z_dust_msun")
    mz_cgm = _validate_non_negative(m_z_cgm_msun, "m_z_cgm_msun")

    mz_prod = y_val * m_star
    mz_gal = mz_stars + mz_ism + mz_dust
    mz_missing = mz_prod - mz_gal - mz_cgm

    f_gal = mz_gal / mz_prod
    f_cgm = mz_cgm / mz_prod
    f_missing = 1.0 - f_gal - f_cgm

    return MetalBudgetSummary(
        m_star_msun=m_star,
        yield_y=y_val,
        m_z_produced_msun=mz_prod,
        m_z_galaxy_msun=mz_gal,
        m_z_cgm_msun=mz_cgm,
        m_z_missing_msun=mz_missing,
        f_galaxy=f_gal,
        f_cgm=f_cgm,
        f_missing=f_missing,
    )


# ---------------------------------------------------------------------------
# Dust-to-gas ratio (Rémy-Ruyer et al. 2014; Asplund et al. 2009)
# ---------------------------------------------------------------------------


def dust_to_gas_ratio(
    metallicity_z_mass_frac: float,
    dust_to_metals_ratio: float = DEFAULT_DUST_TO_METALS_RATIO,
) -> float:
    """Dust-to-gas mass ratio :math:`\\mathrm{DTG} = \\mathrm{DTM} \\cdot Z`.

    Evaluates the linear dust-to-gas scaling (Rémy-Ruyer et al. 2014, A&A,
    563, A31). At Asplund et al. (2009) solar metallicity
    :math:`Z_\\odot = 0.0134` and :math:`\\mathrm{DTM} = 0.45`, this yields
    :math:`\\mathrm{DTG} \\approx 0.00603`.

    Parameters
    ----------
    metallicity_z_mass_frac:
        Gas-phase + dust total metal mass fraction :math:`Z \\in [0, 1]`.
    dust_to_metals_ratio:
        Dust-to-metals mass ratio :math:`\\mathrm{DTM} \\in [0, 1]`
        (default ``0.45``).

    Returns
    -------
    float
        Dust-to-gas mass ratio :math:`\\mathrm{DTG} \\in [0, 1]`.
    """
    z_val = _validate_unit_interval(metallicity_z_mass_frac, "metallicity_z_mass_frac")
    dtm_val = _validate_unit_interval(dust_to_metals_ratio, "dust_to_metals_ratio")
    return dtm_val * z_val


# ---------------------------------------------------------------------------
# Two-component [alpha/Fe] enrichment mixing (CCSN vs. Type Ia SN)
# ---------------------------------------------------------------------------


def ccsn_fraction_from_alpha_fe(
    alpha_over_fe_dex: float,
    *,
    alpha_fe_ccsn_dex: float = DEFAULT_ALPHA_FE_CCSN_DEX,
    alpha_fe_snia_dex: float = DEFAULT_ALPHA_FE_SNIA_DEX,
) -> float:
    """Core-collapse SN Fe fraction :math:`f_{\\mathrm{CC}}` from :math:`[\\alpha/\\mathrm{Fe}]`.

    Inverts the two-component linear abundance-ratio mixing model for iron
    produced by core-collapse SNe (CCSN) versus Type Ia SNe:

    .. math::
        10^{[\\alpha/\\mathrm{Fe}]} =
            f_{\\mathrm{CC}} \\, 10^{[\\alpha/\\mathrm{Fe}]_{\\mathrm{CC}}}
            + (1 - f_{\\mathrm{CC}}) \\, 10^{[\\alpha/\\mathrm{Fe}]_{\\mathrm{Ia}}}

    yielding :math:`f_{\\mathrm{CC}} \\in [0, 1]` with
    :math:`f_{\\mathrm{CC}} = 1` at :math:`[\\alpha/\\mathrm{Fe}]_{\\mathrm{CC}}`
    and :math:`f_{\\mathrm{CC}} = 0` at :math:`[\\alpha/\\mathrm{Fe}]_{\\mathrm{Ia}}`.

    Parameters
    ----------
    alpha_over_fe_dex:
        Observed :math:`[\\alpha/\\mathrm{Fe}]` [dex], required to lie within
        ``[alpha_fe_snia_dex, alpha_fe_ccsn_dex]``.
    alpha_fe_ccsn_dex:
        Pure core-collapse SN end-member :math:`[\\alpha/\\mathrm{Fe}]_{\\mathrm{CC}}`
        [dex] (default ``0.45``).
    alpha_fe_snia_dex:
        Pure Type Ia SN end-member :math:`[\\alpha/\\mathrm{Fe}]_{\\mathrm{Ia}}`
        [dex] (default ``-0.30``).

    Returns
    -------
    float
        Fraction :math:`f_{\\mathrm{CC}} \\in [0, 1]` of Fe contributed by
        core-collapse supernovae.
    """
    afe = _require_finite_float(alpha_over_fe_dex, "alpha_over_fe_dex")
    afe_cc = _require_finite_float(alpha_fe_ccsn_dex, "alpha_fe_ccsn_dex")
    afe_ia = _require_finite_float(alpha_fe_snia_dex, "alpha_fe_snia_dex")

    if afe_cc <= afe_ia:
        raise ValueError(
            f"alpha_fe_ccsn_dex ({afe_cc!r}) must be strictly greater than "
            f"alpha_fe_snia_dex ({afe_ia!r})"
        )
    if afe < afe_ia or afe > afe_cc:
        raise ValueError(
            f"alpha_over_fe_dex ({afe!r}) must lie within "
            f"[{afe_ia!r}, {afe_cc!r}]"
        )

    if afe == afe_cc:
        return 1.0
    if afe == afe_ia:
        return 0.0

    # Shift exponents by -afe_cc <= 0 to prevent overflow at large dex values.
    delta_obs = afe - afe_cc
    delta_ia = afe_ia - afe_cc
    num = math.pow(10.0, delta_obs) - math.pow(10.0, delta_ia)
    den = -math.expm1(delta_ia * _LN10)
    f_cc = num / den
    return min(1.0, max(0.0, f_cc))
