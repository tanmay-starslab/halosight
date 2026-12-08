"""Pure-Python X-ray CGM/ICM photoelectric absorption & He-like triplet diagnostics.

Zero-dependency, offline utilities for X-ray wavelength/energy conversions,
Morrison & McCammon (1983) interstellar photoelectric absorption cross sections
and transmission, Gabriel & Jordan (1969) He-like triplet plasma diagnostics
(:math:`G` and :math:`R` line ratios for O VII, Ne IX, Mg XI, etc.), and
isotropic X-ray band luminosities.

All physical constants follow CODATA 2018 / SI 2019 exact CGS values and
IAU 2012/2015 astronomical length definitions.

References
----------
- Morrison, R., & McCammon, D. (1983), ApJ, 270, 119, Table 2
  (interstellar photoelectric absorption cross section per H atom,
  0.03–10.0 keV).
- Gabriel, A. H., & Jordan, C. (1969), MNRAS, 145, 241
  (He-like triplet :math:`G = (f + i)/r` and :math:`R = f/i` diagnostics).
- Porquet, D., & Dubau, J. (2000), A&AS, 143, 495
  (photoionized vs. collisionally ionized He-like X-ray plasma diagnostics).
"""

from __future__ import annotations

import math
import numbers
from typing import Any

__all__ = [
    "AU_CM",
    "HC_KEV_ANGSTROM",
    "MM83_ENERGY_MAX_KEV",
    "MM83_ENERGY_MIN_KEV",
    "MM83_TABLE2_COEFFICIENTS",
    "MPC_CM",
    "O_VII_TRIPLET_WAVELENGTHS_A",
    "PC_CM",
    "energy_kev_to_wavelength_a",
    "he_like_triplet_g_r_ratios",
    "k_band_luminosity_erg_s",
    "morrison_mccammon83_sigma_cm2",
    "wavelength_a_to_energy_kev",
    "xray_photoelectric_transmission",
]

#: Photon energy-wavelength conversion constant hc [keV Angstrom] (CODATA 2018).
HC_KEV_ANGSTROM: float = 12.3984198433

#: Exact astronomical unit [cm] (IAU 2012 Resolution B2).
AU_CM: float = 1.495_978_707e13

#: Parsec [cm] defined as (648000 / pi) au (IAU 2015 Resolution B2).
PC_CM: float = (648_000.0 / math.pi) * AU_CM

#: Megaparsec [cm] (10^6 pc).
MPC_CM: float = 1.0e6 * PC_CM

#: Minimum valid photon energy [keV] for Morrison & McCammon (1983) Table 2.
MM83_ENERGY_MIN_KEV: float = 0.030

#: Maximum valid photon energy [keV] for Morrison & McCammon (1983) Table 2.
MM83_ENERGY_MAX_KEV: float = 10.000

#: Rest wavelengths [Angstrom] of the O VII He-like triplet (r, i, f).
O_VII_TRIPLET_WAVELENGTHS_A: tuple[float, float, float] = (21.602, 21.804, 22.098)

#: Morrison & McCammon (1983, ApJ, 270, 119, Table 2) piecewise analytic
#: coefficients ``(e_min_kev, e_max_kev, c0, c1, c2)`` such that
#: ``sigma(E) = (c0 + c1 * E + c2 * E^2) * E^-3 * 1e-24 cm^2``.
MM83_TABLE2_COEFFICIENTS: tuple[tuple[float, float, float, float, float], ...] = (
    (0.030, 0.100, 17.3, 608.1, -2150.0),
    (0.100, 0.284, 34.6, 267.9, -476.1),
    (0.284, 0.400, 78.1, 18.8, 4.3),
    (0.400, 0.532, 71.4, 66.8, -51.4),
    (0.532, 0.707, 95.5, 145.8, -61.1),
    (0.707, 0.867, 308.9, -380.6, 294.0),
    (0.867, 1.303, 120.6, 169.3, -47.7),
    (1.303, 1.840, 141.3, 146.8, -31.5),
    (1.840, 2.471, 202.7, 104.7, -17.0),
    (2.471, 3.210, 342.7, 18.7, 0.0),
    (3.210, 4.038, 352.2, 18.7, 0.0),
    (4.038, 7.111, 433.9, -2.4, 0.75),
    (7.111, 8.331, 629.0, 30.9, 0.0),
    (8.331, 10.000, 701.2, 25.2, 0.0),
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


def energy_kev_to_wavelength_a(energy_kev: float) -> float:
    """Convert X-ray photon energy in keV to wavelength in Angstroms.

    Uses the CODATA 2018 relation

    .. math::
        \\lambda\\,[\\text{\\AA}] = \\frac{h c}{E\\,[\\mathrm{keV}]}
        = \\frac{12.3984198433}{E\\,[\\mathrm{keV}]}.

    Parameters
    ----------
    energy_kev : float
        Photon energy in keV (:math:`> 0`).

    Returns
    -------
    float
        Photon wavelength in Angstroms (:math:`> 0`).
    """
    e_kev = _validate_positive(energy_kev, "energy_kev")
    return HC_KEV_ANGSTROM / e_kev


def wavelength_a_to_energy_kev(wavelength_a: float) -> float:
    """Convert X-ray photon wavelength in Angstroms to energy in keV.

    Uses the CODATA 2018 relation

    .. math::
        E\\,[\\mathrm{keV}] = \\frac{h c}{\\lambda\\,[\\text{\\AA}]}
        = \\frac{12.3984198433}{\\lambda\\,[\\text{\\AA}]}.

    Parameters
    ----------
    wavelength_a : float
        Photon wavelength in Angstroms (:math:`> 0`).

    Returns
    -------
    float
        Photon energy in keV (:math:`> 0`).
    """
    lam_a = _validate_positive(wavelength_a, "wavelength_a")
    return HC_KEV_ANGSTROM / lam_a


def morrison_mccammon83_sigma_cm2(energy_kev: float) -> float:
    """Interstellar photoelectric absorption cross section per H atom.

    Evaluates the piecewise analytic fit of Morrison & McCammon (1983, ApJ,
    270, 119, Table 2) for solar-abundance cosmic gas across
    :math:`E \\in [0.03, 10.0]\\,\\mathrm{keV}`:

    .. math::
        \\sigma(E) = (c_0 + c_1 E + c_2 E^2)\\,E^{-3} \\times 10^{-24}\\,\\mathrm{cm^2},

    capturing the C K (0.284 keV), N K (0.400 keV), O K (0.532 keV),
    Fe L (0.707 keV), Ne K (0.867 keV), Mg K (1.303 keV), Si K (1.840 keV),
    S K (2.471 keV), Ar K (3.210 keV), Ca K (4.038 keV), Fe K (7.111 keV),
    and Ni K (8.331 keV) absorption edges.

    At an exact interior edge energy :math:`E_{\\mathrm{edge}}`, the upper
    (post-edge) interval is evaluated.

    Parameters
    ----------
    energy_kev : float
        Photon energy in keV, restricted to ``[0.03, 10.0]``.

    Returns
    -------
    float
        Effective photoelectric absorption cross section per hydrogen atom in
        :math:`\\mathrm{cm^2}`.
    """
    e_kev = _validate_positive(energy_kev, "energy_kev")
    if e_kev < MM83_ENERGY_MIN_KEV or e_kev > MM83_ENERGY_MAX_KEV:
        raise ValueError(
            f"energy_kev must be within [{MM83_ENERGY_MIN_KEV}, {MM83_ENERGY_MAX_KEV}] keV, "
            f"got {energy_kev!r}"
        )

    c0 = 0.0
    c1 = 0.0
    c2 = 0.0
    for idx, (e_min, e_max, coeff0, coeff1, coeff2) in enumerate(MM83_TABLE2_COEFFICIENTS):
        is_last = idx == len(MM83_TABLE2_COEFFICIENTS) - 1
        if (e_min <= e_kev < e_max) or (is_last and e_min <= e_kev <= e_max):
            c0, c1, c2 = coeff0, coeff1, coeff2
            break

    poly = c0 + (c1 + c2 * e_kev) * e_kev
    return (poly / math.pow(e_kev, 3.0)) * 1.0e-24


def xray_photoelectric_transmission(energy_kev: float, nh_cm2: float) -> float:
    """Interstellar X-ray photoelectric transmission factor :math:`T(E)`.

    Computes

    .. math::
        T(E) = \\exp\\!\\left[-N_{\\mathrm{H}}\\,\\sigma_{\\mathrm{MM83}}(E)\\right],

    where :math:`\\sigma_{\\mathrm{MM83}}(E)` is the Morrison & McCammon (1983)
    effective cross section per hydrogen atom.

    Parameters
    ----------
    energy_kev : float
        Photon energy in keV, restricted to ``[0.03, 10.0]``.
    nh_cm2 : float
        Equivalent neutral hydrogen column density :math:`N_{\\mathrm{H}}` in
        :math:`\\mathrm{cm^{-2}}` (:math:`\\ge 0`).

    Returns
    -------
    float
        Dimensionless transmission factor :math:`T(E) \\in (0, 1]` (exact
        ``1.0`` for ``nh_cm2 == 0``; may underflow to ``0.0`` in IEEE-754
        float64 only at extreme optical depths :math:`\\tau \\gtrsim 745`).
    """
    sigma_cm2 = morrison_mccammon83_sigma_cm2(energy_kev)
    nh = _validate_non_negative(nh_cm2, "nh_cm2")
    if nh == 0.0:
        return 1.0
    return math.exp(-nh * sigma_cm2)


def he_like_triplet_g_r_ratios(
    flux_r: float,
    flux_i: float,
    flux_f: float,
) -> tuple[float, float]:
    """Gabriel & Jordan (1969) He-like triplet :math:`G` and :math:`R` ratios.

    Computes the canonical He-like X-ray emission-line diagnostics (applicable
    to O VII 21.60/21.80/22.10 Å, Ne IX, Mg XI, Si XIII, etc.):

    .. math::
        G = \\frac{f + i}{r}, \\qquad R = \\frac{f}{i},

    where :math:`r` is the resonance line (:math:`1s^2\\,{}^1S_0 - 1s2p\\,{}^1P_1`),
    :math:`i` is the intercombination line (:math:`1s^2\\,{}^1S_0 - 1s2p\\,{}^3P_{1,2}`),
    and :math:`f` is the forbidden line (:math:`1s^2\\,{}^1S_0 - 1s2s\\,{}^3S_1`).
    In astrophysical plasmas, :math:`G \\sim 1` indicates collisional ionization
    equilibrium (CIE) whereas :math:`G > 4` signals a photoionized plasma;
    :math:`R` decreases with increasing electron density :math:`n_e` above the
    critical density :math:`n_c`.

    Parameters
    ----------
    flux_r : float
        Resonance line flux :math:`r` (:math:`> 0`).
    flux_i : float
        Intercombination line flux :math:`i` (:math:`> 0`).
    flux_f : float
        Forbidden line flux :math:`f` (:math:`\\ge 0`).

    Returns
    -------
    tuple[float, float]
        ``(g_ratio, r_ratio)`` where ``g_ratio = (f + i) / r`` and
        ``r_ratio = f / i``.
    """
    r_val = _validate_positive(flux_r, "flux_r")
    i_val = _validate_positive(flux_i, "flux_i")
    f_val = _validate_non_negative(flux_f, "flux_f")
    return ((f_val + i_val) / r_val, f_val / i_val)


def k_band_luminosity_erg_s(
    flux_erg_s_cm2: float,
    luminosity_distance_mpc: float,
) -> float:
    """Isotropic X-ray band luminosity :math:`L_X` from flux and luminosity distance.

    Computes

    .. math::
        L_X = 4 \\pi d_L^2 F_X,

    converting :math:`d_L` from Mpc to cm via the exact IAU 2012/2015 parsec
    definition.

    Parameters
    ----------
    flux_erg_s_cm2 : float
        Observed (or absorption-corrected / K-corrected) X-ray band flux
        :math:`F_X` in :math:`\\mathrm{erg\\,s^{-1}\\,cm^{-2}}` (:math:`\\ge 0`).
    luminosity_distance_mpc : float
        Cosmological luminosity distance :math:`d_L` in Mpc (:math:`\\ge 0`).

    Returns
    -------
    float
        Isotropic X-ray luminosity :math:`L_X` in :math:`\\mathrm{erg\\,s^{-1}}`
        (:math:`\\ge 0`).
    """
    flux = _validate_non_negative(flux_erg_s_cm2, "flux_erg_s_cm2")
    d_l_mpc = _validate_non_negative(luminosity_distance_mpc, "luminosity_distance_mpc")
    if flux == 0.0 or d_l_mpc == 0.0:
        return 0.0
    d_l_cm = d_l_mpc * MPC_CM
    return 4.0 * math.pi * math.pow(d_l_cm, 2.0) * flux
