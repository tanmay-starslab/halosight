"""Pure-Python Peters (1964) quadrupole gravitational-wave inspiral utilities for HaloSight.

Zero-dependency, offline utilities implementing canonical compact-binary
gravitational-wave inspiral relations in the Newtonian quadrupole approximation
without requiring ``astropy`` or ``scipy``:

- **Chirp mass** (Peters & Mathews 1963; Cutler & Flanagan 1994):
  :math:`\\mathcal{M}_c = (m_1 m_2)^{3/5} / (m_1 + m_2)^{1/5}`.
- **Schwarzschild ISCO quadrupole GW frequency** (Maggiore 2008, Eq. 4.37):
  :math:`f_{\\mathrm{ISCO,obs}} = c^3 / [6^{3/2} \\pi G M_{\\mathrm{tot}} (1 + z)]`.
- **Circular binary coalescence timescale** (Peters 1964, Eq. 5.10):
  :math:`\\tau_{\\mathrm{gw}} = \\frac{5}{256} \\frac{c^5 a_0^4}{G^3 m_1 m_2 (m_1 + m_2)}`.
- **Face-on quadrupole strain amplitude** (Maggiore 2008, Eq. 4.3;
  Cutler & Flanagan 1994):
  :math:`h_0 = \\frac{4}{d_L} (G \\mathcal{M}_{c,z} / c^2)^{5/3} (\\pi f_{\\mathrm{gw}} / c)^{2/3}`.
- **Circular binary quadrupole GW luminosity** (Peters 1964, Eq. 5.4):
  :math:`L_{\\mathrm{gw}} = \\frac{32}{5} \\frac{G^4}{c^5} \\frac{m_1^2 m_2^2 (m_1 + m_2)}{a^5}`.

References
----------
- Peters, P. C. & Mathews, J. (1963), Phys. Rev., 131, 435.
- Peters, P. C. (1964), Phys. Rev., 136, B1224.
- Cutler, C. & Flanagan, E. E. (1994), Phys. Rev. D, 49, 2658.
- Maggiore, M. (2008), *Gravitational Waves. Vol. 1: Theory and Experiments*,
  Oxford University Press.
"""

from __future__ import annotations

import math
import numbers
from typing import Any

__all__ = [
    "AU_CM",
    "C_CM_S",
    "G_CGS",
    "GM_SUN_CGS",
    "GYR_S",
    "ISCO_GW_FREQ_1MSUN_HZ",
    "MPC_CM",
    "PC_CM",
    "SOLAR_GRAVITATIONAL_RADIUS_CM",
    "chirp_mass_msun",
    "gw_characteristic_strain_h0",
    "isco_gw_frequency_hz",
    "peters_coalescence_time_gyr",
    "peters_gw_luminosity_erg_s",
]

#: Exact speed of light in vacuum [cm s^-1] (SI 2019 / CODATA 2018),
#: matching ``cgs_client.units.C_CM_S``.
C_CM_S: float = 2.997_924_58e10

#: Newtonian gravitational constant [cm^3 g^-1 s^-2] (CODATA 2018),
#: matching ``cgs_client.units.G_CGS``.
G_CGS: float = 6.674_30e-8

#: Nominal solar mass parameter (GM)_sun^N [cm^3 s^-2] (IAU 2015 Resolution B3),
#: matching ``cgs_client.units.G_CGS * cgs_client.units.MSUN_G``.
GM_SUN_CGS: float = 1.327_124_4e26

#: Exact astronomical unit [cm] (IAU 2012 Resolution B2),
#: matching ``cgs_client.units.AU_CM``.
AU_CM: float = 1.495_978_707e13

#: Parsec [cm] defined as (648000 / pi) au (IAU 2015 Resolution B2),
#: matching ``cgs_client.units.PC_CM``.
PC_CM: float = (648_000.0 / math.pi) * AU_CM

#: Megaparsec [cm] (10^6 pc), matching ``cgs_client.units.MPC_CM``.
MPC_CM: float = 1.0e6 * PC_CM

#: Exact gigayear [s] (10^9 Julian years of 365.25 * 86400 s, IAU),
#: matching ``cgs_client.units.GYR_S``.
GYR_S: float = 3.155_76e16

#: Solar gravitational radius G M_sun / c^2 [cm] (~1.476625e5 cm).
SOLAR_GRAVITATIONAL_RADIUS_CM: float = GM_SUN_CGS / (C_CM_S * C_CM_S)

#: Schwarzschild ISCO quadrupole GW frequency for a 1 M_sun total-mass binary
#: at z = 0 [Hz] (~4397.185 Hz).
ISCO_GW_FREQ_1MSUN_HZ: float = (C_CM_S * C_CM_S * C_CM_S) / (
    6.0 * math.sqrt(6.0) * math.pi * GM_SUN_CGS
)

#: Planck luminosity c^5 / G [erg s^-1] (~3.628259e59 erg s^-1).
_PLANCK_LUMINOSITY_ERG_S: float = math.pow(C_CM_S, 5.0) / G_CGS

#: Dimensionless solar gravitational radius per astronomical unit (G M_sun / c^2 AU).
_RG_SUN_OVER_AU: float = SOLAR_GRAVITATIONAL_RADIUS_CM / AU_CM

#: Prefactor (5 / 256) * c^5 * AU^4 / [(G M_sun)^3 * Gyr] [Gyr] for
#: ``peters_coalescence_time_gyr``.
_PETERS_TAU_PREFACTOR_GYR: float = (
    (5.0 / 256.0)
    * (math.pow(C_CM_S, 5.0) / math.pow(GM_SUN_CGS, 3.0))
    * (math.pow(AU_CM, 4.0) / GYR_S)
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


# ---------------------------------------------------------------------------
# Compact-binary mass & frequency relations
# ---------------------------------------------------------------------------


def chirp_mass_msun(m1_msun: float, m2_msun: float) -> float:
    """Compact-binary chirp mass :math:`\\mathcal{M}_c` in solar masses.

    Computes

    .. math::
        \\mathcal{M}_c = \\frac{(m_1 m_2)^{3/5}}{(m_1 + m_2)^{1/5}}
                       = M_{\\mathrm{tot}} \\, \\eta^{3/5},

    where :math:`M_{\\mathrm{tot}} = m_1 + m_2` and
    :math:`\\eta = m_1 m_2 / M_{\\mathrm{tot}}^2` is the symmetric mass ratio.
    For equal-mass binaries (:math:`m_1 = m_2 = m`),
    :math:`\\mathcal{M}_c = 2^{-1/5} m \\approx 0.87055\\,m`.

    Parameters
    ----------
    m1_msun:
        Primary component mass :math:`m_1 > 0` [:math:`M_\\odot`].
    m2_msun:
        Secondary component mass :math:`m_2 > 0` [:math:`M_\\odot`].

    Returns
    -------
    float
        Binary chirp mass :math:`\\mathcal{M}_c` [:math:`M_\\odot`].
    """
    m1 = _validate_positive(m1_msun, "m1_msun")
    m2 = _validate_positive(m2_msun, "m2_msun")
    m_lo, m_hi = (m1, m2) if m1 <= m2 else (m2, m1)
    m_tot = m_lo + m_hi
    eta = (m_lo / m_tot) * (m_hi / m_tot)
    return m_tot * math.pow(eta, 3.0 / 5.0)


def isco_gw_frequency_hz(m_total_msun: float, *, redshift: float = 0.0) -> float:
    """Observer-frame Schwarzschild ISCO quadrupole GW frequency in Hz.

    For a non-spinning binary of total source-frame mass :math:`M_{\\mathrm{tot}}`
    at the innermost stable circular orbit
    :math:`r_{\\mathrm{ISCO}} = 6 G M_{\\mathrm{tot}} / c^2`, the dominant
    quadrupole (:math:`m = 2`) gravitational-wave frequency observed at
    cosmological redshift :math:`z` is

    .. math::
        f_{\\mathrm{ISCO,obs}} = \\frac{c^3}{6^{3/2} \\pi G M_{\\mathrm{tot}} (1 + z)}
            \\approx \\frac{4397\\,\\mathrm{Hz}}{(M_{\\mathrm{tot}} / M_\\odot)(1 + z)}.

    Parameters
    ----------
    m_total_msun:
        Source-frame total binary mass :math:`M_{\\mathrm{tot}} > 0`
        [:math:`M_\\odot`].
    redshift:
        Cosmological redshift :math:`z \\ge 0` (default ``0.0``).

    Returns
    -------
    float
        Observer-frame quadrupole ISCO GW frequency :math:`f_{\\mathrm{ISCO,obs}}`
        [Hz].
    """
    m_tot = _validate_positive(m_total_msun, "m_total_msun")
    z = _validate_non_negative(redshift, "redshift")
    return ISCO_GW_FREQ_1MSUN_HZ / (m_tot * (1.0 + z))


# ---------------------------------------------------------------------------
# Peters (1964) circular inspiral timescale, strain, and luminosity
# ---------------------------------------------------------------------------


def peters_coalescence_time_gyr(
    m1_msun: float,
    m2_msun: float,
    a0_au: float,
) -> float:
    """Peters (1964) circular binary GW coalescence timescale in Gyr.

    Implements Peters (1964, Phys. Rev., 136, B1224, Eq. 5.10) for a binary on
    an initially circular orbit of separation :math:`a_0`:

    .. math::
        \\tau_{\\mathrm{gw}} = \\frac{5}{256}
            \\frac{c^5 a_0^4}{G^3 m_1 m_2 (m_1 + m_2)}.

    Parameters
    ----------
    m1_msun:
        Primary component mass :math:`m_1 > 0` [:math:`M_\\odot`].
    m2_msun:
        Secondary component mass :math:`m_2 > 0` [:math:`M_\\odot`].
    a0_au:
        Initial circular orbital separation :math:`a_0 > 0` [AU].

    Returns
    -------
    float
        Gravitational-wave merger timescale :math:`\\tau_{\\mathrm{gw}}` [Gyr].
    """
    m1 = _validate_positive(m1_msun, "m1_msun")
    m2 = _validate_positive(m2_msun, "m2_msun")
    a0 = _validate_positive(a0_au, "a0_au")
    m_lo, m_hi = (m1, m2) if m1 <= m2 else (m2, m1)
    return _PETERS_TAU_PREFACTOR_GYR * (a0 / m_lo) * (a0 / m_hi) * (a0 / (m_lo + m_hi)) * a0


def gw_characteristic_strain_h0(
    chirp_mass_msun_val: float,
    freq_gw_hz: float,
    luminosity_distance_mpc: float,
    *,
    redshift: float = 0.0,
) -> float:
    """Face-on quadrupole gravitational-wave strain amplitude :math:`h_0`.

    Computes the leading-order inspiral quadrupole strain amplitude for a
    face-on (:math:`\\iota = 0`) compact binary with source-frame chirp mass
    :math:`\\mathcal{M}_c` at luminosity distance :math:`d_L` and redshift
    :math:`z` (Maggiore 2008, Eq. 4.3):

    .. math::
        h_0 = \\frac{4}{d_L}
              \\left(\\frac{G \\mathcal{M}_{c,z}}{c^2}\\right)^{5/3}
              \\left(\\frac{\\pi f_{\\mathrm{gw}}}{c}\\right)^{2/3},

    where :math:`\\mathcal{M}_{c,z} = (1 + z) \\mathcal{M}_c` is the
    detector-frame (redshifted) chirp mass and :math:`f_{\\mathrm{gw}}` is the
    observed gravitational-wave frequency. For orientation- and cycle-averaged
    RMS strain of randomly inclined binaries, scale :math:`h_0` by
    :math:`\\sqrt{2/5}` (yielding prefactor :math:`\\sqrt{32/5}` instead of 4).

    Parameters
    ----------
    chirp_mass_msun_val:
        Source-frame binary chirp mass :math:`\\mathcal{M}_c > 0`
        [:math:`M_\\odot`].
    freq_gw_hz:
        Observed quadrupole GW frequency :math:`f_{\\mathrm{gw}} > 0` [Hz].
    luminosity_distance_mpc:
        Luminosity distance :math:`d_L > 0` [Mpc].
    redshift:
        Cosmological redshift :math:`z \\ge 0` (default ``0.0``).

    Returns
    -------
    float
        Dimensionless face-on quadrupole strain amplitude :math:`h_0`.
    """
    mc = _validate_positive(chirp_mass_msun_val, "chirp_mass_msun_val")
    f_gw = _validate_positive(freq_gw_hz, "freq_gw_hz")
    d_l_mpc = _validate_positive(luminosity_distance_mpc, "luminosity_distance_mpc")
    z = _validate_non_negative(redshift, "redshift")

    mc_z = (1.0 + z) * mc
    rg_cm = SOLAR_GRAVITATIONAL_RADIUS_CM * mc_z
    k_cm_inv = (math.pi * f_gw) / C_CM_S
    d_l_cm = d_l_mpc * MPC_CM
    return (4.0 / d_l_cm) * math.pow(rg_cm, 5.0 / 3.0) * math.pow(k_cm_inv, 2.0 / 3.0)


def peters_gw_luminosity_erg_s(
    m1_msun: float,
    m2_msun: float,
    a_au: float,
) -> float:
    """Peters (1964) circular binary quadrupole GW luminosity in erg s^-1.

    Implements Peters (1964, Phys. Rev., 136, B1224, Eq. 5.4) for a circular
    binary of separation :math:`a`:

    .. math::
        L_{\\mathrm{gw}} = \\frac{32}{5} \\frac{G^4}{c^5}
            \\frac{m_1^2 m_2^2 (m_1 + m_2)}{a^5}.

    Parameters
    ----------
    m1_msun:
        Primary component mass :math:`m_1 > 0` [:math:`M_\\odot`].
    m2_msun:
        Secondary component mass :math:`m_2 > 0` [:math:`M_\\odot`].
    a_au:
        Circular orbital separation :math:`a > 0` [AU].

    Returns
    -------
    float
        Gravitational-wave luminosity :math:`L_{\\mathrm{gw}}` [erg s^-1].
    """
    m1 = _validate_positive(m1_msun, "m1_msun")
    m2 = _validate_positive(m2_msun, "m2_msun")
    a = _validate_positive(a_au, "a_au")
    m_lo, m_hi = (m1, m2) if m1 <= m2 else (m2, m1)
    x1 = (m_lo * _RG_SUN_OVER_AU) / a
    x2 = (m_hi * _RG_SUN_OVER_AU) / a
    xtot = ((m_lo + m_hi) * _RG_SUN_OVER_AU) / a
    return (32.0 / 5.0) * _PLANCK_LUMINOSITY_ERG_S * (x1 * x1) * (x2 * x2) * xtot
