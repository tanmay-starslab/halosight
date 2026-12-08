"""Pure-Python radiative and MHD interstellar shock physics.

Zero-dependency, offline utilities for computing radiative and
magnetohydrodynamic (MHD) interstellar shock diagnostics, including unmagnetized
isothermal compression ratios, perpendicular-field magnetically cushioned
compression limits, incoming shock kinetic energy fluxes, fast radiative shock
H-beta surface brightnesses, characteristic post-shock radiative cooling
columns, and C-type vs. J-type MHD molecular shock regime classifications
without requiring ``astropy`` or ``scipy``.

All physical constants follow CODATA 2018 / SI 2019 exact CGS values and
IAU 2012/2015 astronomical definitions.

References
----------
- Hollenbach, D., & McKee, C. F. (1979), ApJS, 41, 555 (molecule formation and
  infrared emission in fast interstellar shocks; post-shock radiative cooling
  column scaling).
- Draine, B. T., & McKee, C. F. (1993), ARA&A, 31, 373 (theory of interstellar
  shocks; C-type continuous vs. J-type jump MHD shock criteria, critical
  dissociation velocity, and post-shock cooling columns).
- Dopita, M. A., & Sutherland, R. S. (1996), ApJS, 102, 161 (spectral
  signatures of fast shocks; Eq. 3.3 radiative shock H-beta surface brightness
  calibration for :math:`150 \\le v_s \\le 500\\,\\mathrm{km\\,s^{-1}}`).
- Allen, M. G., Groves, B. A., Dopita, M. A., Sutherland, R. S., & Kewley,
  L. J. (2008), ApJS, 178, 20 (MAPPINGS III fast radiative shock library).
- Draine, B. T. (2011), *Physics of the Interstellar and Intergalactic Medium*,
  Princeton University Press, Ch. 36 (Eq. 36.44 magnetically cushioned
  perpendicular-field isothermal shock compression ratio
  :math:`r_{\\mathrm{mag}} = \\sqrt{2}\\,\\mathcal{M}_A`).
"""

from __future__ import annotations

import math
from dataclasses import dataclass
from typing import Any

__all__ = [
    "AU_CM",
    "COOLING_COLUMN_V_MAX_KMS",
    "COOLING_COLUMN_V_MIN_KMS",
    "COOLING_COLUMN_V_REF_KMS",
    "DEFAULT_COOLING_COLUMN_100KMS_CM2",
    "DEFAULT_COOLING_COLUMN_SLOPE",
    "DEFAULT_MU_H",
    "DEFAULT_V_CRIT_DISSOC_KMS",
    "DOPITA96_HBETA_FLUX_100KMS_CGS",
    "DOPITA96_HBETA_VELOCITY_SLOPE",
    "DOPITA96_V_MAX_KMS",
    "DOPITA96_V_MIN_KMS",
    "DOPITA96_V_REF_KMS",
    "KM_CM",
    "MHD_SHOCK_C_TYPE",
    "MHD_SHOCK_J_TYPE",
    "MIN_ALFVEN_MACH",
    "PC_CM",
    "PROTON_MASS_G",
    "InterstellarShockParams",
    "InterstellarShockSummary",
    "classify_mhd_shock_type",
    "dopita96_radiative_shock_hbeta_flux_cgs",
    "interstellar_shock_summary",
    "isothermal_shock_compression",
    "magnetized_isothermal_compression",
    "radiative_cooling_column_cm2",
    "shock_kinetic_energy_flux_cgs",
]

#: Exact astronomical unit [cm] (IAU 2012 Resolution B2).
AU_CM: float = 1.495_978_707e13

#: Parsec [cm] defined as (648000 / pi) au (IAU 2015 Resolution B2).
PC_CM: float = (648_000.0 / math.pi) * AU_CM

#: Exact kilometer [cm].
KM_CM: float = 1.0e5

#: Proton mass in CGS [g] (CODATA 2018).
PROTON_MASS_G: float = 1.672_621_923_69e-24

#: Default mean gas mass per hydrogen nucleus (solar/cosmic ISM, n_He/n_H ~ 0.1).
DEFAULT_MU_H: float = 1.4

#: Minimum Alfven Mach number for perpendicular-field magnetized isothermal
#: shock compression (M_A > 1 / sqrt(2) guarantees r_mag = sqrt(2) * M_A > 1).
MIN_ALFVEN_MACH: float = 1.0 / math.sqrt(2.0)

#: Dopita & Sutherland (1996, ApJS 102, 161, Eq. 3.3) H-beta surface brightness
#: normalization at v_s = 100 km s^-1 and n_H = 1 cm^-3 [erg s^-1 cm^-2].
DOPITA96_HBETA_FLUX_100KMS_CGS: float = 7.44e-6

#: Dopita & Sutherland (1996, Eq. 3.3) H-beta shock velocity power-law slope.
DOPITA96_HBETA_VELOCITY_SLOPE: float = 2.41

#: Dopita & Sutherland (1996, Eq. 3.3) reference shock velocity [km s^-1].
DOPITA96_V_REF_KMS: float = 100.0

#: Lower bound of the Dopita & Sutherland (1996) fast shock calibration [km s^-1].
DOPITA96_V_MIN_KMS: float = 150.0

#: Upper bound of the Dopita & Sutherland (1996) fast shock calibration [km s^-1].
DOPITA96_V_MAX_KMS: float = 500.0

#: Hollenbach & McKee (1979) / Draine & McKee (1993) characteristic post-shock
#: radiative cooling column normalization at v_s = 100 km s^-1 [cm^-2].
DEFAULT_COOLING_COLUMN_100KMS_CM2: float = 1.0e18

#: Hollenbach & McKee (1979) / Draine & McKee (1993) cooling column velocity slope.
DEFAULT_COOLING_COLUMN_SLOPE: float = 4.2

#: Reference shock velocity for the post-shock cooling column scaling [km s^-1].
COOLING_COLUMN_V_REF_KMS: float = 100.0

#: Lower bound of the standard post-shock cooling column calibration [km s^-1].
COOLING_COLUMN_V_MIN_KMS: float = 60.0

#: Upper bound of the standard post-shock cooling column calibration [km s^-1].
COOLING_COLUMN_V_MAX_KMS: float = 1000.0

#: Canonical Draine & McKee (1993) critical molecular dissociation velocity
#: above which a C-type shock breaks down into a J-type jump shock [km s^-1].
DEFAULT_V_CRIT_DISSOC_KMS: float = 50.0

#: Regime label for continuous (C-type) MHD shocks.
MHD_SHOCK_C_TYPE: str = "c_type_continuous"

#: Regime label for jump (J-type) shocks.
MHD_SHOCK_J_TYPE: str = "j_type_jump"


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


@dataclass(frozen=True)
class InterstellarShockParams:
    """Model parameters for radiative and MHD interstellar shock calculations.

    Attributes
    ----------
    mu_h : float
        Mean gas mass per hydrogen nucleus in units of the proton mass
        (default ``1.4`` for solar/cosmic ISM with :math:`n_{\\mathrm{He}}/n_H \\approx 0.1`).
    n_cool_100kms_cm2 : float
        Characteristic post-shock radiative cooling column at
        :math:`v_s = 100\\,\\mathrm{km\\,s^{-1}}` [:math:`\\mathrm{cm}^{-2}`]
        (default ``1.0e18``; Hollenbach & McKee 1979; Draine & McKee 1993).
    cooling_power_slope : float
        Velocity power-law exponent for the post-shock cooling column
        (default ``4.2``).
    v_crit_dissoc_kms : float
        Critical shock speed above which molecular dissociation forces a J-type
        shock [:math:`\\mathrm{km\\,s^{-1}}`] (default ``50.0``; Draine & McKee 1993).
    """

    mu_h: float = DEFAULT_MU_H
    n_cool_100kms_cm2: float = DEFAULT_COOLING_COLUMN_100KMS_CM2
    cooling_power_slope: float = DEFAULT_COOLING_COLUMN_SLOPE
    v_crit_dissoc_kms: float = DEFAULT_V_CRIT_DISSOC_KMS

    def __post_init__(self) -> None:
        _validate_positive(self.mu_h, "mu_h")
        _validate_positive(self.n_cool_100kms_cm2, "n_cool_100kms_cm2")
        _validate_positive(self.cooling_power_slope, "cooling_power_slope")
        _validate_positive(self.v_crit_dissoc_kms, "v_crit_dissoc_kms")


@dataclass(frozen=True)
class InterstellarShockSummary:
    """Comprehensive diagnostic summary of a radiative / MHD interstellar shock.

    Attributes
    ----------
    n_h_cm3 : float
        Pre-shock hydrogen nuclei number density [:math:`\\mathrm{cm}^{-3}`].
    v_shock_kms : float
        Shock propagation velocity [:math:`\\mathrm{km\\,s^{-1}}`].
    mach_sonic : float
        Isothermal sonic Mach number :math:`\\mathcal{M}_s`.
    mach_alfven : float
        Alfven Mach number :math:`\\mathcal{M}_A`.
    v_ion_magnetosonic_kms : float
        Ion magnetosonic signal speed [:math:`\\mathrm{km\\,s^{-1}}`].
    isothermal_compression : float
        Unmagnetized isothermal density compression ratio
        :math:`r_{\\mathrm{iso}} = \\mathcal{M}_s^2`.
    magnetized_compression : float
        Magnetically cushioned perpendicular-field compression ratio
        :math:`r_{\\mathrm{mag}} = \\sqrt{2}\\,\\mathcal{M}_A`.
    effective_compression : float
        Limiting compression ratio :math:`\\min(r_{\\mathrm{iso}}, r_{\\mathrm{mag}})`.
    is_magnetically_cushioned : bool
        ``True`` when magnetic pressure caps the compression below the
        unmagnetized isothermal limit (:math:`r_{\\mathrm{mag}} < r_{\\mathrm{iso}}`).
    kinetic_energy_flux_cgs : float
        Incoming shock mechanical energy flux :math:`F_{\\mathrm{sh}}`
        [:math:`\\mathrm{erg\\,s^{-1}\\,cm^{-2}}`].
    hbeta_flux_cgs : float
        Dopita & Sutherland (1996, Eq. 3.3) radiative shock H-beta surface
        brightness :math:`F_{\\mathrm{H}\\beta}` [:math:`\\mathrm{erg\\,s^{-1}\\,cm^{-2}}`].
    hbeta_radiative_efficiency : float
        Dimensionless fraction of shock mechanical flux radiated in H-beta
        (:math:`F_{\\mathrm{H}\\beta} / F_{\\mathrm{sh}}`).
    cooling_column_cm2 : float
        Characteristic post-shock radiative cooling column :math:`N_{\\mathrm{cool}}`
        [:math:`\\mathrm{cm}^{-2}`].
    cooling_length_pc : float
        Pre-shock equivalent cooling length :math:`N_{\\mathrm{cool}} / n_H`
        expressed in parsecs [:math:`\\mathrm{pc}`].
    mhd_shock_type : str
        Draine & McKee (1993) MHD shock classification
        (``"c_type_continuous"`` or ``"j_type_jump"``).
    """

    n_h_cm3: float
    v_shock_kms: float
    mach_sonic: float
    mach_alfven: float
    v_ion_magnetosonic_kms: float
    isothermal_compression: float
    magnetized_compression: float
    effective_compression: float
    is_magnetically_cushioned: bool
    kinetic_energy_flux_cgs: float
    hbeta_flux_cgs: float
    hbeta_radiative_efficiency: float
    cooling_column_cm2: float
    cooling_length_pc: float
    mhd_shock_type: str


def isothermal_shock_compression(mach_sonic: float) -> float:
    """Compute the unmagnetized isothermal radiative shock compression ratio.

    In a steady-state plane-parallel unmagnetized radiative shock that cools
    back to its pre-shock isothermal sound speed :math:`c_s`, momentum and mass
    conservation yield the density compression ratio:

    .. math::

        r_{\\mathrm{iso}} = \\frac{\\rho_2}{\\rho_0} = \\mathcal{M}_s^2

    where :math:`\\mathcal{M}_s = v_s / c_s > 1`. As
    :math:`\\mathcal{M}_s \\to 1^+`, :math:`r_{\\mathrm{iso}} \\to 1`.

    Parameters
    ----------
    mach_sonic : float
        Isothermal sonic Mach number :math:`\\mathcal{M}_s`. Must be finite,
        non-boolean, and strictly greater than ``1.0``.

    Returns
    -------
    float
        Post-shock to pre-shock density compression ratio
        :math:`r_{\\mathrm{iso}} > 1`.

    Raises
    ------
    ValueError
        If ``mach_sonic`` is non-finite, boolean, :math:`\\le 1.0`, or if
        squaring overflows to infinity.

    References
    ----------
    - Draine, B. T. (2011), *Physics of the Interstellar and Intergalactic
      Medium*, Ch. 36.
    - Draine, B. T., & McKee, C. F. (1993), ARA&A, 31, 373.
    """
    ms = _require_finite_float(mach_sonic, "mach_sonic")
    if ms <= 1.0:
        raise ValueError(f"mach_sonic must be strictly greater than 1.0, got {mach_sonic!r}")
    result = ms * ms
    if not math.isfinite(result):
        raise ValueError("isothermal_shock_compression overflowed to a non-finite value")
    return result


def magnetized_isothermal_compression(mach_alfven: float) -> float:
    """Compute the magnetically cushioned isothermal shock compression ratio.

    For a radiative shock propagating perpendicular to a frozen-in magnetic
    field :math:`B_0`, magnetic flux freezing (:math:`B / \\rho = \\mathrm{const}`)
    causes magnetic pressure :math:`B^2 / (8\\pi) \\propto \\rho^2` to halt
    post-shock compression well below the unmagnetized :math:`\\mathcal{M}_s^2`
    value. Balancing incoming ram pressure :math:`\\rho_0 v_s^2` against
    compressed magnetic pressure gives (Draine 2011, Eq. 36.44):

    .. math::

        r_{\\mathrm{mag}} = \\frac{\\rho_2}{\\rho_0} = \\sqrt{2}\\,\\mathcal{M}_A

    where :math:`\\mathcal{M}_A = v_s / v_{A,0}` is the pre-shock Alfven Mach
    number. Requiring compression (:math:`r_{\\mathrm{mag}} > 1`) implies
    :math:`\\mathcal{M}_A > 1 / \\sqrt{2}`.

    Parameters
    ----------
    mach_alfven : float
        Pre-shock Alfven Mach number :math:`\\mathcal{M}_A`. Must be finite,
        non-boolean, and strictly greater than :math:`1 / \\sqrt{2}`.

    Returns
    -------
    float
        Magnetically limited density compression ratio
        :math:`r_{\\mathrm{mag}} > 1`.

    Raises
    ------
    ValueError
        If ``mach_alfven`` is non-finite, boolean, :math:`\\le 1 / \\sqrt{2}`,
        or if the result overflows to infinity.

    References
    ----------
    - Draine, B. T. (2011), *Physics of the Interstellar and Intergalactic
      Medium*, Eq. 36.44.
    - Hollenbach, D., & McKee, C. F. (1979), ApJS, 41, 555.
    """
    ma = _require_finite_float(mach_alfven, "mach_alfven")
    if ma <= MIN_ALFVEN_MACH:
        raise ValueError(
            f"mach_alfven must be strictly greater than 1/sqrt(2) ({MIN_ALFVEN_MACH:.16g}), "
            f"got {mach_alfven!r}"
        )
    result = math.sqrt(2.0) * ma
    if not math.isfinite(result):
        raise ValueError("magnetized_isothermal_compression overflowed to a non-finite value")
    return result


def shock_kinetic_energy_flux_cgs(
    n_h_cm3: float,
    v_shock_kms: float,
    *,
    mu_h: float = DEFAULT_MU_H,
) -> float:
    """Compute the incoming mechanical kinetic energy flux into a shock front.

    .. math::

        F_{\\mathrm{sh}} = \\frac{1}{2} \\rho_0 v_s^3
                         = \\frac{1}{2} (\\mu_H m_p n_H) v_s^3

    Parameters
    ----------
    n_h_cm3 : float
        Pre-shock hydrogen nuclei number density :math:`n_H`
        [:math:`\\mathrm{cm}^{-3}`]. Must be strictly positive and finite.
    v_shock_kms : float
        Shock velocity :math:`v_s` [:math:`\\mathrm{km\\,s^{-1}}`]. Must be
        strictly positive and finite.
    mu_h : float, optional
        Mean gas mass per hydrogen nucleus in units of :math:`m_p`
        (default ``1.4`` for cosmic/solar ISM abundances).

    Returns
    -------
    float
        Incoming shock kinetic energy flux :math:`F_{\\mathrm{sh}}`
        [:math:`\\mathrm{erg\\,s^{-1}\\,cm^{-2}}`].

    Raises
    ------
    ValueError
        If any argument is non-finite, boolean, or non-positive, or if the
        computation overflows to infinity.

    References
    ----------
    - Draine, B. T., & McKee, C. F. (1993), ARA&A, 31, 373.
    - Dopita, M. A., & Sutherland, R. S. (1996), ApJS, 102, 161.
    """
    n_h = _validate_positive(n_h_cm3, "n_h_cm3")
    v_kms = _validate_positive(v_shock_kms, "v_shock_kms")
    mu = _validate_positive(mu_h, "mu_h")

    rho_0 = mu * PROTON_MASS_G * n_h
    v_cms = v_kms * KM_CM
    try:
        v_cubed = v_cms**3
    except OverflowError as exc:
        raise ValueError(
            "shock_kinetic_energy_flux_cgs overflowed to a non-finite value"
        ) from exc
    result = 0.5 * rho_0 * v_cubed
    if not math.isfinite(result):
        raise ValueError("shock_kinetic_energy_flux_cgs overflowed to a non-finite value")
    return result


def dopita96_radiative_shock_hbeta_flux_cgs(
    n_h_cm3: float,
    v_shock_kms: float,
) -> float:
    """Compute the Dopita & Sutherland (1996) fast radiative shock H-beta flux.

    Evaluates the radiative shock H-beta surface brightness scaling from
    Dopita & Sutherland (1996, ApJS 102, 161, Eq. 3.3), calibrated over fast
    radiative shocks (:math:`150 \\le v_s \\le 500\\,\\mathrm{km\\,s^{-1}}`,
    also used in the MAPPINGS III library of Allen et al. 2008):

    .. math::

        F_{\\mathrm{H}\\beta} = 7.44 \\times 10^{-6}
            \\left(\\frac{v_s}{100\\,\\mathrm{km\\,s^{-1}}}\\right)^{2.41}
            \\left(\\frac{n_H}{1\\,\\mathrm{cm}^{-3}}\\right)
            \\;\\mathrm{erg\\,s^{-1}\\,cm^{-2}}

    At the pivot :math:`v_s = 100\\,\\mathrm{km\\,s^{-1}}` and
    :math:`n_H = 1\\,\\mathrm{cm}^{-3}`, this returns exactly ``7.44e-6``.

    Parameters
    ----------
    n_h_cm3 : float
        Pre-shock hydrogen nuclei number density :math:`n_H`
        [:math:`\\mathrm{cm}^{-3}`]. Must be strictly positive and finite.
    v_shock_kms : float
        Shock velocity :math:`v_s` [:math:`\\mathrm{km\\,s^{-1}}`]. Must be
        strictly positive and finite. The calibration of Dopita & Sutherland
        (1996) spans :math:`150 \\le v_s \\le 500\\,\\mathrm{km\\,s^{-1}}`.

    Returns
    -------
    float
        Radiative shock H-beta surface brightness :math:`F_{\\mathrm{H}\\beta}`
        [:math:`\\mathrm{erg\\,s^{-1}\\,cm^{-2}}`].

    Raises
    ------
    ValueError
        If any argument is non-finite, boolean, or non-positive, or if the
        computation overflows to infinity.

    References
    ----------
    - Dopita, M. A., & Sutherland, R. S. (1996), ApJS, 102, 161, Eq. 3.3.
    - Allen, M. G., Groves, B. A., Dopita, M. A., Sutherland, R. S., & Kewley,
      L. J. (2008), ApJS, 178, 20 (MAPPINGS III).
    """
    n_h = _validate_positive(n_h_cm3, "n_h_cm3")
    v_kms = _validate_positive(v_shock_kms, "v_shock_kms")

    v_scaled = v_kms / DOPITA96_V_REF_KMS
    try:
        v_factor = math.pow(v_scaled, DOPITA96_HBETA_VELOCITY_SLOPE)
    except OverflowError as exc:
        raise ValueError(
            "dopita96_radiative_shock_hbeta_flux_cgs overflowed to a non-finite value"
        ) from exc
    result = DOPITA96_HBETA_FLUX_100KMS_CGS * v_factor * n_h
    if not math.isfinite(result):
        raise ValueError(
            "dopita96_radiative_shock_hbeta_flux_cgs overflowed to a non-finite value"
        )
    return result


def radiative_cooling_column_cm2(
    v_shock_kms: float,
    *,
    n_cool_100kms_cm2: float = DEFAULT_COOLING_COLUMN_100KMS_CM2,
    power_slope: float = DEFAULT_COOLING_COLUMN_SLOPE,
) -> float:
    """Compute the characteristic post-shock radiative cooling column density.

    Evaluates the Hollenbach & McKee (1979) / Draine & McKee (1993) scaling for
    the hydrogen column density swept up behind a radiative shock before the
    post-shock gas cools to :math:`T \\sim 10^4\\,\\mathrm{K}`:

    .. math::

        N_{\\mathrm{cool}} = N_{\\mathrm{cool},100}
            \\left(\\frac{v_s}{100\\,\\mathrm{km\\,s^{-1}}}\\right)^{\\alpha}

    With the canonical values :math:`N_{\\mathrm{cool},100} = 10^{18}\\,\\mathrm{cm}^{-2}`
    and :math:`\\alpha = 4.2`, this scaling describes solar-metallicity
    radiative shocks across :math:`60 \\le v_s \\le 1000\\,\\mathrm{km\\,s^{-1}}`.

    Parameters
    ----------
    v_shock_kms : float
        Shock velocity :math:`v_s` [:math:`\\mathrm{km\\,s^{-1}}`]. Must be
        strictly positive and finite.
    n_cool_100kms_cm2 : float, optional
        Cooling column normalization at :math:`v_s = 100\\,\\mathrm{km\\,s^{-1}}`
        [:math:`\\mathrm{cm}^{-2}`] (default ``1.0e18``).
    power_slope : float, optional
        Power-law velocity slope :math:`\\alpha` (default ``4.2``).

    Returns
    -------
    float
        Characteristic post-shock cooling column :math:`N_{\\mathrm{cool}}`
        [:math:`\\mathrm{cm}^{-2}`].

    Raises
    ------
    ValueError
        If any argument is non-finite, boolean, or non-positive, or if the
        computation overflows to infinity.

    References
    ----------
    - Hollenbach, D., & McKee, C. F. (1979), ApJS, 41, 555.
    - Draine, B. T., & McKee, C. F. (1993), ARA&A, 31, 373.
    - Draine, B. T. (2011), *Physics of the Interstellar and Intergalactic
      Medium*, Ch. 36.
    """
    v_kms = _validate_positive(v_shock_kms, "v_shock_kms")
    n_ref = _validate_positive(n_cool_100kms_cm2, "n_cool_100kms_cm2")
    slope = _validate_positive(power_slope, "power_slope")

    v_scaled = v_kms / COOLING_COLUMN_V_REF_KMS
    try:
        v_factor = math.pow(v_scaled, slope)
    except OverflowError as exc:
        raise ValueError(
            "radiative_cooling_column_cm2 overflowed to a non-finite value"
        ) from exc
    result = n_ref * v_factor
    if not math.isfinite(result):
        raise ValueError("radiative_cooling_column_cm2 overflowed to a non-finite value")
    return result


def classify_mhd_shock_type(
    v_shock_kms: float,
    v_ion_magnetosonic_kms: float,
    *,
    v_crit_dissoc_kms: float = DEFAULT_V_CRIT_DISSOC_KMS,
) -> str:
    """Classify a molecular MHD shock as C-type (continuous) or J-type (jump).

    Following Draine & McKee (1993), in weakly ionized magnetized molecular
    gas a magnetic precursor can continuously accelerate and heat the neutral
    fluid (a C-type shock) only if the shock speed is simultaneously below the
    ion magnetosonic speed :math:`v_{\\mathrm{ims}}` and below the critical
    molecular dissociation breakdown velocity :math:`v_{\\mathrm{crit}}`
    (typically :math:`\\sim 40\\text{--}50\\,\\mathrm{km\\,s^{-1}}`):

    - ``"c_type_continuous"`` if :math:`v_s < \\min(v_{\\mathrm{ims}}, v_{\\mathrm{crit}})`
    - ``"j_type_jump"`` otherwise

    Parameters
    ----------
    v_shock_kms : float
        Shock velocity :math:`v_s` [:math:`\\mathrm{km\\,s^{-1}}`]. Must be
        strictly positive and finite.
    v_ion_magnetosonic_kms : float
        Pre-shock ion magnetosonic signal speed :math:`v_{\\mathrm{ims}}`
        [:math:`\\mathrm{km\\,s^{-1}}`]. Must be strictly positive and finite.
    v_crit_dissoc_kms : float, optional
        Critical molecular dissociation velocity :math:`v_{\\mathrm{crit}}`
        [:math:`\\mathrm{km\\,s^{-1}}`] (default ``50.0``).

    Returns
    -------
    str
        ``"c_type_continuous"`` or ``"j_type_jump"``.

    Raises
    ------
    ValueError
        If any argument is non-finite, boolean, or non-positive.

    References
    ----------
    - Draine, B. T., & McKee, C. F. (1993), ARA&A, 31, 373.
    - Draine, B. T. (2011), *Physics of the Interstellar and Intergalactic
      Medium*, Ch. 36.
    """
    v_s = _validate_positive(v_shock_kms, "v_shock_kms")
    v_ims = _validate_positive(v_ion_magnetosonic_kms, "v_ion_magnetosonic_kms")
    v_crit = _validate_positive(v_crit_dissoc_kms, "v_crit_dissoc_kms")

    if v_s < min(v_ims, v_crit):
        return MHD_SHOCK_C_TYPE
    return MHD_SHOCK_J_TYPE


def interstellar_shock_summary(
    n_h_cm3: float,
    v_shock_kms: float,
    mach_sonic: float,
    mach_alfven: float,
    v_ion_magnetosonic_kms: float,
    *,
    params: InterstellarShockParams | None = None,
) -> InterstellarShockSummary:
    """Compute a complete radiative and MHD interstellar shock summary.

    Parameters
    ----------
    n_h_cm3 : float
        Pre-shock hydrogen nuclei number density [:math:`\\mathrm{cm}^{-3}`].
    v_shock_kms : float
        Shock velocity [:math:`\\mathrm{km\\,s^{-1}}`].
    mach_sonic : float
        Isothermal sonic Mach number :math:`\\mathcal{M}_s > 1`.
    mach_alfven : float
        Pre-shock Alfven Mach number :math:`\\mathcal{M}_A > 1 / \\sqrt{2}`.
    v_ion_magnetosonic_kms : float
        Ion magnetosonic speed [:math:`\\mathrm{km\\,s^{-1}}`].
    params : InterstellarShockParams or None, optional
        Optional model parameter bundle. Defaults to standard literature values.

    Returns
    -------
    InterstellarShockSummary
        Frozen summary dataclass containing all derived shock diagnostics.

    Raises
    ------
    ValueError
        If any input or parameter is invalid.
    """
    if params is None:
        p = InterstellarShockParams()
    elif isinstance(params, InterstellarShockParams):
        p = params
    else:
        raise ValueError(
            f"params must be InterstellarShockParams or None, got {type(params).__name__}"
        )

    n_h = _validate_positive(n_h_cm3, "n_h_cm3")
    v_s = _validate_positive(v_shock_kms, "v_shock_kms")
    ms = _require_finite_float(mach_sonic, "mach_sonic")
    ma = _require_finite_float(mach_alfven, "mach_alfven")
    v_ims = _validate_positive(v_ion_magnetosonic_kms, "v_ion_magnetosonic_kms")

    r_iso = isothermal_shock_compression(ms)
    r_mag = magnetized_isothermal_compression(ma)
    r_eff = min(r_iso, r_mag)
    cushioned = r_mag < r_iso

    f_sh = shock_kinetic_energy_flux_cgs(n_h, v_s, mu_h=p.mu_h)
    f_hb = dopita96_radiative_shock_hbeta_flux_cgs(n_h, v_s)
    hb_eff = f_hb / f_sh
    if not math.isfinite(hb_eff):
        raise ValueError("hbeta_radiative_efficiency overflowed to a non-finite value")

    n_cool = radiative_cooling_column_cm2(
        v_s,
        n_cool_100kms_cm2=p.n_cool_100kms_cm2,
        power_slope=p.cooling_power_slope,
    )
    l_cool_pc = (n_cool / n_h) / PC_CM
    if not math.isfinite(l_cool_pc):
        raise ValueError("cooling_length_pc overflowed to a non-finite value")

    shock_type = classify_mhd_shock_type(
        v_s,
        v_ims,
        v_crit_dissoc_kms=p.v_crit_dissoc_kms,
    )

    return InterstellarShockSummary(
        n_h_cm3=n_h,
        v_shock_kms=v_s,
        mach_sonic=ms,
        mach_alfven=ma,
        v_ion_magnetosonic_kms=v_ims,
        isothermal_compression=r_iso,
        magnetized_compression=r_mag,
        effective_compression=r_eff,
        is_magnetically_cushioned=cushioned,
        kinetic_energy_flux_cgs=f_sh,
        hbeta_flux_cgs=f_hb,
        hbeta_radiative_efficiency=hb_eff,
        cooling_column_cm2=n_cool,
        cooling_length_pc=l_cool_pc,
        mhd_shock_type=shock_type,
    )
