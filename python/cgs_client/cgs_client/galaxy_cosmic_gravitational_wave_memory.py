"""Pure-Python SMBH merger ISCO frequency, Berti+09 QNM ringdown, and GW energy module.

Zero-dependency, offline utilities for computing key gravitational-wave (GW)
observables of coalescing binary black holes from stellar-mass LIGO/Virgo/KAGRA
binaries to supermassive black hole (SMBH) mergers in the LISA and Pulsar Timing
Array (PTA) bands:

- Observed Schwarzschild innermost stable circular orbit (ISCO) quadrupole GW
  frequency :math:`f_{\\mathrm{ISCO}} = c^3 / [6^{3/2} \\pi G M_{\\mathrm{tot}} (1 + z)]`
  (Maggiore 2008; Robson, Cornish & Liu 2019).
- Fundamental :math:`(\\ell=2, m=2, n=0)` Kerr black-hole quasinormal-mode
  (QNM) ringdown frequency :math:`f_{220}` and quality factor :math:`Q_{220}`
  using the analytical fits of Berti, Cardoso & Starinieri (2009, Table VIII).
- Exponential ringdown damping timescale :math:`\\tau_{220} = Q_{220} / (\\pi f_{220})`.
- Non-spinning binary black-hole radiated GW energy fraction
  :math:`E_{\\mathrm{rad}} / M_{\\mathrm{tot}}` as a polynomial in the symmetric
  mass ratio :math:`\\eta = m_1 m_2 / (m_1 + m_2)^2` (Buonanno, Kidder & Lehner
  2008; Barausse, Morozova & Rezzolla 2012).
- Canonical GW detector frequency-band classification spanning PTA nanohertz,
  LISA millihertz, and ground-based audio-band interferometers (Robson, Cornish
  & Liu 2019).

All physical constants follow CODATA 2018 / SI 2019 exact CGS values and
IAU 2015 astronomical definitions.

References
----------
- Maggiore, M. (2008), *Gravitational Waves, Volume 1: Theory and Experiments*,
  Oxford University Press (ISCO quadrupole frequency and binary inspiral).
- Buonanno, A., Kidder, L. E., & Lehner, L. (2008), Phys. Rev. D, 77, 026004
  (final spin and radiated energy estimates for binary black-hole mergers).
- Berti, E., Cardoso, V., & Starinieri, A. O. (2009), Class. Quantum Grav.,
  26, 163001, Table VIII (analytical fits for Kerr black-hole quasinormal-mode
  frequencies and quality factors).
- Barausse, E., Morozova, V., & Rezzolla, L. (2012), ApJ, 758, 63 (radiated
  gravitational-wave energy from coalescing black-hole binaries).
- Robson, T., Cornish, N. J., & Liu, C. (2019), Class. Quantum Grav., 36,
  105011 (LISA sensitivity curve and millihertz band definition).
"""

from __future__ import annotations

import math
from dataclasses import dataclass
from typing import Any

__all__ = [
    "BERTI09_F1",
    "BERTI09_F2",
    "BERTI09_F3",
    "BERTI09_Q1",
    "BERTI09_Q2",
    "BERTI09_Q3",
    "C_CGS",
    "GM_SUN_CGS",
    "G_CGS",
    "ISCO_SPECIFIC_BINDING_ENERGY",
    "MSUN_G",
    "SOLAR_GRAV_TIME_S",
    "MergerRingdownSummary",
    "QnmRingdownSummary",
    "berti09_qnm_220_frequency_hz",
    "berti09_qnm_220_quality_factor",
    "classify_gw_detector_band",
    "evaluate_merger_ringdown",
    "evaluate_qnm_ringdown",
    "gw_isco_frequency_hz",
    "nonspinning_radiated_energy_fraction",
    "qnm_damping_time_s",
]

#: Exact speed of light in vacuum [cm s^-1] (SI 2019).
C_CGS: float = 2.997_924_58e10

#: Newtonian gravitational constant [cm^3 g^-1 s^-2] (CODATA 2018).
G_CGS: float = 6.674_30e-8

#: Nominal solar mass parameter (GM)_sun^N [cm^3 s^-2] (IAU 2015 Resolution B3).
GM_SUN_CGS: float = 1.327_124_4e26

#: Nominal solar mass [g] derived from (GM)_sun^N / G.
MSUN_G: float = GM_SUN_CGS / G_CGS

#: Solar gravitational time scale G M_sun / c^3 [s] (~4.92549e-6 s).
SOLAR_GRAV_TIME_S: float = GM_SUN_CGS / (C_CGS**3)

#: Schwarzschild ISCO specific binding energy 1 - sqrt(8/9) (~0.057191).
ISCO_SPECIFIC_BINDING_ENERGY: float = 1.0 - math.sqrt(8.0 / 9.0)

#: Berti, Cardoso & Starinieri (2009, Table VIII) (l=2, m=2, n=0) frequency fit f1.
BERTI09_F1: float = 1.5251

#: Berti, Cardoso & Starinieri (2009, Table VIII) (l=2, m=2, n=0) frequency fit f2.
BERTI09_F2: float = -1.1568

#: Berti, Cardoso & Starinieri (2009, Table VIII) (l=2, m=2, n=0) frequency fit f3.
BERTI09_F3: float = 0.1292

#: Berti, Cardoso & Starinieri (2009, Table VIII) (l=2, m=2, n=0) quality-factor fit q1.
BERTI09_Q1: float = 0.7000

#: Berti, Cardoso & Starinieri (2009, Table VIII) (l=2, m=2, n=0) quality-factor fit q2.
BERTI09_Q2: float = 1.4187

#: Berti, Cardoso & Starinieri (2009, Table VIII) (l=2, m=2, n=0) quality-factor fit q3.
BERTI09_Q3: float = -0.4990

# Radiated energy polynomial coefficients in symmetric mass ratio eta
# (Buonanno, Kidder & Lehner 2008; Barausse, Morozova & Rezzolla 2012).
_ERAD_ETA2_COEFF: float = 0.346
_ERAD_ETA3_COEFF: float = 0.211

# Detector frequency band edges [Hz] (Robson, Cornish & Liu 2019).
_PTA_MIN_HZ: float = 1.0e-10
_PTA_MAX_HZ: float = 1.0e-6
_LISA_MIN_HZ: float = 1.0e-5
_LISA_MAX_HZ: float = 1.0
_GROUND_MIN_HZ: float = 1.0
_GROUND_MAX_HZ: float = 1.0e4


@dataclass(frozen=True)
class QnmRingdownSummary:
    """Summary of Kerr :math:`(\\ell=2, m=2, n=0)` QNM ringdown observables.

    Attributes
    ----------
    m_final_msun : float
        Remnant black-hole source-frame mass :math:`M_f` in :math:`M_\\odot`.
    spin_af : float
        Dimensionless Kerr spin parameter :math:`a_f = c J_f / (G M_f^2) \\in [0, 1)`.
    redshift : float
        Cosmological redshift :math:`z \\ge 0`.
    dimensionless_omega_220 : float
        Dimensionless fundamental QNM angular frequency :math:`M_f \\omega_{220}`.
    freq_220_hz : float
        Observer-frame QNM ringdown frequency :math:`f_{220}` in Hz.
    quality_factor_220 : float
        Fundamental QNM quality factor :math:`Q_{220}`.
    damping_time_s : float
        Observer-frame exponential ringdown damping time :math:`\\tau_{220}` in s.
    detector_band : str
        Canonical GW detector band classification for ``freq_220_hz``.
    """

    m_final_msun: float
    spin_af: float
    redshift: float
    dimensionless_omega_220: float
    freq_220_hz: float
    quality_factor_220: float
    damping_time_s: float
    detector_band: str


@dataclass(frozen=True)
class MergerRingdownSummary:
    """End-to-end inspiral-ISCO, radiated GW energy, and QNM ringdown summary.

    Attributes
    ----------
    m1_msun : float
        Primary black-hole source-frame mass :math:`m_1` in :math:`M_\\odot`.
    m2_msun : float
        Secondary black-hole source-frame mass :math:`m_2` in :math:`M_\\odot`.
    m_total_msun : float
        Total binary source-frame mass :math:`M_{\\mathrm{tot}} = m_1 + m_2` in
        :math:`M_\\odot`.
    symmetric_mass_ratio_eta : float
        Symmetric mass ratio :math:`\\eta = m_1 m_2 / (m_1 + m_2)^2 \\in (0, 0.25]`.
    redshift : float
        Cosmological redshift :math:`z \\ge 0`.
    isco_freq_hz : float
        Observer-frame Schwarzschild ISCO quadrupole GW frequency in Hz.
    isco_detector_band : str
        Canonical GW detector band classification for ``isco_freq_hz``.
    radiated_energy_fraction : float
        Fraction of total rest-mass energy radiated in gravitational waves,
        :math:`E_{\\mathrm{rad}} / M_{\\mathrm{tot}}`.
    radiated_energy_msun : float
        Radiated GW energy equivalent mass :math:`E_{\\mathrm{rad}} / c^2` in
        :math:`M_\\odot`.
    m_final_msun : float
        Remnant black-hole source-frame mass
        :math:`M_f = M_{\\mathrm{tot}} (1 - E_{\\mathrm{rad}} / M_{\\mathrm{tot}})`
        in :math:`M_\\odot`.
    spin_af : float
        Remnant dimensionless Kerr spin parameter :math:`a_f \\in [0, 1)`.
    qnm_220_freq_hz : float
        Observer-frame :math:`(\\ell=2, m=2, n=0)` QNM ringdown frequency in Hz.
    qnm_220_quality_factor : float
        Fundamental QNM quality factor :math:`Q_{220}`.
    qnm_220_damping_time_s : float
        Observer-frame exponential ringdown damping time :math:`\\tau_{220}` in s.
    qnm_detector_band : str
        Canonical GW detector band classification for ``qnm_220_freq_hz``.
    """

    m1_msun: float
    m2_msun: float
    m_total_msun: float
    symmetric_mass_ratio_eta: float
    redshift: float
    isco_freq_hz: float
    isco_detector_band: str
    radiated_energy_fraction: float
    radiated_energy_msun: float
    m_final_msun: float
    spin_af: float
    qnm_220_freq_hz: float
    qnm_220_quality_factor: float
    qnm_220_damping_time_s: float
    qnm_detector_band: str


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


def _validate_kerr_spin(spin_af: float) -> float:
    out = _require_finite_float(spin_af, "spin_af")
    if out < 0.0 or out >= 1.0:
        raise ValueError(f"spin_af must satisfy 0 <= spin_af < 1, got {spin_af!r}")
    return out


def gw_isco_frequency_hz(m_total_msun: float, *, redshift: float = 0.0) -> float:
    """Compute the observed Schwarzschild ISCO quadrupole GW frequency.

    Evaluates the redshifted quadrupole gravitational-wave frequency at the
    Schwarzschild innermost stable circular orbit (:math:`r_{\\mathrm{ISCO}} = 6 G M / c^2`;
    Maggiore 2008, Eq. 4.38; Robson, Cornish & Liu 2019):

    .. math::
        f_{\\mathrm{ISCO}} = \\frac{c^3}{6^{3/2} \\pi G M_{\\mathrm{tot}} (1 + z)}

    At :math:`z = 0`, :math:`f_{\\mathrm{ISCO}} \\approx 4397.1\\,\\mathrm{Hz} / (M_{\\mathrm{tot}} / M_\\odot)`:
    a :math:`60\\,M_\\odot` stellar binary black hole merges near :math:`73\\,\\mathrm{Hz}`
    in the ground-based LIGO/Virgo/KAGRA band, while a :math:`10^6\\,M_\\odot` SMBH binary
    merges near :math:`4.4\\,\\mathrm{mHz}` in the LISA sweet spot.

    Parameters
    ----------
    m_total_msun : float
        Total source-frame binary mass :math:`M_{\\mathrm{tot}} = m_1 + m_2`
        in :math:`M_\\odot` (:math:`> 0`).
    redshift : float, optional
        Cosmological redshift :math:`z` (:math:`\\ge 0`, default ``0.0``).

    Returns
    -------
    float
        Observed ISCO quadrupole gravitational-wave frequency in Hz.
    """
    m_tot = _validate_positive(m_total_msun, "m_total_msun")
    z = _validate_non_negative(redshift, "redshift")
    return 1.0 / (6.0 * math.sqrt(6.0) * math.pi * SOLAR_GRAV_TIME_S * m_tot * (1.0 + z))


def berti09_qnm_220_frequency_hz(
    m_final_msun: float,
    spin_af: float,
    *,
    redshift: float = 0.0,
) -> float:
    """Compute the Berti+09 fundamental :math:`(\\ell=2, m=2, n=0)` Kerr QNM frequency.

    Evaluates the analytical fit of Berti, Cardoso & Starinieri (2009, Class.
    Quantum Grav., 26, 163001, Table VIII) for the dimensionless ringdown
    angular frequency:

    .. math::
        M_f \\omega_{220} = f_1 + f_2 (1 - a_f)^{f_3},
        \\qquad f_1 = 1.5251,\\; f_2 = -1.1568,\\; f_3 = 0.1292

    and converts to observer-frame frequency in Hz:

    .. math::
        f_{220} = \\frac{c^3}{2 \\pi G M_f (1 + z)} \\left(M_f \\omega_{220}\\right)

    For a non-spinning Schwarzschild remnant (:math:`a_f = 0`),
    :math:`M_f \\omega_{220} = 0.3683`, rising sharply toward the extremal Kerr
    limit as :math:`a_f \\to 1`.

    Parameters
    ----------
    m_final_msun : float
        Final remnant black-hole source-frame mass :math:`M_f` in :math:`M_\\odot`
        (:math:`> 0`).
    spin_af : float
        Dimensionless Kerr spin parameter :math:`a_f` (:math:`0 \\le a_f < 1`).
    redshift : float, optional
        Cosmological redshift :math:`z` (:math:`\\ge 0`, default ``0.0``).

    Returns
    -------
    float
        Observer-frame :math:`(\\ell=2, m=2, n=0)` QNM ringdown frequency in Hz.
    """
    m_f = _validate_positive(m_final_msun, "m_final_msun")
    a_f = _validate_kerr_spin(spin_af)
    z = _validate_non_negative(redshift, "redshift")
    m_omega_220 = BERTI09_F1 + BERTI09_F2 * math.pow(1.0 - a_f, BERTI09_F3)
    return m_omega_220 / (2.0 * math.pi * SOLAR_GRAV_TIME_S * m_f * (1.0 + z))


def berti09_qnm_220_quality_factor(spin_af: float) -> float:
    """Compute the Berti+09 fundamental :math:`(\\ell=2, m=2, n=0)` QNM quality factor.

    Evaluates the analytical fit of Berti, Cardoso & Starinieri (2009, Class.
    Quantum Grav., 26, 163001, Table VIII) for the quality factor
    :math:`Q_{220} = \\omega_{R} / (2 |\\omega_{I}|)`:

    .. math::
        Q_{220} = q_1 + q_2 (1 - a_f)^{q_3},
        \\qquad q_1 = 0.7000,\\; q_2 = 1.4187,\\; q_3 = -0.4990

    For a Schwarzschild black hole (:math:`a_f = 0`), :math:`Q_{220} = 2.1187`,
    and :math:`Q_{220}` increases rapidly for rapidly spinning Kerr remnants
    (:math:`a_f \\to 1`), producing longer-lived ringdown signals.

    Parameters
    ----------
    spin_af : float
        Dimensionless Kerr spin parameter :math:`a_f` (:math:`0 \\le a_f < 1`).

    Returns
    -------
    float
        Dimensionless QNM quality factor :math:`Q_{220}`.
    """
    a_f = _validate_kerr_spin(spin_af)
    return BERTI09_Q1 + BERTI09_Q2 * math.pow(1.0 - a_f, BERTI09_Q3)


def qnm_damping_time_s(freq_qnm_hz: float, quality_factor_q: float) -> float:
    """Compute the exponential QNM ringdown damping time :math:`\\tau_{220}`.

    From the definition of the quasinormal-mode quality factor
    :math:`Q = \\pi f \\tau` (Berti, Cardoso & Starinieri 2009):

    .. math::
        \\tau_{220} = \\frac{Q_{220}}{\\pi f_{220}}

    When ``freq_qnm_hz`` is the observer-frame (redshifted) frequency, the
    returned damping time is automatically dilated by :math:`(1 + z)` into the
    observer frame.

    Parameters
    ----------
    freq_qnm_hz : float
        QNM ringdown frequency :math:`f_{220}` in Hz (:math:`> 0`).
    quality_factor_q : float
        QNM quality factor :math:`Q_{220}` (:math:`> 0`).

    Returns
    -------
    float
        Exponential ringdown damping time :math:`\\tau_{220}` in seconds.
    """
    freq = _validate_positive(freq_qnm_hz, "freq_qnm_hz")
    q_val = _validate_positive(quality_factor_q, "quality_factor_q")
    return q_val / (math.pi * freq)


def nonspinning_radiated_energy_fraction(m1_msun: float, m2_msun: float) -> float:
    """Compute the non-spinning binary BH radiated GW energy fraction.

    Evaluates the polynomial fit in the symmetric mass ratio
    :math:`\\eta = m_1 m_2 / (m_1 + m_2)^2 \\in (0, 0.25]` following
    Buonanno, Kidder & Lehner (2008, Phys. Rev. D, 77, 026004) and
    Barausse, Morozova & Rezzolla (2012, ApJ, 758, 63):

    .. math::
        \\frac{E_{\\mathrm{rad}}}{M_{\\mathrm{tot}}}
        = \\left(1 - \\sqrt{\\frac{8}{9}}\\right) \\eta
        + 0.346\\,\\eta^2 + 0.211\\,\\eta^3

    In the extreme mass-ratio limit (:math:`\\eta \\to 0`), the linear term
    reproduces the exact Schwarzschild ISCO specific binding energy
    :math:`1 - \\sqrt{8/9} \\approx 0.05719`. For an equal-mass binary
    (:math:`\\eta = 0.25`), the polynomial yields
    :math:`E_{\\mathrm{rad}} / M_{\\mathrm{tot}} \\approx 0.03922` (~3.92% of
    the total rest-mass energy radiated in gravitational waves).

    Parameters
    ----------
    m1_msun : float
        Primary black-hole mass :math:`m_1` in :math:`M_\\odot` (:math:`> 0`).
    m2_msun : float
        Secondary black-hole mass :math:`m_2` in :math:`M_\\odot` (:math:`> 0`).

    Returns
    -------
    float
        Dimensionless radiated GW energy fraction
        :math:`E_{\\mathrm{rad}} / M_{\\mathrm{tot}}`.
    """
    m1 = _validate_positive(m1_msun, "m1_msun")
    m2 = _validate_positive(m2_msun, "m2_msun")
    m_tot = m1 + m2
    eta = (m1 * m2) / (m_tot * m_tot)
    return ISCO_SPECIFIC_BINDING_ENERGY * eta + _ERAD_ETA2_COEFF * (eta**2) + _ERAD_ETA3_COEFF * (eta**3)


def classify_gw_detector_band(freq_gw_hz: float) -> str:
    """Classify an observed GW frequency into canonical detector bands.

    Band boundaries follow standard gravitational-wave observatory ranges
    (Robson, Cornish & Liu 2019):

    - ``"pta_nanohertz"``: :math:`10^{-10} \\le f < 10^{-6}\\,\\mathrm{Hz}`
      (Pulsar Timing Arrays: NANOGrav, EPTA, PPTA, IPTA).
    - ``"lisa_millihertz"``: :math:`10^{-5} \\le f < 1.0\\,\\mathrm{Hz}`
      (Space-borne millihertz interferometers: LISA).
    - ``"ground_audio_band"``: :math:`1.0 \\le f \\le 10^{4}\\,\\mathrm{Hz}`
      (Ground-based interferometers: LIGO, Virgo, KAGRA, Cosmic Explorer, ET).
    - ``"out_of_band"``: all other positive frequencies (including the
      :math:`10^{-6} \\le f < 10^{-5}\\,\\mathrm{Hz}` microhertz gap,
      :math:`f < 10^{-10}\\,\\mathrm{Hz}`, and :math:`f > 10^{4}\\,\\mathrm{Hz}`).

    Parameters
    ----------
    freq_gw_hz : float
        Observed gravitational-wave frequency in Hz (:math:`> 0`).

    Returns
    -------
    str
        One of ``"pta_nanohertz"``, ``"lisa_millihertz"``,
        ``"ground_audio_band"``, or ``"out_of_band"``.
    """
    freq = _validate_positive(freq_gw_hz, "freq_gw_hz")
    if _PTA_MIN_HZ <= freq < _PTA_MAX_HZ:
        return "pta_nanohertz"
    if _LISA_MIN_HZ <= freq < _LISA_MAX_HZ:
        return "lisa_millihertz"
    if _GROUND_MIN_HZ <= freq <= _GROUND_MAX_HZ:
        return "ground_audio_band"
    return "out_of_band"


def evaluate_qnm_ringdown(
    m_final_msun: float,
    spin_af: float,
    *,
    redshift: float = 0.0,
) -> QnmRingdownSummary:
    """Evaluate all fundamental :math:`(\\ell=2, m=2, n=0)` QNM ringdown observables.

    Parameters
    ----------
    m_final_msun : float
        Remnant black-hole source-frame mass :math:`M_f` in :math:`M_\\odot`
        (:math:`> 0`).
    spin_af : float
        Dimensionless Kerr spin parameter :math:`a_f` (:math:`0 \\le a_f < 1`).
    redshift : float, optional
        Cosmological redshift :math:`z` (:math:`\\ge 0`, default ``0.0``).

    Returns
    -------
    QnmRingdownSummary
        Frozen summary dataclass of observer-frame QNM frequency, quality
        factor, damping time, and detector band.
    """
    m_f = _validate_positive(m_final_msun, "m_final_msun")
    a_f = _validate_kerr_spin(spin_af)
    z = _validate_non_negative(redshift, "redshift")
    m_omega = BERTI09_F1 + BERTI09_F2 * math.pow(1.0 - a_f, BERTI09_F3)
    freq_hz = berti09_qnm_220_frequency_hz(m_f, a_f, redshift=z)
    q_val = berti09_qnm_220_quality_factor(a_f)
    tau_s = qnm_damping_time_s(freq_hz, q_val)
    band = classify_gw_detector_band(freq_hz)
    return QnmRingdownSummary(
        m_final_msun=m_f,
        spin_af=a_f,
        redshift=z,
        dimensionless_omega_220=m_omega,
        freq_220_hz=freq_hz,
        quality_factor_220=q_val,
        damping_time_s=tau_s,
        detector_band=band,
    )


def evaluate_merger_ringdown(
    m1_msun: float,
    m2_msun: float,
    *,
    spin_af: float = 0.6864,
    redshift: float = 0.0,
) -> MergerRingdownSummary:
    """Evaluate ISCO frequency, radiated GW energy, and remnant QNM ringdown.

    Combines the Schwarzschild ISCO frequency, non-spinning radiated GW energy
    fraction, remnant mass :math:`M_f = M_{\\mathrm{tot}} (1 - E_{\\mathrm{rad}}/M_{\\mathrm{tot}})`,
    and Berti+09 :math:`(\\ell=2, m=2, n=0)` ringdown observables into a single
    frozen summary record.

    Parameters
    ----------
    m1_msun : float
        Primary black-hole source-frame mass :math:`m_1` in :math:`M_\\odot`
        (:math:`> 0`).
    m2_msun : float
        Secondary black-hole source-frame mass :math:`m_2` in :math:`M_\\odot`
        (:math:`> 0`).
    spin_af : float, optional
        Remnant dimensionless Kerr spin parameter :math:`a_f`
        (:math:`0 \\le a_f < 1`, default ``0.6864``, canonical equal-mass
        non-spinning BBH merger remnant spin from Buonanno et al. 2008).
    redshift : float, optional
        Cosmological redshift :math:`z` (:math:`\\ge 0`, default ``0.0``).

    Returns
    -------
    MergerRingdownSummary
        Frozen summary dataclass containing inspiral ISCO, radiated energy,
        remnant mass, and QNM ringdown properties.
    """
    m1 = _validate_positive(m1_msun, "m1_msun")
    m2 = _validate_positive(m2_msun, "m2_msun")
    a_f = _validate_kerr_spin(spin_af)
    z = _validate_non_negative(redshift, "redshift")

    m_tot = m1 + m2
    eta = (m1 * m2) / (m_tot * m_tot)
    f_isco = gw_isco_frequency_hz(m_tot, redshift=z)
    isco_band = classify_gw_detector_band(f_isco)

    e_frac = nonspinning_radiated_energy_fraction(m1, m2)
    e_rad_msun = m_tot * e_frac
    m_final = m_tot - e_rad_msun

    qnm = evaluate_qnm_ringdown(m_final, a_f, redshift=z)
    return MergerRingdownSummary(
        m1_msun=m1,
        m2_msun=m2,
        m_total_msun=m_tot,
        symmetric_mass_ratio_eta=eta,
        redshift=z,
        isco_freq_hz=f_isco,
        isco_detector_band=isco_band,
        radiated_energy_fraction=e_frac,
        radiated_energy_msun=e_rad_msun,
        m_final_msun=m_final,
        spin_af=a_f,
        qnm_220_freq_hz=qnm.freq_220_hz,
        qnm_220_quality_factor=qnm.quality_factor_220,
        qnm_220_damping_time_s=qnm.damping_time_s,
        qnm_detector_band=qnm.detector_band,
    )
