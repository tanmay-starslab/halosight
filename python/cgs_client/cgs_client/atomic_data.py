"""Morton (2003) CGM atomic line database & thermal/non-thermal Doppler broadening.

Pure-Python, zero-dependency atomic transition catalog and line-width
diagnostics cross-checked against HaloSight's Rust core
(``crates/cgs-core/src/voigt_fit.rs``, ``ionization.rs``, and
``kinematics.rs``):

- :class:`AtomicTransition` and :data:`ATOMIC_TRANSITIONS`: canonical UV, EUV,
  and X-ray resonance transitions for the 16 CGM ions (H I, O I, Mg II, Fe II,
  Si II, C II, Si III, C III, Si IV, C IV, N V, O VI, Ne VIII, O VII, O VIII,
  and Fe XVII) with Morton (2003, ApJS, 149, 205), Verner, Verner & Ferland
  (1996, ADNDT, 64, 1), and NIST ASD constants.
- :func:`get_transition` and :func:`list_transitions`: case- and
  separator-insensitive lookup by transition name, wavelength tag, or ion.
- :func:`thermal_doppler_b_kms`: thermal Doppler parameter
  :math:`b_{\\mathrm{th}} = \\sqrt{2 k_B T / m}`.
- :func:`decompose_doppler_b_kms`: quadrature thermal/non-thermal
  decomposition :math:`b_{\\mathrm{tot}}^2 = b_{\\mathrm{th}}^2 + b_{\\mathrm{nt}}^2`.
- :func:`two_ion_temperature_and_turbulence`: exact two-ion kinetic
  temperature :math:`T` and non-thermal turbulence :math:`b_{\\mathrm{nt}}`
  for velocity-aligned absorption components (e.g., H I + O VI or H I + C IV).
- :func:`doublet_saturation_diagnostic`: equivalent-width doublet ratio
  classification (optically thin, partially saturated, or saturated).
"""

from __future__ import annotations

import math
import numbers
from dataclasses import dataclass
from typing import Any, Final, Literal

__all__ = [
    "ATOMIC_MASS_UNIT_KG",
    "ATOMIC_TRANSITIONS",
    "AtomicTransition",
    "BOLTZMANN_CONSTANT_J_PER_K",
    "DoubletRegime",
    "DoubletSaturationDiagnostic",
    "TWO_KB_OVER_U_KMS2_PER_K",
    "decompose_doppler_b_kms",
    "doublet_saturation_diagnostic",
    "get_transition",
    "list_transitions",
    "thermal_doppler_b_kms",
    "two_ion_temperature_and_turbulence",
]

#: Exact SI Boltzmann constant :math:`k_B` [J K^-1] (CODATA 2018).
BOLTZMANN_CONSTANT_J_PER_K: Final[float] = 1.380649e-23

#: Unified atomic mass unit :math:`u` [kg] (CODATA 2018).
ATOMIC_MASS_UNIT_KG: Final[float] = 1.66053906660e-27

#: Thermal broadening prefactor :math:`2 k_B / u` in [km^2 s^-2 K^-1].
#: Matches ``crates/cgs-core/src/kinematics.rs::TWO_KB_OVER_MP_KMS2_PER_K``.
TWO_KB_OVER_U_KMS2_PER_K: Final[float] = (
    2.0 * BOLTZMANN_CONSTANT_J_PER_K / ATOMIC_MASS_UNIT_KG
) * 1.0e-6

_MORTON_2003: Final[str] = "Morton (2003, ApJS, 149, 205)"
_VERNER_1996: Final[str] = "Verner, Verner & Ferland (1996, ADNDT, 64, 1)"
_VERNER_CASHMAN: Final[str] = (
    "Verner, Verner & Ferland (1996, ADNDT, 64, 1); Cashman et al. (2017, ApJS, 230, 8)"
)
_NIST_ASD: Final[str] = "NIST ASD"

DoubletRegime = Literal["optically_thin", "partially_saturated", "saturated"]


@dataclass(frozen=True)
class AtomicTransition:
    """Atomic parameters for a single CGM resonance absorption transition.

    Attributes:
        name: Canonical HaloSight transition identifier (e.g. ``"OVI_1032"``).
        ion: Spectroscopic ion label (e.g. ``"O VI"``).
        lambda_rest_a: Rest-frame vacuum wavelength [Angstrom].
        f_osc: Dimensionless absorption oscillator strength :math:`f`.
        gamma_s: Radiative damping constant :math:`\\Gamma` [s^-1].
        atomic_mass_amu: Standard atomic mass of the element [u / amu].
        reference: Primary bibliographic source for the atomic constants.
    """

    name: str
    ion: str
    lambda_rest_a: float
    f_osc: float
    gamma_s: float
    atomic_mass_amu: float
    reference: str


@dataclass(frozen=True)
class DoubletSaturationDiagnostic:
    """Curve-of-growth saturation diagnostic from a resonance doublet EW ratio.

    Attributes:
        doublet_ratio: Observed equivalent-width ratio :math:`W_{\\mathrm{strong}} / W_{\\mathrm{weak}}`.
        f_ratio: Expected optically thin oscillator-strength ratio (typically ~2.0).
        regime: One of ``"optically_thin"``, ``"partially_saturated"``, or ``"saturated"``.
        is_saturated: ``False`` for ``"optically_thin"``; ``True`` otherwise.
        saturation_fraction: Normalized saturation index in ``[0.0, 1.0]`` where
            ``0.0`` corresponds to :math:`R \\ge f_{\\mathrm{ratio}}` and ``1.0``
            corresponds to :math:`R \\le 1.0`.
    """

    doublet_ratio: float
    f_ratio: float
    regime: DoubletRegime
    is_saturated: bool
    saturation_fraction: float


#: Canonical CGM resonance transitions covering all 16 HaloSight core ions.
#: Wavelengths, oscillator strengths, damping constants, and atomic masses are
#: cross-checked against ``crates/cgs-core/src/voigt_fit.rs::LINE_ID_CATALOG``
#: and ``crates/cgs-core/src/ionization.rs::ION_SPECS``.
ATOMIC_TRANSITIONS: Final[tuple[AtomicTransition, ...]] = (
    # --- H I (Lyman series) ---
    AtomicTransition(
        name="HI_1216",
        ion="H I",
        lambda_rest_a=1215.6701,
        f_osc=0.4164,
        gamma_s=6.265e8,
        atomic_mass_amu=1.00794,
        reference=_MORTON_2003,
    ),
    AtomicTransition(
        name="HI_1026",
        ion="H I",
        lambda_rest_a=1025.7223,
        f_osc=0.07912,
        gamma_s=1.897e8,
        atomic_mass_amu=1.00794,
        reference=_MORTON_2003,
    ),
    # --- O I ---
    AtomicTransition(
        name="OI_1302",
        ion="O I",
        lambda_rest_a=1302.1685,
        f_osc=0.0480,
        gamma_s=5.65e8,
        atomic_mass_amu=15.9994,
        reference=_MORTON_2003,
    ),
    # --- Mg II doublet ---
    AtomicTransition(
        name="MgII_2796",
        ion="Mg II",
        lambda_rest_a=2796.3543,
        f_osc=0.6155,
        gamma_s=2.625e8,
        atomic_mass_amu=24.305,
        reference=_MORTON_2003,
    ),
    AtomicTransition(
        name="MgII_2803",
        ion="Mg II",
        lambda_rest_a=2803.5315,
        f_osc=0.3058,
        gamma_s=2.595e8,
        atomic_mass_amu=24.305,
        reference=_MORTON_2003,
    ),
    # --- Fe II multiplet ---
    AtomicTransition(
        name="FeII_2600",
        ion="Fe II",
        lambda_rest_a=2600.1729,
        f_osc=0.2394,
        gamma_s=2.70e8,
        atomic_mass_amu=55.845,
        reference=_MORTON_2003,
    ),
    AtomicTransition(
        name="FeII_2383",
        ion="Fe II",
        lambda_rest_a=2382.7652,
        f_osc=0.320,
        gamma_s=3.13e8,
        atomic_mass_amu=55.845,
        reference=_MORTON_2003,
    ),
    AtomicTransition(
        name="FeII_2344",
        ion="Fe II",
        lambda_rest_a=2344.2139,
        f_osc=0.114,
        gamma_s=2.68e8,
        atomic_mass_amu=55.845,
        reference=_MORTON_2003,
    ),
    AtomicTransition(
        name="FeII_2587",
        ion="Fe II",
        lambda_rest_a=2586.6500,
        f_osc=0.0691,
        gamma_s=2.72e8,
        atomic_mass_amu=55.845,
        reference=_MORTON_2003,
    ),
    AtomicTransition(
        name="FeII_1608",
        ion="Fe II",
        lambda_rest_a=1608.4511,
        f_osc=0.0577,
        gamma_s=2.74e8,
        atomic_mass_amu=55.845,
        reference=_MORTON_2003,
    ),
    # --- Si II ---
    AtomicTransition(
        name="SiII_1260",
        ion="Si II",
        lambda_rest_a=1260.4221,
        f_osc=1.180,
        gamma_s=2.95e9,
        atomic_mass_amu=28.0855,
        reference=_MORTON_2003,
    ),
    AtomicTransition(
        name="SiII_1193",
        ion="Si II",
        lambda_rest_a=1193.2897,
        f_osc=0.582,
        gamma_s=4.08e9,
        atomic_mass_amu=28.0855,
        reference=_MORTON_2003,
    ),
    AtomicTransition(
        name="SiII_1190",
        ion="Si II",
        lambda_rest_a=1190.4158,
        f_osc=0.292,
        gamma_s=4.10e9,
        atomic_mass_amu=28.0855,
        reference=_MORTON_2003,
    ),
    AtomicTransition(
        name="SiII_1527",
        ion="Si II",
        lambda_rest_a=1526.7070,
        f_osc=0.133,
        gamma_s=1.13e9,
        atomic_mass_amu=28.0855,
        reference=_MORTON_2003,
    ),
    AtomicTransition(
        name="SiII_1808",
        ion="Si II",
        lambda_rest_a=1808.0129,
        f_osc=0.00208,
        gamma_s=2.38e6,
        atomic_mass_amu=28.0855,
        reference=_MORTON_2003,
    ),
    # --- C II ---
    AtomicTransition(
        name="CII_1335",
        ion="C II",
        lambda_rest_a=1334.5323,
        f_osc=0.1278,
        gamma_s=2.88e8,
        atomic_mass_amu=12.0107,
        reference=_MORTON_2003,
    ),
    AtomicTransition(
        name="CII_1036",
        ion="C II",
        lambda_rest_a=1036.3367,
        f_osc=0.1180,
        gamma_s=2.20e9,
        atomic_mass_amu=12.0107,
        reference=_MORTON_2003,
    ),
    # --- Si III ---
    AtomicTransition(
        name="SiIII_1206",
        ion="Si III",
        lambda_rest_a=1206.5000,
        f_osc=1.630,
        gamma_s=2.48e9,
        atomic_mass_amu=28.0855,
        reference=_MORTON_2003,
    ),
    # --- C III ---
    AtomicTransition(
        name="CIII_977",
        ion="C III",
        lambda_rest_a=977.0201,
        f_osc=0.7570,
        gamma_s=1.76e9,
        atomic_mass_amu=12.0107,
        reference=_MORTON_2003,
    ),
    # --- Si IV doublet ---
    AtomicTransition(
        name="SiIV_1394",
        ion="Si IV",
        lambda_rest_a=1393.7602,
        f_osc=0.5130,
        gamma_s=8.80e8,
        atomic_mass_amu=28.0855,
        reference=_MORTON_2003,
    ),
    AtomicTransition(
        name="SiIV_1403",
        ion="Si IV",
        lambda_rest_a=1402.7729,
        f_osc=0.2540,
        gamma_s=8.62e8,
        atomic_mass_amu=28.0855,
        reference=_MORTON_2003,
    ),
    # --- C IV doublet ---
    AtomicTransition(
        name="CIV_1548",
        ion="C IV",
        lambda_rest_a=1548.2040,
        f_osc=0.1899,
        gamma_s=2.643e8,
        atomic_mass_amu=12.0107,
        reference=_MORTON_2003,
    ),
    AtomicTransition(
        name="CIV_1551",
        ion="C IV",
        lambda_rest_a=1550.7810,
        f_osc=0.09475,
        gamma_s=2.628e8,
        atomic_mass_amu=12.0107,
        reference=_MORTON_2003,
    ),
    # --- N V doublet ---
    AtomicTransition(
        name="NV_1239",
        ion="N V",
        lambda_rest_a=1238.8210,
        f_osc=0.1560,
        gamma_s=3.40e8,
        atomic_mass_amu=14.0067,
        reference=_MORTON_2003,
    ),
    AtomicTransition(
        name="NV_1243",
        ion="N V",
        lambda_rest_a=1242.8040,
        f_osc=0.07770,
        gamma_s=3.37e8,
        atomic_mass_amu=14.0067,
        reference=_MORTON_2003,
    ),
    # --- O VI doublet ---
    AtomicTransition(
        name="OVI_1032",
        ion="O VI",
        lambda_rest_a=1031.9261,
        f_osc=0.1325,
        gamma_s=4.149e8,
        atomic_mass_amu=15.9994,
        reference=_MORTON_2003,
    ),
    AtomicTransition(
        name="OVI_1038",
        ion="O VI",
        lambda_rest_a=1037.6167,
        f_osc=0.06580,
        gamma_s=4.076e8,
        atomic_mass_amu=15.9994,
        reference=_MORTON_2003,
    ),
    # --- Ne VIII EUV doublet ---
    AtomicTransition(
        name="NeVIII_770",
        ion="Ne VIII",
        lambda_rest_a=770.4090,
        f_osc=0.1030,
        gamma_s=5.79e8,
        atomic_mass_amu=20.1797,
        reference=_VERNER_CASHMAN,
    ),
    AtomicTransition(
        name="NeVIII_780",
        ion="Ne VIII",
        lambda_rest_a=780.3240,
        f_osc=0.05050,
        gamma_s=5.57e8,
        atomic_mass_amu=20.1797,
        reference=_VERNER_CASHMAN,
    ),
    # --- X-ray resonance transitions ---
    AtomicTransition(
        name="OVII_21.6",
        ion="O VII",
        lambda_rest_a=21.6019,
        f_osc=0.6960,
        gamma_s=3.31e12,
        atomic_mass_amu=15.9994,
        reference=_VERNER_1996,
    ),
    AtomicTransition(
        name="OVIII_18.97",
        ion="O VIII",
        lambda_rest_a=18.9689,
        f_osc=0.4160,
        gamma_s=2.57e12,
        atomic_mass_amu=15.9994,
        reference=_VERNER_1996,
    ),
    AtomicTransition(
        name="FeXVII_15.01",
        ion="Fe XVII",
        lambda_rest_a=15.0140,
        f_osc=2.310,
        gamma_s=2.28e13,
        atomic_mass_amu=55.845,
        reference=_NIST_ASD,
    ),
)


def _normalize_key(raw: str) -> str:
    """Normalize a transition or ion identifier by folding case and stripping separators."""
    return "".join(ch for ch in raw.strip().lower() if ch not in {" ", "_", "-"})


def _build_lookup_index() -> dict[str, AtomicTransition]:
    index: dict[str, AtomicTransition] = {}
    by_name: dict[str, AtomicTransition] = {}
    for entry in ATOMIC_TRANSITIONS:
        by_name[entry.name] = entry
        index[_normalize_key(entry.name)] = entry
        # Also allow "<ion> <int_wavelength>" (truncated & rounded) and "<ion> <lambda:.2f>".
        ion_key = _normalize_key(entry.ion)
        index[f"{ion_key}{int(math.floor(entry.lambda_rest_a))}"] = entry
        index[f"{ion_key}{int(round(entry.lambda_rest_a))}"] = entry
        index[f"{ion_key}{entry.lambda_rest_a:.2f}"] = entry
        index[f"{ion_key}{entry.lambda_rest_a:.4f}"] = entry

    # Common shorthand aliases used across CGM spectroscopy literature.
    aliases: dict[str, str] = {
        "lya": "HI_1216",
        "lyalpha": "HI_1216",
        "hilya": "HI_1216",
        "hilyalpha": "HI_1216",
        "lyb": "HI_1026",
        "lybeta": "HI_1026",
        "hilyb": "HI_1026",
        "hilybeta": "HI_1026",
        "siiii1207": "SiIII_1206",
        "ovii21": "OVII_21.6",
        "oviii18": "OVIII_18.97",
        "oviii19": "OVIII_18.97",
    }
    for alias, canonical in aliases.items():
        index[alias] = by_name[canonical]
    return index


_TRANSITION_INDEX: Final[dict[str, AtomicTransition]] = _build_lookup_index()


def _is_bool_like(value: Any) -> bool:
    return isinstance(value, bool) or type(value).__name__ == "bool_"


def _require_finite_float(value: Any, name: str) -> float:
    if _is_bool_like(value) or not isinstance(value, numbers.Real):
        raise ValueError(f"{name} must be a finite number, got {type(value).__name__}")
    out = float(value)
    if not math.isfinite(out):
        raise ValueError(f"{name} must be finite, got {value!r}")
    return out


def _require_positive_float(value: Any, name: str) -> float:
    out = _require_finite_float(value, name)
    if out <= 0.0:
        raise ValueError(f"{name} must be strictly positive, got {value!r}")
    return out


def _require_non_negative_float(value: Any, name: str) -> float:
    out = _require_finite_float(value, name)
    if out < 0.0:
        raise ValueError(f"{name} must be non-negative, got {value!r}")
    return out


def get_transition(name: str) -> AtomicTransition:
    """Look up an :class:`AtomicTransition` by canonical name or common alias.

    Lookup is case- and separator-insensitive and accepts canonical HaloSight
    identifiers (``"OVI_1032"``, ``"CIV_1548"``, ``"HI_1216"``), spaced labels
    (``"O VI 1031.93"``, ``"Mg II 2796"``), and Lyman shorthand (``"LyA"``,
    ``"LyB"``).

    Args:
        name: Transition identifier or alias.

    Returns:
        Matching frozen :class:`AtomicTransition`.

    Raises:
        ValueError: If ``name`` is not a non-empty string.
        KeyError: If no transition matches ``name``.
    """
    if not isinstance(name, str) or not name.strip():
        raise ValueError(f"name must be a non-empty string, got {name!r}")
    key = _normalize_key(name)
    if key in _TRANSITION_INDEX:
        return _TRANSITION_INDEX[key]
    raise KeyError(f"Unknown atomic transition: {name!r}")


def list_transitions(ion: str | None = None) -> tuple[AtomicTransition, ...]:
    """Return all cataloged atomic transitions, optionally filtered by ion.

    Args:
        ion: Optional ion filter (case- and separator-insensitive, e.g.
            ``"O VI"``, ``"OVI"``, ``"C IV"``, ``"HI"``). When ``None``,
            returns all cataloged transitions.

    Returns:
        Tuple of matching :class:`AtomicTransition` entries in catalog order.

    Raises:
        ValueError: If ``ion`` is provided as a non-string or empty string.
    """
    if ion is None:
        return ATOMIC_TRANSITIONS
    if not isinstance(ion, str) or not ion.strip():
        raise ValueError(f"ion must be None or a non-empty string, got {ion!r}")
    ion_key = _normalize_key(ion)
    return tuple(entry for entry in ATOMIC_TRANSITIONS if _normalize_key(entry.ion) == ion_key)


def thermal_doppler_b_kms(temperature_k: float, atomic_mass_amu: float) -> float:
    """Compute the pure thermal Doppler parameter :math:`b_{\\mathrm{th}}` [km/s].

    .. math::
        b_{\\mathrm{th}} = \\sqrt{\\frac{2 k_B T}{m}}

    Args:
        temperature_k: Gas kinetic temperature :math:`T` [K] (must be ``>= 0``).
        atomic_mass_amu: Ion atomic mass :math:`m` [amu] (must be ``> 0``).

    Returns:
        Thermal Doppler parameter :math:`b_{\\mathrm{th}}` [km/s].

    Raises:
        ValueError: If ``temperature_k < 0``, ``atomic_mass_amu <= 0``, or
            either input is non-finite or boolean.
    """
    temp_k = _require_non_negative_float(temperature_k, "temperature_k")
    mass_amu = _require_positive_float(atomic_mass_amu, "atomic_mass_amu")
    return math.sqrt(TWO_KB_OVER_U_KMS2_PER_K * temp_k / mass_amu)


def decompose_doppler_b_kms(
    b_total_kms: float,
    temperature_k: float,
    atomic_mass_amu: float,
) -> tuple[float, float]:
    """Decompose a total Doppler parameter into thermal and non-thermal parts.

    Uses quadrature addition :math:`b_{\\mathrm{tot}}^2 = b_{\\mathrm{th}}^2 + b_{\\mathrm{nt}}^2`.

    Args:
        b_total_kms: Measured total Doppler width :math:`b_{\\mathrm{tot}}` [km/s]
            (must be ``>= 0``).
        temperature_k: Gas kinetic temperature :math:`T` [K] (must be ``>= 0``).
        atomic_mass_amu: Ion atomic mass :math:`m` [amu] (must be ``> 0``).

    Returns:
        Tuple ``(b_thermal_kms, b_nonthermal_kms)`` in km/s.

    Raises:
        ValueError: If inputs are invalid/non-finite or if
            :math:`b_{\\mathrm{tot}} < b_{\\mathrm{th}}` (physically
            inconsistent with the specified kinetic temperature).
    """
    b_tot = _require_non_negative_float(b_total_kms, "b_total_kms")
    b_th = thermal_doppler_b_kms(temperature_k, atomic_mass_amu)
    diff_sq = b_tot * b_tot - b_th * b_th
    tol = 1.0e-12 * max(b_th * b_th, 1.0)
    if diff_sq < -tol:
        raise ValueError(
            f"b_total_kms ({b_tot:.6g} km/s) cannot be smaller than thermal Doppler width "
            f"b_th ({b_th:.6g} km/s) at T={temperature_k!r} K and m={atomic_mass_amu!r} amu"
        )
    b_nt = math.sqrt(max(0.0, diff_sq))
    return (b_th, b_nt)


def two_ion_temperature_and_turbulence(
    b1_kms: float,
    mass1_amu: float,
    b2_kms: float,
    mass2_amu: float,
) -> tuple[float, float]:
    """Solve for kinetic temperature and non-thermal broadening from two aligned ions.

    Solves the exact two-species Doppler-width system for co-spatial gas:

    .. math::
        b_1^2 = \\frac{2 k_B T}{m_1} + b_{\\mathrm{nt}}^2, \\qquad
        b_2^2 = \\frac{2 k_B T}{m_2} + b_{\\mathrm{nt}}^2

    Species may be supplied in either mass order (light first or heavy first).

    Args:
        b1_kms: Total Doppler parameter of species 1 [km/s] (must be ``> 0``).
        mass1_amu: Atomic mass of species 1 [amu] (must be ``> 0``).
        b2_kms: Total Doppler parameter of species 2 [km/s] (must be ``> 0``).
        mass2_amu: Atomic mass of species 2 [amu] (must be ``> 0``).

    Returns:
        Tuple ``(temperature_k, b_nonthermal_kms)`` with :math:`T \\ge 0` [K]
        and :math:`b_{\\mathrm{nt}} \\ge 0` [km/s].

    Raises:
        ValueError: If any input is invalid/non-positive, if the two species
            have degenerate masses, if the heavier ion is broader than the
            lighter ion (:math:`T < 0`), or if the light-to-heavy width ratio
            exceeds :math:`\\sqrt{m_{\\mathrm{heavy}} / m_{\\mathrm{light}}}`
            (:math:`b_{\\mathrm{nt}}^2 < 0`).
    """
    b1 = _require_positive_float(b1_kms, "b1_kms")
    m1 = _require_positive_float(mass1_amu, "mass1_amu")
    b2 = _require_positive_float(b2_kms, "b2_kms")
    m2 = _require_positive_float(mass2_amu, "mass2_amu")

    if abs(m1 - m2) <= 1.0e-9:
        raise ValueError(
            f"Two ions must have distinct atomic masses to separate thermal and non-thermal "
            f"broadening, got mass1_amu={m1!r} and mass2_amu={m2!r}"
        )

    if m1 < m2:
        b_light, m_light = b1, m1
        b_heavy, m_heavy = b2, m2
    else:
        b_light, m_light = b2, m2
        b_heavy, m_heavy = b1, m1

    b_light_sq = b_light * b_light
    b_heavy_sq = b_heavy * b_heavy
    tol = 1.0e-12 * max(b_light_sq, b_heavy_sq, 1.0)

    if b_light_sq + tol < b_heavy_sq:
        raise ValueError(
            f"Heavier ion (m={m_heavy:.6g} amu, b={b_heavy:.6g} km/s) cannot be broader than "
            f"lighter ion (m={m_light:.6g} amu, b={b_light:.6g} km/s) in single-phase gas"
        )

    inv_mass_diff = (1.0 / m_light) - (1.0 / m_heavy)
    temp_k = max(0.0, b_light_sq - b_heavy_sq) / (TWO_KB_OVER_U_KMS2_PER_K * inv_mass_diff)
    b_nt_sq = b_light_sq - (TWO_KB_OVER_U_KMS2_PER_K * temp_k / m_light)

    if b_nt_sq < -tol:
        max_ratio = math.sqrt(m_heavy / m_light)
        raise ValueError(
            f"Non-physical negative b_nt^2: observed b_light/b_heavy = {b_light / b_heavy:.6g} "
            f"exceeds the pure-thermal limit sqrt(m_heavy/m_light) = {max_ratio:.6g}"
        )

    b_nt_kms = math.sqrt(max(0.0, b_nt_sq))
    return (temp_k, b_nt_kms)


def doublet_saturation_diagnostic(
    ew_strong_ma: float,
    ew_weak_ma: float,
    *,
    f_ratio: float = 2.0,
) -> DoubletSaturationDiagnostic:
    """Classify doublet curve-of-growth saturation from rest equivalent widths.

    For a resonance doublet with oscillator-strength ratio :math:`f_{\\mathrm{ratio}}`
    (canonically :math:`\\approx 2.0` for Li-like and Na-like doublets such as
    O VI 1032/1038, C IV 1548/1551, N V 1239/1243, Si IV 1394/1403, and
    Mg II 2796/2803), the observed equivalent-width ratio
    :math:`R = W_{\\mathrm{strong}} / W_{\\mathrm{weak}}` spans:

    - :math:`R \\approx f_{\\mathrm{ratio}}` (``"optically_thin"``)
    - :math:`1 < R < f_{\\mathrm{ratio}}` (``"partially_saturated"``)
    - :math:`R \\approx 1` (``"saturated"``)

    Args:
        ew_strong_ma: Equivalent width of the stronger (higher-:math:`f`)
            doublet member [mA] (must be ``> 0``).
        ew_weak_ma: Equivalent width of the weaker doublet member [mA]
            (must be ``> 0``).
        f_ratio: Expected optically thin oscillator-strength ratio
            :math:`f_{\\mathrm{strong}} / f_{\\mathrm{weak}}` (must be ``> 1``;
            default ``2.0``).

    Returns:
        :class:`DoubletSaturationDiagnostic` with observed ratio, regime label,
        saturation boolean, and normalized saturation fraction.

    Raises:
        ValueError: If ``ew_strong_ma <= 0``, ``ew_weak_ma <= 0``,
            ``f_ratio <= 1.0``, or any argument is non-finite or boolean.
    """
    ew_strong = _require_positive_float(ew_strong_ma, "ew_strong_ma")
    ew_weak = _require_positive_float(ew_weak_ma, "ew_weak_ma")
    expected_ratio = _require_positive_float(f_ratio, "f_ratio")
    if expected_ratio <= 1.0:
        raise ValueError(f"f_ratio must be strictly greater than 1.0, got {f_ratio!r}")

    ratio = ew_strong / ew_weak
    span = expected_ratio - 1.0
    thin_threshold = expected_ratio - 0.1 * span
    saturated_threshold = 1.0 + 0.1 * span

    if ratio >= thin_threshold:
        regime: DoubletRegime = "optically_thin"
        is_saturated = False
    elif ratio <= saturated_threshold:
        regime = "saturated"
        is_saturated = True
    else:
        regime = "partially_saturated"
        is_saturated = True

    raw_sat_frac = (expected_ratio - ratio) / span
    saturation_fraction = min(1.0, max(0.0, raw_sat_frac))

    return DoubletSaturationDiagnostic(
        doublet_ratio=ratio,
        f_ratio=expected_ratio,
        regime=regime,
        is_saturated=is_saturated,
        saturation_fraction=saturation_fraction,
    )
