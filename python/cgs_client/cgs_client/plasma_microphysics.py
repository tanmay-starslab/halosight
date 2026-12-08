"""Pure-Python CGM/ICM plasma microphysics and Spitzer-Braginskii transport utilities.

Zero-dependency, offline utilities implementing canonical weakly coupled
astrophysical plasma microphysics and collisional transport relations for the
circumgalactic medium (CGM) and intracluster medium (ICM) without requiring
``astropy`` or ``scipy``:

- **Debye shielding length** :math:`\\lambda_D(T, n_e)` in cm.
- **Electron plasma oscillation frequency** :math:`\\nu_p(n_e)` in Hz.
- **Spitzer electron-ion Coulomb logarithm** :math:`\\ln\\Lambda(T, n_e)` with
  the quantum-diffraction transition at :math:`T = 4.2 \\times 10^5\\,\\mathrm{K}`.
- **Spitzer ion-ion collisional mean free path** :math:`\\lambda_{\\mathrm{mfp}}`
  in kpc (Sarazin 1988).
- **Spitzer electron-proton thermal equilibration timescale** :math:`t_{ep}` in
  Myr (Spitzer 1962; Sarazin 1988).
- **Spitzer-Braginskii ion dynamic viscosity** :math:`\\mu_{\\mathrm{Sp}}` in
  :math:`\\mathrm{g\\,cm^{-1}\\,s^{-1}}` (Spitzer 1962; Braginskii 1965;
  Sarazin 1988).

All fundamental physical constants follow CODATA 2018 / SI 2019 CGS values.

References
----------
- Spitzer, L. (1962), *Physics of Fully Ionized Gases*, 2nd ed., Interscience
  Publishers, Ch. 5 (Coulomb logarithm, electron-ion equipartition, and
  collisional transport).
- Braginskii, S. I. (1965), *Reviews of Plasma Physics*, Vol. 1, p. 205
  (transport processes in a plasma; ion viscosity).
- Sarazin, C. L. (1988), *X-Ray Emission from Clusters of Galaxies*, Cambridge
  University Press, Section 5.4 (ICM Coulomb logarithm, proton mean free path,
  electron-ion equilibration time, and Spitzer viscosity).
"""

from __future__ import annotations

import math
import numbers
from typing import Any

__all__ = [
    "COULOMB_LOG_HIGH_T_OFFSET",
    "COULOMB_LOG_LOW_T_OFFSET",
    "COULOMB_LOG_MIN",
    "COULOMB_LOG_QUANTUM_TRANSITION_K",
    "DEFAULT_COULOMB_LOG",
    "E_ESU",
    "KB_ERG_K",
    "ME_G",
    "MP_G",
    "REF_NE_CM3",
    "REF_TEMP_HIGH_K",
    "REF_TEMP_LOW_K",
    "SARAZIN88_PROTON_MFP_REF_KPC",
    "SPITZER62_TEP_REF_MYR",
    "SPITZER62_VISCOSITY_REF_CGS",
    "coulomb_logarithm_spitzer",
    "debye_length_cm",
    "electron_ion_equilibration_myr",
    "electron_plasma_frequency_hz",
    "proton_mean_free_path_kpc",
    "spitzer_dynamic_viscosity_cgs",
]

#: Exact Boltzmann constant [erg K^-1] (SI 2019 / CODATA 2018).
KB_ERG_K: float = 1.380_649e-16

#: Elementary charge [statC / esu] (SI 2019 exact e * c * 1e-1).
E_ESU: float = 4.803_204_712_570_263e-10

#: Electron mass [g] (CODATA 2018).
ME_G: float = 9.109_383_7015e-28

#: Proton mass [g] (CODATA 2018).
MP_G: float = 1.672_621_923_69e-24

#: Quantum-diffraction transition temperature [K] for the electron-ion Coulomb logarithm (Spitzer 1962).
COULOMB_LOG_QUANTUM_TRANSITION_K: float = 4.2e5

#: High-temperature (T > 4.2e5 K) Coulomb logarithm normalization at T = 1e8 K, n_e = 1e-3 cm^-3 (Sarazin 1988).
COULOMB_LOG_HIGH_T_OFFSET: float = 37.8

#: Low-temperature (T <= 4.2e5 K) Coulomb logarithm normalization at T = 1e4 K, n_e = 1 cm^-3 (Spitzer 1962).
COULOMB_LOG_LOW_T_OFFSET: float = 23.2

#: Minimum clamped Coulomb logarithm for weakly coupled plasma approximations.
COULOMB_LOG_MIN: float = 1.0

#: Canonical ICM Coulomb logarithm default used in Sarazin (1988) transport scalings.
DEFAULT_COULOMB_LOG: float = 40.0

#: Reference ICM temperature [K] for Sarazin (1988) scalings (10^8 K).
REF_TEMP_HIGH_K: float = 1.0e8

#: Reference warm-gas temperature [K] for low-T Coulomb logarithm scaling (10^4 K).
REF_TEMP_LOW_K: float = 1.0e4

#: Reference ICM electron number density [cm^-3] for Sarazin (1988) scalings (10^-3 cm^-3).
REF_NE_CM3: float = 1.0e-3

#: Sarazin (1988) proton-proton mean free path at T = 10^8 K, n_e = 10^-3 cm^-3, ln Lambda = 40 [kpc].
SARAZIN88_PROTON_MFP_REF_KPC: float = 23.0

#: Spitzer (1962) / Sarazin (1988) electron-proton equilibration time at T_e = 10^8 K, n_e = 10^-3 cm^-3 [Myr].
SPITZER62_TEP_REF_MYR: float = 630.0

#: Spitzer (1962) / Braginskii (1965) / Sarazin (1988) ion dynamic viscosity at T = 10^8 K, ln Lambda = 40 [g cm^-1 s^-1].
SPITZER62_VISCOSITY_REF_CGS: float = 5500.0

#: Precomputed Debye-length prefactor sqrt(k_B / (4 * pi * e^2)) [cm K^-1/2 cm^-3/2].
_DEBYE_PREFACTOR_CM: float = math.sqrt(KB_ERG_K / (4.0 * math.pi * E_ESU * E_ESU))

#: Precomputed electron plasma frequency prefactor sqrt(e^2 / (pi * m_e)) [Hz cm^3/2].
_PLASMA_FREQ_PREFACTOR_HZ: float = math.sqrt((E_ESU * E_ESU) / (math.pi * ME_G))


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


def debye_length_cm(temp_k: float, n_e_cm3: float) -> float:
    """Electron Debye shielding length :math:`\\lambda_D` in centimeters.

    Evaluates the electrostatic screening scale of a thermal plasma:

    .. math::
        \\lambda_D = \\sqrt{\\frac{k_B T}{4\\pi n_e e^2}}
        \\approx 6.901\\,\\left(\\frac{T}{\\mathrm{K}}\\right)^{1/2}
        \\left(\\frac{n_e}{\\mathrm{cm}^{-3}}\\right)^{-1/2}\\,\\mathrm{cm}.

    Parameters
    ----------
    temp_k : float
        Electron temperature :math:`T > 0` in Kelvin.
    n_e_cm3 : float
        Electron number density :math:`n_e > 0` in :math:`\\mathrm{cm}^{-3}`.

    Returns
    -------
    float
        Debye length :math:`\\lambda_D` in cm.
    """
    t = _validate_positive(temp_k, "temp_k")
    ne = _validate_positive(n_e_cm3, "n_e_cm3")
    return _DEBYE_PREFACTOR_CM * (math.sqrt(t) / math.sqrt(ne))


def electron_plasma_frequency_hz(n_e_cm3: float) -> float:
    """Electron plasma oscillation frequency :math:`\\nu_p` in Hertz.

    Evaluates the Langmuir oscillation frequency in cyclic units (Hz):

    .. math::
        \\nu_p = \\frac{1}{2\\pi}\\sqrt{\\frac{4\\pi n_e e^2}{m_e}}
        = \\sqrt{\\frac{n_e e^2}{\\pi m_e}}
        \\approx 8978.66\\,\\sqrt{\\frac{n_e}{\\mathrm{cm}^{-3}}}\\,\\mathrm{Hz}.

    Parameters
    ----------
    n_e_cm3 : float
        Electron number density :math:`n_e > 0` in :math:`\\mathrm{cm}^{-3}`.

    Returns
    -------
    float
        Electron plasma frequency :math:`\\nu_p` in Hz.
    """
    ne = _validate_positive(n_e_cm3, "n_e_cm3")
    return _PLASMA_FREQ_PREFACTOR_HZ * math.sqrt(ne)


def coulomb_logarithm_spitzer(temp_k: float, n_e_cm3: float) -> float:
    """Spitzer (1962) / Sarazin (1988) electron-ion Coulomb logarithm :math:`\\ln\\Lambda`.

    Uses the standard two-regime astrophysical approximation accounting for the
    de Broglie quantum-diffraction cutoff above
    :math:`T_q = 4.2 \\times 10^5\\,\\mathrm{K}`:

    - For :math:`T > 4.2 \\times 10^5\\,\\mathrm{K}` (quantum-diffraction regime):

      .. math::
          \\ln\\Lambda = 37.8 + \\ln\\!\\left[
              \\left(\\frac{T}{10^8\\,\\mathrm{K}}\\right)
              \\left(\\frac{n_e}{10^{-3}\\,\\mathrm{cm}^{-3}}\\right)^{-1/2}
          \\right].

    - For :math:`T \\le 4.2 \\times 10^5\\,\\mathrm{K}` (classical impact-parameter regime):

      .. math::
          \\ln\\Lambda = 23.2 + \\ln\\!\\left[
              \\left(\\frac{T}{10^4\\,\\mathrm{K}}\\right)^{3/2}
              \\left(\\frac{n_e}{\\mathrm{cm}^{-3}}\\right)^{-1/2}
          \\right].

    The two textbook-rounded branches agree to within :math:`\\Delta(\\ln\\Lambda)
    \\approx 0.067` (:math:`\\sim 0.23\\%`) at :math:`T = 4.2 \\times 10^5\\,\\mathrm{K}`.
    Output is clamped to :math:`\\ge 1.0` so weakly coupled plasma transport
    formulas remain well-defined at extreme densities or low temperatures.

    Parameters
    ----------
    temp_k : float
        Plasma temperature :math:`T > 0` in Kelvin.
    n_e_cm3 : float
        Electron number density :math:`n_e > 0` in :math:`\\mathrm{cm}^{-3}`.

    Returns
    -------
    float
        Coulomb logarithm :math:`\\ln\\Lambda \\ge 1.0` (dimensionless).
    """
    t = _validate_positive(temp_k, "temp_k")
    ne = _validate_positive(n_e_cm3, "n_e_cm3")
    if t > COULOMB_LOG_QUANTUM_TRANSITION_K:
        ln_lambda = (
            COULOMB_LOG_HIGH_T_OFFSET
            + math.log(t / REF_TEMP_HIGH_K)
            - 0.5 * math.log(ne / REF_NE_CM3)
        )
    else:
        ln_lambda = (
            COULOMB_LOG_LOW_T_OFFSET
            + 1.5 * math.log(t / REF_TEMP_LOW_K)
            - 0.5 * math.log(ne)
        )
    return max(COULOMB_LOG_MIN, ln_lambda)


def proton_mean_free_path_kpc(
    temp_k: float,
    n_e_cm3: float,
    *,
    coulomb_ln: float = DEFAULT_COULOMB_LOG,
) -> float:
    """Spitzer ion-ion collisional mean free path :math:`\\lambda_{\\mathrm{mfp}}` in kpc.

    Evaluates the Sarazin (1988, Section 5.4) scaling for an unmagnetized
    hydrogenic ICM/CGM plasma:

    .. math::
        \\lambda_{\\mathrm{mfp}} = 23\\,\\mathrm{kpc}
        \\left(\\frac{T}{10^8\\,\\mathrm{K}}\\right)^2
        \\left(\\frac{n_e}{10^{-3}\\,\\mathrm{cm}^{-3}}\\right)^{-1}
        \\left(\\frac{40}{\\ln\\Lambda}\\right).

    Parameters
    ----------
    temp_k : float
        Ion temperature :math:`T > 0` in Kelvin.
    n_e_cm3 : float
        Electron number density :math:`n_e > 0` in :math:`\\mathrm{cm}^{-3}`.
    coulomb_ln : float, optional
        Coulomb logarithm :math:`\\ln\\Lambda > 0`. Default is ``40.0``.

    Returns
    -------
    float
        Proton collisional mean free path :math:`\\lambda_{\\mathrm{mfp}}` in kpc.
    """
    t = _validate_positive(temp_k, "temp_k")
    ne = _validate_positive(n_e_cm3, "n_e_cm3")
    ln_l = _validate_positive(coulomb_ln, "coulomb_ln")
    t_ratio = t / REF_TEMP_HIGH_K
    ne_ratio = ne / REF_NE_CM3
    return (
        SARAZIN88_PROTON_MFP_REF_KPC
        * math.pow(t_ratio, 2.0)
        / ne_ratio
        * (DEFAULT_COULOMB_LOG / ln_l)
    )


def electron_ion_equilibration_myr(
    temp_e_k: float,
    n_e_cm3: float,
    *,
    coulomb_ln: float = DEFAULT_COULOMB_LOG,
) -> float:
    """Spitzer (1962) electron-proton thermal equilibration timescale :math:`t_{ep}` in Myr.

    Evaluates the Coulomb collisional equipartition timescale between electrons
    and protons (Spitzer 1962; Sarazin 1988, Section 5.4):

    .. math::
        t_{ep} = 6.3 \\times 10^2\\,\\mathrm{Myr}
        \\left(\\frac{T_e}{10^8\\,\\mathrm{K}}\\right)^{3/2}
        \\left(\\frac{n_e}{10^{-3}\\,\\mathrm{cm}^{-3}}\\right)^{-1}
        \\left(\\frac{40}{\\ln\\Lambda}\\right).

    Parameters
    ----------
    temp_e_k : float
        Electron temperature :math:`T_e > 0` in Kelvin.
    n_e_cm3 : float
        Electron number density :math:`n_e > 0` in :math:`\\mathrm{cm}^{-3}`.
    coulomb_ln : float, optional
        Coulomb logarithm :math:`\\ln\\Lambda > 0`. Default is ``40.0``.

    Returns
    -------
    float
        Electron-proton thermal equilibration timescale :math:`t_{ep}` in Myr.
    """
    te = _validate_positive(temp_e_k, "temp_e_k")
    ne = _validate_positive(n_e_cm3, "n_e_cm3")
    ln_l = _validate_positive(coulomb_ln, "coulomb_ln")
    te_ratio = te / REF_TEMP_HIGH_K
    ne_ratio = ne / REF_NE_CM3
    return (
        SPITZER62_TEP_REF_MYR
        * math.pow(te_ratio, 1.5)
        / ne_ratio
        * (DEFAULT_COULOMB_LOG / ln_l)
    )


def spitzer_dynamic_viscosity_cgs(
    temp_k: float,
    *,
    coulomb_ln: float = DEFAULT_COULOMB_LOG,
) -> float:
    """Spitzer-Braginskii ion dynamic viscosity :math:`\\mu_{\\mathrm{Sp}}` in CGS units.

    Evaluates the unmagnetized (or field-aligned) collisional ion shear
    viscosity (Spitzer 1962; Braginskii 1965; Sarazin 1988, Section 5.4):

    .. math::
        \\mu_{\\mathrm{Sp}} = 5500
        \\left(\\frac{T}{10^8\\,\\mathrm{K}}\\right)^{5/2}
        \\left(\\frac{40}{\\ln\\Lambda}\\right)
        \\,\\mathrm{g\\,cm^{-1}\\,s^{-1}}.

    Parameters
    ----------
    temp_k : float
        Ion temperature :math:`T > 0` in Kelvin.
    coulomb_ln : float, optional
        Coulomb logarithm :math:`\\ln\\Lambda > 0`. Default is ``40.0``.

    Returns
    -------
    float
        Dynamic viscosity :math:`\\mu_{\\mathrm{Sp}}` in
        :math:`\\mathrm{g\\,cm^{-1}\\,s^{-1}}` (poise).
    """
    t = _validate_positive(temp_k, "temp_k")
    ln_l = _validate_positive(coulomb_ln, "coulomb_ln")
    t_ratio = t / REF_TEMP_HIGH_K
    return (
        SPITZER62_VISCOSITY_REF_CGS
        * math.pow(t_ratio, 2.5)
        * (DEFAULT_COULOMB_LOG / ln_l)
    )
