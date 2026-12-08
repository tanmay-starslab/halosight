"""Pure-Python gravitational-wave standard sirens, chirp mass, and inspiral utilities.

Zero-dependency, offline utilities implementing leading-order post-Newtonian
(0PN / quadrupole) compact binary inspiral observables and low-redshift
gravitational-wave standard siren cosmology without requiring ``astropy`` or
``scipy``:

- **Chirp mass and symmetric mass ratio** (Peters 1964; Maggiore 2008):
  :math:`\\mathcal{M}_c = (m_1 m_2)^{3/5} / (m_1 + m_2)^{1/5}` and
  :math:`\\eta = m_1 m_2 / (m_1 + m_2)^2 \\in (0, 0.25]`.
- **Detector-frame redshifted chirp mass** (Schutz 1986; Maggiore 2008):
  :math:`\\mathcal{M}_{c,\\mathrm{det}} = (1 + z) \\mathcal{M}_c`.
- **Leading-order quadrupole chirping rate** (Peters 1964; Maggiore 2008, Eq. 4.19):
  :math:`df/dt = (96/5) \\pi^{8/3} (G \\mathcal{M}_{c,\\mathrm{det}} / c^3)^{5/3} f^{11/3}`.
- **Time to coalescence** (Peters 1964; Maggiore 2008, Eq. 4.21):
  :math:`t_c(f) = (5/256) (G \\mathcal{M}_{c,\\mathrm{det}} / c^3)^{-5/3} (\\pi f)^{-8/3}`,
  satisfying the exact identity :math:`t_c(f) = (3/8) f / (df/dt)`.
- **Characteristic face-on quadrupole strain amplitude** (Schutz 1986; Maggiore 2008, Eq. 4.189):
  :math:`h_0 = (4 / D_L) (G \\mathcal{M}_{c,\\mathrm{det}} / c^2)^{5/3} (\\pi f / c)^{2/3}`.
- **Inclination-dependent polarization amplitude factors** (Schutz 1986; Maggiore 2008, Eq. 4.30):
  :math:`A_+(\\iota) = (1 + \\cos^2 \\iota) / 2` and :math:`A_\\times(\\iota) = \\cos \\iota`.
- **Low-redshift standard siren Hubble constant** (Schutz 1986; Abbott et al. 2017):
  :math:`H_0 = (v_{\\mathrm{rec}} - v_{\\mathrm{pec}}) / D_L` with first-order
  propagated uncertainty from peculiar-velocity and luminosity-distance errors.

References
----------
- Peters, P. C. (1964), Phys. Rev., 136, B1224 (gravitational radiation and the
  motion of two point masses).
- Schutz, B. F. (1986), Nature, 323, 310 (determining the Hubble constant from
  gravitational wave observations).
- Maggiore, M. (2008), *Gravitational Waves. Vol. 1: Theory and Experiments*,
  Oxford University Press (Ch. 4, Eqs. 4.19, 4.21, 4.30, 4.189).
- Abbott, B. P., et al. (LIGO Scientific Collaboration, Virgo Collaboration,
  et al.) (2017), Nature, 551, 85 (a gravitational-wave standard siren
  measurement of the Hubble constant from GW170817).
- Abbott, B. P., et al. (LIGO Scientific Collaboration & Virgo Collaboration)
  (2017), Phys. Rev. Lett., 119, 161101 (GW170817: observation of gravitational
  waves from a binary neutron star inspiral).
"""

from __future__ import annotations

import math
from dataclasses import dataclass
from typing import Any

__all__ = [
    "AU_CM",
    "C_CM_S",
    "DEFAULT_SIGMA_V_PEC_KMS",
    "GM_SUN_CGS",
    "GWInspiralSummary",
    "G_CGS",
    "MPC_CM",
    "PC_CM",
    "R_SUN_GEOM_CM",
    "StandardSirenH0Result",
    "T_SUN_S",
    "chirp_mass_msun",
    "gw_inclination_amplitudes",
    "gw_inspiral_df_dt_hz_s",
    "gw_inspiral_summary",
    "gw_strain_amplitude_h0",
    "gw_time_to_coalescence_s",
    "redshifted_chirp_mass_msun",
    "standard_siren_h0_kms_mpc",
    "standard_siren_h0_summary",
    "symmetric_mass_ratio",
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

#: Geometrized solar mass in seconds, T_sun = (GM)_sun^N / c^3 [s]
#: (~4.9254909476e-6 s; IAU 2015 Resolution B3).
T_SUN_S: float = GM_SUN_CGS / (C_CM_S**3)

#: Geometrized solar mass in length units, R_g,sun = (GM)_sun^N / c^2 [cm]
#: (~1.4766250381e5 cm, half the Schwarzschild radius of 1 M_sun).
R_SUN_GEOM_CM: float = GM_SUN_CGS / (C_CM_S**2)

#: Default 1-sigma host-galaxy peculiar-velocity uncertainty [km s^-1]
#: (Abbott et al. 2017, Nature, 551, 85, for NGC 4993).
DEFAULT_SIGMA_V_PEC_KMS: float = 150.0


def _is_bool_like(value: Any) -> bool:
    return isinstance(value, bool) or type(value).__name__ == "bool_"


def _validate_finite_float(value: Any, name: str) -> float:
    if _is_bool_like(value) or not isinstance(value, (int, float)):
        raise ValueError(f"{name} must be a finite real number, got {type(value).__name__}")
    out = float(value)
    if not math.isfinite(out):
        raise ValueError(f"{name} must be finite, got {value!r}")
    return out


def _validate_positive(value: Any, name: str) -> float:
    out = _validate_finite_float(value, name)
    if out <= 0.0:
        raise ValueError(f"{name} must be strictly positive, got {value!r}")
    return out


def _validate_non_negative(value: Any, name: str) -> float:
    out = _validate_finite_float(value, name)
    if out < 0.0:
        raise ValueError(f"{name} must be non-negative, got {value!r}")
    return out


def _validate_inclination_deg(value: Any, name: str = "inclination_deg") -> float:
    out = _validate_finite_float(value, name)
    if out < 0.0 or out > 180.0:
        raise ValueError(f"{name} must lie in [0, 180] degrees, got {value!r}")
    return out


# ---------------------------------------------------------------------------
# Frozen dataclasses
# ---------------------------------------------------------------------------


@dataclass(frozen=True)
class GWInspiralSummary:
    """Summary of leading-order quadrupole inspiral observables for a compact binary.

    Bundles source-frame and detector-frame mass parameters, instantaneous
    chirping rate, remaining coalescence time, face-on strain amplitude, and
    inclination-projected polarization amplitudes at a given detector-frame
    gravitational-wave frequency :math:`f_{\\mathrm{gw}}`.

    All fields are validated on construction.
    """

    m1_msun: float
    m2_msun: float
    total_mass_msun: float
    symmetric_mass_ratio: float
    chirp_mass_source_msun: float
    redshift: float
    chirp_mass_det_msun: float
    luminosity_distance_mpc: float
    freq_gw_hz: float
    inclination_deg: float
    df_dt_hz_s: float
    time_to_coalescence_s: float
    strain_amplitude_h0: float
    a_plus: float
    a_cross: float
    h_plus_amplitude: float
    h_cross_amplitude: float

    def __post_init__(self) -> None:
        _validate_positive(self.m1_msun, "m1_msun")
        _validate_positive(self.m2_msun, "m2_msun")
        _validate_positive(self.total_mass_msun, "total_mass_msun")
        eta = _validate_positive(self.symmetric_mass_ratio, "symmetric_mass_ratio")
        if eta > 0.25 + 1.0e-15:
            raise ValueError(f"symmetric_mass_ratio must lie in (0, 0.25], got {self.symmetric_mass_ratio!r}")
        _validate_positive(self.chirp_mass_source_msun, "chirp_mass_source_msun")
        _validate_non_negative(self.redshift, "redshift")
        _validate_positive(self.chirp_mass_det_msun, "chirp_mass_det_msun")
        _validate_positive(self.luminosity_distance_mpc, "luminosity_distance_mpc")
        _validate_positive(self.freq_gw_hz, "freq_gw_hz")
        _validate_inclination_deg(self.inclination_deg, "inclination_deg")
        _validate_positive(self.df_dt_hz_s, "df_dt_hz_s")
        _validate_positive(self.time_to_coalescence_s, "time_to_coalescence_s")
        _validate_positive(self.strain_amplitude_h0, "strain_amplitude_h0")
        a_plus = _validate_finite_float(self.a_plus, "a_plus")
        if a_plus < 0.5 - 1.0e-15 or a_plus > 1.0 + 1.0e-15:
            raise ValueError(f"a_plus must lie in [0.5, 1.0], got {self.a_plus!r}")
        a_cross = _validate_finite_float(self.a_cross, "a_cross")
        if a_cross < -1.0 - 1.0e-15 or a_cross > 1.0 + 1.0e-15:
            raise ValueError(f"a_cross must lie in [-1.0, 1.0], got {self.a_cross!r}")
        _validate_positive(self.h_plus_amplitude, "h_plus_amplitude")
        _validate_finite_float(self.h_cross_amplitude, "h_cross_amplitude")


@dataclass(frozen=True)
class StandardSirenH0Result:
    """Low-redshift gravitational-wave standard siren :math:`H_0` measurement.

    Represents the Hubble-flow estimate

    .. math::
        H_0 = \\frac{v_{\\mathrm{rec}} - v_{\\mathrm{pec}}}{D_L}

    together with its first-order propagated 1-sigma uncertainty
    :math:`\\sigma_{H_0}` from host-galaxy peculiar velocity and luminosity
    distance uncertainties (Schutz 1986; Abbott et al. 2017, Nature, 551, 85).
    """

    v_recession_kms: float
    v_peculiar_kms: float
    v_hubble_kms: float
    luminosity_distance_mpc: float
    sigma_v_pec_kms: float
    sigma_dl_mpc: float
    h0_kms_mpc: float
    sigma_h0_kms_mpc: float

    def __post_init__(self) -> None:
        v_rec = _validate_finite_float(self.v_recession_kms, "v_recession_kms")
        v_pec = _validate_finite_float(self.v_peculiar_kms, "v_peculiar_kms")
        if v_rec <= v_pec:
            raise ValueError(
                f"v_recession_kms must be strictly greater than v_peculiar_kms, "
                f"got v_recession_kms={v_rec!r}, v_peculiar_kms={v_pec!r}"
            )
        _validate_positive(self.v_hubble_kms, "v_hubble_kms")
        _validate_positive(self.luminosity_distance_mpc, "luminosity_distance_mpc")
        _validate_non_negative(self.sigma_v_pec_kms, "sigma_v_pec_kms")
        _validate_non_negative(self.sigma_dl_mpc, "sigma_dl_mpc")
        _validate_positive(self.h0_kms_mpc, "h0_kms_mpc")
        _validate_non_negative(self.sigma_h0_kms_mpc, "sigma_h0_kms_mpc")


# ---------------------------------------------------------------------------
# Core physical functions
# ---------------------------------------------------------------------------


def symmetric_mass_ratio(m1_msun: float, m2_msun: float) -> float:
    """Compute the symmetric mass ratio :math:`\\eta` of a binary.

    .. math::
        \\eta = \\frac{m_1 m_2}{(m_1 + m_2)^2} \\in (0, 0.25].

    Evaluated via the mass ratio :math:`q = \\min(m_1, m_2) / \\max(m_1, m_2)`
    as :math:`\\eta = q / (1 + q)^2` to prevent floating-point overflow for
    extreme masses.

    Parameters
    ----------
    m1_msun : float
        Primary component mass in solar masses (:math:`> 0`).
    m2_msun : float
        Secondary component mass in solar masses (:math:`> 0`).

    Returns
    -------
    float
        Dimensionless symmetric mass ratio :math:`\\eta \\in (0, 0.25]`,
        reaching :math:`0.25` for equal-mass binaries (:math:`m_1 = m_2`).

    References
    ----------
    - Maggiore, M. (2008), *Gravitational Waves. Vol. 1*, Ch. 4.
    """
    m1 = _validate_positive(m1_msun, "m1_msun")
    m2 = _validate_positive(m2_msun, "m2_msun")
    if m1 >= m2:
        q = m2 / m1
    else:
        q = m1 / m2
    denom = 1.0 + q
    return q / (denom * denom)


def chirp_mass_msun(m1_msun: float, m2_msun: float) -> float:
    """Compute the gravitational-wave chirp mass :math:`\\mathcal{M}_c` in solar masses.

    .. math::
        \\mathcal{M}_c = \\frac{(m_1 m_2)^{3/5}}{(m_1 + m_2)^{1/5}}
                       = (m_1 + m_2) \\eta^{3/5}.

    For equal-mass binaries (:math:`m_1 = m_2 = m`),
    :math:`\\mathcal{M}_c = 2^{-1/5} m \\approx 0.87055\\,m`. For GW170817
    (:math:`m_1 = m_2 = 1.365\\,M_\\odot`),
    :math:`\\mathcal{M}_c \\approx 1.188\\,M_\\odot`.

    Evaluated via :math:`m_{\\max} q^{3/5} (1 + q)^{-1/5}` with
    :math:`q = \\min(m_1, m_2) / \\max(m_1, m_2)` to avoid intermediate
    overflow for arbitrarily large masses.

    Parameters
    ----------
    m1_msun : float
        Primary component mass in solar masses (:math:`> 0`).
    m2_msun : float
        Secondary component mass in solar masses (:math:`> 0`).

    Returns
    -------
    float
        Chirp mass :math:`\\mathcal{M}_c` in solar masses.

    References
    ----------
    - Peters, P. C. (1964), Phys. Rev., 136, B1224.
    - Maggiore, M. (2008), *Gravitational Waves. Vol. 1*, Eq. 4.19.
    - Abbott, B. P., et al. (2017), Phys. Rev. Lett., 119, 161101 (GW170817).
    """
    m1 = _validate_positive(m1_msun, "m1_msun")
    m2 = _validate_positive(m2_msun, "m2_msun")
    if m1 >= m2:
        m_max = m1
        q = m2 / m1
    else:
        m_max = m2
        q = m1 / m2
    return m_max * math.pow(q, 0.6) / math.pow(1.0 + q, 0.2)


def redshifted_chirp_mass_msun(m_chirp_source_msun: float, redshift: float) -> float:
    """Convert source-frame chirp mass to detector-frame (redshifted) chirp mass.

    .. math::
        \\mathcal{M}_{c,\\mathrm{det}} = (1 + z) \\mathcal{M}_c.

    Because gravitational-wave frequencies are cosmologically redshifted by
    :math:`(1 + z)^{-1}` while all timescales are dilated by :math:`(1 + z)`,
    the waveform phase evolution depends on mass solely through the
    detector-frame combination :math:`(1 + z) \\mathcal{M}_c`.

    Parameters
    ----------
    m_chirp_source_msun : float
        Source-frame chirp mass :math:`\\mathcal{M}_c` in solar masses (:math:`> 0`).
    redshift : float
        Cosmological redshift :math:`z` (:math:`\\ge 0`).

    Returns
    -------
    float
        Detector-frame chirp mass :math:`\\mathcal{M}_{c,\\mathrm{det}}` in solar masses.

    References
    ----------
    - Schutz, B. F. (1986), Nature, 323, 310.
    - Maggiore, M. (2008), *Gravitational Waves. Vol. 1*, Section 4.1.4.
    """
    mc = _validate_positive(m_chirp_source_msun, "m_chirp_source_msun")
    z = _validate_non_negative(redshift, "redshift")
    return (1.0 + z) * mc


def gw_inspiral_df_dt_hz_s(m_chirp_det_msun: float, freq_gw_hz: float) -> float:
    """Compute the leading-order quadrupole gravitational-wave chirping rate.

    .. math::
        \\frac{df}{dt}
        = \\frac{96}{5} \\pi^{8/3}
          \\left(\\frac{G \\mathcal{M}_{c,\\mathrm{det}}}{c^3}\\right)^{5/3}
          f^{11/3}

    in :math:`\\mathrm{Hz\\,s^{-1}}` (Peters 1964; Maggiore 2008, Eq. 4.19).

    Parameters
    ----------
    m_chirp_det_msun : float
        Detector-frame chirp mass :math:`\\mathcal{M}_{c,\\mathrm{det}}` in
        solar masses (:math:`> 0`).
    freq_gw_hz : float
        Detector-frame gravitational-wave frequency :math:`f` in Hz (:math:`> 0`),
        equal to twice the orbital frequency for a circular binary.

    Returns
    -------
    float
        Instantaneous frequency derivative :math:`df/dt` in :math:`\\mathrm{Hz\\,s^{-1}}`.

    References
    ----------
    - Peters, P. C. (1964), Phys. Rev., 136, B1224.
    - Maggiore, M. (2008), *Gravitational Waves. Vol. 1*, Eq. 4.19.
    """
    mc_det = _validate_positive(m_chirp_det_msun, "m_chirp_det_msun")
    f_gw = _validate_positive(freq_gw_hz, "freq_gw_hz")
    t_chirp = mc_det * T_SUN_S
    return (
        (96.0 / 5.0)
        * math.pow(math.pi, 8.0 / 3.0)
        * math.pow(t_chirp, 5.0 / 3.0)
        * math.pow(f_gw, 11.0 / 3.0)
    )


def gw_time_to_coalescence_s(m_chirp_det_msun: float, freq_gw_hz: float) -> float:
    """Compute the leading-order Newtonian time to coalescence :math:`t_c(f)`.

    Exact analytical integral of :math:`(df/dt)^{-1}` from :math:`f` to
    :math:`\\infty` (Peters 1964; Maggiore 2008, Eq. 4.21):

    .. math::
        t_c(f)
        = \\frac{5}{256}
          \\left(\\frac{G \\mathcal{M}_{c,\\mathrm{det}}}{c^3}\\right)^{-5/3}
          (\\pi f)^{-8/3},

    which satisfies the exact identities :math:`dt_c / df = -(df/dt)^{-1}` and
    :math:`t_c(f) = \\frac{3}{8} f / (df/dt)`.

    Parameters
    ----------
    m_chirp_det_msun : float
        Detector-frame chirp mass :math:`\\mathcal{M}_{c,\\mathrm{det}}` in
        solar masses (:math:`> 0`).
    freq_gw_hz : float
        Detector-frame gravitational-wave frequency :math:`f` in Hz (:math:`> 0`).

    Returns
    -------
    float
        Remaining time to coalescence :math:`t_c(f)` in seconds.

    References
    ----------
    - Peters, P. C. (1964), Phys. Rev., 136, B1224.
    - Maggiore, M. (2008), *Gravitational Waves. Vol. 1*, Eq. 4.21.
    """
    mc_det = _validate_positive(m_chirp_det_msun, "m_chirp_det_msun")
    f_gw = _validate_positive(freq_gw_hz, "freq_gw_hz")
    t_chirp = mc_det * T_SUN_S
    return (5.0 / 256.0) * math.pow(t_chirp, -5.0 / 3.0) * math.pow(math.pi * f_gw, -8.0 / 3.0)


def gw_strain_amplitude_h0(
    m_chirp_det_msun: float,
    luminosity_distance_mpc: float,
    freq_gw_hz: float,
) -> float:
    """Compute the characteristic face-on quadrupole GW strain amplitude :math:`h_0`.

    .. math::
        h_0
        = \\frac{4}{D_L}
          \\left(\\frac{G \\mathcal{M}_{c,\\mathrm{det}}}{c^2}\\right)^{5/3}
          \\left(\\frac{\\pi f}{c}\\right)^{2/3}

    (Schutz 1986; Maggiore 2008, Eq. 4.189). The plus and cross polarization
    amplitudes for an arbitrary orbital inclination :math:`\\iota` are
    :math:`h_{+,0} = h_0 A_+(\\iota)` and :math:`h_{\\times,0} = h_0 A_\\times(\\iota)`.

    Parameters
    ----------
    m_chirp_det_msun : float
        Detector-frame chirp mass :math:`\\mathcal{M}_{c,\\mathrm{det}}` in
        solar masses (:math:`> 0`).
    luminosity_distance_mpc : float
        Luminosity distance :math:`D_L` in Mpc (:math:`> 0`).
    freq_gw_hz : float
        Detector-frame gravitational-wave frequency :math:`f` in Hz (:math:`> 0`).

    Returns
    -------
    float
        Dimensionless characteristic face-on strain amplitude :math:`h_0`.

    References
    ----------
    - Schutz, B. F. (1986), Nature, 323, 310.
    - Maggiore, M. (2008), *Gravitational Waves. Vol. 1*, Eqs. 4.189--4.190.
    """
    mc_det = _validate_positive(m_chirp_det_msun, "m_chirp_det_msun")
    dl_mpc = _validate_positive(luminosity_distance_mpc, "luminosity_distance_mpc")
    f_gw = _validate_positive(freq_gw_hz, "freq_gw_hz")

    dl_cm = dl_mpc * MPC_CM
    rg_chirp_cm = mc_det * R_SUN_GEOM_CM
    return (4.0 / dl_cm) * math.pow(rg_chirp_cm, 5.0 / 3.0) * math.pow(math.pi * f_gw / C_CM_S, 2.0 / 3.0)


def gw_inclination_amplitudes(inclination_deg: float) -> tuple[float, float]:
    """Compute the quadrupole GW polarization inclination factors :math:`(A_+, A_\\times)`.

    .. math::
        A_+(\\iota) = \\frac{1 + \\cos^2 \\iota}{2}, \\qquad
        A_\\times(\\iota) = \\cos \\iota

    (Schutz 1986; Maggiore 2008, Eq. 4.30).

    - Face-on (:math:`\\iota = 0^\\circ`): ``(1.0, 1.0)`` (circularly polarized).
    - Edge-on (:math:`\\iota = 90^\\circ`): ``(0.5, 0.0)`` (linearly polarized).
    - Face-off (:math:`\\iota = 180^\\circ`): ``(1.0, -1.0)`` (opposite-handed circular).

    Parameters
    ----------
    inclination_deg : float
        Angle :math:`\\iota` between the binary orbital angular momentum vector
        and the line of sight, in degrees (:math:`0 \\le \\iota \\le 180`).

    Returns
    -------
    tuple[float, float]
        ``(a_plus, a_cross)`` dimensionless inclination amplitude factors.

    References
    ----------
    - Schutz, B. F. (1986), Nature, 323, 310.
    - Maggiore, M. (2008), *Gravitational Waves. Vol. 1*, Eq. 4.30.
    """
    inc = _validate_inclination_deg(inclination_deg, "inclination_deg")
    if inc == 90.0:
        cos_i = 0.0
    else:
        cos_i = math.cos(math.radians(inc))
    a_plus = 0.5 * (1.0 + cos_i * cos_i)
    a_cross = cos_i
    return (a_plus, a_cross)


def standard_siren_h0_kms_mpc(
    v_recession_kms: float,
    v_peculiar_kms: float,
    luminosity_distance_mpc: float,
    *,
    sigma_v_pec_kms: float = DEFAULT_SIGMA_V_PEC_KMS,
    sigma_dl_mpc: float = 0.0,
) -> tuple[float, float]:
    """Estimate the Hubble constant :math:`H_0` from a low-redshift standard siren.

    In the local Hubble flow (:math:`z \\ll 1`), the recession velocity
    corrected for the host galaxy's line-of-sight peculiar velocity gives
    (Schutz 1986; Abbott et al. 2017, Nature, 551, 85):

    .. math::
        v_H = v_{\\mathrm{rec}} - v_{\\mathrm{pec}}, \\qquad
        H_0 = \\frac{v_H}{D_L}.

    Assuming independent Gaussian uncertainties :math:`\\sigma_{v,\\mathrm{pec}}`
    and :math:`\\sigma_{D_L}`, first-order error propagation yields:

    .. math::
        \\sigma_{H_0}
        = H_0 \\sqrt{
            \\left(\\frac{\\sigma_{v,\\mathrm{pec}}}{v_H}\\right)^2
            + \\left(\\frac{\\sigma_{D_L}}{D_L}\\right)^2
          }
        = \\frac{1}{D_L} \\sqrt{\\sigma_{v,\\mathrm{pec}}^2 + (H_0 \\sigma_{D_L})^2}.

    Parameters
    ----------
    v_recession_kms : float
        Host-galaxy CMB-frame recession velocity :math:`v_{\\mathrm{rec}}` in
        :math:`\\mathrm{km\\,s^{-1}}`. Must satisfy
        ``v_recession_kms > v_peculiar_kms``.
    v_peculiar_kms : float
        Estimated host-galaxy line-of-sight peculiar velocity
        :math:`v_{\\mathrm{pec}}` in :math:`\\mathrm{km\\,s^{-1}}`.
    luminosity_distance_mpc : float
        Gravitational-wave luminosity distance :math:`D_L` in Mpc (:math:`> 0`).
    sigma_v_pec_kms : float, optional
        1-sigma uncertainty on :math:`v_{\\mathrm{pec}}` in
        :math:`\\mathrm{km\\,s^{-1}}` (:math:`\\ge 0`; default ``150.0``).
    sigma_dl_mpc : float, optional
        1-sigma uncertainty on :math:`D_L` in Mpc (:math:`\\ge 0`; default ``0.0``).

    Returns
    -------
    tuple[float, float]
        ``(h0_kms_mpc, sigma_h0_kms_mpc)`` in :math:`\\mathrm{km\\,s^{-1}\\,Mpc^{-1}}`.

    References
    ----------
    - Schutz, B. F. (1986), Nature, 323, 310.
    - Abbott, B. P., et al. (2017), Nature, 551, 85 (GW170817 / NGC 4993:
      :math:`v_H \\approx 3017\\,\\mathrm{km\\,s^{-1}}`,
      :math:`D_L \\approx 43.8\\,\\mathrm{Mpc}` gives
      :math:`H_0 \\approx 68.9\\,\\mathrm{km\\,s^{-1}\\,Mpc^{-1}}`).
    """
    v_rec = _validate_finite_float(v_recession_kms, "v_recession_kms")
    v_pec = _validate_finite_float(v_peculiar_kms, "v_peculiar_kms")
    if v_rec <= v_pec:
        raise ValueError(
            f"v_recession_kms must be strictly greater than v_peculiar_kms, "
            f"got v_recession_kms={v_rec!r}, v_peculiar_kms={v_pec!r}"
        )
    dl_mpc = _validate_positive(luminosity_distance_mpc, "luminosity_distance_mpc")
    sig_v = _validate_non_negative(sigma_v_pec_kms, "sigma_v_pec_kms")
    sig_dl = _validate_non_negative(sigma_dl_mpc, "sigma_dl_mpc")

    v_hubble = v_rec - v_pec
    h0 = v_hubble / dl_mpc
    sigma_h0 = math.hypot(sig_v, h0 * sig_dl) / dl_mpc
    return (h0, sigma_h0)


# ---------------------------------------------------------------------------
# Summary builders returning frozen dataclasses
# ---------------------------------------------------------------------------


def gw_inspiral_summary(
    m1_msun: float,
    m2_msun: float,
    luminosity_distance_mpc: float,
    freq_gw_hz: float,
    *,
    redshift: float = 0.0,
    inclination_deg: float = 0.0,
) -> GWInspiralSummary:
    """Build a complete :class:`GWInspiralSummary` for a compact binary inspiral.

    Parameters
    ----------
    m1_msun : float
        Source-frame primary mass in solar masses (:math:`> 0`).
    m2_msun : float
        Source-frame secondary mass in solar masses (:math:`> 0`).
    luminosity_distance_mpc : float
        Luminosity distance :math:`D_L` in Mpc (:math:`> 0`).
    freq_gw_hz : float
        Detector-frame gravitational-wave frequency :math:`f` in Hz (:math:`> 0`).
    redshift : float, optional
        Cosmological redshift :math:`z` (:math:`\\ge 0`; default ``0.0``).
    inclination_deg : float, optional
        Orbital inclination angle in degrees (:math:`0 \\le \\iota \\le 180`;
        default ``0.0`` face-on).

    Returns
    -------
    GWInspiralSummary
        Frozen summary dataclass containing mass, frequency-evolution,
        coalescence-time, strain, and polarization quantities.
    """
    m1 = _validate_positive(m1_msun, "m1_msun")
    m2 = _validate_positive(m2_msun, "m2_msun")
    dl_mpc = _validate_positive(luminosity_distance_mpc, "luminosity_distance_mpc")
    f_gw = _validate_positive(freq_gw_hz, "freq_gw_hz")
    z = _validate_non_negative(redshift, "redshift")
    inc = _validate_inclination_deg(inclination_deg, "inclination_deg")

    eta = symmetric_mass_ratio(m1, m2)
    mc_src = chirp_mass_msun(m1, m2)
    mc_det = redshifted_chirp_mass_msun(mc_src, z)
    df_dt = gw_inspiral_df_dt_hz_s(mc_det, f_gw)
    tc_s = gw_time_to_coalescence_s(mc_det, f_gw)
    h0 = gw_strain_amplitude_h0(mc_det, dl_mpc, f_gw)
    a_plus, a_cross = gw_inclination_amplitudes(inc)

    return GWInspiralSummary(
        m1_msun=m1,
        m2_msun=m2,
        total_mass_msun=m1 + m2,
        symmetric_mass_ratio=eta,
        chirp_mass_source_msun=mc_src,
        redshift=z,
        chirp_mass_det_msun=mc_det,
        luminosity_distance_mpc=dl_mpc,
        freq_gw_hz=f_gw,
        inclination_deg=inc,
        df_dt_hz_s=df_dt,
        time_to_coalescence_s=tc_s,
        strain_amplitude_h0=h0,
        a_plus=a_plus,
        a_cross=a_cross,
        h_plus_amplitude=h0 * a_plus,
        h_cross_amplitude=h0 * a_cross,
    )


def standard_siren_h0_summary(
    v_recession_kms: float,
    v_peculiar_kms: float,
    luminosity_distance_mpc: float,
    *,
    sigma_v_pec_kms: float = DEFAULT_SIGMA_V_PEC_KMS,
    sigma_dl_mpc: float = 0.0,
) -> StandardSirenH0Result:
    """Build a :class:`StandardSirenH0Result` for a low-redshift standard siren.

    Parameters
    ----------
    v_recession_kms : float
        Host-galaxy recession velocity in :math:`\\mathrm{km\\,s^{-1}}`.
    v_peculiar_kms : float
        Host-galaxy peculiar velocity in :math:`\\mathrm{km\\,s^{-1}}`.
    luminosity_distance_mpc : float
        Luminosity distance :math:`D_L` in Mpc (:math:`> 0`).
    sigma_v_pec_kms : float, optional
        1-sigma peculiar-velocity uncertainty in :math:`\\mathrm{km\\,s^{-1}}`
        (:math:`\\ge 0`; default ``150.0``).
    sigma_dl_mpc : float, optional
        1-sigma luminosity-distance uncertainty in Mpc (:math:`\\ge 0`;
        default ``0.0``).

    Returns
    -------
    StandardSirenH0Result
        Frozen dataclass containing the Hubble-flow velocity, :math:`H_0`,
        and 1-sigma propagated uncertainty.
    """
    h0, sigma_h0 = standard_siren_h0_kms_mpc(
        v_recession_kms,
        v_peculiar_kms,
        luminosity_distance_mpc,
        sigma_v_pec_kms=sigma_v_pec_kms,
        sigma_dl_mpc=sigma_dl_mpc,
    )
    v_rec = float(v_recession_kms)
    v_pec = float(v_peculiar_kms)
    return StandardSirenH0Result(
        v_recession_kms=v_rec,
        v_peculiar_kms=v_pec,
        v_hubble_kms=v_rec - v_pec,
        luminosity_distance_mpc=float(luminosity_distance_mpc),
        sigma_v_pec_kms=float(sigma_v_pec_kms),
        sigma_dl_mpc=float(sigma_dl_mpc),
        h0_kms_mpc=h0,
        sigma_h0_kms_mpc=sigma_h0,
    )
