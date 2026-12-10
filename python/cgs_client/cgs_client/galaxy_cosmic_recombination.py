"""Pure-Python early-universe recombination and baryon-photon fluid acoustics.

Zero-dependency, offline utilities implementing canonical early-universe
recombination thermodynamics and baryon-photon acoustic physics:

- **Baryon-to-photon number ratio** :math:`\\eta_B = n_{b,0} / n_{\\gamma,0}`
  from the critical density :math:`\\rho_{\\mathrm{crit},0} \\Omega_b / m_p` and
  the blackbody photon number density
  :math:`n_{\\gamma,0} = 16 \\pi \\zeta(3) (k_B T_0)^3 / (h c)^3`
  (Peebles 1968; Planck Collaboration 2020).
- **Baryon-to-photon momentum density ratio**
  :math:`R_b(z) = 3 \\rho_b(z) / [4 \\rho_\\gamma(z)]` and **dimensionless
  baryon-photon fluid sound speed**
  :math:`c_s(z) / c = [3 (1 + R_b(z))]^{-1/2}` (Hu & Sugiyama 1995).
- **Recombination (last-scattering) redshift** :math:`z_*` (Hu & Sugiyama
  1996, ApJ, 471, 542, Eq. E1) and **baryon drag-epoch redshift** :math:`z_d`
  (Eisenstein & Hu 1998, ApJ, 496, 605, Eq. 4).
- **Analytical comoving sound horizon** :math:`r_s(z)` in a radiation + matter
  early universe (Hu & Sugiyama 1995; Eisenstein & Hu 1998, Eq. 6), evaluated
  in cancellation-free :func:`math.log1p` form.
- **CMB angular acoustic scale** :math:`\\theta_* = r_s / D_M(z_*)` and
  **acoustic multipole scale** :math:`\\ell_A = \\pi / \\theta_*`
  (Planck Collaboration 2020).

References
----------
- Peebles, P. J. E. (1968), ApJ, 153, 1
  (recombination of the primeval plasma and baryon-to-photon ratio).
- Hu, W., & Sugiyama, N. (1995), ApJ, 444, 489
  (baryon-photon fluid acoustics, momentum loading :math:`R_b(z)`, sound speed
  :math:`c_s(z)`, and comoving sound horizon).
- Hu, W., & Sugiyama, N. (1996), ApJ, 471, 542, Eq. E1
  (fitting formula for the redshift of last scattering :math:`z_*`).
- Eisenstein, D. J., & Hu, W. (1998), ApJ, 496, 605, Eqs. 4 & 6
  (baryon drag-epoch redshift :math:`z_d` and analytical sound horizon).
- Seager, S., Sasselov, D. D., & Scott, D. (1999), ApJ, 523, L1
  (Recfast recombination calculation for hydrogen and helium).
- Fixsen, D. J. (2009), ApJ, 707, 916
  (COBE/FIRAS CMB monopole temperature :math:`T_0 = 2.72548 \\pm 0.00057\\,\\mathrm{K}`).
- Planck Collaboration (2020), A&A, 641, A6
  (Planck 2018 cosmological parameters: :math:`\\Omega_b h^2`,
  :math:`\\Omega_m h^2`, :math:`z_*`, :math:`z_d`, :math:`r_s`, and
  :math:`100\\,\\theta_*`).
"""

from __future__ import annotations

from dataclasses import dataclass
import math
from typing import Any

__all__ = [
    "APERY_ZETA_3",
    "BOLTZMANN_K_J_K",
    "GRAVITATIONAL_G_SI",
    "H100_S_INV",
    "MPC_TO_M",
    "NEUTRINO_PHOTON_DENSITY_RATIO",
    "PLANCK18_OMEGA_B_H2",
    "PLANCK18_OMEGA_M_H2",
    "PLANCK18_T_CMB0_K",
    "PLANCK_H_J_S",
    "PROTON_MASS_KG",
    "RADIATION_CONSTANT_A_J_M3_K4",
    "RHO_CRIT_100_KG_M3",
    "SPEED_OF_LIGHT_KM_S",
    "SPEED_OF_LIGHT_M_S",
    "STANDARD_N_EFF",
    "RecombinationCosmology",
    "RecombinationSummary",
    "acoustic_multipole_la",
    "acoustic_scale_theta_star_rad",
    "baryon_photon_momentum_ratio_rb",
    "baryon_photon_sound_speed_c",
    "baryon_to_photon_ratio_eta",
    "cmb_photon_number_density_m3",
    "comoving_sound_horizon_mpc",
    "hu_sugiyama95_z_drag",
    "hu_sugiyama95_z_star",
    "matter_radiation_equality_redshift",
    "photon_density_parameter_omega_gamma_h2",
    "radiation_density_parameter_omega_r_h2",
    "recombination_summary",
]

#: Exact SI speed of light in vacuum (:math:`\mathrm{m\,s^{-1}}`).
SPEED_OF_LIGHT_M_S: float = 299792458.0

#: Exact speed of light in :math:`\mathrm{km\,s^{-1}}`.
SPEED_OF_LIGHT_KM_S: float = 299792.458

#: Exact SI Planck constant :math:`h` (:math:`\mathrm{J\,s}`).
PLANCK_H_J_S: float = 6.62607015e-34

#: Exact SI Boltzmann constant :math:`k_B` (:math:`\mathrm{J\,K^{-1}}`).
BOLTZMANN_K_J_K: float = 1.380649e-23

#: CODATA 2018 Newtonian gravitational constant :math:`G`
#: (:math:`\mathrm{m^3\,kg^{-1}\,s^{-2}}`).
GRAVITATIONAL_G_SI: float = 6.67430e-11

#: CODATA 2018 proton mass :math:`m_p` (:math:`\mathrm{kg}`).
PROTON_MASS_KG: float = 1.67262192369e-27

#: Exact IAU 2012 megaparsec in meters (:math:`\mathrm{m}`).
MPC_TO_M: float = 3.0856775814913673e22

#: Apéry's constant :math:`\zeta(3) = \sum_{n=1}^{\infty} n^{-3}`.
APERY_ZETA_3: float = 1.2020569031595942

#: Radiation density constant :math:`a_{\mathrm{rad}} = 8\pi^5 k_B^4 / (15 h^3 c^3)`
#: in :math:`\mathrm{J\,m^{-3}\,K^{-4}}`.
RADIATION_CONSTANT_A_J_M3_K4: float = (
    8.0
    * (math.pi**5)
    * (BOLTZMANN_K_J_K**4)
    / (15.0 * (PLANCK_H_J_S**3) * (SPEED_OF_LIGHT_M_S**3))
)

#: Reduced Hubble constant :math:`H_{100} = 100\,\mathrm{km\,s^{-1}\,Mpc^{-1}}`
#: in :math:`\mathrm{s^{-1}}`.
H100_S_INV: float = 1.0e5 / MPC_TO_M

#: Critical mass density for :math:`h = 1`,
#: :math:`\rho_{\mathrm{crit},100} = 3 H_{100}^2 / (8 \pi G)` in
#: :math:`\mathrm{kg\,m^{-3}}`.
RHO_CRIT_100_KG_M3: float = (
    3.0 * (H100_S_INV**2) / (8.0 * math.pi * GRAVITATIONAL_G_SI)
)

#: Fixsen (2009) CMB monopole temperature :math:`T_{\mathrm{CMB},0}` in K.
PLANCK18_T_CMB0_K: float = 2.72548

#: Planck 2018 (TT,TE,EE+lowE+lensing+BAO) physical baryon density
#: :math:`\Omega_b h^2`.
PLANCK18_OMEGA_B_H2: float = 0.02242

#: Planck 2018 (TT,TE,EE+lowE+lensing+BAO) physical total matter density
#: :math:`\Omega_m h^2`.
PLANCK18_OMEGA_M_H2: float = 0.1424

#: Standard Model effective number of relativistic neutrino species
#: :math:`N_{\mathrm{eff}}`.
STANDARD_N_EFF: float = 3.044

#: Energy density ratio per relativistic neutrino species to photons after
#: :math:`e^\pm` annihilation: :math:`\frac{7}{8} (4/11)^{4/3}`.
NEUTRINO_PHOTON_DENSITY_RATIO: float = (7.0 / 8.0) * ((4.0 / 11.0) ** (4.0 / 3.0))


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


def _validate_non_negative(value: Any, name: str) -> float:
    out = _require_finite_float(value, name)
    if out < 0.0:
        raise ValueError(f"{name} must be non-negative, got {value!r}")
    return out


def _validate_matter_baryon_densities(
    omega_m_h2: Any,
    omega_b_h2: Any,
) -> tuple[float, float]:
    om = _validate_positive(omega_m_h2, "omega_m_h2")
    ob = _validate_positive(omega_b_h2, "omega_b_h2")
    if ob > om:
        raise ValueError(
            f"omega_b_h2 ({ob!r}) cannot exceed total matter density omega_m_h2 ({om!r})"
        )
    return om, ob


def _pow_checked(base: float, exponent: float, quantity: str) -> float:
    try:
        out = math.pow(base, exponent)
    except (OverflowError, ValueError) as exc:
        raise ValueError(
            f"{quantity} failed for base={base!r}, exponent={exponent!r}"
        ) from exc
    if not math.isfinite(out):
        raise ValueError(
            f"{quantity} is non-finite for base={base!r}, exponent={exponent!r}"
        )
    return out


def cmb_photon_number_density_m3(t_cmb0_k: float = PLANCK18_T_CMB0_K) -> float:
    """Compute the present-day CMB photon number density :math:`n_{\\gamma,0}`.

    Uses the exact Bose-Einstein blackbody integral:

    .. math::

       n_{\\gamma,0} = \\frac{16 \\pi \\zeta(3) (k_B T_0)^3}{(h c)^3}

    Parameters
    ----------
    t_cmb0_k : float, optional
        Present-day CMB monopole temperature :math:`T_0` in Kelvin
        (default: ``2.72548`` K; Fixsen 2009).

    Returns
    -------
    float
        Photon number density :math:`n_{\\gamma,0}` in :math:`\\mathrm{m}^{-3}`
        (:math:`\\approx 4.107 \\times 10^8\\,\\mathrm{m}^{-3}` at 2.72548 K).
    """
    t0 = _validate_positive(t_cmb0_k, "t_cmb0_k")
    ratio = (BOLTZMANN_K_J_K * t0) / (PLANCK_H_J_S * SPEED_OF_LIGHT_M_S)
    n_gamma = 16.0 * math.pi * APERY_ZETA_3 * _pow_checked(ratio, 3.0, "(k_B T_0 / h c)^3")
    if not math.isfinite(n_gamma) or n_gamma <= 0.0:
        raise ValueError(f"n_gamma0 overflowed or underflowed for t_cmb0_k={t0!r}")
    return n_gamma


def photon_density_parameter_omega_gamma_h2(
    t_cmb0_k: float = PLANCK18_T_CMB0_K,
) -> float:
    """Compute the physical photon density parameter :math:`\\Omega_\\gamma h^2`.

    .. math::

       \\Omega_\\gamma h^2 = \\frac{a_{\\mathrm{rad}} T_0^4 / c^2}{\\rho_{\\mathrm{crit},100}}

    Parameters
    ----------
    t_cmb0_k : float, optional
        Present-day CMB temperature :math:`T_0` in Kelvin.

    Returns
    -------
    float
        Dimensionless physical photon density :math:`\\Omega_\\gamma h^2`
        (:math:`\\approx 2.473 \\times 10^{-5}` at 2.72548 K).
    """
    t0 = _validate_positive(t_cmb0_k, "t_cmb0_k")
    t0_4 = _pow_checked(t0, 4.0, "t_cmb0_k**4")
    rho_gamma_0 = (RADIATION_CONSTANT_A_J_M3_K4 * t0_4) / (SPEED_OF_LIGHT_M_S**2)
    omega_gamma_h2 = rho_gamma_0 / RHO_CRIT_100_KG_M3
    if not math.isfinite(omega_gamma_h2) or omega_gamma_h2 <= 0.0:
        raise ValueError(f"omega_gamma_h2 is non-finite or non-positive for t_cmb0_k={t0!r}")
    return omega_gamma_h2


def radiation_density_parameter_omega_r_h2(
    t_cmb0_k: float = PLANCK18_T_CMB0_K,
    *,
    n_eff: float = STANDARD_N_EFF,
) -> float:
    """Compute the total relativistic density parameter :math:`\\Omega_r h^2`.

    Includes photons and :math:`N_{\\mathrm{eff}}` massless neutrino species:

    .. math::

       \\Omega_r h^2 = \\Omega_\\gamma h^2 \\left[1 + \\frac{7}{8}
       \\left(\\frac{4}{11}\\right)^{4/3} N_{\\mathrm{eff}}\\right]

    Parameters
    ----------
    t_cmb0_k : float, optional
        Present-day CMB temperature :math:`T_0` in Kelvin.
    n_eff : float, optional
        Effective number of relativistic neutrino species (default: ``3.044``).

    Returns
    -------
    float
        Dimensionless physical radiation density :math:`\\Omega_r h^2`
        (:math:`\\approx 4.182 \\times 10^{-5}` for Planck 2018 defaults).
    """
    neff = _validate_non_negative(n_eff, "n_eff")
    omega_gamma_h2 = photon_density_parameter_omega_gamma_h2(t_cmb0_k)
    out = omega_gamma_h2 * (1.0 + NEUTRINO_PHOTON_DENSITY_RATIO * neff)
    if not math.isfinite(out) or out <= 0.0:
        raise ValueError("omega_r_h2 overflowed or became non-positive")
    return out


def baryon_to_photon_ratio_eta(
    omega_b_h2: float = PLANCK18_OMEGA_B_H2,
    *,
    t_cmb0_k: float = PLANCK18_T_CMB0_K,
) -> float:
    """Compute the baryon-to-photon number ratio :math:`\\eta_B = n_{b,0} / n_{\\gamma,0}`.

    Derived from the present-day baryon mass density
    :math:`\\rho_{b,0} = \\rho_{\\mathrm{crit},100} (\\Omega_b h^2)` converted to
    baryon number density via the proton mass :math:`m_p`, divided by the CMB
    blackbody photon number density:

    .. math::

       \\eta_B = \\frac{\\rho_{\\mathrm{crit},100} \\, \\Omega_b h^2 / m_p}
                      {16 \\pi \\zeta(3) (k_B T_0)^3 / (h c)^3}

    Parameters
    ----------
    omega_b_h2 : float, optional
        Physical baryon density :math:`\\Omega_b h^2` (default: ``0.02242``;
        Planck Collaboration 2020).
    t_cmb0_k : float, optional
        Present-day CMB temperature :math:`T_0` in Kelvin (default: ``2.72548``).

    Returns
    -------
    float
        Dimensionless baryon-to-photon number ratio :math:`\\eta_B`
        (:math:`\\approx 6.13 \\times 10^{-10}` for Planck 2018).
    """
    ob = _validate_positive(omega_b_h2, "omega_b_h2")
    n_gamma0 = cmb_photon_number_density_m3(t_cmb0_k)
    n_b0 = (ob * RHO_CRIT_100_KG_M3) / PROTON_MASS_KG
    eta = n_b0 / n_gamma0
    if not math.isfinite(eta) or eta <= 0.0:
        raise ValueError("baryon-to-photon ratio overflowed or underflowed")
    return eta


def baryon_photon_momentum_ratio_rb(
    redshift: float,
    *,
    omega_b_h2: float = PLANCK18_OMEGA_B_H2,
    t_cmb0_k: float = PLANCK18_T_CMB0_K,
) -> float:
    """Compute the Hu & Sugiyama (1995) baryon-to-photon momentum ratio :math:`R_b(z)`.

    .. math::

       R_b(z) = \\frac{3 \\rho_b(z)}{4 \\rho_\\gamma(z)}
              = \\frac{3 \\Omega_b h^2}{4 \\Omega_\\gamma h^2 (1 + z)}

    Parameters
    ----------
    redshift : float
        Cosmological redshift :math:`z \\ge 0`.
    omega_b_h2 : float, optional
        Physical baryon density :math:`\\Omega_b h^2` (default: ``0.02242``).
    t_cmb0_k : float, optional
        Present-day CMB temperature :math:`T_0` in Kelvin (default: ``2.72548``).

    Returns
    -------
    float
        Dimensionless momentum loading ratio :math:`R_b(z)`
        (:math:`\\approx 0.623` at :math:`z = 1090` for Planck 2018).
    """
    z = _validate_non_negative(redshift, "redshift")
    ob = _validate_positive(omega_b_h2, "omega_b_h2")
    omega_gamma_h2 = photon_density_parameter_omega_gamma_h2(t_cmb0_k)
    rb = (3.0 * ob) / (4.0 * omega_gamma_h2 * (1.0 + z))
    if not math.isfinite(rb):
        raise ValueError("R_b(z) overflowed")
    return rb


def baryon_photon_sound_speed_c(
    redshift: float,
    *,
    omega_b_h2: float = PLANCK18_OMEGA_B_H2,
    t_cmb0_k: float = PLANCK18_T_CMB0_K,
) -> float:
    """Compute the dimensionless baryon-photon sound speed :math:`c_s(z) / c`.

    In the tightly coupled baryon-photon fluid prior to recombination
    (Hu & Sugiyama 1995):

    .. math::

       \\frac{c_s(z)}{c} = \\frac{1}{\\sqrt{3 (1 + R_b(z))}}

    As :math:`z \\to \\infty`, :math:`R_b(z) \\to 0` and
    :math:`c_s / c \\to 1 / \\sqrt{3} \\approx 0.57735` (pure relativistic
    radiation fluid). Baryon inertia lowers :math:`c_s / c` to
    :math:`\\approx 0.453` at :math:`z_* \\approx 1090`.

    Parameters
    ----------
    redshift : float
        Cosmological redshift :math:`z \\ge 0`.
    omega_b_h2 : float, optional
        Physical baryon density :math:`\\Omega_b h^2` (default: ``0.02242``).
    t_cmb0_k : float, optional
        Present-day CMB temperature :math:`T_0` in Kelvin (default: ``2.72548``).

    Returns
    -------
    float
        Dimensionless sound speed :math:`c_s(z) / c` in :math:`(0, 1/\\sqrt{3}]`.
    """
    rb = baryon_photon_momentum_ratio_rb(
        redshift,
        omega_b_h2=omega_b_h2,
        t_cmb0_k=t_cmb0_k,
    )
    return 1.0 / math.sqrt(3.0 * (1.0 + rb))


def matter_radiation_equality_redshift(
    omega_m_h2: float = PLANCK18_OMEGA_M_H2,
    *,
    t_cmb0_k: float = PLANCK18_T_CMB0_K,
    n_eff: float = STANDARD_N_EFF,
) -> float:
    """Compute the matter-radiation equality redshift :math:`z_{\\mathrm{eq}}`.

    .. math::

       1 + z_{\\mathrm{eq}} = \\frac{\\Omega_m h^2}{\\Omega_r h^2}

    Parameters
    ----------
    omega_m_h2 : float, optional
        Physical total matter density :math:`\\Omega_m h^2` (default: ``0.1424``).
    t_cmb0_k : float, optional
        Present-day CMB temperature :math:`T_0` in Kelvin (default: ``2.72548``).
    n_eff : float, optional
        Effective number of relativistic neutrino species (default: ``3.044``).

    Returns
    -------
    float
        Redshift of matter-radiation equality :math:`z_{\\mathrm{eq}}`
        (:math:`\\approx 3404` for Planck 2018 defaults).
    """
    om = _validate_positive(omega_m_h2, "omega_m_h2")
    omega_r_h2 = radiation_density_parameter_omega_r_h2(t_cmb0_k, n_eff=n_eff)
    return (om / omega_r_h2) - 1.0


def hu_sugiyama95_z_star(
    omega_m_h2: float = PLANCK18_OMEGA_M_H2,
    omega_b_h2: float = PLANCK18_OMEGA_B_H2,
) -> float:
    """Compute the Hu & Sugiyama (1996, Eq. E1) last-scattering redshift :math:`z_*`.

    Evaluates the fitting formula for the epoch where the Thomson optical depth
    to photons reaches unity (:math:`\\tau(z_*) = 1`):

    .. math::

       z_* = 1048 \\left[1 + 0.00124 (\\Omega_b h^2)^{-0.738}\\right]
             \\left[1 + g_1 (\\Omega_m h^2)^{g_2}\\right]

       g_1 = \\frac{0.0783 (\\Omega_b h^2)^{-0.238}}{1 + 39.5 (\\Omega_b h^2)^{0.763}},
       \\qquad
       g_2 = \\frac{0.560}{1 + 21.1 (\\Omega_b h^2)^{1.81}}

    For Planck 2018 parameters (:math:`\\Omega_m h^2 = 0.1424`,
    :math:`\\Omega_b h^2 = 0.02242`), this gives :math:`z_* \\approx 1091.8`
    (within ~0.17% of the full Recfast/HyRec value :math:`1089.92`, Seager,
    Sasselov & Scott 1999; Planck Collaboration 2020).

    Parameters
    ----------
    omega_m_h2 : float, optional
        Physical total matter density :math:`\\Omega_m h^2` (default: ``0.1424``).
    omega_b_h2 : float, optional
        Physical baryon density :math:`\\Omega_b h^2` (default: ``0.02242``).

    Returns
    -------
    float
        Redshift of photon last scattering :math:`z_*`.
    """
    om, ob = _validate_matter_baryon_densities(omega_m_h2, omega_b_h2)
    g1 = (
        0.0783
        * _pow_checked(ob, -0.238, "ob**(-0.238)")
        / (1.0 + 39.5 * _pow_checked(ob, 0.763, "ob**0.763"))
    )
    g2 = 0.560 / (1.0 + 21.1 * _pow_checked(ob, 1.81, "ob**1.81"))
    z_star = (
        1048.0
        * (1.0 + 0.00124 * _pow_checked(ob, -0.738, "ob**(-0.738)"))
        * (1.0 + g1 * _pow_checked(om, g2, "om**g2"))
    )
    if not math.isfinite(z_star) or z_star <= 0.0:
        raise ValueError("hu_sugiyama95_z_star produced a non-finite or non-positive value")
    return z_star


def hu_sugiyama95_z_drag(
    omega_m_h2: float = PLANCK18_OMEGA_M_H2,
    omega_b_h2: float = PLANCK18_OMEGA_B_H2,
) -> float:
    """Compute the Eisenstein & Hu (1998, Eq. 4) baryon drag-epoch redshift :math:`z_d`.

    Evaluates the canonical fitting formula for the redshift at which baryons
    are released from the Compton drag of the photon bath (:math:`\\tau_d(z_d) = 1`):

    .. math::

       z_d = \\frac{1291 (\\Omega_m h^2)^{0.251}}{1 + 0.659 (\\Omega_m h^2)^{0.828}}
             \\left[1 + b_1 (\\Omega_b h^2)^{b_2}\\right]

       b_1 = 0.313 (\\Omega_m h^2)^{-0.419}
             \\left[1 + 0.607 (\\Omega_m h^2)^{0.674}\\right],
       \\qquad
       b_2 = 0.238 (\\Omega_m h^2)^{0.223}

    Notes
    -----
    Because baryons outnumber photons by only :math:`\\sim 10^{-9}`, baryons
    remain dragged by photons slightly past photon last scattering, so
    :math:`z_d < z_*`. Note that the Eisenstein & Hu (1998) Eq. 4 fit was
    calibrated against pre-Recfast recombination and evaluates to
    :math:`z_d \\approx 1020.8` for Planck 2018 parameters, ~3.7% below modern
    Recfast/HyRec Boltzmann solutions (:math:`z_d \\approx 1059.9`, Seager,
    Sasselov & Scott 1999; Planck Collaboration 2020).

    Parameters
    ----------
    omega_m_h2 : float, optional
        Physical total matter density :math:`\\Omega_m h^2` (default: ``0.1424``).
    omega_b_h2 : float, optional
        Physical baryon density :math:`\\Omega_b h^2` (default: ``0.02242``).

    Returns
    -------
    float
        Baryon drag-epoch redshift :math:`z_d`.
    """
    om, ob = _validate_matter_baryon_densities(omega_m_h2, omega_b_h2)
    b1 = (
        0.313
        * _pow_checked(om, -0.419, "om**(-0.419)")
        * (1.0 + 0.607 * _pow_checked(om, 0.674, "om**0.674"))
    )
    b2 = 0.238 * _pow_checked(om, 0.223, "om**0.223")
    z_drag = (
        1291.0
        * _pow_checked(om, 0.251, "om**0.251")
        / (1.0 + 0.659 * _pow_checked(om, 0.828, "om**0.828"))
        * (1.0 + b1 * _pow_checked(ob, b2, "ob**b2"))
    )
    if not math.isfinite(z_drag) or z_drag <= 0.0:
        raise ValueError("hu_sugiyama95_z_drag produced a non-finite or non-positive value")
    return z_drag


def comoving_sound_horizon_mpc(
    redshift: float,
    *,
    omega_m_h2: float = PLANCK18_OMEGA_M_H2,
    omega_b_h2: float = PLANCK18_OMEGA_B_H2,
    t_cmb0_k: float = PLANCK18_T_CMB0_K,
    n_eff: float = STANDARD_N_EFF,
) -> float:
    """Compute the analytical comoving sound horizon :math:`r_s(z)` in Mpc.

    Evaluates the exact closed-form integral of :math:`\\int_z^\\infty [c_s(z') / H(z')]\\,dz'`
    in a radiation + matter early universe (Hu & Sugiyama 1995; Eisenstein & Hu
    1998, Eq. 6):

    .. math::

       r_s(z) = \\frac{2 c}{H_{100} \\sqrt{3 \\Omega_m h^2 R_0}}
                \\ln\\left(\\frac{\\sqrt{1 + R_b(z)} + \\sqrt{R_b(z) + R_{\\mathrm{eq}}}}
                                {1 + \\sqrt{R_{\\mathrm{eq}}}}\\right)

    where :math:`R_0 = 3 \\Omega_b h^2 / (4 \\Omega_\\gamma h^2)` and
    :math:`R_{\\mathrm{eq}} = R_0 (\\Omega_r h^2 / \\Omega_m h^2)`.
    The logarithm is computed via :func:`math.log1p` after rationalizing the
    square-root differences to avoid catastrophic cancellation at very high
    redshifts (:math:`z \\gg 10^6`).

    For Planck 2018 parameters at :math:`z_* = 1089.92`, this yields
    :math:`r_s(z_*) \\approx 144.41\\,\\mathrm{Mpc}` (Planck Collaboration 2020:
    :math:`144.43 \\pm 0.26\\,\\mathrm{Mpc}`).

    Parameters
    ----------
    redshift : float
        Evaluation redshift :math:`z \\ge 0` (typically :math:`z \\gtrsim 100`
        where dark energy and curvature are negligible).
    omega_m_h2 : float, optional
        Physical total matter density :math:`\\Omega_m h^2` (default: ``0.1424``).
    omega_b_h2 : float, optional
        Physical baryon density :math:`\\Omega_b h^2` (default: ``0.02242``).
    t_cmb0_k : float, optional
        Present-day CMB temperature :math:`T_0` in Kelvin (default: ``2.72548``).
    n_eff : float, optional
        Effective number of relativistic neutrino species (default: ``3.044``).

    Returns
    -------
    float
        Comoving sound horizon :math:`r_s(z)` in Mpc.
    """
    z = _validate_non_negative(redshift, "redshift")
    om, ob = _validate_matter_baryon_densities(omega_m_h2, omega_b_h2)
    omega_gamma_h2 = photon_density_parameter_omega_gamma_h2(t_cmb0_k)
    omega_r_h2 = radiation_density_parameter_omega_r_h2(t_cmb0_k, n_eff=n_eff)

    r0 = (3.0 * ob) / (4.0 * omega_gamma_h2)
    r_b = r0 / (1.0 + z)
    a_eq = omega_r_h2 / om
    r_eq = r0 * a_eq

    sqrt_1_plus_rb = math.sqrt(1.0 + r_b)
    sqrt_rb_plus_req = math.sqrt(r_b + r_eq)
    sqrt_req = math.sqrt(r_eq)

    # Cancellation-free form of (sqrt(1 + R_b) + sqrt(R_b + R_eq)) / (1 + sqrt(R_eq)) - 1
    delta = (
        r_b
        / (1.0 + sqrt_req)
        * (
            1.0 / (sqrt_1_plus_rb + 1.0)
            + 1.0 / (sqrt_rb_plus_req + sqrt_req)
        )
    )
    prefactor_mpc = (2.0 * SPEED_OF_LIGHT_KM_S) / (100.0 * math.sqrt(3.0 * om * r0))
    r_s_mpc = prefactor_mpc * math.log1p(delta)
    if not math.isfinite(r_s_mpc):
        raise ValueError("comoving_sound_horizon_mpc produced a non-finite result")
    return r_s_mpc


def acoustic_scale_theta_star_rad(
    r_s_mpc: float,
    d_m_zstar_mpc: float,
) -> float:
    """Compute the angular acoustic scale :math:`\\theta_* = r_s / D_M(z_*)` in radians.

    Parameters
    ----------
    r_s_mpc : float
        Comoving sound horizon at last scattering :math:`r_s(z_*)` in Mpc
        (strictly positive).
    d_m_zstar_mpc : float
        Comoving transverse distance :math:`D_M(z_*)` to the last-scattering
        surface in Mpc (strictly positive).

    Returns
    -------
    float
        Angular acoustic scale :math:`\\theta_*` in radians
        (:math:`100\\,\\theta_* \\approx 1.041` for Planck 2018).
    """
    r_s = _validate_positive(r_s_mpc, "r_s_mpc")
    d_m = _validate_positive(d_m_zstar_mpc, "d_m_zstar_mpc")
    theta = r_s / d_m
    if not math.isfinite(theta) or theta <= 0.0:
        raise ValueError("acoustic_scale_theta_star_rad overflowed or underflowed")
    return theta


def acoustic_multipole_la(
    r_s_mpc: float,
    d_m_zstar_mpc: float,
) -> float:
    """Compute the CMB acoustic multipole scale :math:`\\ell_A = \\pi / \\theta_*`.

    .. math::

       \\ell_A = \\frac{\\pi}{\\theta_*} = \\frac{\\pi D_M(z_*)}{r_s(z_*)}

    Sets the characteristic multipole spacing between acoustic peaks in the
    CMB temperature power spectrum (:math:`\\ell_A \\approx 301.8` for Planck 2018).

    Parameters
    ----------
    r_s_mpc : float
        Comoving sound horizon at last scattering :math:`r_s(z_*)` in Mpc.
    d_m_zstar_mpc : float
        Comoving transverse distance :math:`D_M(z_*)` in Mpc.

    Returns
    -------
    float
        Dimensionless acoustic multipole scale :math:`\\ell_A`.
    """
    theta = acoustic_scale_theta_star_rad(r_s_mpc, d_m_zstar_mpc)
    l_a = math.pi / theta
    if not math.isfinite(l_a) or l_a <= 0.0:
        raise ValueError("acoustic_multipole_la overflowed or underflowed")
    return l_a


@dataclass(frozen=True)
class RecombinationSummary:
    """Frozen summary of early-universe recombination and acoustic observables.

    Attributes
    ----------
    omega_m_h2 : float
        Physical total matter density :math:`\\Omega_m h^2`.
    omega_b_h2 : float
        Physical baryon density :math:`\\Omega_b h^2`.
    t_cmb0_k : float
        Present-day CMB temperature :math:`T_0` in K.
    n_eff : float
        Effective number of relativistic neutrino species :math:`N_{\\mathrm{eff}}`.
    eta_b : float
        Baryon-to-photon number ratio :math:`\\eta_B`.
    n_gamma0_m3 : float
        Present-day CMB photon number density in :math:`\\mathrm{m}^{-3}`.
    omega_gamma_h2 : float
        Physical photon density :math:`\\Omega_\\gamma h^2`.
    omega_r_h2 : float
        Physical total radiation density :math:`\\Omega_r h^2`.
    z_eq : float
        Matter-radiation equality redshift :math:`z_{\\mathrm{eq}}`.
    z_star : float
        Hu & Sugiyama (1996) last-scattering redshift :math:`z_*`.
    z_drag : float
        Eisenstein & Hu (1998) baryon drag-epoch redshift :math:`z_d`.
    r_b_zstar : float
        Baryon-to-photon momentum ratio :math:`R_b(z_*)`.
    r_b_zdrag : float
        Baryon-to-photon momentum ratio :math:`R_b(z_d)`.
    c_s_over_c_zstar : float
        Dimensionless sound speed :math:`c_s(z_*) / c`.
    c_s_over_c_zdrag : float
        Dimensionless sound speed :math:`c_s(z_d) / c`.
    r_s_zstar_mpc : float
        Comoving sound horizon :math:`r_s(z_*)` in Mpc.
    r_s_zdrag_mpc : float
        Comoving sound horizon :math:`r_s(z_d)` in Mpc.
    d_m_zstar_mpc : float or None
        Comoving transverse distance :math:`D_M(z_*)` in Mpc, if provided.
    theta_star_rad : float or None
        Angular acoustic scale :math:`\\theta_*` in radians, if ``d_m_zstar_mpc`` is set.
    hundred_theta_star : float or None
        :math:`100\\,\\theta_*`, if ``d_m_zstar_mpc`` is set.
    acoustic_multipole_la : float or None
        Acoustic multipole scale :math:`\\ell_A = \\pi / \\theta_*`, if ``d_m_zstar_mpc`` is set.
    """

    omega_m_h2: float
    omega_b_h2: float
    t_cmb0_k: float
    n_eff: float
    eta_b: float
    n_gamma0_m3: float
    omega_gamma_h2: float
    omega_r_h2: float
    z_eq: float
    z_star: float
    z_drag: float
    r_b_zstar: float
    r_b_zdrag: float
    c_s_over_c_zstar: float
    c_s_over_c_zdrag: float
    r_s_zstar_mpc: float
    r_s_zdrag_mpc: float
    d_m_zstar_mpc: float | None = None
    theta_star_rad: float | None = None
    hundred_theta_star: float | None = None
    acoustic_multipole_la: float | None = None

    def to_dict(self) -> dict[str, float | None]:
        """Serialize summary fields into a plain dictionary."""
        return {
            "omega_m_h2": self.omega_m_h2,
            "omega_b_h2": self.omega_b_h2,
            "t_cmb0_k": self.t_cmb0_k,
            "n_eff": self.n_eff,
            "eta_b": self.eta_b,
            "n_gamma0_m3": self.n_gamma0_m3,
            "omega_gamma_h2": self.omega_gamma_h2,
            "omega_r_h2": self.omega_r_h2,
            "z_eq": self.z_eq,
            "z_star": self.z_star,
            "z_drag": self.z_drag,
            "r_b_zstar": self.r_b_zstar,
            "r_b_zdrag": self.r_b_zdrag,
            "c_s_over_c_zstar": self.c_s_over_c_zstar,
            "c_s_over_c_zdrag": self.c_s_over_c_zdrag,
            "r_s_zstar_mpc": self.r_s_zstar_mpc,
            "r_s_zdrag_mpc": self.r_s_zdrag_mpc,
            "d_m_zstar_mpc": self.d_m_zstar_mpc,
            "theta_star_rad": self.theta_star_rad,
            "hundred_theta_star": self.hundred_theta_star,
            "acoustic_multipole_la": self.acoustic_multipole_la,
        }


@dataclass(frozen=True)
class RecombinationCosmology:
    """Parameterized early-universe cosmology for recombination and acoustics.

    Attributes
    ----------
    omega_m_h2 : float
        Physical total matter density :math:`\\Omega_m h^2`.
    omega_b_h2 : float
        Physical baryon density :math:`\\Omega_b h^2`.
    t_cmb0_k : float
        Present-day CMB temperature :math:`T_0` in K.
    n_eff : float
        Effective number of relativistic neutrino species :math:`N_{\\mathrm{eff}}`.
    """

    omega_m_h2: float = PLANCK18_OMEGA_M_H2
    omega_b_h2: float = PLANCK18_OMEGA_B_H2
    t_cmb0_k: float = PLANCK18_T_CMB0_K
    n_eff: float = STANDARD_N_EFF

    def __post_init__(self) -> None:
        om, ob = _validate_matter_baryon_densities(self.omega_m_h2, self.omega_b_h2)
        t0 = _validate_positive(self.t_cmb0_k, "t_cmb0_k")
        neff = _validate_non_negative(self.n_eff, "n_eff")
        object.__setattr__(self, "omega_m_h2", om)
        object.__setattr__(self, "omega_b_h2", ob)
        object.__setattr__(self, "t_cmb0_k", t0)
        object.__setattr__(self, "n_eff", neff)

    def eta_b(self) -> float:
        """Return the baryon-to-photon number ratio :math:`\\eta_B`."""
        return baryon_to_photon_ratio_eta(self.omega_b_h2, t_cmb0_k=self.t_cmb0_k)

    def n_gamma0_m3(self) -> float:
        """Return present-day CMB photon number density in :math:`\\mathrm{m}^{-3}`."""
        return cmb_photon_number_density_m3(self.t_cmb0_k)

    def omega_gamma_h2(self) -> float:
        """Return physical photon density :math:`\\Omega_\\gamma h^2`."""
        return photon_density_parameter_omega_gamma_h2(self.t_cmb0_k)

    def omega_r_h2(self) -> float:
        """Return physical radiation density :math:`\\Omega_r h^2`."""
        return radiation_density_parameter_omega_r_h2(
            self.t_cmb0_k,
            n_eff=self.n_eff,
        )

    def z_eq(self) -> float:
        """Return matter-radiation equality redshift :math:`z_{\\mathrm{eq}}`."""
        return matter_radiation_equality_redshift(
            self.omega_m_h2,
            t_cmb0_k=self.t_cmb0_k,
            n_eff=self.n_eff,
        )

    def z_star(self) -> float:
        """Return Hu & Sugiyama (1996) last-scattering redshift :math:`z_*`."""
        return hu_sugiyama95_z_star(self.omega_m_h2, self.omega_b_h2)

    def z_drag(self) -> float:
        """Return Eisenstein & Hu (1998) baryon drag-epoch redshift :math:`z_d`."""
        return hu_sugiyama95_z_drag(self.omega_m_h2, self.omega_b_h2)

    def momentum_ratio_rb(self, redshift: float) -> float:
        """Return baryon-to-photon momentum density ratio :math:`R_b(z)`."""
        return baryon_photon_momentum_ratio_rb(
            redshift,
            omega_b_h2=self.omega_b_h2,
            t_cmb0_k=self.t_cmb0_k,
        )

    def sound_speed_c(self, redshift: float) -> float:
        """Return dimensionless baryon-photon sound speed :math:`c_s(z) / c`."""
        return baryon_photon_sound_speed_c(
            redshift,
            omega_b_h2=self.omega_b_h2,
            t_cmb0_k=self.t_cmb0_k,
        )

    def sound_horizon_mpc(self, redshift: float) -> float:
        """Return comoving sound horizon :math:`r_s(z)` in Mpc."""
        return comoving_sound_horizon_mpc(
            redshift,
            omega_m_h2=self.omega_m_h2,
            omega_b_h2=self.omega_b_h2,
            t_cmb0_k=self.t_cmb0_k,
            n_eff=self.n_eff,
        )

    def summary(self, *, d_m_zstar_mpc: float | None = None) -> RecombinationSummary:
        """Compute a :class:`RecombinationSummary` for this cosmology."""
        return recombination_summary(
            omega_m_h2=self.omega_m_h2,
            omega_b_h2=self.omega_b_h2,
            t_cmb0_k=self.t_cmb0_k,
            n_eff=self.n_eff,
            d_m_zstar_mpc=d_m_zstar_mpc,
        )

    def to_dict(self) -> dict[str, float]:
        """Serialize cosmological parameters into a plain dictionary."""
        return {
            "omega_m_h2": self.omega_m_h2,
            "omega_b_h2": self.omega_b_h2,
            "t_cmb0_k": self.t_cmb0_k,
            "n_eff": self.n_eff,
        }


def recombination_summary(
    *,
    omega_m_h2: float = PLANCK18_OMEGA_M_H2,
    omega_b_h2: float = PLANCK18_OMEGA_B_H2,
    t_cmb0_k: float = PLANCK18_T_CMB0_K,
    n_eff: float = STANDARD_N_EFF,
    d_m_zstar_mpc: float | None = None,
) -> RecombinationSummary:
    """Compute a complete early-universe recombination and acoustics summary.

    Parameters
    ----------
    omega_m_h2 : float, optional
        Physical total matter density :math:`\\Omega_m h^2` (default: ``0.1424``).
    omega_b_h2 : float, optional
        Physical baryon density :math:`\\Omega_b h^2` (default: ``0.02242``).
    t_cmb0_k : float, optional
        Present-day CMB temperature :math:`T_0` in Kelvin (default: ``2.72548``).
    n_eff : float, optional
        Effective number of relativistic neutrino species (default: ``3.044``).
    d_m_zstar_mpc : float or None, optional
        Comoving transverse distance :math:`D_M(z_*)` in Mpc. If provided,
        also computes :math:`\\theta_*`, :math:`100\\,\\theta_*`, and
        :math:`\\ell_A`.

    Returns
    -------
    RecombinationSummary
        Frozen dataclass containing all derived recombination and acoustic
        quantities.
    """
    om, ob = _validate_matter_baryon_densities(omega_m_h2, omega_b_h2)
    t0 = _validate_positive(t_cmb0_k, "t_cmb0_k")
    neff = _validate_non_negative(n_eff, "n_eff")

    n_gamma0 = cmb_photon_number_density_m3(t0)
    eta_b = baryon_to_photon_ratio_eta(ob, t_cmb0_k=t0)
    omega_gamma_h2 = photon_density_parameter_omega_gamma_h2(t0)
    omega_r_h2 = radiation_density_parameter_omega_r_h2(t0, n_eff=neff)
    z_eq = matter_radiation_equality_redshift(om, t_cmb0_k=t0, n_eff=neff)
    z_star = hu_sugiyama95_z_star(om, ob)
    z_drag = hu_sugiyama95_z_drag(om, ob)

    r_b_zstar = baryon_photon_momentum_ratio_rb(z_star, omega_b_h2=ob, t_cmb0_k=t0)
    r_b_zdrag = baryon_photon_momentum_ratio_rb(z_drag, omega_b_h2=ob, t_cmb0_k=t0)
    c_s_zstar = baryon_photon_sound_speed_c(z_star, omega_b_h2=ob, t_cmb0_k=t0)
    c_s_zdrag = baryon_photon_sound_speed_c(z_drag, omega_b_h2=ob, t_cmb0_k=t0)
    r_s_zstar = comoving_sound_horizon_mpc(
        z_star,
        omega_m_h2=om,
        omega_b_h2=ob,
        t_cmb0_k=t0,
        n_eff=neff,
    )
    r_s_zdrag = comoving_sound_horizon_mpc(
        z_drag,
        omega_m_h2=om,
        omega_b_h2=ob,
        t_cmb0_k=t0,
        n_eff=neff,
    )

    d_m_val: float | None = None
    theta_star: float | None = None
    hundred_theta: float | None = None
    l_a: float | None = None
    if d_m_zstar_mpc is not None:
        d_m_val = _validate_positive(d_m_zstar_mpc, "d_m_zstar_mpc")
        theta_star = acoustic_scale_theta_star_rad(r_s_zstar, d_m_val)
        hundred_theta = 100.0 * theta_star
        l_a = acoustic_multipole_la(r_s_zstar, d_m_val)

    return RecombinationSummary(
        omega_m_h2=om,
        omega_b_h2=ob,
        t_cmb0_k=t0,
        n_eff=neff,
        eta_b=eta_b,
        n_gamma0_m3=n_gamma0,
        omega_gamma_h2=omega_gamma_h2,
        omega_r_h2=omega_r_h2,
        z_eq=z_eq,
        z_star=z_star,
        z_drag=z_drag,
        r_b_zstar=r_b_zstar,
        r_b_zdrag=r_b_zdrag,
        c_s_over_c_zstar=c_s_zstar,
        c_s_over_c_zdrag=c_s_zdrag,
        r_s_zstar_mpc=r_s_zstar,
        r_s_zdrag_mpc=r_s_zdrag,
        d_m_zstar_mpc=d_m_val,
        theta_star_rad=theta_star,
        hundred_theta_star=hundred_theta,
        acoustic_multipole_la=l_a,
    )
