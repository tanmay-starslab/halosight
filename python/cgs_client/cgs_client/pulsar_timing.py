"""Pure-Python pulsar/magnetar spin-down and radio dispersion-delay utilities for HaloSight.

Zero-dependency, offline utilities implementing canonical pulsar rotational
spin-down diagnostics and cold-plasma interstellar dispersion relations from
Lorimer & Kramer (2004, *Handbook of Pulsar Astronomy*) without requiring
``astropy`` or ``scipy``:

- **Characteristic spin-down age** (Lorimer & Kramer 2004, Eq. 3.12):
  :math:`\\tau_c = \\frac{P}{(n - 1)\\dot{P}}` in Julian years (default
  magnetic-dipole braking index :math:`n = 3`, giving :math:`\\tau_c = P / (2\\dot{P})`).
- **Inferred surface dipole magnetic field** (Lorimer & Kramer 2004, Eq. 3.15):
  :math:`B_{\\mathrm{surf}} = 3.2 \\times 10^{19} \\sqrt{P \\dot{P}}\\,\\mathrm{G}`
  (for canonical neutron-star radius :math:`R = 10\\,\\mathrm{km}` and moment of
  inertia :math:`I = 10^{45}\\,\\mathrm{g\\,cm}^2`).
- **Rotational spin-down luminosity** (Lorimer & Kramer 2004, Eq. 3.5):
  :math:`\\dot{E} = 4\\pi^2 I \\dot{P} / P^3` in :math:`\\mathrm{erg\\,s}^{-1}`.
- **Light-cylinder radius** (Lorimer & Kramer 2004, Eq. 3.2):
  :math:`R_{\\mathrm{LC}} = c P / (2\\pi)` in km.
- **Cold-plasma radio dispersion delay** (Lorimer & Kramer 2004, Eq. 4.7):
  :math:`\\Delta t = 4.148808\\,\\mathrm{ms} \\cdot \\mathrm{DM} \\cdot (\\nu_{\\mathrm{low}}^{-2} - \\nu_{\\mathrm{high}}^{-2})`
  in ms, with frequencies in GHz and DM in :math:`\\mathrm{pc\\,cm}^{-3}`.
- **Intra-channel dispersive smearing** (Lorimer & Kramer 2004, Eq. 4.11):
  :math:`\\Delta t_{\\mathrm{DM}} \\approx 8.3 \\times 10^{-3}\\,\\mathrm{ms} \\cdot \\mathrm{DM} \\cdot \\Delta\\nu_{\\mathrm{MHz}} / \\nu_{\\mathrm{GHz}}^3`
  in ms.

References
----------
- Lorimer, D. R., & Kramer, M. (2004), *Handbook of Pulsar Astronomy*,
  Cambridge University Press.
- Kulkarni, S. R. (2020), arXiv:2007.02886 (dispersion constant convention).
"""

from __future__ import annotations

import math
import numbers
from typing import Any

__all__ = [
    "C_KM_S",
    "DEFAULT_BRAKING_INDEX",
    "DEFAULT_MOMENT_OF_INERTIA_CGS",
    "DIPOLE_B_SURF_COEFF_G",
    "DISPERSION_CONSTANT_MS_GHZ2",
    "DM_SMEARING_COEFF_MS",
    "JULIAN_YEAR_S",
    "characteristic_age_yr",
    "dispersion_delay_ms",
    "dm_channel_smearing_ms",
    "light_cylinder_radius_km",
    "spindown_luminosity_erg_s",
    "surface_magnetic_field_gauss",
]

#: Exact speed of light in vacuum [km s^-1] (SI 2019 / CODATA 2018).
C_KM_S: float = 299_792.458

#: Exact Julian year [s] (365.25 * 86400 s, IAU), matching ``cgs_client.units.JULIAN_YEAR_S``.
JULIAN_YEAR_S: float = 31_557_600.0

#: Default pulsar braking index for vacuum magnetic dipole radiation (:math:`n = 3`).
DEFAULT_BRAKING_INDEX: float = 3.0

#: Canonical neutron-star moment of inertia [g cm^2] (:math:`10^{45}\\,\\mathrm{g\\,cm}^2`).
DEFAULT_MOMENT_OF_INERTIA_CGS: float = 1.0e45

#: Canonical surface dipole magnetic field prefactor [G s^-1/2]
#: (Lorimer & Kramer 2004, Eq. 3.15).
DIPOLE_B_SURF_COEFF_G: float = 3.2e19

#: Cold-plasma radio dispersion constant :math:`\\mathcal{D}` [ms GHz^2 pc^-1 cm^3]
#: (Lorimer & Kramer 2004, Eq. 4.7; :math:`4.148808 \\times 10^3\\,\\mathrm{MHz}^2\\,\\mathrm{pc}^{-1}\\,\\mathrm{cm}^3\\,\\mathrm{s}`).
DISPERSION_CONSTANT_MS_GHZ2: float = 4.148_808

#: Intra-channel dispersive smearing coefficient [ms GHz^3 MHz^-1 pc^-1 cm^3]
#: (Lorimer & Kramer 2004, Eq. 4.11; :math:`8.3\\,\\mu\\mathrm{s} = 8.3 \\times 10^{-3}\\,\\mathrm{ms}`).
DM_SMEARING_COEFF_MS: float = 8.3e-3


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


# ---------------------------------------------------------------------------
# Pulsar & magnetar rotational spin-down diagnostics (Lorimer & Kramer 2004)
# ---------------------------------------------------------------------------


def characteristic_age_yr(
    period_s: float,
    pdot_s_s: float,
    *,
    braking_index: float = DEFAULT_BRAKING_INDEX,
) -> float:
    """Characteristic spin-down age :math:`\\tau_c = P / ((n - 1)\\dot{P})` in Julian years.

    For magnetic-dipole braking (:math:`n = 3`, default), this reduces to the
    canonical pulsar characteristic age :math:`\\tau_c = P / (2\\dot{P})`
    (Lorimer & Kramer 2004, Eq. 3.12).

    Parameters
    ----------
    period_s:
        Spin period :math:`P > 0` [s].
    pdot_s_s:
        Spin period time derivative :math:`\\dot{P} > 0` [s s^-1] (dimensionless).
    braking_index:
        Spin-down braking index :math:`n > 1` (default ``3.0`` for vacuum
        magnetic dipole radiation).

    Returns
    -------
    float
        Characteristic age :math:`\\tau_c` [Julian yr].
    """
    p = _validate_positive(period_s, "period_s")
    pdot = _validate_positive(pdot_s_s, "pdot_s_s")
    n = _require_finite_float(braking_index, "braking_index")
    if n <= 1.0:
        raise ValueError(f"braking_index must be strictly greater than 1.0, got {braking_index!r}")
    return (p / ((n - 1.0) * pdot)) / JULIAN_YEAR_S


def surface_magnetic_field_gauss(period_s: float, pdot_s_s: float) -> float:
    """Inferred equatorial surface dipole magnetic field :math:`B_{\\mathrm{surf}}` in Gauss.

    Uses the standard vacuum orthogonal magnetic-dipole relation
    :math:`B_{\\mathrm{surf}} = 3.2 \\times 10^{19} \\sqrt{P \\dot{P}}\\,\\mathrm{G}`
    assuming :math:`R = 10\\,\\mathrm{km}` and :math:`I = 10^{45}\\,\\mathrm{g\\,cm}^2`
    (Lorimer & Kramer 2004, Eq. 3.15).

    Parameters
    ----------
    period_s:
        Spin period :math:`P > 0` [s].
    pdot_s_s:
        Spin period time derivative :math:`\\dot{P} > 0` [s s^-1] (dimensionless).

    Returns
    -------
    float
        Inferred surface dipole magnetic field :math:`B_{\\mathrm{surf}}` [G].
    """
    p = _validate_positive(period_s, "period_s")
    pdot = _validate_positive(pdot_s_s, "pdot_s_s")
    return DIPOLE_B_SURF_COEFF_G * math.sqrt(p) * math.sqrt(pdot)


def spindown_luminosity_erg_s(
    period_s: float,
    pdot_s_s: float,
    *,
    moment_of_inertia_cgs: float = DEFAULT_MOMENT_OF_INERTIA_CGS,
) -> float:
    """Rotational spin-down luminosity :math:`\\dot{E} = 4\\pi^2 I \\dot{P} / P^3` in erg s^-1.

    Measures the rate of loss of rotational kinetic energy
    :math:`\\dot{E} = -I\\Omega\\dot{\\Omega} = 4\\pi^2 I \\dot{P} P^{-3}`
    (Lorimer & Kramer 2004, Eq. 3.5).

    Parameters
    ----------
    period_s:
        Spin period :math:`P > 0` [s].
    pdot_s_s:
        Spin period time derivative :math:`\\dot{P} > 0` [s s^-1] (dimensionless).
    moment_of_inertia_cgs:
        Neutron-star moment of inertia :math:`I > 0` [g cm^2] (default
        ``1.0e45`` g cm^2).

    Returns
    -------
    float
        Spin-down luminosity :math:`\\dot{E}` [erg s^-1].
    """
    p = _validate_positive(period_s, "period_s")
    pdot = _validate_positive(pdot_s_s, "pdot_s_s")
    inertia = _validate_positive(moment_of_inertia_cgs, "moment_of_inertia_cgs")
    return (4.0 * math.pi * math.pi * inertia * pdot) / math.pow(p, 3.0)


def light_cylinder_radius_km(period_s: float) -> float:
    """Co-rotating light-cylinder radius :math:`R_{\\mathrm{LC}} = c P / (2\\pi)` in km.

    Distance from the spin axis where the co-rotation speed equals the speed of
    light (Lorimer & Kramer 2004, Eq. 3.2).

    Parameters
    ----------
    period_s:
        Spin period :math:`P > 0` [s].

    Returns
    -------
    float
        Light-cylinder radius :math:`R_{\\mathrm{LC}}` [km].
    """
    p = _validate_positive(period_s, "period_s")
    return (C_KM_S * p) / (2.0 * math.pi)


# ---------------------------------------------------------------------------
# Cold-plasma radio dispersion delay & intra-channel smearing
# ---------------------------------------------------------------------------


def dispersion_delay_ms(
    dm_pc_cm3: float,
    freq_low_ghz: float,
    freq_high_ghz: float,
) -> float:
    """Cold-plasma radio dispersion delay between two frequencies in ms.

    Computes the exact arrival-time delay of the lower-frequency signal
    relative to the higher-frequency signal (Lorimer & Kramer 2004, Eq. 4.7):

    .. math::
        \\Delta t = 4.148808\\,\\mathrm{ms} \\cdot \\mathrm{DM}
        \\cdot \\left(\\nu_{\\mathrm{low}}^{-2} - \\nu_{\\mathrm{high}}^{-2}\\right)

    Parameters
    ----------
    dm_pc_cm3:
        Dispersion measure :math:`\\mathrm{DM} \\ge 0` [pc cm^-3].
    freq_low_ghz:
        Lower observing frequency :math:`\\nu_{\\mathrm{low}} > 0` [GHz].
    freq_high_ghz:
        Higher observing frequency :math:`\\nu_{\\mathrm{high}} > \\nu_{\\mathrm{low}}` [GHz].

    Returns
    -------
    float
        Dispersion arrival-time delay :math:`\\Delta t \\ge 0` [ms].
    """
    dm = _validate_non_negative(dm_pc_cm3, "dm_pc_cm3")
    f_low = _validate_positive(freq_low_ghz, "freq_low_ghz")
    f_high = _validate_positive(freq_high_ghz, "freq_high_ghz")
    if f_low >= f_high:
        raise ValueError(
            "freq_low_ghz must be strictly less than freq_high_ghz, "
            f"got freq_low_ghz={freq_low_ghz!r}, freq_high_ghz={freq_high_ghz!r}"
        )
    return DISPERSION_CONSTANT_MS_GHZ2 * dm * (math.pow(f_low, -2.0) - math.pow(f_high, -2.0))


def dm_channel_smearing_ms(
    dm_pc_cm3: float,
    center_freq_ghz: float,
    channel_bw_mhz: float,
) -> float:
    """Intra-channel dispersive pulse smearing :math:`\\Delta t_{\\mathrm{DM}}` in ms.

    Uses the standard narrow-channel Taylor approximation
    :math:`\\Delta t_{\\mathrm{DM}} \\approx 8.3 \\times 10^{-3}\\,\\mathrm{ms} \\cdot \\mathrm{DM} \\cdot \\Delta\\nu_{\\mathrm{MHz}} / \\nu_{\\mathrm{GHz}}^3`
    (Lorimer & Kramer 2004, Eq. 4.11).

    Parameters
    ----------
    dm_pc_cm3:
        Dispersion measure :math:`\\mathrm{DM} \\ge 0` [pc cm^-3].
    center_freq_ghz:
        Channel center observing frequency :math:`\\nu > 0` [GHz].
    channel_bw_mhz:
        Single frequency-channel bandwidth :math:`\\Delta\\nu > 0` [MHz].

    Returns
    -------
    float
        Intra-channel dispersive smearing time :math:`\\Delta t_{\\mathrm{DM}} \\ge 0` [ms].
    """
    dm = _validate_non_negative(dm_pc_cm3, "dm_pc_cm3")
    freq = _validate_positive(center_freq_ghz, "center_freq_ghz")
    bw = _validate_positive(channel_bw_mhz, "channel_bw_mhz")
    return DM_SMEARING_COEFF_MS * dm * bw / math.pow(freq, 3.0)
