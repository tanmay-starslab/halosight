"""Pure-Python supermassive black hole (SMBH) binary GW inspiral, recoil, and PTA strain.

Zero-dependency, offline utilities for supermassive black hole binary
gravitational-wave (GW) evolution, merger recoil kicks, and pulsar timing array
(PTA) stochastic gravitational-wave background (SGWB) diagnostics without
requiring ``astropy`` or ``scipy``:

- Peters (1964) eccentricity enhancement factor :math:`f(e)` and orbit-averaged
  quadrupole GW luminosity :math:`L_{\\mathrm{GW}}`.
- Peters (1964) circular gravitational-wave coalescence timescale
  :math:`t_{\\mathrm{GW}}` illustrating the classic final-parsec problem.
- González et al. (2007) numerical-relativity non-spinning mass-asymmetry GW
  recoil velocity :math:`v_{\\mathrm{kick}}`.
- Phinney (2001) and NANOGrav 15-yr (Agazie et al. 2023) stochastic GW
  background characteristic strain :math:`h_c(f)` and dimensionless energy
  density spectrum :math:`\\Omega_{\\mathrm{GW}}(f)`.
- Auxiliary binary diagnostics: symmetric mass ratio :math:`\\eta`, chirp mass
  :math:`\\mathcal{M}`, quadrupole GW frequency :math:`f_{\\mathrm{GW}}`, and
  frozen summary dataclasses.

References
----------
- Peters, P. C. (1964), Phys. Rev., 136, B1224, Eqs. 5.4 and 5.10 (quadrupole
  gravitational radiation luminosity, eccentricity enhancement factor, and
  circular orbital decay coalescence time).
- Phinney, E. S. (2001), arXiv:astro-ph/0108028 (practical theorem relating
  coalescing SMBH binary populations to the stochastic GW background
  characteristic strain :math:`h_c(f) \\propto f^{-2/3}` and energy density
  :math:`\\Omega_{\\mathrm{GW}}(f)`).
- González, J. A., Sperhake, U., Brügmann, B., Hannam, M., & Husa, S. (2007),
  PRL, 98, 091101 (numerical-relativity fit for maximum non-spinning GW recoil
  velocity from unequal-mass black hole mergers).
- Sesana, A., Vecchio, A., & Colacino, C. N. (2008), MNRAS, 390, 192
  (astrophysical SMBH binary population synthesis and PTA strain spectrum).
- Agazie, G., et al. (NANOGrav Collaboration) (2023), ApJL, 951, L8 (NANOGrav
  15-yr evidence for a stochastic gravitational-wave background with
  :math:`A_{\\mathrm{yr}} \\approx 2.4 \\times 10^{-15}` at
  :math:`\\alpha = -2/3`).
"""

from __future__ import annotations

import math
from dataclasses import dataclass
from typing import Any

__all__ = [
    "C_CGS",
    "F_YR_HZ",
    "GM_SUN_CGS",
    "GONZALEZ07_A_KMS",
    "GONZALEZ07_B",
    "GYR_S",
    "G_CGS",
    "INSPIRAL_STRAIN_ALPHA",
    "JULIAN_YEAR_S",
    "MPC_CM",
    "MSUN_G",
    "NANOGRAV15_A_YR",
    "PC_CM",
    "PLANCK18_H0_KMS_MPC",
    "PTABackgroundPoint",
    "SMBHBinarySummary",
    "chirp_mass_msun",
    "gonzalez07_nonspinning_recoil_kms",
    "gw_background_omega_gw",
    "keplerian_gw_frequency_hz",
    "peters64_circular_coalescence_time_gyr",
    "peters64_eccentricity_enhancement",
    "peters64_gw_luminosity_erg_s",
    "pta_characteristic_strain",
    "summarize_pta_background",
    "summarize_smbh_binary",
    "symmetric_mass_ratio",
]

#: Newtonian gravitational constant [cm^3 g^-1 s^-2] (CODATA 2018).
G_CGS: float = 6.674_30e-8

#: Speed of light in vacuum [cm s^-1] (exact SI definition).
C_CGS: float = 2.997_924_58e10

#: Nominal solar mass parameter GM_sun [cm^3 s^-2] (IAU 2015 Resolution B3).
GM_SUN_CGS: float = 1.327_124_4e26

#: Nominal solar mass [g] derived from GM_SUN_CGS / G_CGS.
MSUN_G: float = GM_SUN_CGS / G_CGS

#: Parsec in centimeters [cm] (IAU 2012/2015 exact definition).
PC_CM: float = 3.085_677_581_491_367_3e18

#: Megaparsec in centimeters [cm].
MPC_CM: float = 3.085_677_581_491_367_3e24

#: Julian year in seconds [s] (365.25 * 86400).
JULIAN_YEAR_S: float = 365.25 * 86_400.0

#: Gigayear in seconds [s].
GYR_S: float = 1.0e9 * JULIAN_YEAR_S

#: Reference frequency 1 / yr [Hz] used in PTA characteristic strain spectra.
F_YR_HZ: float = 1.0 / JULIAN_YEAR_S

#: González et al. (2007, PRL 98, 091101) non-spinning recoil amplitude [km s^-1].
GONZALEZ07_A_KMS: float = 1.2e4

#: González et al. (2007, PRL 98, 091101) dimensionless mass-ratio fit parameter.
GONZALEZ07_B: float = -0.93

#: NANOGrav 15-yr median SGWB strain amplitude at f = 1 yr^-1 (Agazie et al. 2023).
NANOGRAV15_A_YR: float = 2.4e-15

#: Canonical circular GW-driven inspiral strain spectral index (Phinney 2001).
INSPIRAL_STRAIN_ALPHA: float = -2.0 / 3.0

#: Planck 2018 Hubble constant H_0 [km s^-1 Mpc^-1].
PLANCK18_H0_KMS_MPC: float = 67.66


@dataclass(frozen=True)
class SMBHBinarySummary:
    """Summary of derived SMBH binary gravitational-wave and merger properties.

    Attributes
    ----------
    m1_msun : float
        Primary (or first) black hole mass :math:`m_1` in :math:`M_\\odot`.
    m2_msun : float
        Secondary (or second) black hole mass :math:`m_2` in :math:`M_\\odot`.
    total_mass_msun : float
        Total binary mass :math:`M_{\\mathrm{tot}} = m_1 + m_2` in :math:`M_\\odot`.
    mass_ratio : float
        Dimensionless mass ratio :math:`q = \\min(m_1, m_2) / \\max(m_1, m_2) \\in (0, 1]`.
    symmetric_mass_ratio : float
        Symmetric mass ratio :math:`\\eta = m_1 m_2 / (m_1 + m_2)^2 \\in (0, 0.25]`.
    chirp_mass_msun : float
        Binary chirp mass :math:`\\mathcal{M} = (m_1 m_2)^{3/5} / (m_1 + m_2)^{1/5}`
        in :math:`M_\\odot`.
    sep_pc : float
        Orbital semi-major axis :math:`a` in :math:`\\mathrm{pc}`.
    ecc : float
        Orbital eccentricity :math:`e \\in [0, 1)`.
    gw_frequency_hz : float
        Dominant quadrupole gravitational-wave frequency :math:`f_{\\mathrm{GW}} = 2 f_{\\mathrm{orb}}`
        in :math:`\\mathrm{Hz}`.
    gw_luminosity_erg_s : float
        Peters (1964) orbit-averaged GW luminosity :math:`L_{\\mathrm{GW}}` in
        :math:`\\mathrm{erg\\,s^{-1}}`.
    circular_coalescence_time_gyr : float
        Peters (1964) circular GW coalescence timescale :math:`t_{\\mathrm{GW}}` in
        :math:`\\mathrm{Gyr}`.
    nonspinning_recoil_kms : float
        González et al. (2007) non-spinning mass-asymmetry merger recoil velocity
        :math:`v_{\\mathrm{kick}}` in :math:`\\mathrm{km\\,s^{-1}}`.
    """

    m1_msun: float
    m2_msun: float
    total_mass_msun: float
    mass_ratio: float
    symmetric_mass_ratio: float
    chirp_mass_msun: float
    sep_pc: float
    ecc: float
    gw_frequency_hz: float
    gw_luminosity_erg_s: float
    circular_coalescence_time_gyr: float
    nonspinning_recoil_kms: float


@dataclass(frozen=True)
class PTABackgroundPoint:
    """Stochastic GW background spectrum evaluated at a single frequency.

    Attributes
    ----------
    freq_hz : float
        Observed gravitational-wave frequency :math:`f` in :math:`\\mathrm{Hz}`.
    h_c : float
        Dimensionless characteristic strain :math:`h_c(f)`.
    omega_gw : float
        Dimensionless GW energy density per logarithmic frequency interval
        :math:`\\Omega_{\\mathrm{GW}}(f)`.
    a_yr : float
        Characteristic strain amplitude :math:`A_{\\mathrm{yr}}` at
        :math:`f = 1\\,\\mathrm{yr}^{-1}`.
    alpha_strain : float
        Power-law spectral index :math:`\\alpha` of :math:`h_c(f)`.
    h0_kms_mpc : float
        Hubble constant :math:`H_0` in :math:`\\mathrm{km\\,s^{-1}\\,Mpc^{-1}}`.
    """

    freq_hz: float
    h_c: float
    omega_gw: float
    a_yr: float
    alpha_strain: float
    h0_kms_mpc: float


def _is_bool_like(value: Any) -> bool:
    return isinstance(value, bool) or type(value).__name__ == "bool_"


def _require_finite_float(value: Any, name: str) -> float:
    if _is_bool_like(value) or not isinstance(value, (int, float)):
        raise ValueError(
            f"{name} must be a finite real number, got {type(value).__name__}"
        )
    out = float(value)
    if not math.isfinite(out):
        raise ValueError(f"{name} must be finite, got {value!r}")
    return out


def _require_positive_float(value: Any, name: str) -> float:
    out = _require_finite_float(value, name)
    if out <= 0.0:
        raise ValueError(f"{name} must be strictly positive, got {out!r}")
    return out


def _require_non_negative_float(value: Any, name: str) -> float:
    out = _require_finite_float(value, name)
    if out < 0.0:
        raise ValueError(f"{name} must be non-negative, got {out!r}")
    return out


def _require_eccentricity(ecc: Any, name: str = "ecc") -> float:
    out = _require_finite_float(ecc, name)
    if not (0.0 <= out < 1.0):
        raise ValueError(f"{name} must satisfy 0 <= {name} < 1, got {out!r}")
    return out


def symmetric_mass_ratio(m1_msun: float, m2_msun: float) -> float:
    """Compute the symmetric mass ratio :math:`\\eta = m_1 m_2 / (m_1 + m_2)^2`.

    Parameters
    ----------
    m1_msun : float
        First black hole mass in :math:`M_\\odot` (strictly positive).
    m2_msun : float
        Second black hole mass in :math:`M_\\odot` (strictly positive).

    Returns
    -------
    float
        Symmetric mass ratio :math:`\\eta \\in (0, 0.25]`, achieving
        :math:`\\eta = 0.25` for equal-mass binaries.
    """
    m1 = _require_positive_float(m1_msun, "m1_msun")
    m2 = _require_positive_float(m2_msun, "m2_msun")
    # Express in terms of q = min/max <= 1 to avoid overflow for extreme masses.
    q = min(m1, m2) / max(m1, m2)
    denom = 1.0 + q
    return q / (denom * denom)


def chirp_mass_msun(m1_msun: float, m2_msun: float) -> float:
    """Compute the binary chirp mass :math:`\\mathcal{M}` in :math:`M_\\odot`.

    .. math::

        \\mathcal{M} = \\frac{(m_1 m_2)^{3/5}}{(m_1 + m_2)^{1/5}}
                     = (m_1 + m_2)\\,\\eta^{3/5}

    Parameters
    ----------
    m1_msun : float
        First black hole mass in :math:`M_\\odot` (strictly positive).
    m2_msun : float
        Second black hole mass in :math:`M_\\odot` (strictly positive).

    Returns
    -------
    float
        Chirp mass :math:`\\mathcal{M}` in :math:`M_\\odot`.
    """
    m1 = _require_positive_float(m1_msun, "m1_msun")
    m2 = _require_positive_float(m2_msun, "m2_msun")
    eta = symmetric_mass_ratio(m1, m2)
    return (m1 + m2) * math.pow(eta, 0.6)


def keplerian_gw_frequency_hz(
    m1_msun: float,
    m2_msun: float,
    sep_pc: float,
) -> float:
    """Compute the dominant quadrupole GW frequency of a Keplerian binary.

    For a circular binary of semi-major axis :math:`a` and total mass
    :math:`M = m_1 + m_2`, gravitational radiation is emitted at twice the
    Keplerian orbital frequency:

    .. math::

        f_{\\mathrm{GW}} = 2 f_{\\mathrm{orb}}
                         = \\frac{1}{\\pi} \\sqrt{\\frac{G (m_1 + m_2)}{a^3}}

    Parameters
    ----------
    m1_msun : float
        First black hole mass in :math:`M_\\odot` (strictly positive).
    m2_msun : float
        Second black hole mass in :math:`M_\\odot` (strictly positive).
    sep_pc : float
        Orbital semi-major axis :math:`a` in :math:`\\mathrm{pc}` (strictly positive).

    Returns
    -------
    float
        Quadrupole GW frequency :math:`f_{\\mathrm{GW}}` in :math:`\\mathrm{Hz}`.
    """
    m1 = _require_positive_float(m1_msun, "m1_msun")
    m2 = _require_positive_float(m2_msun, "m2_msun")
    a_pc = _require_positive_float(sep_pc, "sep_pc")
    gm_tot = GM_SUN_CGS * (m1 + m2)
    a_cm = a_pc * PC_CM
    omega_orb = math.sqrt(gm_tot / a_cm) / a_cm
    return omega_orb / math.pi


def peters64_eccentricity_enhancement(ecc: float) -> float:
    """Compute the Peters (1964) GW luminosity eccentricity enhancement factor.

    Implements Eq. (5.4) of Peters (1964, Phys. Rev. 136, B1224):

    .. math::

        f(e) = \\frac{1 + \\frac{73}{24} e^2 + \\frac{37}{96} e^4}{(1 - e^2)^{7/2}}

    Parameters
    ----------
    ecc : float
        Orbital eccentricity :math:`e` with :math:`0 \\le e < 1`.

    Returns
    -------
    float
        Dimensionless enhancement factor :math:`f(e) \\ge 1`, equal to ``1.0``
        identically at :math:`e = 0` and strictly increasing with :math:`e`.
    """
    e = _require_eccentricity(ecc, "ecc")
    if e == 0.0:
        return 1.0
    e2 = e * e
    numerator = 1.0 + (73.0 / 24.0) * e2 + (37.0 / 96.0) * e2 * e2
    one_minus_e2 = 1.0 - e2
    return numerator / math.pow(one_minus_e2, 3.5)


def peters64_gw_luminosity_erg_s(
    m1_msun: float,
    m2_msun: float,
    sep_pc: float,
    *,
    ecc: float = 0.0,
) -> float:
    """Compute the Peters (1964) orbit-averaged quadrupole GW luminosity.

    Implements Eq. (5.4) of Peters (1964, Phys. Rev. 136, B1224):

    .. math::

        L_{\\mathrm{GW}} = \\frac{32}{5} \\frac{G^4}{c^5}
                          \\frac{m_1^2 m_2^2 (m_1 + m_2)}{a^5} f(e)

    Evaluated in dimensionless gravitational-radius ratios
    :math:`r_{g,i} / a = G m_i / (c^2 a)` times the Planck luminosity
    :math:`c^5 / G` to prevent floating-point overflow for arbitrary masses.

    Parameters
    ----------
    m1_msun : float
        First black hole mass in :math:`M_\\odot` (strictly positive).
    m2_msun : float
        Second black hole mass in :math:`M_\\odot` (strictly positive).
    sep_pc : float
        Orbital semi-major axis :math:`a` in :math:`\\mathrm{pc}` (strictly positive).
    ecc : float, optional
        Orbital eccentricity :math:`e \\in [0, 1)`. Default is ``0.0`` (circular).

    Returns
    -------
    float
        Orbit-averaged gravitational-wave luminosity :math:`L_{\\mathrm{GW}}`
        in :math:`\\mathrm{erg\\,s^{-1}}`.
    """
    m1 = _require_positive_float(m1_msun, "m1_msun")
    m2 = _require_positive_float(m2_msun, "m2_msun")
    a_pc = _require_positive_float(sep_pc, "sep_pc")
    fe = peters64_eccentricity_enhancement(ecc)

    c2 = C_CGS * C_CGS
    a_cm = a_pc * PC_CM
    rg1_over_a = (GM_SUN_CGS * m1) / (c2 * a_cm)
    rg2_over_a = (GM_SUN_CGS * m2) / (c2 * a_cm)
    rgtot_over_a = rg1_over_a + rg2_over_a
    l_planck_erg_s = (C_CGS**5) / G_CGS

    return (
        (32.0 / 5.0)
        * l_planck_erg_s
        * (rg1_over_a * rg1_over_a)
        * (rg2_over_a * rg2_over_a)
        * rgtot_over_a
        * fe
    )


def peters64_circular_coalescence_time_gyr(
    m1_msun: float,
    m2_msun: float,
    sep_pc: float,
) -> float:
    """Compute the Peters (1964) circular gravitational-wave coalescence time.

    Implements Eq. (5.10) of Peters (1964, Phys. Rev. 136, B1224):

    .. math::

        t_{\\mathrm{GW}} = \\frac{5}{256} \\frac{c^5 a^4}{G^3 m_1 m_2 (m_1 + m_2)}

    For an equal-mass :math:`10^8 + 10^8\\,M_\\odot` SMBH binary,
    :math:`a = 0.01\\,\\mathrm{pc}` merges in
    :math:`\\approx 2.91 \\times 10^{-3}\\,\\mathrm{Gyr}` (:math:`\\approx 2.9\\,\\mathrm{Myr}`),
    whereas :math:`a = 1\\,\\mathrm{pc}` requires
    :math:`\\approx 2.91 \\times 10^5\\,\\mathrm{Gyr}`
    (far exceeding the Hubble time — the classic final-parsec problem).

    Parameters
    ----------
    m1_msun : float
        First black hole mass in :math:`M_\\odot` (strictly positive).
    m2_msun : float
        Second black hole mass in :math:`M_\\odot` (strictly positive).
    sep_pc : float
        Initial circular orbital separation :math:`a` in :math:`\\mathrm{pc}`
        (strictly positive).

    Returns
    -------
    float
        Gravitational-wave merger timescale :math:`t_{\\mathrm{GW}}` in
        :math:`\\mathrm{Gyr}`.
    """
    m1 = _require_positive_float(m1_msun, "m1_msun")
    m2 = _require_positive_float(m2_msun, "m2_msun")
    a_pc = _require_positive_float(sep_pc, "sep_pc")

    c2 = C_CGS * C_CGS
    a_cm = a_pc * PC_CM
    rg1 = (GM_SUN_CGS * m1) / c2
    rg2 = (GM_SUN_CGS * m2) / c2
    rgtot = rg1 + rg2

    t_sec = (5.0 / 256.0) * (a_cm / C_CGS) * (a_cm / rg1) * (a_cm / rg2) * (a_cm / rgtot)
    return t_sec / GYR_S


def gonzalez07_nonspinning_recoil_kms(m1_msun: float, m2_msun: float) -> float:
    """Compute the González et al. (2007) non-spinning GW merger recoil velocity.

    Implements the numerical-relativity mass-asymmetry recoil formula of
    González et al. (2007, PRL 98, 091101):

    .. math::

        v_{\\mathrm{kick}} = A\\,\\eta^2 \\sqrt{1 - 4\\eta}\\,(1 + B\\,\\eta)

    with :math:`A = 1.2 \\times 10^4\\,\\mathrm{km\\,s^{-1}}`,
    :math:`B = -0.93`, and :math:`\\eta = m_1 m_2 / (m_1 + m_2)^2`.
    Using the exact identity :math:`\\sqrt{1 - 4\\eta} = |m_1 - m_2| / (m_1 + m_2)`
    eliminates catastrophic cancellation near :math:`m_1 = m_2` and guarantees
    exact ``0.0`` for equal-mass binaries. The kick peaks near
    :math:`q \\approx 0.36` (:math:`\\eta \\approx 0.195`) at
    :math:`v_{\\mathrm{kick}} \\approx 175\\,\\mathrm{km\\,s^{-1}}`.

    Parameters
    ----------
    m1_msun : float
        First black hole mass in :math:`M_\\odot` (strictly positive).
    m2_msun : float
        Second black hole mass in :math:`M_\\odot` (strictly positive).

    Returns
    -------
    float
        Gravitational-wave recoil kick speed :math:`v_{\\mathrm{kick}}` in
        :math:`\\mathrm{km\\,s^{-1}}`.
    """
    m1 = _require_positive_float(m1_msun, "m1_msun")
    m2 = _require_positive_float(m2_msun, "m2_msun")
    if m1 == m2:
        return 0.0
    eta = symmetric_mass_ratio(m1, m2)
    sqrt_1_minus_4eta = abs(m1 - m2) / (m1 + m2)
    return (
        GONZALEZ07_A_KMS
        * (eta * eta)
        * sqrt_1_minus_4eta
        * (1.0 + GONZALEZ07_B * eta)
    )


def pta_characteristic_strain(
    freq_hz: float,
    *,
    a_yr: float = NANOGRAV15_A_YR,
    alpha_strain: float = INSPIRAL_STRAIN_ALPHA,
) -> float:
    """Compute the PTA stochastic GW background characteristic strain :math:`h_c(f)`.

    Implements the standard power-law stochastic GW background spectrum
    (Phinney 2001; Sesana, Vecchio & Colacino 2008; Agazie et al. 2023):

    .. math::

        h_c(f) = A_{\\mathrm{yr}} \\left(\\frac{f}{f_{\\mathrm{yr}}}\\right)^{\\alpha}

    where :math:`f_{\\mathrm{yr}} = 1 / (365.25 \\times 86400)\\,\\mathrm{Hz}`.
    Defaults adopt the NANOGrav 15-yr fiducial amplitude
    :math:`A_{\\mathrm{yr}} = 2.4 \\times 10^{-15}` and the circular GW-driven
    inspiral spectral index :math:`\\alpha = -2/3`.

    Parameters
    ----------
    freq_hz : float
        Gravitational-wave frequency :math:`f` in :math:`\\mathrm{Hz}`
        (strictly positive).
    a_yr : float, optional
        Characteristic strain amplitude at :math:`f = 1\\,\\mathrm{yr}^{-1}`
        (strictly positive). Default is ``2.4e-15``.
    alpha_strain : float, optional
        Power-law spectral index :math:`\\alpha`. Default is ``-2.0 / 3.0``.

    Returns
    -------
    float
        Dimensionless characteristic strain :math:`h_c(f)`, equal to ``a_yr``
        identically at :math:`f = f_{\\mathrm{yr}}`.
    """
    f = _require_positive_float(freq_hz, "freq_hz")
    amp = _require_positive_float(a_yr, "a_yr")
    alpha = _require_finite_float(alpha_strain, "alpha_strain")
    if f == F_YR_HZ:
        return amp
    return amp * math.pow(f / F_YR_HZ, alpha)


def gw_background_omega_gw(
    freq_hz: float,
    h_c: float,
    *,
    h0_kms_mpc: float = PLANCK18_H0_KMS_MPC,
) -> float:
    """Compute the dimensionless GW energy density spectrum :math:`\\Omega_{\\mathrm{GW}}(f)`.

    Implements the standard relation (Phinney 2001, Eq. 5; Agazie et al. 2023):

    .. math::

        \\Omega_{\\mathrm{GW}}(f) = \\frac{2\\pi^2}{3 H_0^2} f^2 h_c(f)^2

    where :math:`\\Omega_{\\mathrm{GW}}(f) = \\frac{1}{\\rho_c}
    \\frac{\\mathrm{d}\\rho_{\\mathrm{GW}}}{\\mathrm{d}\\ln f}` is the GW energy
    density per logarithmic frequency interval in units of the cosmological
    critical density.

    Parameters
    ----------
    freq_hz : float
        Gravitational-wave frequency :math:`f` in :math:`\\mathrm{Hz}`
        (strictly positive).
    h_c : float
        Dimensionless characteristic strain :math:`h_c(f)` (non-negative).
    h0_kms_mpc : float, optional
        Hubble constant :math:`H_0` in :math:`\\mathrm{km\\,s^{-1}\\,Mpc^{-1}}`
        (strictly positive). Default is ``67.66`` (Planck 2018).

    Returns
    -------
    float
        Dimensionless GW energy density :math:`\\Omega_{\\mathrm{GW}}(f)`.
    """
    f = _require_positive_float(freq_hz, "freq_hz")
    hc = _require_non_negative_float(h_c, "h_c")
    h0 = _require_positive_float(h0_kms_mpc, "h0_kms_mpc")

    h0_s_inv = (h0 * 1.0e5) / MPC_CM
    ratio = (f * hc) / h0_s_inv
    return (2.0 * math.pi * math.pi / 3.0) * (ratio * ratio)


def summarize_smbh_binary(
    m1_msun: float,
    m2_msun: float,
    sep_pc: float,
    *,
    ecc: float = 0.0,
) -> SMBHBinarySummary:
    """Compute a complete frozen summary of an SMBH binary's GW properties.

    Parameters
    ----------
    m1_msun : float
        First black hole mass in :math:`M_\\odot` (strictly positive).
    m2_msun : float
        Second black hole mass in :math:`M_\\odot` (strictly positive).
    sep_pc : float
        Orbital semi-major axis :math:`a` in :math:`\\mathrm{pc}` (strictly positive).
    ecc : float, optional
        Orbital eccentricity :math:`e \\in [0, 1)`. Default is ``0.0``.

    Returns
    -------
    SMBHBinarySummary
        Frozen dataclass containing mass ratios, chirp mass, quadrupole GW
        frequency, Peters (1964) GW luminosity and circular coalescence time,
        and González et al. (2007) non-spinning recoil velocity.
    """
    m1 = _require_positive_float(m1_msun, "m1_msun")
    m2 = _require_positive_float(m2_msun, "m2_msun")
    a_pc = _require_positive_float(sep_pc, "sep_pc")
    e = _require_eccentricity(ecc, "ecc")

    return SMBHBinarySummary(
        m1_msun=m1,
        m2_msun=m2,
        total_mass_msun=m1 + m2,
        mass_ratio=min(m1, m2) / max(m1, m2),
        symmetric_mass_ratio=symmetric_mass_ratio(m1, m2),
        chirp_mass_msun=chirp_mass_msun(m1, m2),
        sep_pc=a_pc,
        ecc=e,
        gw_frequency_hz=keplerian_gw_frequency_hz(m1, m2, a_pc),
        gw_luminosity_erg_s=peters64_gw_luminosity_erg_s(m1, m2, a_pc, ecc=e),
        circular_coalescence_time_gyr=peters64_circular_coalescence_time_gyr(
            m1, m2, a_pc
        ),
        nonspinning_recoil_kms=gonzalez07_nonspinning_recoil_kms(m1, m2),
    )


def summarize_pta_background(
    freq_hz: float,
    *,
    a_yr: float = NANOGRAV15_A_YR,
    alpha_strain: float = INSPIRAL_STRAIN_ALPHA,
    h0_kms_mpc: float = PLANCK18_H0_KMS_MPC,
) -> PTABackgroundPoint:
    """Evaluate PTA characteristic strain and :math:`\\Omega_{\\mathrm{GW}}(f)` together.

    Parameters
    ----------
    freq_hz : float
        Gravitational-wave frequency :math:`f` in :math:`\\mathrm{Hz}`
        (strictly positive).
    a_yr : float, optional
        Characteristic strain amplitude at :math:`f = 1\\,\\mathrm{yr}^{-1}`.
        Default is ``2.4e-15`` (NANOGrav 15-yr).
    alpha_strain : float, optional
        Power-law spectral index :math:`\\alpha`. Default is ``-2.0 / 3.0``.
    h0_kms_mpc : float, optional
        Hubble constant :math:`H_0` in :math:`\\mathrm{km\\,s^{-1}\\,Mpc^{-1}}`.
        Default is ``67.66`` (Planck 2018).

    Returns
    -------
    PTABackgroundPoint
        Frozen dataclass with ``h_c`` and ``omega_gw`` at ``freq_hz``.
    """
    f = _require_positive_float(freq_hz, "freq_hz")
    amp = _require_positive_float(a_yr, "a_yr")
    alpha = _require_finite_float(alpha_strain, "alpha_strain")
    h0 = _require_positive_float(h0_kms_mpc, "h0_kms_mpc")

    hc = pta_characteristic_strain(f, a_yr=amp, alpha_strain=alpha)
    omega = gw_background_omega_gw(f, hc, h0_kms_mpc=h0)
    return PTABackgroundPoint(
        freq_hz=f,
        h_c=hc,
        omega_gw=omega,
        a_yr=amp,
        alpha_strain=alpha,
        h0_kms_mpc=h0,
    )
