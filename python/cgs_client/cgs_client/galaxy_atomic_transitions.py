"""Pure-Python CGM/IGM atomic line catalog, Einstein A-f conversions, and wavelength utilities.

Zero-dependency, offline utilities for circumgalactic medium (CGM) and
intergalactic medium (IGM) ultraviolet/optical absorption-line spectroscopy
without requiring ``astropy`` or ``scipy``:

- :class:`AtomicTransition` and :data:`CGM_LINE_CATALOG`: curated, immutable
  catalog of 17 canonical CGM/IGM resonance transitions (H I, Mg II, C IV,
  O VI, Si IV, Si III, Si II, C II, N V, and Ne VIII) with Morton (2003) and
  Cashman et al. (2017) vacuum wavelengths, oscillator strengths, radiative
  damping constants, and statistical weights.
- :func:`einstein_a_from_oscillator_strength_s` and
  :func:`oscillator_strength_from_einstein_a`: exact CGS Einstein spontaneous
  emission coefficient :math:`A_{ul}` and absorption oscillator strength
  :math:`f_{lu}` conversions (Rybicki & Lightman 1979; Draine 2011).
- :func:`refractive_index_standard_air`,
  :func:`vacuum_to_air_wavelength_angstrom`, and
  :func:`air_to_vacuum_wavelength_angstrom`: IAU standard dry-air refractive
  index and exact iterative vacuum/air wavelength conversion for
  :math:`\\lambda_{\\mathrm{vac}} \\ge 2000\\,\\text{\\AA}` (Morton 2000, Eq. 3).
- :func:`observed_wavelength_angstrom` and :func:`redshift_from_wavelengths`:
  exact cosmological rest/observed wavelength conversion
  :math:`\\lambda_{\\mathrm{obs}} = \\lambda_{\\mathrm{rest}}(1 + z)`.
- :func:`natural_lorentzian_fwhm_kms`: natural radiative-damping Lorentzian
  FWHM in velocity units, :math:`\\Delta v_{\\mathrm{nat}} = \\gamma \\lambda_0 / (2\\pi)`.

References
----------
- Rybicki, G. B., & Lightman, A. P. (1979), *Radiative Processes in
  Astrophysics* (Wiley-Interscience), Ch. 10 (Einstein A-f relation).
- Morton, D. C. (2000), ApJS, 130, 403, Eq. 3 (IAU standard refractive index
  of dry air for vacuum-to-air wavelength conversion above 2000 Angstrom).
- Morton, D. C. (2003), ApJS, 149, 205 (atomic data for resonance absorption
  lines of H I through Ge II, including wavelengths, oscillator strengths,
  damping constants, and statistical weights).
- Draine, B. T. (2011), *Physics of the Interstellar and Intergalactic Medium*
  (Princeton Univ. Press), Ch. 6 (oscillator strengths, Einstein A
  coefficients, and natural radiative line broadening).
- Cashman, F. H., Kulkarni, V. P., Kisielius, R., Ferland, G. J., &
  Bogdanovich, P. (2017), ApJS, 230, 8 (updated oscillator strengths and
  damping constants for EUV/FUV transitions including Ne VIII).
"""

from __future__ import annotations

import math
from dataclasses import dataclass
from types import MappingProxyType
from typing import Any, Final, Mapping

__all__ = [
    "ANGSTROM_TO_KM",
    "CGM_LINE_CATALOG",
    "EINSTEIN_A_PREFACTOR_A2_S",
    "ELECTRON_CHARGE_ESU",
    "ELECTRON_MASS_G",
    "IAU_AIR_VACUUM_CUTOFF_ANGSTROM",
    "SPEED_OF_LIGHT_CM_S",
    "AtomicTransition",
    "air_to_vacuum_wavelength_angstrom",
    "einstein_a_from_oscillator_strength_s",
    "natural_lorentzian_fwhm_kms",
    "observed_wavelength_angstrom",
    "oscillator_strength_from_einstein_a",
    "redshift_from_wavelengths",
    "refractive_index_standard_air",
    "vacuum_to_air_wavelength_angstrom",
]

#: Elementary charge :math:`e` in CGS electrostatic units [statC = esu] (CODATA 2018).
ELECTRON_CHARGE_ESU: Final[float] = 4.803_204_712_570_263e-10

#: Electron rest mass :math:`m_e` in CGS units [g] (CODATA 2018).
ELECTRON_MASS_G: Final[float] = 9.109_383_701_5e-28

#: Speed of light in vacuum :math:`c` in CGS units [cm s^-1] (exact).
SPEED_OF_LIGHT_CM_S: Final[float] = 2.997_924_58e10

#: Exact CGS Einstein A prefactor :math:`(8 \\pi^2 e^2 / (m_e c)) \\times 10^{16}`
#: in [:math:`\\text{\\AA}^2\\,\\mathrm{s}^{-1}`], so that
#: :math:`A_{ul} = \\mathrm{EINSTEIN\\_A\\_PREFACTOR\\_A2\\_S} \\cdot (g_l / g_u) \\cdot f_{lu} / \\lambda_{\\text{\\AA}}^2`.
EINSTEIN_A_PREFACTOR_A2_S: Final[float] = (
    8.0 * math.pi**2 * ELECTRON_CHARGE_ESU**2 / (ELECTRON_MASS_G * SPEED_OF_LIGHT_CM_S) * 1.0e16
)

#: Conversion factor from Angstrom to kilometer (:math:`1\\,\\text{\\AA} = 10^{-13}\\,\\mathrm{km}`).
ANGSTROM_TO_KM: Final[float] = 1.0e-13

#: IAU standard vacuum-air wavelength cutoff [Angstrom] (Morton 2000).
#: Wavelengths strictly below 2000 Angstrom are reported in vacuum by convention.
IAU_AIR_VACUUM_CUTOFF_ANGSTROM: Final[float] = 2000.0

#: Morton (2000, ApJS, 130, 403, Eq. 3) standard dry-air dispersion constants.
_MORTON2000_C0: Final[float] = 8.342_54e-5
_MORTON2000_C1: Final[float] = 2.406_147e-2
_MORTON2000_S1_SQ: Final[float] = 130.0
_MORTON2000_C2: Final[float] = 1.599_8e-4
_MORTON2000_S2_SQ: Final[float] = 38.9

#: Convergence tolerance [Angstrom] for iterative air-to-vacuum inversion.
_AIR_TO_VAC_TOL_ANGSTROM: Final[float] = 1.0e-12
_AIR_TO_VAC_MAX_ITER: Final[int] = 50


def _is_bool_like(value: Any) -> bool:
    """Return True if ``value`` is a Python ``bool`` or NumPy ``bool_``."""
    return isinstance(value, bool) or type(value).__name__ == "bool_"


def _validate_positive_float(value: float, name: str) -> float:
    """Validate that ``value`` is a finite, strictly positive real number."""
    if _is_bool_like(value):
        raise TypeError(f"{name} must be a real number, not bool")
    try:
        numeric = float(value)
    except (TypeError, ValueError) as exc:
        raise TypeError(f"{name} must be a real number, got {type(value).__name__}") from exc
    if not math.isfinite(numeric) or numeric <= 0.0:
        raise ValueError(f"{name} must be finite and > 0, got {value!r}")
    return numeric


def _validate_nonnegative_float(value: float, name: str) -> float:
    """Validate that ``value`` is a finite, non-negative real number."""
    if _is_bool_like(value):
        raise TypeError(f"{name} must be a real number, not bool")
    try:
        numeric = float(value)
    except (TypeError, ValueError) as exc:
        raise TypeError(f"{name} must be a real number, got {type(value).__name__}") from exc
    if not math.isfinite(numeric) or numeric < 0.0:
        raise ValueError(f"{name} must be finite and >= 0, got {value!r}")
    return numeric


@dataclass(frozen=True)
class AtomicTransition:
    """Immutable specification of a single CGM/IGM atomic resonance transition.

    Attributes
    ----------
    name : str
        Canonical transition identifier (e.g., ``"HI_1215"``, ``"CIV_1548"``).
    ion : str
        Spectroscopic ion label (e.g., ``"H I"``, ``"C IV"``).
    lambda_vac_angstrom : float
        Rest-frame vacuum wavelength :math:`\\lambda_{\\mathrm{vac}}` in Angstrom.
    f_osc : float
        Dimensionless absorption oscillator strength :math:`f_{lu}`.
    gamma_s : float
        Radiative damping constant :math:`\\Gamma` in :math:`\\mathrm{s}^{-1}`.
    g_lower : float
        Statistical weight :math:`g_l = 2 J_l + 1` of the lower level.
    g_upper : float
        Statistical weight :math:`g_u = 2 J_u + 1` of the upper level.
    """

    name: str
    ion: str
    lambda_vac_angstrom: float
    f_osc: float
    gamma_s: float
    g_lower: float
    g_upper: float

    def __post_init__(self) -> None:
        if not isinstance(self.name, str) or not self.name.strip():
            raise ValueError("name must be a non-empty string")
        if not isinstance(self.ion, str) or not self.ion.strip():
            raise ValueError("ion must be a non-empty string")
        _validate_positive_float(self.lambda_vac_angstrom, "lambda_vac_angstrom")
        _validate_positive_float(self.f_osc, "f_osc")
        _validate_positive_float(self.gamma_s, "gamma_s")
        _validate_positive_float(self.g_lower, "g_lower")
        _validate_positive_float(self.g_upper, "g_upper")


#: Curated, immutable catalog of 17 canonical CGM/IGM resonance absorption
#: transitions from Morton (2003, ApJS, 149, 205) and Cashman et al. (2017,
#: ApJS, 230, 8).
CGM_LINE_CATALOG: Final[Mapping[str, AtomicTransition]] = MappingProxyType(
    {
        "HI_1215": AtomicTransition(
            name="HI_1215",
            ion="H I",
            lambda_vac_angstrom=1215.6701,
            f_osc=0.4164,
            gamma_s=6.265e8,
            g_lower=2.0,
            g_upper=6.0,
        ),
        "HI_1025": AtomicTransition(
            name="HI_1025",
            ion="H I",
            lambda_vac_angstrom=1025.7223,
            f_osc=0.07912,
            gamma_s=1.897e8,
            g_lower=2.0,
            g_upper=6.0,
        ),
        "MgII_2796": AtomicTransition(
            name="MgII_2796",
            ion="Mg II",
            lambda_vac_angstrom=2796.3543,
            f_osc=0.6155,
            gamma_s=2.625e8,
            g_lower=2.0,
            g_upper=4.0,
        ),
        "MgII_2803": AtomicTransition(
            name="MgII_2803",
            ion="Mg II",
            lambda_vac_angstrom=2803.5315,
            f_osc=0.3058,
            gamma_s=2.595e8,
            g_lower=2.0,
            g_upper=2.0,
        ),
        "CIV_1548": AtomicTransition(
            name="CIV_1548",
            ion="C IV",
            lambda_vac_angstrom=1548.2041,
            f_osc=0.1899,
            gamma_s=2.643e8,
            g_lower=2.0,
            g_upper=4.0,
        ),
        "CIV_1550": AtomicTransition(
            name="CIV_1550",
            ion="C IV",
            lambda_vac_angstrom=1550.7812,
            f_osc=0.09475,
            gamma_s=2.628e8,
            g_lower=2.0,
            g_upper=2.0,
        ),
        "OVI_1031": AtomicTransition(
            name="OVI_1031",
            ion="O VI",
            lambda_vac_angstrom=1031.9261,
            f_osc=0.13254,
            gamma_s=4.149e8,
            g_lower=2.0,
            g_upper=4.0,
        ),
        "OVI_1037": AtomicTransition(
            name="OVI_1037",
            ion="O VI",
            lambda_vac_angstrom=1037.6167,
            f_osc=0.06580,
            gamma_s=4.076e8,
            g_lower=2.0,
            g_upper=2.0,
        ),
        "SiIV_1393": AtomicTransition(
            name="SiIV_1393",
            ion="Si IV",
            lambda_vac_angstrom=1393.7602,
            f_osc=0.513,
            gamma_s=8.80e8,
            g_lower=2.0,
            g_upper=4.0,
        ),
        "SiIV_1402": AtomicTransition(
            name="SiIV_1402",
            ion="Si IV",
            lambda_vac_angstrom=1402.7729,
            f_osc=0.254,
            gamma_s=8.62e8,
            g_lower=2.0,
            g_upper=2.0,
        ),
        "SiIII_1206": AtomicTransition(
            name="SiIII_1206",
            ion="Si III",
            lambda_vac_angstrom=1206.500,
            f_osc=1.63,
            gamma_s=2.48e9,
            g_lower=1.0,
            g_upper=3.0,
        ),
        "SiII_1260": AtomicTransition(
            name="SiII_1260",
            ion="Si II",
            lambda_vac_angstrom=1260.4221,
            f_osc=1.18,
            gamma_s=2.95e9,
            g_lower=2.0,
            g_upper=4.0,
        ),
        "CII_1334": AtomicTransition(
            name="CII_1334",
            ion="C II",
            lambda_vac_angstrom=1334.5323,
            f_osc=0.1278,
            gamma_s=2.88e8,
            g_lower=2.0,
            g_upper=4.0,
        ),
        "NV_1238": AtomicTransition(
            name="NV_1238",
            ion="N V",
            lambda_vac_angstrom=1238.821,
            f_osc=0.1560,
            gamma_s=3.40e8,
            g_lower=2.0,
            g_upper=4.0,
        ),
        "NV_1242": AtomicTransition(
            name="NV_1242",
            ion="N V",
            lambda_vac_angstrom=1242.804,
            f_osc=0.07770,
            gamma_s=3.37e8,
            g_lower=2.0,
            g_upper=2.0,
        ),
        "NeVIII_770": AtomicTransition(
            name="NeVIII_770",
            ion="Ne VIII",
            lambda_vac_angstrom=770.409,
            f_osc=0.103,
            gamma_s=5.79e8,
            g_lower=2.0,
            g_upper=4.0,
        ),
        "NeVIII_780": AtomicTransition(
            name="NeVIII_780",
            ion="Ne VIII",
            lambda_vac_angstrom=780.324,
            f_osc=0.0505,
            gamma_s=5.57e8,
            g_lower=2.0,
            g_upper=2.0,
        ),
    }
)


def einstein_a_from_oscillator_strength_s(
    f_osc: float,
    lambda_vac_angstrom: float,
    g_lower: float,
    g_upper: float,
) -> float:
    """Compute the Einstein spontaneous emission coefficient :math:`A_{ul}` from :math:`f_{lu}`.

    Evaluates the exact CGS relation (Rybicki & Lightman 1979, Eq. 10.29;
    Draine 2011, Eq. 6.20):

    .. math::

        A_{ul} = \\frac{8 \\pi^2 e^2}{m_e c \\lambda^2} \\frac{g_l}{g_u} f_{lu}

    Parameters
    ----------
    f_osc : float
        Dimensionless absorption oscillator strength :math:`f_{lu} > 0`.
    lambda_vac_angstrom : float
        Rest-frame vacuum wavelength :math:`\\lambda` in Angstrom (> 0).
    g_lower : float
        Statistical weight :math:`g_l` of the lower level (> 0).
    g_upper : float
        Statistical weight :math:`g_u` of the upper level (> 0).

    Returns
    -------
    float
        Einstein spontaneous emission coefficient :math:`A_{ul}` in
        :math:`\\mathrm{s}^{-1}`.
    """
    f_val = _validate_positive_float(f_osc, "f_osc")
    lam_val = _validate_positive_float(lambda_vac_angstrom, "lambda_vac_angstrom")
    gl_val = _validate_positive_float(g_lower, "g_lower")
    gu_val = _validate_positive_float(g_upper, "g_upper")
    return EINSTEIN_A_PREFACTOR_A2_S * (gl_val / gu_val) * f_val / (lam_val * lam_val)


def oscillator_strength_from_einstein_a(
    a_ul_s: float,
    lambda_vac_angstrom: float,
    g_lower: float,
    g_upper: float,
) -> float:
    """Compute the absorption oscillator strength :math:`f_{lu}` from :math:`A_{ul}`.

    Exact inverse of :func:`einstein_a_from_oscillator_strength_s`:

    .. math::

        f_{lu} = \\frac{m_e c \\lambda^2}{8 \\pi^2 e^2} \\frac{g_u}{g_l} A_{ul}

    Parameters
    ----------
    a_ul_s : float
        Einstein spontaneous emission coefficient :math:`A_{ul}` in
        :math:`\\mathrm{s}^{-1}` (> 0).
    lambda_vac_angstrom : float
        Rest-frame vacuum wavelength :math:`\\lambda` in Angstrom (> 0).
    g_lower : float
        Statistical weight :math:`g_l` of the lower level (> 0).
    g_upper : float
        Statistical weight :math:`g_u` of the upper level (> 0).

    Returns
    -------
    float
        Dimensionless absorption oscillator strength :math:`f_{lu}`.
    """
    a_val = _validate_positive_float(a_ul_s, "a_ul_s")
    lam_val = _validate_positive_float(lambda_vac_angstrom, "lambda_vac_angstrom")
    gl_val = _validate_positive_float(g_lower, "g_lower")
    gu_val = _validate_positive_float(g_upper, "g_upper")
    return a_val * (lam_val * lam_val) * (gu_val / gl_val) / EINSTEIN_A_PREFACTOR_A2_S


def refractive_index_standard_air(lambda_vac_angstrom: float) -> float:
    """Compute the IAU standard refractive index of dry air :math:`n(\\lambda_{\\mathrm{vac}})`.

    Uses Morton (2000, ApJS, 130, 403, Eq. 3) for
    :math:`\\lambda_{\\mathrm{vac}} \\ge 2000\\,\\text{\\AA}`:

    .. math::

        n(\\lambda_{\\mathrm{vac}}) = 1 + 8.34254 \\times 10^{-5}
        + \\frac{2.406147 \\times 10^{-2}}{130 - s^2}
        + \\frac{1.5998 \\times 10^{-4}}{38.9 - s^2},
        \\qquad s = \\frac{10^4}{\\lambda_{\\mathrm{vac}} / \\text{\\AA}}

    For :math:`\\lambda_{\\mathrm{vac}} < 2000\\,\\text{\\AA}`, returns ``1.0``
    following the IAU convention that UV wavelengths below 2000 Angstrom are
    always quoted in vacuum.

    Parameters
    ----------
    lambda_vac_angstrom : float
        Vacuum wavelength in Angstrom (> 0).

    Returns
    -------
    float
        Dimensionless refractive index of dry air at standard temperature and
        pressure (15 C, 760 mmHg, dry air with 0.03% CO2).
    """
    lam_val = _validate_positive_float(lambda_vac_angstrom, "lambda_vac_angstrom")
    if lam_val < IAU_AIR_VACUUM_CUTOFF_ANGSTROM:
        return 1.0
    s_sq = (1.0e4 / lam_val) ** 2
    return (
        1.0 + _MORTON2000_C0 + _MORTON2000_C1 / (_MORTON2000_S1_SQ - s_sq) + _MORTON2000_C2 / (_MORTON2000_S2_SQ - s_sq)
    )


def vacuum_to_air_wavelength_angstrom(lambda_vac_angstrom: float) -> float:
    """Convert a vacuum wavelength to a standard-air wavelength [Angstrom].

    Applies the IAU / Morton (2000, ApJS, 130, 403, Eq. 3) dispersion relation
    :math:`\\lambda_{\\mathrm{air}} = \\lambda_{\\mathrm{vac}} / n(\\lambda_{\\mathrm{vac}})`
    for :math:`\\lambda_{\\mathrm{vac}} \\ge 2000\\,\\text{\\AA}`. Wavelengths
    strictly below 2000 Angstrom are returned unchanged per IAU convention.

    Parameters
    ----------
    lambda_vac_angstrom : float
        Vacuum wavelength in Angstrom (> 0).

    Returns
    -------
    float
        Standard-air wavelength in Angstrom (or unchanged vacuum wavelength
        below 2000 Angstrom).
    """
    lam_val = _validate_positive_float(lambda_vac_angstrom, "lambda_vac_angstrom")
    if lam_val < IAU_AIR_VACUUM_CUTOFF_ANGSTROM:
        return lam_val
    return lam_val / refractive_index_standard_air(lam_val)


def air_to_vacuum_wavelength_angstrom(lambda_air_angstrom: float) -> float:
    """Convert a standard-air wavelength to a vacuum wavelength [Angstrom].

    Inverts :func:`vacuum_to_air_wavelength_angstrom` via fixed-point iteration
    of :math:`\\lambda_{\\mathrm{vac}} = \\lambda_{\\mathrm{air}} \\cdot n(\\lambda_{\\mathrm{vac}})`
    to better than :math:`10^{-12}\\,\\text{\\AA}` for
    :math:`\\lambda_{\\mathrm{air}} \\ge 2000\\,\\text{\\AA}`. Wavelengths
    strictly below 2000 Angstrom are returned unchanged per IAU convention.

    Parameters
    ----------
    lambda_air_angstrom : float
        Standard-air wavelength in Angstrom (> 0).

    Returns
    -------
    float
        Vacuum wavelength in Angstrom (or unchanged wavelength below 2000
        Angstrom).
    """
    lam_air = _validate_positive_float(lambda_air_angstrom, "lambda_air_angstrom")
    if lam_air < IAU_AIR_VACUUM_CUTOFF_ANGSTROM:
        return lam_air
    lam_vac = lam_air
    for _ in range(_AIR_TO_VAC_MAX_ITER):
        next_vac = lam_air * refractive_index_standard_air(lam_vac)
        if abs(next_vac - lam_vac) <= _AIR_TO_VAC_TOL_ANGSTROM:
            return next_vac
        lam_vac = next_vac
    return lam_vac


def observed_wavelength_angstrom(
    lambda_rest_angstrom: float,
    redshift: float,
) -> float:
    """Compute the observed-frame wavelength :math:`\\lambda_{\\mathrm{obs}} = \\lambda_{\\mathrm{rest}}(1 + z)`.

    Parameters
    ----------
    lambda_rest_angstrom : float
        Rest-frame wavelength in Angstrom (> 0).
    redshift : float
        Cosmological redshift :math:`z \\ge 0`.

    Returns
    -------
    float
        Observed-frame wavelength in Angstrom.
    """
    lam_rest = _validate_positive_float(lambda_rest_angstrom, "lambda_rest_angstrom")
    z_val = _validate_nonnegative_float(redshift, "redshift")
    return lam_rest * (1.0 + z_val)


def redshift_from_wavelengths(
    lambda_obs_angstrom: float,
    lambda_rest_angstrom: float,
) -> float:
    """Compute spectroscopic redshift :math:`z = \\lambda_{\\mathrm{obs}} / \\lambda_{\\mathrm{rest}} - 1`.

    Exact inverse of :func:`observed_wavelength_angstrom` for all
    :math:`z \\ge 0` (also supports small blueshifts with
    :math:`\\lambda_{\\mathrm{obs}} > 0`).

    Parameters
    ----------
    lambda_obs_angstrom : float
        Observed-frame wavelength in Angstrom (> 0).
    lambda_rest_angstrom : float
        Rest-frame wavelength in Angstrom (> 0).

    Returns
    -------
    float
        Spectroscopic redshift :math:`z`.
    """
    lam_obs = _validate_positive_float(lambda_obs_angstrom, "lambda_obs_angstrom")
    lam_rest = _validate_positive_float(lambda_rest_angstrom, "lambda_rest_angstrom")
    return (lam_obs / lam_rest) - 1.0


def natural_lorentzian_fwhm_kms(
    lambda_vac_angstrom: float,
    gamma_s: float,
) -> float:
    """Compute the natural radiative-damping Lorentzian FWHM in :math:`\\mathrm{km\\,s^{-1}}`.

    From the Lorentzian frequency profile with damping rate :math:`\\gamma`
    (Draine 2011, Eq. 6.32), the frequency FWHM is
    :math:`\\Delta \\nu_{\\mathrm{FWHM}} = \\gamma / (2\\pi)`, which converts
    to velocity via :math:`\\Delta v = c \\Delta \\nu / \\nu_0 = \\gamma \\lambda_0 / (2\\pi)`:

    .. math::

        \\Delta v_{\\mathrm{nat}} = \\frac{\\gamma \\lambda_0}{2 \\pi}

    Parameters
    ----------
    lambda_vac_angstrom : float
        Rest-frame vacuum wavelength :math:`\\lambda_0` in Angstrom (> 0).
    gamma_s : float
        Radiative damping constant :math:`\\gamma` in :math:`\\mathrm{s}^{-1}` (> 0).

    Returns
    -------
    float
        Natural Lorentzian FWHM :math:`\\Delta v_{\\mathrm{nat}}` in
        :math:`\\mathrm{km\\,s^{-1}}`.
    """
    lam_val = _validate_positive_float(lambda_vac_angstrom, "lambda_vac_angstrom")
    gamma_val = _validate_positive_float(gamma_s, "gamma_s")
    return gamma_val * (lam_val * ANGSTROM_TO_KM) / (2.0 * math.pi)
