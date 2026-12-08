"""Pure-Python soft X-ray photoelectric absorption and WHIM/CGM line diagnostics.

Zero-dependency, offline utilities for soft X-ray interstellar and
circumgalactic medium (ISM/CGM) photoelectric absorption using the
Morrison & McCammon (1983) analytic piecewise-polynomial cross-section fit,
optically-thin warm-hot intergalactic medium (WHIM) X-ray absorption-line
column-density diagnostics (O VII, O VIII, C VI, Ne IX), X-ray
energy-wavelength conversions, and optical-extinction to hydrogen-column
conversions.

References
----------
- Morrison, R., & McCammon, D. (1983), ApJ, 270, 119 (Table 2 analytic
  interstellar photoelectric absorption cross sections, 0.03-10 keV).
- Wilms, J., Allen, A., & McCray, R. (2000), ApJ, 542, 914 (updated ISM
  abundances and X-ray photoelectric absorption discussion).
- Verner, D. A., Verner, E. M., & Ferland, G. J. (1996), ADNDT, 64, 1
  (atomic data and oscillator strengths for resonance X-ray transitions).
- Bregman, J. N. (2007), ARA&A, 45, 221 (missing baryons and WHIM X-ray
  absorption-line diagnostics).
- Nicastro, F., et al. (2018), Nature, 558, 406 (observational detection
  of intervening WHIM O VII absorption).
- Bohlin, R. C., Savage, B. D., & Drake, J. F. (1978), ApJ, 224, 132
  (Galactic :math:`N_H / E(B-V) = 5.8 \\times 10^{21}\\,\\mathrm{cm^{-2}\\,mag^{-1}}`).
- Güver, T., & Özel, F. (2009), MNRAS, 400, 2050 (X-ray / optical
  extinction relation :math:`N_H / A_V = 2.21 \\times 10^{21}\\,\\mathrm{cm^{-2}\\,mag^{-1}}`).
"""

from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass
import math
import numbers
from types import MappingProxyType
from typing import Any

__all__ = [
    "CLASSICAL_ELECTRON_RADIUS_CM",
    "HC_KEV_ANGSTROM",
    "MM83_E_MAX_KEV",
    "MM83_E_MIN_KEV",
    "MM83_TABLE2",
    "NH_PER_AV_GUVER09_CM2",
    "NH_PER_EBV_BOHLIN78_CM2",
    "WHIM_XRAY_LINES",
    "MM83Interval",
    "XRayLineSpec",
    "morrison_mccammon83_cross_section_cm2",
    "nh_from_av_cm2",
    "nh_from_optical_ebv_cm2",
    "wavelength_angstrom_to_xray_energy_kev",
    "xray_energy_kev_to_wavelength_angstrom",
    "xray_line_thin_column_cm2",
    "xray_line_thin_ew_milliangstrom",
    "xray_photoelectric_transmission",
]

#: Exact SI 2019 / CODATA conversion constant h * c / (10^3 e * 10^-10 m) [keV * Angstrom].
HC_KEV_ANGSTROM: float = (6.62607015e-34 * 2.99792458e8) / (1.602176634e-19 * 1.0e3 * 1.0e-10)

#: Classical electron radius r_e = e^2 / (m_e c^2) [cm] (CODATA 2022).
CLASSICAL_ELECTRON_RADIUS_CM: float = 2.8179403205e-13

#: Minimum valid rest-frame photon energy [keV] for Morrison & McCammon (1983) Table 2.
MM83_E_MIN_KEV: float = 0.03

#: Maximum valid rest-frame photon energy [keV] for Morrison & McCammon (1983) Table 2.
MM83_E_MAX_KEV: float = 10.0

#: Bohlin, Savage & Drake (1978) Galactic N_H / E(B-V) ratio [cm^-2 mag^-1].
NH_PER_EBV_BOHLIN78_CM2: float = 5.8e21

#: Güver & Özel (2009) Galactic N_H / A_V ratio [cm^-2 mag^-1].
NH_PER_AV_GUVER09_CM2: float = 2.21e21

#: Pre-factor pi * r_e * 10^-5 [mA * cm^2 * A^-2] for optically-thin X-ray EW <-> N_ion.
_XRAY_THIN_PREFACTOR_MA_CM2_PER_A2: float = math.pi * CLASSICAL_ELECTRON_RADIUS_CM * 1.0e-5


@dataclass(frozen=True)
class MM83Interval:
    """Single energy interval of Morrison & McCammon (1983, ApJ, 270, 119, Table 2).

    Attributes
    ----------
    e_min_kev : float
        Lower energy bound of the interval [keV].
    e_max_kev : float
        Upper energy bound of the interval [keV].
    c0 : float
        Constant polynomial coefficient in ``(c0 + c1*E + c2*E^2) * E^-3 * 1e-24 cm^2``.
    c1 : float
        Linear polynomial coefficient.
    c2 : float
        Quadratic polynomial coefficient.
    edge_label : str
        Physical absorption edge (or knot) at ``e_min_kev``.
    """

    e_min_kev: float
    e_max_kev: float
    c0: float
    c1: float
    c2: float
    edge_label: str


@dataclass(frozen=True)
class XRayLineSpec:
    """Atomic parameters for a canonical WHIM/CGM soft X-ray resonance line.

    Attributes
    ----------
    name : str
        Short human-readable transition name (e.g. ``"O VII He-alpha"``).
    ion : str
        Ionic species identifier (e.g. ``"O VII"``).
    transition : str
        Spectroscopic transition label (e.g. ``"He-alpha"``, ``"Ly-alpha"``).
    lambda_rest_angstrom : float
        Rest-frame wavelength [Angstrom].
    energy_rest_kev : float
        Rest-frame photon energy [keV].
    f_osc : float
        Absorption oscillator strength (dimensionless).
    """

    name: str
    ion: str
    transition: str
    lambda_rest_angstrom: float
    energy_rest_kev: float
    f_osc: float


#: All 14 energy intervals and polynomial coefficients from Morrison & McCammon (1983, Table 2).
MM83_TABLE2: tuple[MM83Interval, ...] = (
    MM83Interval(0.030, 0.100, 17.3, 608.1, -2150.0, "low-E bound"),
    MM83Interval(0.100, 0.284, 34.6, 267.9, -476.1, "0.100 keV knot"),
    MM83Interval(0.284, 0.400, 78.1, 18.8, 4.3, "C K-edge"),
    MM83Interval(0.400, 0.532, 71.4, 66.8, -51.4, "N K-edge"),
    MM83Interval(0.532, 0.707, 95.5, 145.8, -61.1, "O K-edge"),
    MM83Interval(0.707, 0.867, 308.9, -380.6, 294.0, "Fe L-edge"),
    MM83Interval(0.867, 1.303, 120.6, 169.3, -47.7, "Ne K-edge"),
    MM83Interval(1.303, 1.840, 141.3, 146.8, -31.5, "Mg K-edge"),
    MM83Interval(1.840, 2.471, 202.7, 104.7, -17.0, "Si K-edge"),
    MM83Interval(2.471, 3.210, 342.7, 18.7, 0.0, "S K-edge"),
    MM83Interval(3.210, 4.038, 352.2, 18.7, 0.0, "Ar K-edge"),
    MM83Interval(4.038, 7.111, 433.9, -2.4, 0.75, "Ca K-edge"),
    MM83Interval(7.111, 8.331, 629.0, 30.9, 0.0, "Fe K-edge"),
    MM83Interval(8.331, 10.000, 701.2, 25.2, 0.0, "Ni K-edge"),
)


#: Read-only catalog of canonical WHIM/CGM soft X-ray resonance absorption lines
#: (Verner, Verner & Ferland 1996; Bregman 2007; Nicastro et al. 2018).
WHIM_XRAY_LINES: Mapping[str, XRayLineSpec] = MappingProxyType(
    {
        "O VII": XRayLineSpec(
            name="O VII He-alpha",
            ion="O VII",
            transition="He-alpha",
            lambda_rest_angstrom=21.602,
            energy_rest_kev=HC_KEV_ANGSTROM / 21.602,
            f_osc=0.696,
        ),
        "O VIII": XRayLineSpec(
            name="O VIII Ly-alpha",
            ion="O VIII",
            transition="Ly-alpha",
            lambda_rest_angstrom=18.969,
            energy_rest_kev=HC_KEV_ANGSTROM / 18.969,
            f_osc=0.416,
        ),
        "C VI": XRayLineSpec(
            name="C VI Ly-alpha",
            ion="C VI",
            transition="Ly-alpha",
            lambda_rest_angstrom=33.736,
            energy_rest_kev=HC_KEV_ANGSTROM / 33.736,
            f_osc=0.416,
        ),
        "Ne IX": XRayLineSpec(
            name="Ne IX He-alpha",
            ion="Ne IX",
            transition="He-alpha",
            lambda_rest_angstrom=13.447,
            energy_rest_kev=HC_KEV_ANGSTROM / 13.447,
            f_osc=0.724,
        ),
    }
)


def _is_bool_like(value: Any) -> bool:
    return isinstance(value, bool) or type(value).__name__ == "bool_"


def _require_finite_float(value: Any, name: str) -> float:
    if _is_bool_like(value) or not isinstance(value, numbers.Real):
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


def xray_energy_kev_to_wavelength_angstrom(energy_kev: float) -> float:
    """Convert X-ray photon energy in keV to wavelength in Angstroms.

    Uses the exact SI 2019 / CODATA relation:

    .. math::

        \\lambda\\,[\\mathrm{\\AA}] = \\frac{h c}{e \\cdot 10^3 \\cdot 10^{-10}\\,\\mathrm{m}}
        \\frac{1}{E\\,[\\mathrm{keV}]} \\approx \\frac{12.398419843320026}{E\\,[\\mathrm{keV}]}

    Parameters
    ----------
    energy_kev : float
        Photon energy [keV]. Must be finite and strictly positive.

    Returns
    -------
    float
        Photon wavelength [Angstrom].

    Raises
    ------
    ValueError
        If ``energy_kev`` is boolean, non-finite, or ``<= 0``, or if the
        conversion overflows.
    """
    e = _validate_positive(energy_kev, "energy_kev")
    result = HC_KEV_ANGSTROM / e
    if not math.isfinite(result):
        raise ValueError(f"xray_energy_kev_to_wavelength_angstrom overflowed for {energy_kev!r}")
    return result


def wavelength_angstrom_to_xray_energy_kev(wavelength_angstrom: float) -> float:
    """Convert X-ray wavelength in Angstroms to photon energy in keV.

    Exact inverse of :func:`xray_energy_kev_to_wavelength_angstrom`:

    .. math::

        E\\,[\\mathrm{keV}] = \\frac{h c}{e \\cdot 10^3 \\cdot 10^{-10}\\,\\mathrm{m}}
        \\frac{1}{\\lambda\\,[\\mathrm{\\AA}]}
        \\approx \\frac{12.398419843320026}{\\lambda\\,[\\mathrm{\\AA}]}

    Parameters
    ----------
    wavelength_angstrom : float
        Photon wavelength [Angstrom]. Must be finite and strictly positive.

    Returns
    -------
    float
        Photon energy [keV].

    Raises
    ------
    ValueError
        If ``wavelength_angstrom`` is boolean, non-finite, or ``<= 0``, or
        if the conversion overflows.
    """
    lam = _validate_positive(wavelength_angstrom, "wavelength_angstrom")
    result = HC_KEV_ANGSTROM / lam
    if not math.isfinite(result):
        raise ValueError(f"wavelength_angstrom_to_xray_energy_kev overflowed for {wavelength_angstrom!r}")
    return result


def morrison_mccammon83_cross_section_cm2(energy_kev: float) -> float:
    """Effective ISM photoelectric absorption cross section per H atom (Morrison & McCammon 1983).

    Evaluates the 14-interval analytic piecewise-polynomial fit from Table 2
    of Morrison & McCammon (1983, ApJ, 270, 119):

    .. math::

        \\sigma(E) = (c_0 + c_1 E + c_2 E^2) \\, E^{-3} \\times 10^{-24}\\,\\mathrm{cm^2}

    valid over ``0.03 <= energy_kev <= 10.0`` keV for solar-abundance
    interstellar gas (see also Wilms, Allen & McCray 2000 for updated ISM
    abundances). Intervals are half-open ``[e_min, e_max)`` for the first
    13 segments and closed ``[8.331, 10.0]`` for the final segment, so an
    exact edge energy receives the post-edge (ionized-shell) cross section.

    Parameters
    ----------
    energy_kev : float
        Rest-frame photon energy [keV], in ``[0.03, 10.0]``.

    Returns
    -------
    float
        Effective photoelectric cross section per hydrogen atom [cm^2].

    Raises
    ------
    ValueError
        If ``energy_kev`` is boolean, non-finite, or outside ``[0.03, 10.0]``.
    """
    e = _require_finite_float(energy_kev, "energy_kev")
    if e < MM83_E_MIN_KEV or e > MM83_E_MAX_KEV:
        raise ValueError(
            f"energy_kev must be within [{MM83_E_MIN_KEV}, {MM83_E_MAX_KEV}] keV "
            f"(Morrison & McCammon 1983 Table 2 domain), got {energy_kev!r}"
        )

    selected = MM83_TABLE2[-1]
    for interval in MM83_TABLE2[:-1]:
        if interval.e_min_kev <= e < interval.e_max_kev:
            selected = interval
            break

    return (selected.c0 + selected.c1 * e + selected.c2 * e * e) * (e**-3) * 1.0e-24


def xray_photoelectric_transmission(
    energy_kev: float,
    n_h_cm2: float,
    *,
    redshift: float = 0.0,
) -> float:
    """Photoelectric X-ray transmission factor through a neutral hydrogen column.

    Evaluates:

    .. math::

        T(E_{\\mathrm{obs}}) = \\exp\\!\\left[-N_H \\, \\sigma\\!\\left(E_{\\mathrm{obs}}(1 + z)\\right)\\right]

    using :func:`morrison_mccammon83_cross_section_cm2` at the rest-frame
    energy :math:`E_{\\mathrm{rest}} = E_{\\mathrm{obs}}(1 + z)`.

    Parameters
    ----------
    energy_kev : float
        Observed-frame photon energy [keV]. Must be finite and strictly
        positive, with ``energy_kev * (1 + redshift)`` inside ``[0.03, 10.0]`` keV.
    n_h_cm2 : float
        Equivalent neutral hydrogen column density :math:`N_H` [cm^-2].
        Must be finite and non-negative.
    redshift : float, optional
        Absorber redshift ``z >= 0`` (default ``0.0``).

    Returns
    -------
    float
        Dimensionless transmission factor in ``[0.0, 1.0]`` (exact ``1.0``
        when ``n_h_cm2 == 0.0``).

    Raises
    ------
    ValueError
        If any input is boolean, non-finite, out of range, or if the
        rest-frame energy lies outside ``[0.03, 10.0]`` keV.
    """
    e_obs = _validate_positive(energy_kev, "energy_kev")
    nh = _validate_non_negative(n_h_cm2, "n_h_cm2")
    z = _validate_non_negative(redshift, "redshift")

    e_rest = e_obs * (1.0 + z)
    if not math.isfinite(e_rest):
        raise ValueError(f"rest-frame energy overflowed for energy_kev={energy_kev!r}, redshift={redshift!r}")
    sigma = morrison_mccammon83_cross_section_cm2(e_rest)
    if nh == 0.0:
        return 1.0
    tau = nh * sigma
    return math.exp(-tau)


def xray_line_thin_column_cm2(
    ew_milliangstrom: float,
    lambda_rest_angstrom: float,
    f_osc: float,
) -> float:
    """Ion column density from an optically-thin X-ray absorption line equivalent width.

    Inverts the linear curve-of-growth relation (Bregman 2007; Nicastro et al. 2018):

    .. math::

        N_{\\mathrm{ion}} = \\frac{m_e c^2}{\\pi e^2}
        \\frac{W_\\lambda}{f \\, \\lambda_0^2}

    converting ``ew_milliangstrom`` (mÅ) and ``lambda_rest_angstrom`` (Å) to
    column density in cm^-2.

    Parameters
    ----------
    ew_milliangstrom : float
        Rest-frame absorption equivalent width [mÅ]. Must be finite and ``>= 0``.
    lambda_rest_angstrom : float
        Rest-frame transition wavelength [Å]. Must be finite and ``> 0``.
    f_osc : float
        Absorption oscillator strength (dimensionless). Must be finite and ``> 0``.

    Returns
    -------
    float
        Optically-thin ion column density :math:`N_{\\mathrm{ion}}` [cm^-2].

    Raises
    ------
    ValueError
        If any argument is boolean, non-finite, or outside its valid domain,
        or if the result overflows.
    """
    ew = _validate_non_negative(ew_milliangstrom, "ew_milliangstrom")
    lam = _validate_positive(lambda_rest_angstrom, "lambda_rest_angstrom")
    f = _validate_positive(f_osc, "f_osc")
    if ew == 0.0:
        return 0.0
    denom = _XRAY_THIN_PREFACTOR_MA_CM2_PER_A2 * f * lam * lam
    if denom == 0.0 or not math.isfinite(denom):
        raise ValueError(
            f"xray_line_thin_column_cm2 invalid denominator for "
            f"lambda_rest_angstrom={lambda_rest_angstrom!r}, f_osc={f_osc!r}"
        )
    result = ew / denom
    if not math.isfinite(result):
        raise ValueError(f"xray_line_thin_column_cm2 overflowed for ew_milliangstrom={ew_milliangstrom!r}")
    return result


def xray_line_thin_ew_milliangstrom(
    n_ion_cm2: float,
    lambda_rest_angstrom: float,
    f_osc: float,
) -> float:
    """Optically-thin X-ray absorption line equivalent width from ion column density.

    Evaluates the linear curve-of-growth relation (Bregman 2007; Nicastro et al. 2018):

    .. math::

        W_\\lambda = \\frac{\\pi e^2}{m_e c^2} N_{\\mathrm{ion}} f \\lambda_0^2

    returning the rest-frame equivalent width in mÅ. For O VII He-alpha
    (``lambda_0 = 21.602 Å``, ``f = 0.696``), ``N(O VII) = 1e15 cm^-2`` yields
    ``W_lambda ≈ 2.88 mÅ``.

    Parameters
    ----------
    n_ion_cm2 : float
        Ion column density :math:`N_{\\mathrm{ion}}` [cm^-2]. Must be finite and ``>= 0``.
    lambda_rest_angstrom : float
        Rest-frame transition wavelength [Å]. Must be finite and ``> 0``.
    f_osc : float
        Absorption oscillator strength (dimensionless). Must be finite and ``> 0``.

    Returns
    -------
    float
        Rest-frame absorption equivalent width [mÅ].

    Raises
    ------
    ValueError
        If any argument is boolean, non-finite, or outside its valid domain,
        or if the result overflows.
    """
    n_ion = _validate_non_negative(n_ion_cm2, "n_ion_cm2")
    lam = _validate_positive(lambda_rest_angstrom, "lambda_rest_angstrom")
    f = _validate_positive(f_osc, "f_osc")
    if n_ion == 0.0:
        return 0.0
    result = _XRAY_THIN_PREFACTOR_MA_CM2_PER_A2 * n_ion * f * lam * lam
    if not math.isfinite(result):
        raise ValueError(f"xray_line_thin_ew_milliangstrom overflowed for n_ion_cm2={n_ion_cm2!r}")
    return result


def nh_from_optical_ebv_cm2(
    ebv_mag: float,
    *,
    ratio_cm2_per_mag: float = NH_PER_EBV_BOHLIN78_CM2,
) -> float:
    """Convert optical color excess :math:`E(B-V)` to hydrogen column density :math:`N_H`.

    Defaults to the Bohlin, Savage & Drake (1978, ApJ, 224, 132) Galactic
    gas-to-reddening ratio :math:`N_H / E(B-V) = 5.8 \\times 10^{21}\\,\\mathrm{cm^{-2}\\,mag^{-1}}`.

    Parameters
    ----------
    ebv_mag : float
        Optical color excess :math:`E(B-V)` [mag]. Must be finite and ``>= 0``.
    ratio_cm2_per_mag : float, optional
        Gas-to-reddening ratio :math:`N_H / E(B-V)` [cm^-2 mag^-1].
        Defaults to ``5.8e21``. Must be finite and ``> 0``.

    Returns
    -------
    float
        Equivalent hydrogen column density :math:`N_H` [cm^-2].

    Raises
    ------
    ValueError
        If ``ebv_mag`` or ``ratio_cm2_per_mag`` is boolean, non-finite, or
        out of range, or if the product overflows.
    """
    ebv = _validate_non_negative(ebv_mag, "ebv_mag")
    ratio = _validate_positive(ratio_cm2_per_mag, "ratio_cm2_per_mag")
    result = ebv * ratio
    if not math.isfinite(result):
        raise ValueError(f"nh_from_optical_ebv_cm2 overflowed for ebv_mag={ebv_mag!r}")
    return result


def nh_from_av_cm2(
    av_mag: float,
    *,
    ratio_cm2_per_mag: float = NH_PER_AV_GUVER09_CM2,
) -> float:
    """Convert V-band extinction :math:`A_V` to hydrogen column density :math:`N_H`.

    Defaults to the Güver & Özel (2009, MNRAS, 400, 2050) Galactic X-ray
    absorption to optical extinction calibration:
    :math:`N_H / A_V = 2.21 \\times 10^{21}\\,\\mathrm{cm^{-2}\\,mag^{-1}}`.

    Parameters
    ----------
    av_mag : float
        V-band optical extinction :math:`A_V` [mag]. Must be finite and ``>= 0``.
    ratio_cm2_per_mag : float, optional
        Gas-to-extinction ratio :math:`N_H / A_V` [cm^-2 mag^-1].
        Defaults to ``2.21e21``. Must be finite and ``> 0``.

    Returns
    -------
    float
        Equivalent hydrogen column density :math:`N_H` [cm^-2].

    Raises
    ------
    ValueError
        If ``av_mag`` or ``ratio_cm2_per_mag`` is boolean, non-finite, or
        out of range, or if the product overflows.
    """
    av = _validate_non_negative(av_mag, "av_mag")
    ratio = _validate_positive(ratio_cm2_per_mag, "ratio_cm2_per_mag")
    result = av * ratio
    if not math.isfinite(result):
        raise ValueError(f"nh_from_av_cm2 overflowed for av_mag={av_mag!r}")
    return result
