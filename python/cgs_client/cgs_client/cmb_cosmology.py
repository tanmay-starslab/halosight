"""Pure-Python CMB & early-universe cosmology utilities for HaloSight.

Zero-dependency, offline utilities for Cosmic Microwave Background (CMB)
thermodynamics, radiation-to-matter transition, Epoch-of-Reionization Thomson
optical depth, and CMB acoustic-scale geometry without requiring ``astropy``
or ``scipy``.

Physical constants follow SI 2019 / CODATA 2018 exact definitions, the CMB
monopole temperature :math:`T_{\\mathrm{CMB},0} = 2.7255\\,\\mathrm{K}`
(Fixsen 2009), and flat Planck 2018 cosmological parameters
(Planck Collaboration VI 2020, Table 2, TT,TE,EE+lowE+lensing+BAO):
:math:`\\Omega_b h^2 = 0.02242`, :math:`\\Omega_m h^2 = 0.1424`,
:math:`h = 0.6766`, :math:`Y_{\\mathrm{He}} = 0.245`,
:math:`N_{\\mathrm{eff}} = 3.046`.

References
----------
- Fixsen, D. J. (2009), ApJ, 707, 916 (:math:`T_{\\mathrm{CMB},0} = 2.7255\\,\\mathrm{K}`).
- Planck Collaboration VI (2020), A&A, 641, A6 (Planck 2018 cosmological
  parameters, matter-radiation equality, reionization optical depth, and
  acoustic scale).
- Dodelson, S., & Schmidt, F. (2020), *Modern Cosmology*, 2nd ed. (CMB
  blackbody thermodynamics, :math:`N_{\\mathrm{eff}}` neutrino background,
  Thomson optical depth, and acoustic multipole :math:`\\ell_A`).
- Weinberg, S. (2008), *Cosmology* (instantaneous reionization optical depth
  and recombination sound horizon).
"""

from __future__ import annotations

import math
import numbers
from typing import Any

__all__ = [
    "A_RAD_ERG_CM3_K4",
    "C_CM_S",
    "DEFAULT_H",
    "DEFAULT_N_EFF",
    "DEFAULT_OMEGA_B_H2",
    "DEFAULT_OMEGA_M_H2",
    "DEFAULT_T_CMB_K",
    "DEFAULT_Y_HE",
    "G_CGS",
    "H100_S_INV",
    "H_PLANCK_ERG_S",
    "KB_ERG_K",
    "MPC_CM",
    "M_PROTON_G",
    "RHO_CRIT_H2_G_CM3",
    "SIGMA_SB_ERG_CM2_S_K4",
    "SIGMA_T_CM2",
    "ZETA_3",
    "acoustic_peak_multipole",
    "cmb_energy_density_erg_cm3",
    "cmb_photon_number_density_cm3",
    "cmb_temperature_k",
    "matter_radiation_equality_z",
    "reionization_optical_depth_thomson",
]

#: Exact speed of light in vacuum [cm s^-1] (SI 2019 / CODATA 2018).
C_CM_S: float = 2.997_924_58e10

#: Exact Planck constant [erg s] (SI 2019 / CODATA 2018).
H_PLANCK_ERG_S: float = 6.626_070_15e-27

#: Exact Boltzmann constant [erg K^-1] (SI 2019 / CODATA 2018).
KB_ERG_K: float = 1.380_649e-16

#: Exact Stefan-Boltzmann constant [erg cm^-2 s^-1 K^-4]: 2 pi^5 k_B^4 / (15 h^3 c^2).
SIGMA_SB_ERG_CM2_S_K4: float = (
    2.0
    * math.pow(math.pi, 5.0)
    * math.pow(KB_ERG_K, 4.0)
    / (15.0 * math.pow(H_PLANCK_ERG_S, 3.0) * math.pow(C_CM_S, 2.0))
)

#: Exact radiation density constant [erg cm^-3 K^-4]: a_rad = 4 sigma_SB / c.
A_RAD_ERG_CM3_K4: float = 4.0 * SIGMA_SB_ERG_CM2_S_K4 / C_CM_S

#: Apéry's constant zeta(3) = sum_{n=1}^inf n^-3 (17-digit precision).
ZETA_3: float = 1.202_056_903_159_594_2

#: Newtonian gravitational constant [cm^3 g^-1 s^-2] (CODATA 2018).
G_CGS: float = 6.674_30e-8

#: Proton rest mass [g] (CODATA 2018).
M_PROTON_G: float = 1.672_621_923_69e-24

#: Thomson scattering cross-section [cm^2] (CODATA 2018).
SIGMA_T_CM2: float = 6.652_458_732_1e-25

#: Megaparsec in centimeters [cm] (IAU 2012 exact au + pc).
MPC_CM: float = 3.085_677_581_491_367_3e24

#: Fiducial Hubble rate H_100 = 100 km s^-1 Mpc^-1 in s^-1.
H100_S_INV: float = 100.0e5 / MPC_CM

#: Present-day critical density divided by h^2: 3 H_100^2 / (8 pi G) [g cm^-3].
RHO_CRIT_H2_G_CM3: float = (3.0 * H100_S_INV * H100_S_INV) / (8.0 * math.pi * G_CGS)

#: Default present-day CMB monopole temperature [K] (Fixsen 2009).
DEFAULT_T_CMB_K: float = 2.7255

#: Default Planck 2018 physical baryon density Omega_b h^2.
DEFAULT_OMEGA_B_H2: float = 0.02242

#: Default Planck 2018 physical matter density Omega_m h^2.
DEFAULT_OMEGA_M_H2: float = 0.1424

#: Default Planck 2018 dimensionless Hubble parameter h = H_0 / (100 km/s/Mpc).
DEFAULT_H: float = 0.6766

#: Default Standard Model effective number of relativistic neutrino species N_eff.
DEFAULT_N_EFF: float = 3.046

#: Default primordial helium mass fraction Y_He (Planck 2018 / BBN).
DEFAULT_Y_HE: float = 0.245

#: Relativistic neutrino-to-photon energy-density factor per species: (7/8) (4/11)^(4/3).
_NEUTRINO_SPECIES_FACTOR: float = (7.0 / 8.0) * math.pow(4.0 / 11.0, 4.0 / 3.0)

#: Photon number density prefactor 16 pi zeta(3) / (h c / k_B)^3 [cm^-3 K^-3].
_PHOTON_NUMBER_PREFACTOR_CM3_K3: float = (16.0 * math.pi * ZETA_3) / math.pow(
    (H_PLANCK_ERG_S * C_CM_S) / KB_ERG_K,
    3.0,
)

#: Positive half of 16-point Gauss-Legendre quadrature nodes on [-1, 1].
_GL16_HALF_X: tuple[float, ...] = (
    0.095_012_509_837_637_44,
    0.281_603_550_779_258_9,
    0.458_016_777_657_227_4,
    0.617_876_244_402_643_8,
    0.755_404_408_355_003,
    0.865_631_202_387_831_8,
    0.944_575_023_073_232_6,
    0.989_400_934_991_649_9,
)

#: Corresponding 16-point Gauss-Legendre quadrature weights on [-1, 1].
_GL16_HALF_W: tuple[float, ...] = (
    0.189_450_610_455_068_5,
    0.182_603_415_044_923_58,
    0.169_156_519_395_002_54,
    0.149_595_988_816_576_74,
    0.124_628_971_255_533_88,
    0.095_158_511_682_492_79,
    0.062_253_523_938_647_894,
    0.027_152_459_411_754_096,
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


def _validate_non_negative(value: float, name: str) -> float:
    out = _require_finite_float(value, name)
    if out < 0.0:
        raise ValueError(f"{name} must be non-negative, got {value!r}")
    return out


def _validate_positive(value: float, name: str) -> float:
    out = _require_finite_float(value, name)
    if out <= 0.0:
        raise ValueError(f"{name} must be strictly positive, got {value!r}")
    return out


def _validate_bool(value: Any, name: str) -> bool:
    if not _is_bool_like(value):
        raise ValueError(f"{name} must be a bool, got {type(value).__name__}")
    return bool(value)


def cmb_temperature_k(redshift: float, *, t0_k: float = DEFAULT_T_CMB_K) -> float:
    """Return the CMB blackbody temperature :math:`T_{\\mathrm{CMB}}(z) = T_0 (1 + z)` in Kelvin.

    Parameters
    ----------
    redshift:
        Cosmological redshift :math:`z` (non-negative).
    t0_k:
        Present-day CMB monopole temperature :math:`T_0` in K
        (default ``2.7255`` from Fixsen 2009; must be strictly positive).

    Returns
    -------
    float
        CMB temperature :math:`T_{\\mathrm{CMB}}(z)` in K.

    Raises
    ------
    ValueError
        If ``redshift`` is negative, ``t0_k`` is non-positive, or either input
        is boolean, non-numeric, or non-finite.
    """
    z = _validate_non_negative(redshift, "redshift")
    t0 = _validate_positive(t0_k, "t0_k")
    return t0 * (1.0 + z)


def cmb_energy_density_erg_cm3(redshift: float, *, t0_k: float = DEFAULT_T_CMB_K) -> float:
    """Return the CMB photon energy density :math:`u_{\\mathrm{CMB}}(z) = a_{\\mathrm{rad}} T_{\\mathrm{CMB}}(z)^4`.

    Uses the exact radiation constant :math:`a_{\\mathrm{rad}} = 4 \\sigma_{\\mathrm{SB}} / c`
    derived from SI 2019 / CODATA 2018 constants.

    Parameters
    ----------
    redshift:
        Cosmological redshift :math:`z` (non-negative).
    t0_k:
        Present-day CMB monopole temperature :math:`T_0` in K
        (default ``2.7255``; must be strictly positive).

    Returns
    -------
    float
        CMB energy density :math:`u_{\\mathrm{CMB}}(z)` in :math:`\\mathrm{erg\\,cm^{-3}}`.

    Raises
    ------
    ValueError
        If ``redshift`` is negative, ``t0_k`` is non-positive, or either input
        is boolean, non-numeric, or non-finite.
    """
    t_cmb = cmb_temperature_k(redshift, t0_k=t0_k)
    return A_RAD_ERG_CM3_K4 * math.pow(t_cmb, 4.0)


def cmb_photon_number_density_cm3(redshift: float, *, t0_k: float = DEFAULT_T_CMB_K) -> float:
    """Return the CMB photon number density :math:`n_\\gamma(z)` in :math:`\\mathrm{cm}^{-3}`.

    Evaluates the exact Planck blackbody photon number density:

    .. math::

        n_\\gamma(z) = \\frac{16 \\pi \\zeta(3)}{(h c / k_B)^3} T_{\\mathrm{CMB}}(z)^3,

    giving :math:`n_\\gamma(0) \\approx 410.73\\,\\mathrm{cm}^{-3}` at
    :math:`T_0 = 2.7255\\,\\mathrm{K}`.

    Parameters
    ----------
    redshift:
        Cosmological redshift :math:`z` (non-negative).
    t0_k:
        Present-day CMB monopole temperature :math:`T_0` in K
        (default ``2.7255``; must be strictly positive).

    Returns
    -------
    float
        CMB photon number density :math:`n_\\gamma(z)` in :math:`\\mathrm{cm}^{-3}`.

    Raises
    ------
    ValueError
        If ``redshift`` is negative, ``t0_k`` is non-positive, or either input
        is boolean, non-numeric, or non-finite.
    """
    t_cmb = cmb_temperature_k(redshift, t0_k=t0_k)
    return _PHOTON_NUMBER_PREFACTOR_CM3_K3 * math.pow(t_cmb, 3.0)


def matter_radiation_equality_z(
    *,
    omega_m_h2: float = DEFAULT_OMEGA_M_H2,
    t0_k: float = DEFAULT_T_CMB_K,
    n_eff: float = DEFAULT_N_EFF,
) -> float:
    """Return the redshift of matter-radiation equality :math:`z_{\\mathrm{eq}}`.

    Computes:

    .. math::

        1 + z_{\\mathrm{eq}} = \\frac{\\Omega_m h^2}{\\Omega_r h^2},
        \\qquad
        \\Omega_r h^2 = \\Omega_\\gamma h^2
        \\left[1 + N_{\\mathrm{eff}} \\frac{7}{8}
        \\left(\\frac{4}{11}\\right)^{4/3}\\right],

    where :math:`\\Omega_\\gamma h^2 = (a_{\\mathrm{rad}} T_0^4 / c^2) / (\\rho_{\\mathrm{crit},0} / h^2)`.
    For Planck 2018 defaults (:math:`\\Omega_m h^2 = 0.1424`,
    :math:`T_0 = 2.7255\\,\\mathrm{K}`, :math:`N_{\\mathrm{eff}} = 3.046`),
    :math:`z_{\\mathrm{eq}} \\approx 3403`.

    Parameters
    ----------
    omega_m_h2:
        Physical total matter density :math:`\\Omega_m h^2` (strictly positive;
        default Planck 2018 ``0.1424``).
    t0_k:
        Present-day CMB monopole temperature :math:`T_0` in K (strictly positive;
        default ``2.7255``).
    n_eff:
        Effective number of relativistic neutrino species :math:`N_{\\mathrm{eff}}`
        (non-negative; default ``3.046``).

    Returns
    -------
    float
        Matter-radiation equality redshift :math:`z_{\\mathrm{eq}}`.

    Raises
    ------
    ValueError
        If ``omega_m_h2`` or ``t0_k`` is non-positive, ``n_eff`` is negative,
        or any input is boolean, non-numeric, or non-finite.
    """
    om_h2 = _validate_positive(omega_m_h2, "omega_m_h2")
    t0 = _validate_positive(t0_k, "t0_k")
    neff = _validate_non_negative(n_eff, "n_eff")

    rho_gamma_0 = (A_RAD_ERG_CM3_K4 * math.pow(t0, 4.0)) / (C_CM_S * C_CM_S)
    omega_gamma_h2 = rho_gamma_0 / RHO_CRIT_H2_G_CM3
    omega_r_h2 = omega_gamma_h2 * (1.0 + neff * _NEUTRINO_SPECIES_FACTOR)
    return (om_h2 / omega_r_h2) - 1.0


def _reionization_integral_gl16(z_re: float, omega_m: float, omega_lambda: float) -> float:
    """Evaluate :math:`\\int_0^{z_{\\mathrm{re}}} \\frac{(1+z)^2}{E(z)}\\,dz` via 16-pt Gauss-Legendre."""
    half = 0.5 * z_re
    mid = half
    total = 0.0
    for x_node, weight in zip(_GL16_HALF_X, _GL16_HALF_W):
        dz = half * x_node
        zm = mid - dz
        zp = mid + dz
        am = 1.0 + zm
        ap = 1.0 + zp
        em = math.sqrt(omega_m * am * am * am + omega_lambda)
        ep = math.sqrt(omega_m * ap * ap * ap + omega_lambda)
        total += weight * ((am * am) / em + (ap * ap) / ep)
    return half * total


def reionization_optical_depth_thomson(
    z_re: float,
    *,
    omega_b_h2: float = DEFAULT_OMEGA_B_H2,
    omega_m_h2: float = DEFAULT_OMEGA_M_H2,
    y_he: float = DEFAULT_Y_HE,
    he_reionized_once: bool = True,
    h: float = DEFAULT_H,
) -> float:
    """Return the instantaneous-reionization Thomson scattering optical depth :math:`\\tau_e(z_{\\mathrm{re}})`.

    Evaluates:

    .. math::

        \\tau_e(z_{\\mathrm{re}}) =
        \\frac{c \\sigma_T \\bar{n}_{e,0}}{H_0}
        \\int_0^{z_{\\mathrm{re}}} \\frac{(1 + z)^2}{E(z)}\\,dz,

    in a flat :math:`\\Lambda`CDM universe with
    :math:`E(z) = \\sqrt{\\Omega_m (1 + z)^3 + \\Omega_\\Lambda}`,
    :math:`\\Omega_m = (\\Omega_m h^2) / h^2`, and
    :math:`\\Omega_\\Lambda = 1 - \\Omega_m`, using 16-point Gauss-Legendre
    quadrature.

    The comoving free-electron number density :math:`\\bar{n}_{e,0}` is computed
    from the baryon mass density :math:`\\rho_{b,0} = (\\Omega_b h^2)(\\rho_{\\mathrm{crit},0}/h^2)`
    and primordial helium mass fraction :math:`Y_{\\mathrm{He}}`:

    - ``he_reionized_once=True`` (default): hydrogen fully ionized and helium
      singly ionized (He II, 1 electron per He nucleus),
      :math:`\\bar{n}_{e,0} = (1 - \\tfrac{3}{4} Y_{\\mathrm{He}}) \\rho_{b,0} / m_p`.
    - ``he_reionized_once=False``: hydrogen and helium both fully (doubly)
      ionized (He III, 2 electrons per He nucleus),
      :math:`\\bar{n}_{e,0} = (1 - \\tfrac{1}{2} Y_{\\mathrm{He}}) \\rho_{b,0} / m_p`.

    For Planck 2018 defaults at :math:`z_{\\mathrm{re}} = 7.7`,
    :math:`\\tau_e \\approx 0.0534` (singly ionized He).

    Parameters
    ----------
    z_re:
        Instantaneous reionization redshift :math:`z_{\\mathrm{re}}` (non-negative).
    omega_b_h2:
        Physical baryon density :math:`\\Omega_b h^2` (strictly positive;
        default Planck 2018 ``0.02242``).
    omega_m_h2:
        Physical total matter density :math:`\\Omega_m h^2` (strictly positive
        and ``>= omega_b_h2``; default Planck 2018 ``0.1424``).
    y_he:
        Primordial helium mass fraction :math:`Y_{\\mathrm{He}} \\in [0, 1]`
        (default ``0.245``).
    he_reionized_once:
        If ``True`` (default), helium is singly ionized (He II); if ``False``,
        helium is doubly ionized (He III).
    h:
        Dimensionless Hubble parameter :math:`H_0 / (100\\,\\mathrm{km\\,s^{-1}\\,Mpc^{-1}})`
        (strictly positive, with :math:`\\Omega_m = \\Omega_m h^2 / h^2 \\le 1`;
        default Planck 2018 ``0.6766``).

    Returns
    -------
    float
        Dimensionless Thomson optical depth :math:`\\tau_e(z_{\\mathrm{re}})`.

    Raises
    ------
    ValueError
        If any argument is boolean (for numeric inputs), non-bool (for
        ``he_reionized_once``), non-numeric, non-finite, or outside its
        physical domain.
    """
    z = _validate_non_negative(z_re, "z_re")
    ob_h2 = _validate_positive(omega_b_h2, "omega_b_h2")
    om_h2 = _validate_positive(omega_m_h2, "omega_m_h2")
    if ob_h2 > om_h2:
        raise ValueError(
            f"omega_b_h2 must not exceed omega_m_h2, got omega_b_h2={omega_b_h2!r}, omega_m_h2={omega_m_h2!r}"
        )
    y_he_val = _require_finite_float(y_he, "y_he")
    if y_he_val < 0.0 or y_he_val > 1.0:
        raise ValueError(f"y_he must lie in [0, 1], got {y_he!r}")
    he_once = _validate_bool(he_reionized_once, "he_reionized_once")
    h_val = _validate_positive(h, "h")

    omega_m = om_h2 / (h_val * h_val)
    if omega_m > 1.0:
        raise ValueError(
            f"flat Lambda-CDM requires omega_m_h2 <= h^2 (Omega_m <= 1), "
            f"got omega_m_h2={omega_m_h2!r}, h={h!r} (Omega_m={omega_m!r})"
        )
    omega_lambda = 1.0 - omega_m

    if z == 0.0:
        return 0.0

    rho_b0 = ob_h2 * RHO_CRIT_H2_G_CM3
    electron_factor = (1.0 - 0.75 * y_he_val) if he_once else (1.0 - 0.5 * y_he_val)
    n_e0 = electron_factor * (rho_b0 / M_PROTON_G)
    h0_s_inv = h_val * H100_S_INV

    integral = _reionization_integral_gl16(z, omega_m, omega_lambda)
    return ((C_CM_S * SIGMA_T_CM2 * n_e0) / h0_s_inv) * integral


def acoustic_peak_multipole(sound_horizon_mpc: float, comoving_angular_dist_mpc: float) -> float:
    """Return the CMB acoustic scale multipole :math:`\\ell_A = \\pi D_M(z_*) / r_s(z_*)`.

    For Planck 2018 recombination values (:math:`r_s(z_*) \\approx 144.57\\,\\mathrm{Mpc}`,
    :math:`D_M(z_*) \\approx 13887\\,\\mathrm{Mpc}`), :math:`\\ell_A \\approx 301.8`.

    Parameters
    ----------
    sound_horizon_mpc:
        Comoving sound horizon at recombination :math:`r_s(z_*)` in Mpc
        (strictly positive).
    comoving_angular_dist_mpc:
        Comoving angular diameter distance to last scattering :math:`D_M(z_*)`
        in Mpc (strictly positive).

    Returns
    -------
    float
        Dimensionless acoustic multipole :math:`\\ell_A`.

    Raises
    ------
    ValueError
        If either input is boolean, non-numeric, non-finite, or non-positive.
    """
    r_s = _validate_positive(sound_horizon_mpc, "sound_horizon_mpc")
    d_m = _validate_positive(comoving_angular_dist_mpc, "comoving_angular_dist_mpc")
    return math.pi * (d_m / r_s)
