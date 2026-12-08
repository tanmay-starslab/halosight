"""Pure-Python SNR cosmic-ray acceleration: Bohm diffusion, DSA, and Bell amplification.

Zero-dependency, offline utilities implementing canonical diffusive shock
acceleration (DSA) and magnetic-field amplification scaling relations for
supernova remnant (SNR) shocks:

- Minimum (Bohm) spatial diffusion coefficient
  :math:`D_B = \\frac{1}{3} \\eta_B r_L c = \\frac{\\eta_B E c}{3 Z e B}` in
  :math:`\\mathrm{cm^2\\,s^{-1}}` for ultra-relativistic cosmic rays.
- Lagage & Cesarsky (1983) / Drury (1983) symmetric-Bohm DSA acceleration
  timescale :math:`t_{\\rm acc} = \\frac{3 r (r + 1)}{r - 1} \\frac{D_B}{v_s^2}`
  (reducing to :math:`20 D_B / v_s^2` for a strong monatomic shock
  :math:`r = 4`).
- Lagage & Cesarsky (1983) age-limited maximum cosmic-ray energy
  :math:`E_{\\max}` solving :math:`t_{\\rm acc}(E_{\\max}) = t_{\\rm age}`
  analytically in :math:`\\mathrm{TeV}`.
- Bell (2004) non-resonant cosmic-ray-current magnetic-field saturation
  :math:`B_{\\rm sat} = \\sqrt{4\\pi \\xi_{\\rm CR} \\rho_0 v_s^3 / c}` in
  :math:`\\mu\\mathrm{G}`.
- Zirakashvili & Aharonian (2007) synchrotron-cooling-limited maximum
  electron energy :math:`E_{e,\\max} \\propto v_s B^{-1/2} \\eta_B^{-1/2}`
  balancing :math:`t_{\\rm acc}(E) = t_{\\rm syn}(E)`, together with the
  classic magnetic-field-independent synchrotron X-ray cutoff energy
  :math:`h\\nu_{\\rm cut} = 0.55\\,\\mathrm{keV}\\,\\eta_B^{-1}
  (v_s / 3000\\,\\mathrm{km\\,s^{-1}})^2`.

References
----------
- Lagage, P. O., & Cesarsky, C. J. (1983), A&A, 125, 249 (maximum energy of
  cosmic rays accelerated by supernova shocks under Bohm diffusion).
- Drury, L. O'C. (1983), Rep. Prog. Phys., 46, 973 (review of diffusive shock
  acceleration timescales and test-particle power-law spectra).
- Bell, A. R. (2004), MNRAS, 353, 550 (turbulent amplification of magnetic
  field by the non-resonant cosmic-ray-current instability).
- Zirakashvili, V. N., & Aharonian, F. (2007), A&A, 465, 695 (analytical
  solutions for synchrotron-loss-limited electron spectra and
  :math:`B`-independent X-ray cutoff energy in young SNRs).
- Blasi, P. (2013), A&ARv, 21, 70 (comprehensive review of Galactic cosmic
  ray origin, magnetic-field amplification, and SNR acceleration limits).
- Caprioli, D., & Spitkovsky, A. (2014), ApJ, 783, 91 (hybrid simulations of
  ion acceleration efficiency and magnetic-field amplification at
  collisionless shocks).
"""

from __future__ import annotations

from dataclasses import dataclass
import math
from typing import Any

__all__ = [
    "CM_PER_KM",
    "C_CM_S",
    "DAY_S",
    "DAYS_PER_JULIAN_YEAR",
    "DEFAULT_COMPRESSION_RATIO",
    "DEFAULT_MU_H",
    "DEFAULT_XI_CR",
    "ERG_PER_EV",
    "ERG_PER_GEV",
    "ERG_PER_KEV",
    "ERG_PER_TEV",
    "E_CHARGE_ESU",
    "GAUSS_PER_UG",
    "GEV_PER_TEV",
    "HBAR_ERG_S",
    "H_PLANCK_ERG_S",
    "JULIAN_YEAR_S",
    "M_ELECTRON_G",
    "M_PROTON_G",
    "SIGMA_THOMSON_CM2",
    "ZA07_SYNCHROTRON_CUTOFF_REF_KEV",
    "ZA07_SYNCHROTRON_CUTOFF_REF_V_KMS",
    "ElectronCoolingBalance",
    "SNRAccelerationRegime",
    "bell04_amplified_bfield_ug",
    "bohm_diffusion_coeff_cm2_s",
    "dsa_acceleration_time_yr",
    "dsa_power_law_index",
    "electron_cooling_balance",
    "electron_synchrotron_cooling_time_yr",
    "lagage_cesarsky83_max_energy_tev",
    "snr_acceleration_regime",
    "synchrotron_characteristic_photon_energy_kev",
    "synchrotron_cutoff_photon_energy_kev",
    "synchrotron_loss_limited_electron_emax_tev",
]

#: Exact speed of light in vacuum [cm s^-1] (SI 2019 / CODATA 2018).
C_CM_S: float = 2.997_924_58e10

#: Elementary charge in Gaussian CGS [esu = statC] (exact from SI 2019:
#: :math:`e_{\\rm esu} = 10^{-1} c_{\\rm cgs} e_{\\rm C}`).
E_CHARGE_ESU: float = 1.602_176_634e-19 * C_CM_S * 0.1

#: Electron rest mass [g] (CODATA 2018).
M_ELECTRON_G: float = 9.109_383_701_5e-28

#: Proton rest mass [g] (CODATA 2018).
M_PROTON_G: float = 1.672_621_923_69e-24

#: Thomson scattering cross-section [cm^2] (CODATA 2018).
SIGMA_THOMSON_CM2: float = 6.652_458_732_1e-25

#: Planck constant [erg s] (SI 2019 exact).
H_PLANCK_ERG_S: float = 6.626_070_15e-27

#: Reduced Planck constant :math:`\\hbar = h / (2\\pi)` [erg s].
HBAR_ERG_S: float = H_PLANCK_ERG_S / (2.0 * math.pi)

#: Electron-volt in erg [erg eV^-1] (SI 2019 exact).
ERG_PER_EV: float = 1.602_176_634e-12

#: Kiloelectron-volt in erg [erg keV^-1].
ERG_PER_KEV: float = 1.0e3 * ERG_PER_EV

#: Gigaelectron-volt in erg [erg GeV^-1].
ERG_PER_GEV: float = 1.0e9 * ERG_PER_EV

#: Teraelectron-volt in erg [erg TeV^-1].
ERG_PER_TEV: float = 1.0e12 * ERG_PER_EV

#: Gigaelectron-volts per teraelectron-volt [GeV TeV^-1].
GEV_PER_TEV: float = 1.0e3

#: Centimeters per kilometer [cm km^-1].
CM_PER_KM: float = 1.0e5

#: Gauss per microgauss [G uG^-1].
GAUSS_PER_UG: float = 1.0e-6

#: Exact Julian day [s].
DAY_S: float = 86_400.0

#: Days per Julian year [d yr^-1].
DAYS_PER_JULIAN_YEAR: float = 365.25

#: Exact Julian year [s].
JULIAN_YEAR_S: float = DAYS_PER_JULIAN_YEAR * DAY_S

#: Canonical strong monatomic adiabatic shock compression ratio (:math:`\\gamma = 5/3`).
DEFAULT_COMPRESSION_RATIO: float = 4.0

#: Canonical cosmic-ray acceleration efficiency :math:`\\xi_{\\rm CR}` for Bell (2004).
DEFAULT_XI_CR: float = 0.1

#: Mean mass per hydrogen nucleus in units of :math:`m_p` (solar H + He ISM).
DEFAULT_MU_H: float = 1.4

#: Zirakashvili & Aharonian (2007, Eq. 31) reference synchrotron cutoff energy [keV]
#: at :math:`v_s = 3000\\,\\mathrm{km\\,s^{-1}}` and :math:`\\eta_B = 1`.
ZA07_SYNCHROTRON_CUTOFF_REF_KEV: float = 0.55

#: Reference shock speed [km s^-1] for the Zirakashvili & Aharonian (2007) cutoff.
ZA07_SYNCHROTRON_CUTOFF_REF_V_KMS: float = 3000.0

#: Precomputed CGS coefficient :math:`m_e c \\sqrt{9\\pi e / (10 \\sigma_T)}` for
#: :math:`E_{e,\\max}` balancing :math:`t_{\\rm acc}(r=4) = t_{\\rm syn}`.
_ELECTRON_SYN_EMAX_COEFF_CGS: float = (
    M_ELECTRON_G
    * C_CM_S
    * math.sqrt((9.0 * math.pi * E_CHARGE_ESU) / (10.0 * SIGMA_THOMSON_CM2))
)

#: Precomputed CGS coefficient :math:`6\\pi m_e^2 c^3 / \\sigma_T` for
#: :math:`t_{\\rm syn} = \\mathrm{coeff} / (B^2 E)`.
_SYNCHROTRON_COOLING_NUMERATOR_CGS: float = (
    6.0 * math.pi * (M_ELECTRON_G * M_ELECTRON_G) * (C_CM_S**3) / SIGMA_THOMSON_CM2
)

#: Precomputed CGS coefficient :math:`3 e \\hbar / (2 m_e^3 c^5)` for the
#: characteristic synchrotron photon energy :math:`h\\nu_c = \\mathrm{coeff} \\cdot B E^2`.
_SYNCHROTRON_PHOTON_COEFF_CGS: float = (
    3.0 * E_CHARGE_ESU * HBAR_ERG_S / (2.0 * (M_ELECTRON_G**3) * (C_CM_S**5))
)


def _is_bool_like(value: Any) -> bool:
    return isinstance(value, bool) or type(value).__name__ == "bool_"


def _require_finite_float(value: Any, name: str) -> float:
    if _is_bool_like(value) or not isinstance(value, (int, float)):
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


def _validate_compression_ratio(value: Any, name: str = "compression_r") -> float:
    out = _require_finite_float(value, name)
    if out <= 1.0:
        raise ValueError(f"{name} must be strictly greater than 1.0, got {value!r}")
    return out


def _validate_xi_cr(value: Any, name: str = "xi_cr") -> float:
    out = _require_finite_float(value, name)
    if out <= 0.0 or out > 1.0:
        raise ValueError(f"{name} must lie in (0.0, 1.0], got {value!r}")
    return out


def _check_positive_finite(value: float, quantity: str) -> float:
    if not math.isfinite(value) or value <= 0.0:
        raise ValueError(f"{quantity} overflowed or underflowed to {value!r}")
    return value


@dataclass(frozen=True)
class ElectronCoolingBalance:
    """Synchrotron-cooling-limited electron acceleration balance at an SNR shock.

    Attributes
    ----------
    v_shock_kms : float
        Shock velocity :math:`v_s` in :math:`\\mathrm{km\\,s^{-1}}`.
    b_ug : float
        Magnetic field strength :math:`B` in :math:`\\mu\\mathrm{G}`.
    eta_bohm : float
        Bohm diffusion factor :math:`\\eta_B = D / D_B` (:math:`\\eta_B = 1`
        at the Bohm limit).
    emax_tev : float
        Maximum electron energy :math:`E_{e,\\max}` in :math:`\\mathrm{TeV}`
        where :math:`t_{\\rm acc}(E) = t_{\\rm syn}(E)` for a strong shock
        (:math:`r = 4`).
    balance_time_yr : float
        Common acceleration and synchrotron cooling timescale
        :math:`t_{\\rm acc}(E_{e,\\max}) = t_{\\rm syn}(E_{e,\\max})` in Julian years.
    characteristic_photon_kev : float
        Characteristic synchrotron photon energy :math:`h\\nu_c` in
        :math:`\\mathrm{keV}` emitted by electrons at :math:`E_{e,\\max}`
        (independent of :math:`B`).
    za07_cutoff_kev : float
        Zirakashvili & Aharonian (2007, Eq. 31) compressed-downstream
        synchrotron X-ray spectral cutoff :math:`h\\nu_{\\rm cut}` in
        :math:`\\mathrm{keV}` (independent of :math:`B`).
    """

    v_shock_kms: float
    b_ug: float
    eta_bohm: float
    emax_tev: float
    balance_time_yr: float
    characteristic_photon_kev: float
    za07_cutoff_kev: float


@dataclass(frozen=True)
class SNRAccelerationRegime:
    """End-to-end cosmic-ray acceleration budget for a supernova remnant shock.

    Attributes
    ----------
    n_h_cm3 : float
        Upstream hydrogen number density :math:`n_{\\rm H}` in :math:`\\mathrm{cm^{-3}}`.
    v_shock_kms : float
        Shock velocity :math:`v_s` in :math:`\\mathrm{km\\,s^{-1}}`.
    age_yr : float
        Remnant age :math:`t_{\\rm age}` in Julian years.
    b_ug : float
        Effective magnetic field :math:`B` in :math:`\\mu\\mathrm{G}` used for
        diffusion and acceleration limits (caller-supplied or Bell 2004
        amplified value when omitted).
    b_bell_ug : float
        Bell (2004) non-resonant amplified magnetic field :math:`B_{\\rm sat}`
        in :math:`\\mu\\mathrm{G}`.
    charge_z : float
        Cosmic-ray ion charge number :math:`Z` (dimensionless).
    eta_bohm : float
        Bohm diffusion factor :math:`\\eta_B` (dimensionless).
    compression_r : float
        Shock compression ratio :math:`r = u_1 / u_2 > 1`.
    xi_cr : float
        Cosmic-ray acceleration efficiency :math:`\\xi_{\\rm CR} \\in (0, 1]`.
    mu_h : float
        Mean mass per hydrogen nucleus in units of :math:`m_p`.
    bohm_diff_1tev_cm2_s : float
        Bohm diffusion coefficient :math:`D_B` at :math:`1\\,\\mathrm{TeV}` in
        :math:`\\mathrm{cm^2\\,s^{-1}}`.
    proton_emax_tev : float
        Lagage & Cesarsky (1983) age-limited maximum cosmic-ray energy
        :math:`E_{\\max}` in :math:`\\mathrm{TeV}` for species with charge
        ``charge_z``.
    electron_emax_syn_tev : float
        Zirakashvili & Aharonian (2007) synchrotron-loss-limited maximum
        electron energy :math:`E_{e,\\max,\\mathrm{syn}}` in :math:`\\mathrm{TeV}`.
    electron_emax_eff_tev : float
        Effective maximum electron energy
        :math:`\\min(E_{e,\\max,\\mathrm{age}}, E_{e,\\max,\\mathrm{syn}})` in
        :math:`\\mathrm{TeV}`.
    is_electron_synchrotron_limited : bool
        ``True`` if synchrotron cooling limits the maximum electron energy
        below the age limit, ``False`` if age-limited.
    synchrotron_cutoff_kev : float
        Zirakashvili & Aharonian (2007) :math:`B`-independent X-ray
        synchrotron cutoff energy :math:`h\\nu_{\\rm cut}` in :math:`\\mathrm{keV}`.
    dsa_spectral_index : float
        Test-particle DSA differential energy spectral index
        :math:`s = (r + 2) / (r - 1)`.
    """

    n_h_cm3: float
    v_shock_kms: float
    age_yr: float
    b_ug: float
    b_bell_ug: float
    charge_z: float
    eta_bohm: float
    compression_r: float
    xi_cr: float
    mu_h: float
    bohm_diff_1tev_cm2_s: float
    proton_emax_tev: float
    electron_emax_syn_tev: float
    electron_emax_eff_tev: float
    is_electron_synchrotron_limited: bool
    synchrotron_cutoff_kev: float
    dsa_spectral_index: float


def bohm_diffusion_coeff_cm2_s(
    energy_gev: float,
    b_ug: float,
    *,
    charge_z: float = 1.0,
    eta_bohm: float = 1.0,
) -> float:
    """Compute the Bohm diffusion coefficient :math:`D_B` in :math:`\\mathrm{cm^2\\,s^{-1}}`.

    In the ultra-relativistic limit (:math:`v \\approx c`, Larmor radius
    :math:`r_L = E / (Z e B)`), Bohm-regime scattering with mean free path
    :math:`\\lambda = \\eta_B r_L` gives:

    .. math::

        D_B = \\frac{1}{3} \\eta_B r_L c = \\frac{\\eta_B E c}{3 Z e B}.

    Parameters
    ----------
    energy_gev : float
        Cosmic-ray kinetic/total ultra-relativistic energy :math:`E` in
        :math:`\\mathrm{GeV}` (strictly positive).
    b_ug : float
        Magnetic field strength :math:`B` in :math:`\\mu\\mathrm{G}` (strictly positive).
    charge_z : float, optional
        Particle charge number :math:`Z` (default ``1.0`` for protons/electrons).
    eta_bohm : float, optional
        Bohm factor :math:`\\eta_B = \\lambda / r_L` (default ``1.0``, the
        minimum Bohm limit).

    Returns
    -------
    float
        Spatial diffusion coefficient :math:`D_B` in :math:`\\mathrm{cm^2\\,s^{-1}}`.
        Scales linearly with ``energy_gev`` and ``eta_bohm``, and inversely
        with ``b_ug`` and ``charge_z``.

    References
    ----------
    Lagage & Cesarsky (1983), A&A, 125, 249; Blasi (2013), A&ARv, 21, 70.
    """
    e_gev = _validate_positive(energy_gev, "energy_gev")
    b = _validate_positive(b_ug, "b_ug")
    z = _validate_positive(charge_z, "charge_z")
    eta = _validate_positive(eta_bohm, "eta_bohm")

    energy_erg = e_gev * ERG_PER_GEV
    b_gauss = b * GAUSS_PER_UG
    d_bohm = (eta * energy_erg * C_CM_S) / (3.0 * z * E_CHARGE_ESU * b_gauss)
    return _check_positive_finite(d_bohm, "bohm_diffusion_coeff_cm2_s")


def dsa_acceleration_time_yr(
    energy_gev: float,
    b_ug: float,
    v_shock_kms: float,
    *,
    charge_z: float = 1.0,
    eta_bohm: float = 1.0,
    compression_r: float = DEFAULT_COMPRESSION_RATIO,
) -> float:
    """Compute the Lagage & Cesarsky (1983) DSA acceleration timescale in Julian years.

    For a planar shock of upstream speed :math:`u_1 = v_s` and compression
    ratio :math:`r = u_1 / u_2 > 1` with symmetric Bohm diffusion
    (:math:`D_1 = D_2 = D_B(E, B)`):

    .. math::

        t_{\\rm acc} = \\frac{3}{u_1 - u_2}\\left(\\frac{D_1}{u_1} + \\frac{D_2}{u_2}\\right)
        = \\frac{3 r (r + 1)}{r - 1} \\frac{D_B(E, B)}{v_s^2}.

    For a strong monatomic shock (:math:`r = 4`), the prefactor is exactly
    :math:`20`, yielding :math:`t_{\\rm acc} = 20 D_B / v_s^2`.

    Parameters
    ----------
    energy_gev : float
        Cosmic-ray energy :math:`E` in :math:`\\mathrm{GeV}` (strictly positive).
    b_ug : float
        Magnetic field strength :math:`B` in :math:`\\mu\\mathrm{G}` (strictly positive).
    v_shock_kms : float
        Shock speed :math:`v_s` in :math:`\\mathrm{km\\,s^{-1}}` (strictly positive).
    charge_z : float, optional
        Particle charge number :math:`Z` (default ``1.0``).
    eta_bohm : float, optional
        Bohm factor :math:`\\eta_B` (default ``1.0``).
    compression_r : float, optional
        Shock compression ratio :math:`r > 1` (default ``4.0``).

    Returns
    -------
    float
        DSA acceleration timescale :math:`t_{\\rm acc}` in Julian years.

    References
    ----------
    Lagage & Cesarsky (1983), A&A, 125, 249; Drury (1983), Rep. Prog. Phys., 46, 973.
    """
    d_bohm = bohm_diffusion_coeff_cm2_s(
        energy_gev, b_ug, charge_z=charge_z, eta_bohm=eta_bohm
    )
    v_kms = _validate_positive(v_shock_kms, "v_shock_kms")
    r = _validate_compression_ratio(compression_r, "compression_r")

    v_cm_s = v_kms * CM_PER_KM
    prefactor = (3.0 * r * (r + 1.0)) / (r - 1.0)
    t_acc_s = prefactor * d_bohm / (v_cm_s * v_cm_s)
    t_acc_yr = t_acc_s / JULIAN_YEAR_S
    return _check_positive_finite(t_acc_yr, "dsa_acceleration_time_yr")


def lagage_cesarsky83_max_energy_tev(
    b_ug: float,
    v_shock_kms: float,
    age_yr: float,
    *,
    charge_z: float = 1.0,
    eta_bohm: float = 1.0,
    compression_r: float = DEFAULT_COMPRESSION_RATIO,
) -> float:
    """Compute the Lagage & Cesarsky (1983) age-limited maximum CR energy in :math:`\\mathrm{TeV}`.

    Analytically inverts ``dsa_acceleration_time_yr(E_max) == age_yr``:

    .. math::

        E_{\\max} = \\frac{r - 1}{r (r + 1)} \\frac{Z e B v_s^2 t_{\\rm age}}{\\eta_B c}.

    For an unamplified ISM field (:math:`B \\approx 3\\,\\mu\\mathrm{G}`),
    :math:`v_s = 5000\\,\\mathrm{km\\,s^{-1}}`, and :math:`t_{\\rm age} = 10^3\\,\\mathrm{yr}`,
    this yields the classical Lagage & Cesarsky (1983) ceiling of
    :math:`E_{\\max} \\approx 35\\,\\mathrm{TeV}`—far below the cosmic-ray knee
    (:math:`\\sim 3\\,\\mathrm{PeV}`), motivating magnetic-field amplification
    (Bell 2004).

    Parameters
    ----------
    b_ug : float
        Magnetic field strength :math:`B` in :math:`\\mu\\mathrm{G}` (strictly positive).
    v_shock_kms : float
        Shock speed :math:`v_s` in :math:`\\mathrm{km\\,s^{-1}}` (strictly positive).
    age_yr : float
        Remnant age :math:`t_{\\rm age}` in Julian years (strictly positive).
    charge_z : float, optional
        Particle charge number :math:`Z` (default ``1.0``).
    eta_bohm : float, optional
        Bohm factor :math:`\\eta_B` (default ``1.0``).
    compression_r : float, optional
        Shock compression ratio :math:`r > 1` (default ``4.0``).

    Returns
    -------
    float
        Age-limited maximum cosmic-ray energy :math:`E_{\\max}` in :math:`\\mathrm{TeV}`.

    References
    ----------
    Lagage & Cesarsky (1983), A&A, 125, 249; Blasi (2013), A&ARv, 21, 70.
    """
    b = _validate_positive(b_ug, "b_ug")
    v_kms = _validate_positive(v_shock_kms, "v_shock_kms")
    age = _validate_positive(age_yr, "age_yr")
    z = _validate_positive(charge_z, "charge_z")
    eta = _validate_positive(eta_bohm, "eta_bohm")
    r = _validate_compression_ratio(compression_r, "compression_r")

    b_gauss = b * GAUSS_PER_UG
    v_cm_s = v_kms * CM_PER_KM
    t_age_s = age * JULIAN_YEAR_S
    geom = (r - 1.0) / (r * (r + 1.0))
    e_max_erg = geom * (z * E_CHARGE_ESU * b_gauss * (v_cm_s * v_cm_s) * t_age_s) / (
        eta * C_CM_S
    )
    e_max_tev = e_max_erg / ERG_PER_TEV
    return _check_positive_finite(e_max_tev, "lagage_cesarsky83_max_energy_tev")


def bell04_amplified_bfield_ug(
    n_h_cm3: float,
    v_shock_kms: float,
    *,
    xi_cr: float = DEFAULT_XI_CR,
    mu_h: float = DEFAULT_MU_H,
) -> float:
    """Compute the Bell (2004) non-resonant amplified magnetic field in :math:`\\mu\\mathrm{G}`.

    Saturation of the non-resonant hybrid (NRH) cosmic-ray-current instability
    occurs when the magnetic tension balances the :math:`\\mathbf{j}_{\\rm CR} \\times \\mathbf{B}`
    force, yielding a saturated magnetic energy density
    :math:`B_{\\rm sat}^2 / (4\\pi) = \\xi_{\\rm CR} \\rho_0 v_s^3 / c`:

    .. math::

        B_{\\rm sat} = \\sqrt{\\frac{4\\pi \\xi_{\\rm CR} \\mu_{\\rm H} m_p n_{\\rm H} v_s^3}{c}}.

    For a young SNR shock (:math:`v_s = 5000\\,\\mathrm{km\\,s^{-1}}`,
    :math:`n_{\\rm H} = 1\\,\\mathrm{cm^{-3}}`, :math:`\\xi_{\\rm CR} = 0.1`),
    :math:`B_{\\rm sat} \\approx 111\\,\\mu\\mathrm{G}`, consistent with
    non-thermal X-ray rim measurements and hybrid kinetic simulations
    (Caprioli & Spitkovsky 2014).

    Parameters
    ----------
    n_h_cm3 : float
        Upstream hydrogen number density :math:`n_{\\rm H}` in :math:`\\mathrm{cm^{-3}}`
        (strictly positive).
    v_shock_kms : float
        Shock speed :math:`v_s` in :math:`\\mathrm{km\\,s^{-1}}` (strictly positive).
    xi_cr : float, optional
        Fraction of shock ram energy flux channelled into cosmic rays
        :math:`\\xi_{\\rm CR} \\in (0, 1]` (default ``0.1``).
    mu_h : float, optional
        Mean mass per hydrogen nucleus in units of :math:`m_p` (default ``1.4``
        for solar-composition H + He gas).

    Returns
    -------
    float
        Saturated amplified magnetic field :math:`B_{\\rm sat}` in :math:`\\mu\\mathrm{G}`.

    References
    ----------
    Bell (2004), MNRAS, 353, 550; Blasi (2013), A&ARv, 21, 70;
    Caprioli & Spitkovsky (2014), ApJ, 783, 91.
    """
    n_h = _validate_positive(n_h_cm3, "n_h_cm3")
    v_kms = _validate_positive(v_shock_kms, "v_shock_kms")
    xi = _validate_xi_cr(xi_cr, "xi_cr")
    mu = _validate_positive(mu_h, "mu_h")

    rho_0 = mu * M_PROTON_G * n_h
    v_cm_s = v_kms * CM_PER_KM
    # Compute sqrt(v_s^3) as v_s * sqrt(v_s) to avoid intermediate overflow.
    b_gauss = math.sqrt((4.0 * math.pi * xi * rho_0) / C_CM_S) * v_cm_s * math.sqrt(v_cm_s)
    b_ug = b_gauss / GAUSS_PER_UG
    return _check_positive_finite(b_ug, "bell04_amplified_bfield_ug")


def electron_synchrotron_cooling_time_yr(
    energy_gev: float,
    b_ug: float,
) -> float:
    """Compute the pitch-angle-averaged electron synchrotron cooling time in Julian years.

    For an ultra-relativistic electron of energy :math:`E` in an isotropic
    magnetic field :math:`B`:

    .. math::

        t_{\\rm syn}(E, B) = \\frac{E}{P_{\\rm syn}} = \\frac{6\\pi m_e^2 c^3}{\\sigma_T B^2 E}.

    Parameters
    ----------
    energy_gev : float
        Electron energy :math:`E` in :math:`\\mathrm{GeV}` (strictly positive).
    b_ug : float
        Magnetic field strength :math:`B` in :math:`\\mu\\mathrm{G}` (strictly positive).

    Returns
    -------
    float
        Synchrotron energy-loss timescale :math:`t_{\\rm syn}` in Julian years.

    References
    ----------
    Zirakashvili & Aharonian (2007), A&A, 465, 695.
    """
    e_gev = _validate_positive(energy_gev, "energy_gev")
    b = _validate_positive(b_ug, "b_ug")

    energy_erg = e_gev * ERG_PER_GEV
    b_gauss = b * GAUSS_PER_UG
    t_syn_s = _SYNCHROTRON_COOLING_NUMERATOR_CGS / ((b_gauss * b_gauss) * energy_erg)
    t_syn_yr = t_syn_s / JULIAN_YEAR_S
    return _check_positive_finite(t_syn_yr, "electron_synchrotron_cooling_time_yr")


def synchrotron_loss_limited_electron_emax_tev(
    v_shock_kms: float,
    b_ug: float,
    *,
    eta_bohm: float = 1.0,
) -> float:
    """Compute the synchrotron-loss-limited maximum electron energy in :math:`\\mathrm{TeV}`.

    Balances the strong-shock (:math:`r = 4`) symmetric Bohm DSA acceleration
    timescale :math:`t_{\\rm acc}(E) = 20 D_B(E, B) / v_s^2` against the
    isotropic synchrotron cooling timescale
    :math:`t_{\\rm syn}(E) = 6\\pi m_e^2 c^3 / (\\sigma_T B^2 E)`:

    .. math::

        E_{e,\\max} = m_e c \\, v_s \\sqrt{\\frac{9\\pi e}{10 \\sigma_T \\eta_B B}}
        \\propto v_s B^{-1/2} \\eta_B^{-1/2}.

    Because :math:`E_{e,\\max}^2 B \\propto v_s^2 / \\eta_B`, the resulting
    characteristic synchrotron photon energy :math:`h\\nu_c \\propto B E_{e,\\max}^2`
    is strictly independent of the magnetic field strength :math:`B`
    (Zirakashvili & Aharonian 2007).

    Parameters
    ----------
    v_shock_kms : float
        Shock speed :math:`v_s` in :math:`\\mathrm{km\\,s^{-1}}` (strictly positive).
    b_ug : float
        Magnetic field strength :math:`B` in :math:`\\mu\\mathrm{G}` (strictly positive).
    eta_bohm : float, optional
        Bohm factor :math:`\\eta_B` (default ``1.0``).

    Returns
    -------
    float
        Synchrotron-cooling-limited maximum electron energy :math:`E_{e,\\max}`
        in :math:`\\mathrm{TeV}`.

    References
    ----------
    Zirakashvili & Aharonian (2007), A&A, 465, 695; Blasi (2013), A&ARv, 21, 70.
    """
    v_kms = _validate_positive(v_shock_kms, "v_shock_kms")
    b = _validate_positive(b_ug, "b_ug")
    eta = _validate_positive(eta_bohm, "eta_bohm")

    v_cm_s = v_kms * CM_PER_KM
    b_gauss = b * GAUSS_PER_UG
    e_max_erg = (_ELECTRON_SYN_EMAX_COEFF_CGS * v_cm_s) / math.sqrt(eta * b_gauss)
    e_max_tev = e_max_erg / ERG_PER_TEV
    return _check_positive_finite(e_max_tev, "synchrotron_loss_limited_electron_emax_tev")


def synchrotron_characteristic_photon_energy_kev(
    energy_tev: float,
    b_ug: float,
) -> float:
    """Compute characteristic synchrotron photon energy :math:`h\\nu_c` in :math:`\\mathrm{keV}`.

    For an ultra-relativistic electron of energy :math:`E = \\gamma m_e c^2` in
    magnetic field :math:`B`:

    .. math::

        h\\nu_c = \\frac{3 e \\hbar B}{2 m_e^3 c^5} E^2.

    When evaluated at :math:`E = E_{e,\\max}(v_s, B, \\eta_B)` from
    :func:`synchrotron_loss_limited_electron_emax_tev`, :math:`B` cancels
    identically and :math:`h\\nu_c \\propto v_s^2 / \\eta_B`.

    Parameters
    ----------
    energy_tev : float
        Electron energy :math:`E` in :math:`\\mathrm{TeV}` (strictly positive).
    b_ug : float
        Magnetic field strength :math:`B` in :math:`\\mu\\mathrm{G}` (strictly positive).

    Returns
    -------
    float
        Characteristic synchrotron photon energy :math:`h\\nu_c` in :math:`\\mathrm{keV}`.
    """
    e_tev = _validate_positive(energy_tev, "energy_tev")
    b = _validate_positive(b_ug, "b_ug")

    energy_erg = e_tev * ERG_PER_TEV
    b_gauss = b * GAUSS_PER_UG
    hnu_erg = _SYNCHROTRON_PHOTON_COEFF_CGS * b_gauss * (energy_erg * energy_erg)
    hnu_kev = hnu_erg / ERG_PER_KEV
    return _check_positive_finite(hnu_kev, "synchrotron_characteristic_photon_energy_kev")


def synchrotron_cutoff_photon_energy_kev(
    v_shock_kms: float,
    *,
    eta_bohm: float = 1.0,
) -> float:
    """Compute the Zirakashvili & Aharonian (2007) :math:`B`-independent X-ray cutoff energy.

    In synchrotron-loss-limited diffusive shock acceleration with downstream
    magnetic-field compression, the exponential synchrotron spectral cutoff
    energy is independent of the magnetic field strength :math:`B`
    (Zirakashvili & Aharonian 2007, Eq. 31):

    .. math::

        h\\nu_{\\rm cut} = 0.55\\,\\mathrm{keV}\\,\\eta_B^{-1}
        \\left(\\frac{v_s}{3000\\,\\mathrm{km\\,s^{-1}}}\\right)^2.

    Parameters
    ----------
    v_shock_kms : float
        Shock speed :math:`v_s` in :math:`\\mathrm{km\\,s^{-1}}` (strictly positive).
    eta_bohm : float, optional
        Bohm diffusion factor :math:`\\eta_B` (default ``1.0``).

    Returns
    -------
    float
        Synchrotron X-ray cutoff photon energy :math:`h\\nu_{\\rm cut}` in
        :math:`\\mathrm{keV}` (exactly ``0.55 keV`` at ``v_shock_kms=3000.0``
        and ``eta_bohm=1.0``).

    References
    ----------
    Zirakashvili & Aharonian (2007), A&A, 465, 695, Eq. (31).
    """
    v_kms = _validate_positive(v_shock_kms, "v_shock_kms")
    eta = _validate_positive(eta_bohm, "eta_bohm")

    ratio = v_kms / ZA07_SYNCHROTRON_CUTOFF_REF_V_KMS
    hnu_cut_kev = ZA07_SYNCHROTRON_CUTOFF_REF_KEV * (ratio * ratio) / eta
    return _check_positive_finite(hnu_cut_kev, "synchrotron_cutoff_photon_energy_kev")


def dsa_power_law_index(compression_r: float = DEFAULT_COMPRESSION_RATIO) -> float:
    """Compute the test-particle DSA differential energy spectral index :math:`s`.

    For a shock with compression ratio :math:`r = u_1 / u_2 > 1`, the
    relativistic differential number spectrum :math:`dN/dE \\propto E^{-s}`
    has spectral index:

    .. math::

        s = \\frac{r + 2}{r - 1},

    yielding :math:`s = 2` for a strong monatomic shock (:math:`r = 4`).

    Parameters
    ----------
    compression_r : float, optional
        Shock compression ratio :math:`r > 1` (default ``4.0``).

    Returns
    -------
    float
        Differential energy spectral index :math:`s > 1`.

    References
    ----------
    Drury (1983), Rep. Prog. Phys., 46, 973; Blasi (2013), A&ARv, 21, 70.
    """
    r = _validate_compression_ratio(compression_r, "compression_r")
    return (r + 2.0) / (r - 1.0)


def electron_cooling_balance(
    v_shock_kms: float,
    b_ug: float,
    *,
    eta_bohm: float = 1.0,
) -> ElectronCoolingBalance:
    """Evaluate the synchrotron-cooling-limited electron balance at an SNR shock.

    Parameters
    ----------
    v_shock_kms : float
        Shock speed :math:`v_s` in :math:`\\mathrm{km\\,s^{-1}}` (strictly positive).
    b_ug : float
        Magnetic field strength :math:`B` in :math:`\\mu\\mathrm{G}` (strictly positive).
    eta_bohm : float, optional
        Bohm diffusion factor :math:`\\eta_B` (default ``1.0``).

    Returns
    -------
    ElectronCoolingBalance
        Frozen summary containing :math:`E_{e,\\max}`, the common acceleration/cooling
        timescale, the critical synchrotron photon energy, and the ZA07 X-ray cutoff.
    """
    v_kms = _validate_positive(v_shock_kms, "v_shock_kms")
    b = _validate_positive(b_ug, "b_ug")
    eta = _validate_positive(eta_bohm, "eta_bohm")

    emax_tev = synchrotron_loss_limited_electron_emax_tev(v_kms, b, eta_bohm=eta)
    t_bal_yr = electron_synchrotron_cooling_time_yr(emax_tev * GEV_PER_TEV, b)
    hnu_c_kev = synchrotron_characteristic_photon_energy_kev(emax_tev, b)
    za07_kev = synchrotron_cutoff_photon_energy_kev(v_kms, eta_bohm=eta)
    return ElectronCoolingBalance(
        v_shock_kms=v_kms,
        b_ug=b,
        eta_bohm=eta,
        emax_tev=emax_tev,
        balance_time_yr=t_bal_yr,
        characteristic_photon_kev=hnu_c_kev,
        za07_cutoff_kev=za07_kev,
    )


def snr_acceleration_regime(
    n_h_cm3: float,
    v_shock_kms: float,
    age_yr: float,
    *,
    b_ug: float | None = None,
    charge_z: float = 1.0,
    eta_bohm: float = 1.0,
    compression_r: float = DEFAULT_COMPRESSION_RATIO,
    xi_cr: float = DEFAULT_XI_CR,
    mu_h: float = DEFAULT_MU_H,
) -> SNRAccelerationRegime:
    """Compute a complete SNR cosmic-ray acceleration budget.

    Combines Bell (2004) non-resonant magnetic-field amplification, Lagage &
    Cesarsky (1983) age-limited proton/ion acceleration, and Zirakashvili &
    Aharonian (2007) synchrotron-loss-limited electron acceleration into a
    single immutable :class:`SNRAccelerationRegime` record.

    Parameters
    ----------
    n_h_cm3 : float
        Upstream hydrogen number density :math:`n_{\\rm H}` in :math:`\\mathrm{cm^{-3}}`.
    v_shock_kms : float
        Shock speed :math:`v_s` in :math:`\\mathrm{km\\,s^{-1}}`.
    age_yr : float
        Remnant age :math:`t_{\\rm age}` in Julian years.
    b_ug : float or None, optional
        Override magnetic field :math:`B` in :math:`\\mu\\mathrm{G}`. When
        ``None`` (default), uses the Bell (2004) saturated field :math:`B_{\\rm sat}`.
    charge_z : float, optional
        Ion charge number :math:`Z` for ``proton_emax_tev`` and
        ``bohm_diff_1tev_cm2_s`` (default ``1.0``).
    eta_bohm : float, optional
        Bohm diffusion factor :math:`\\eta_B` (default ``1.0``).
    compression_r : float, optional
        Shock compression ratio :math:`r > 1` (default ``4.0``).
    xi_cr : float, optional
        Cosmic-ray acceleration efficiency :math:`\\xi_{\\rm CR} \\in (0, 1]`
        (default ``0.1``).
    mu_h : float, optional
        Mean mass per hydrogen nucleus in units of :math:`m_p` (default ``1.4``).

    Returns
    -------
    SNRAccelerationRegime
        Frozen dataclass summarizing magnetic field, diffusion, maximum
        proton/ion and electron energies, X-ray cutoff, and spectral slope.
    """
    n_h = _validate_positive(n_h_cm3, "n_h_cm3")
    v_kms = _validate_positive(v_shock_kms, "v_shock_kms")
    age = _validate_positive(age_yr, "age_yr")
    z = _validate_positive(charge_z, "charge_z")
    eta = _validate_positive(eta_bohm, "eta_bohm")
    r = _validate_compression_ratio(compression_r, "compression_r")
    xi = _validate_xi_cr(xi_cr, "xi_cr")
    mu = _validate_positive(mu_h, "mu_h")

    b_bell = bell04_amplified_bfield_ug(n_h, v_kms, xi_cr=xi, mu_h=mu)
    b_eff = b_bell if b_ug is None else _validate_positive(b_ug, "b_ug")

    d_1tev = bohm_diffusion_coeff_cm2_s(
        GEV_PER_TEV, b_eff, charge_z=z, eta_bohm=eta
    )
    proton_emax = lagage_cesarsky83_max_energy_tev(
        b_eff, v_kms, age, charge_z=z, eta_bohm=eta, compression_r=r
    )
    electron_emax_age = lagage_cesarsky83_max_energy_tev(
        b_eff, v_kms, age, charge_z=1.0, eta_bohm=eta, compression_r=r
    )
    electron_emax_syn = synchrotron_loss_limited_electron_emax_tev(
        v_kms, b_eff, eta_bohm=eta
    )
    electron_emax_eff = min(electron_emax_age, electron_emax_syn)
    is_syn_limited = electron_emax_syn < electron_emax_age
    cutoff_kev = synchrotron_cutoff_photon_energy_kev(v_kms, eta_bohm=eta)
    spectral_index = dsa_power_law_index(r)

    return SNRAccelerationRegime(
        n_h_cm3=n_h,
        v_shock_kms=v_kms,
        age_yr=age,
        b_ug=b_eff,
        b_bell_ug=b_bell,
        charge_z=z,
        eta_bohm=eta,
        compression_r=r,
        xi_cr=xi,
        mu_h=mu,
        bohm_diff_1tev_cm2_s=d_1tev,
        proton_emax_tev=proton_emax,
        electron_emax_syn_tev=electron_emax_syn,
        electron_emax_eff_tev=electron_emax_eff,
        is_electron_synchrotron_limited=is_syn_limited,
        synchrotron_cutoff_kev=cutoff_kev,
        dsa_spectral_index=spectral_index,
    )
