"""Pure-Python CGM/IGM photoionization, recombination, Jeans-scale, and self-shielding utilities.

Zero-dependency, offline utilities providing standard circumgalactic (CGM) and
intergalactic (IGM) photoionization physics without requiring ``astropy`` or
``scipy``:

* Dimensionless ionization parameter :math:`U = \\Phi_{\\mathrm{H}} / (n_{\\mathrm{H}} c)`.
* Hui & Gnedin (1997) / Osterbrock & Ferland (2006) analytical H II Case A and
  Case B radiative recombination coefficients :math:`\\alpha_A(T)` and
  :math:`\\alpha_B(T)` over :math:`T \\in [10^2, 10^8]\\,\\mathrm{K}`.
* Classical Strömgren sphere radius :math:`R_S` in kpc.
* H I Lyman-limit optical depth :math:`\\tau_{\\mathrm{LL}} = \\sigma_{\\mathrm{LL}} N_{\\mathrm{HI}}`.
* Rahmati et al. (2013, MNRAS, 430, 2427) H I self-shielding threshold density
  :math:`n_{\\mathrm{H,SSh}}` (Eq. 13) and photoionization rate attenuation
  factor :math:`\\Gamma_{\\mathrm{phot}} / \\Gamma_{\\mathrm{UVB}}` (Table A1).
* Thermal Jeans length :math:`\\lambda_J` (kpc) and Jeans mass :math:`M_J`
  (:math:`M_\\odot`).

References
----------
- Hui, L. & Gnedin, N. Y. (1997), MNRAS, 292, 27, Appendix A (H II Case A &
  Case B recombination fits, based on Ferland et al. 1992).
- Osterbrock, D. E. & Ferland, G. J. (2006), *Astrophysics of Gaseous Nebulae
  and Active Galactic Nuclei*, 2nd ed., Ch. 2 (recombination coefficients and
  Lyman-limit photoionization cross-section
  :math:`\\sigma_{\\mathrm{LL}} = 6.304 \\times 10^{-18}\\,\\mathrm{cm}^2`).
- Rahmati, A., Pawlik, A. H., Raičević, M., & Schaye, J. (2013), MNRAS, 430,
  2427, Eq. 13 & Table A1 (cosmological H I self-shielding prescription).
- CODATA 2018 / SI 2019 & IAU 2012/2015 physical and astronomical constants.
"""

from __future__ import annotations

import math
import numbers
from typing import Any

__all__ = [
    "C_CM_S",
    "DEFAULT_FG_UNIVERSAL",
    "DEFAULT_GAMMA_MONATOMIC",
    "DEFAULT_MU_IONIZED",
    "DEFAULT_X_H",
    "G_CGS",
    "HI_DOUBLE_IONIZATION_TEMP_K",
    "KB_ERG_K",
    "KPC_CM",
    "LYMAN_LIMIT_CROSS_SECTION_CM2",
    "MAX_RECOMBINATION_TEMP_K",
    "MIN_RECOMBINATION_TEMP_K",
    "MP_G",
    "MSUN_G",
    "RAHMATI13_ALPHA_1",
    "RAHMATI13_ALPHA_2",
    "RAHMATI13_BETA",
    "RAHMATI13_F",
    "RAHMATI13_N_SSH_REF_CM3",
    "RAHMATI13_SIGMA_BAR_REF_CM2",
    "case_a_recombination_alpha_a",
    "case_b_recombination_alpha_b",
    "ionization_parameter_u",
    "jeans_length_kpc",
    "jeans_mass_msun",
    "lyman_limit_optical_depth",
    "rahmati13_self_shielding_density_cm3",
    "rahmati13_shielded_gamma_ratio",
    "stromgren_radius_kpc",
]

#: Exact speed of light in vacuum [cm s^-1] (SI 2019 / CODATA 2018).
C_CM_S: float = 2.997_924_58e10

#: Exact Boltzmann constant [erg K^-1] (SI 2019 / CODATA 2018).
KB_ERG_K: float = 1.380_649e-16

#: Proton mass [g] (CODATA 2018).
MP_G: float = 1.672_621_923_69e-24

#: Newtonian gravitational constant [cm^3 g^-1 s^-2] (CODATA 2018).
G_CGS: float = 6.674_30e-8

#: Kiloparsec [cm] from exact IAU 2012 au and IAU 2015 pc = (648000 / pi) au.
KPC_CM: float = 1.0e3 * (648_000.0 / math.pi) * 1.495_978_707e13

#: Nominal solar mass [g] from (GM)_sun^N = 1.3271244e26 cm^3 s^-2 (IAU 2015 B3) / G.
MSUN_G: float = 1.327_124_4e26 / G_CGS

#: H I photoionization cross-section at the Lyman limit (911.8 A / 13.6 eV) [cm^2].
LYMAN_LIMIT_CROSS_SECTION_CM2: float = 6.304e-18

#: Twice the H I ionization temperature 2 * T_HI = 315,614 K (Hui & Gnedin 1997, Appendix A).
HI_DOUBLE_IONIZATION_TEMP_K: float = 315_614.0

#: Lower valid temperature bound [K] for Hui & Gnedin (1997) H II recombination fits.
MIN_RECOMBINATION_TEMP_K: float = 1.0e2

#: Upper valid temperature bound [K] for Hui & Gnedin (1997) H II recombination fits.
MAX_RECOMBINATION_TEMP_K: float = 1.0e8

#: Universal baryon fraction f_g = Omega_b / Omega_m used in Rahmati et al. (2013, Eq. 13).
DEFAULT_FG_UNIVERSAL: float = 0.17

#: Reference self-shielding threshold density [cm^-3] in Rahmati et al. (2013, Eq. 13).
RAHMATI13_N_SSH_REF_CM3: float = 6.73e-3

#: Reference gray H I photoionization cross-section [cm^2] for HM01 UVB (Rahmati et al. 2013, Eq. 13).
RAHMATI13_SIGMA_BAR_REF_CM2: float = 2.49e-18

#: Rahmati et al. (2013, Table A1) best-fit attenuation exponent alpha_1.
RAHMATI13_ALPHA_1: float = -2.28

#: Rahmati et al. (2013, Table A1) best-fit attenuation exponent alpha_2.
RAHMATI13_ALPHA_2: float = -0.84

#: Rahmati et al. (2013, Table A1) best-fit transition steepness beta.
RAHMATI13_BETA: float = 1.64

#: Rahmati et al. (2013, Table A1) best-fit secondary wing weight f.
RAHMATI13_F: float = 0.02

#: Default mean molecular weight for fully ionized primordial gas (X=0.76, Y=0.24).
DEFAULT_MU_IONIZED: float = 0.59

#: Default primordial hydrogen mass fraction X_H.
DEFAULT_X_H: float = 0.76

#: Default adiabatic index for an ideal monatomic gas (5/3).
DEFAULT_GAMMA_MONATOMIC: float = 5.0 / 3.0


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


def _validate_unit_fraction(value: float, name: str) -> float:
    out = _validate_positive(value, name)
    if out > 1.0:
        raise ValueError(f"{name} must be in (0, 1], got {value!r}")
    return out


def _validate_recombination_temp(temp_k: float) -> float:
    t_val = _validate_positive(temp_k, "temp_k")
    if t_val < MIN_RECOMBINATION_TEMP_K or t_val > MAX_RECOMBINATION_TEMP_K:
        raise ValueError(
            f"temp_k must be in [{MIN_RECOMBINATION_TEMP_K:g}, {MAX_RECOMBINATION_TEMP_K:g}] K, "
            f"got {temp_k!r}"
        )
    return t_val


def ionization_parameter_u(phi_h_cm2_s: float, n_h_cm3: float) -> float:
    """Dimensionless photoionization parameter :math:`U = \\Phi_{\\mathrm{H}} / (n_{\\mathrm{H}} c)`.

    Parameters
    ----------
    phi_h_cm2_s:
        Hydrogen-ionizing photon flux :math:`\\Phi_{\\mathrm{H}}`
        [:math:`\\mathrm{cm}^{-2}\\,\\mathrm{s}^{-1}`] (finite, non-negative).
    n_h_cm3:
        Total hydrogen number density :math:`n_{\\mathrm{H}}`
        [:math:`\\mathrm{cm}^{-3}`] (finite, strictly positive).

    Returns
    -------
    float
        Dimensionless ionization parameter :math:`U`.
    """
    phi = _validate_non_negative(phi_h_cm2_s, "phi_h_cm2_s")
    n_h = _validate_positive(n_h_cm3, "n_h_cm3")
    return phi / (n_h * C_CM_S)


def case_a_recombination_alpha_a(temp_k: float) -> float:
    """H II Case A (total, :math:`n \\ge 1`) radiative recombination coefficient.

    Uses the Hui & Gnedin (1997, MNRAS, 292, 27, Appendix A) analytical fit to
    Ferland et al. (1992):

    .. math::
        \\alpha_A(T) = 1.269 \\times 10^{-13}
        \\frac{\\lambda^{1.503}}{\\left[1 + (\\lambda / 0.522)^{0.470}\\right]^{1.923}}
        \\;\\mathrm{cm}^3\\,\\mathrm{s}^{-1},
        \\qquad \\lambda = \\frac{315\\,614\\,\\mathrm{K}}{T}

    Valid over :math:`T \\in [10^2, 10^8]\\,\\mathrm{K}`, where
    :math:`\\alpha_A(T)` is strictly positive, strictly decreasing with
    :math:`T`, and satisfies :math:`\\alpha_A(T) > \\alpha_B(T)` everywhere.

    Parameters
    ----------
    temp_k:
        Gas temperature in Kelvin (:math:`10^2 \\le T \\le 10^8\\,\\mathrm{K}`).

    Returns
    -------
    float
        Case A recombination coefficient :math:`\\alpha_A(T)` in
        :math:`\\mathrm{cm}^3\\,\\mathrm{s}^{-1}`.
    """
    t_val = _validate_recombination_temp(temp_k)
    lam = HI_DOUBLE_IONIZATION_TEMP_K / t_val
    return (
        1.269e-13
        * math.pow(lam, 1.503)
        / math.pow(1.0 + math.pow(lam / 0.522, 0.470), 1.923)
    )


def case_b_recombination_alpha_b(temp_k: float) -> float:
    """H II Case B (excited-state, :math:`n \\ge 2`) radiative recombination coefficient.

    Uses the Hui & Gnedin (1997, MNRAS, 292, 27, Appendix A) analytical fit to
    Ferland et al. (1992) (reproducing Osterbrock & Ferland 2006 Table 2.1,
    :math:`\\alpha_B(10^4\\,\\mathrm{K}) \\approx 2.59 \\times 10^{-13}\\,\\mathrm{cm}^3\\,\\mathrm{s}^{-1}`):

    .. math::
        \\alpha_B(T) = 2.753 \\times 10^{-14}
        \\frac{\\lambda^{1.500}}{\\left[1 + (\\lambda / 2.740)^{0.407}\\right]^{2.242}}
        \\;\\mathrm{cm}^3\\,\\mathrm{s}^{-1},
        \\qquad \\lambda = \\frac{315\\,614\\,\\mathrm{K}}{T}

    Valid over :math:`T \\in [10^2, 10^8]\\,\\mathrm{K}`, where
    :math:`\\alpha_B(T)` is strictly positive and strictly decreasing with
    :math:`T`.

    Parameters
    ----------
    temp_k:
        Gas temperature in Kelvin (:math:`10^2 \\le T \\le 10^8\\,\\mathrm{K}`).

    Returns
    -------
    float
        Case B recombination coefficient :math:`\\alpha_B(T)` in
        :math:`\\mathrm{cm}^3\\,\\mathrm{s}^{-1}`.
    """
    t_val = _validate_recombination_temp(temp_k)
    lam = HI_DOUBLE_IONIZATION_TEMP_K / t_val
    return (
        2.753e-14
        * math.pow(lam, 1.500)
        / math.pow(1.0 + math.pow(lam / 2.740, 0.407), 2.242)
    )


def stromgren_radius_kpc(
    q_ion_s: float,
    n_h_cm3: float,
    temp_k: float = 1.0e4,
) -> float:
    """Classical Strömgren sphere radius :math:`R_S` in kiloparsecs.

    Computes the equilibrium ionized-sphere radius for a pure-hydrogen medium
    under Case B recombination (Osterbrock & Ferland 2006, Eq. 2.19):

    .. math::
        R_S = \\left(\\frac{3 Q_0}{4\\pi n_{\\mathrm{H}}^2 \\alpha_B(T)}\\right)^{1/3}

    Parameters
    ----------
    q_ion_s:
        Hydrogen-ionizing photon production rate :math:`Q_0`
        [:math:`\\mathrm{s}^{-1}`] (finite, strictly positive).
    n_h_cm3:
        Hydrogen number density :math:`n_{\\mathrm{H}}`
        [:math:`\\mathrm{cm}^{-3}`] (finite, strictly positive).
    temp_k:
        Gas temperature in Kelvin (:math:`10^2 \\le T \\le 10^8\\,\\mathrm{K}`;
        default ``1e4``).

    Returns
    -------
    float
        Strömgren radius :math:`R_S` in kpc.
    """
    q0 = _validate_positive(q_ion_s, "q_ion_s")
    n_h = _validate_positive(n_h_cm3, "n_h_cm3")
    alpha_b = case_b_recombination_alpha_b(temp_k)
    r_cm = math.pow((3.0 * q0) / (4.0 * math.pi * n_h * n_h * alpha_b), 1.0 / 3.0)
    return r_cm / KPC_CM


def lyman_limit_optical_depth(log_n_hi_cm2: float) -> float:
    """H I Lyman-limit optical depth :math:`\\tau_{\\mathrm{LL}}` at 911.8 Å (13.6 eV).

    Computes

    .. math::
        \\tau_{\\mathrm{LL}} = \\sigma_{\\mathrm{LL}} \\, 10^{\\log_{10}(N_{\\mathrm{HI}} / \\mathrm{cm}^{-2})}

    with :math:`\\sigma_{\\mathrm{LL}} = 6.304 \\times 10^{-18}\\,\\mathrm{cm}^2`,
    giving :math:`\\tau_{\\mathrm{LL}} = 1` at
    :math:`N_{\\mathrm{HI}} = 1 / \\sigma_{\\mathrm{LL}} \\approx 1.586 \\times 10^{17}\\,\\mathrm{cm}^{-2}`
    (:math:`\\log_{10} N_{\\mathrm{HI}} \\approx 17.20`, the Lyman Limit System threshold).

    Parameters
    ----------
    log_n_hi_cm2:
        Base-10 logarithm of the neutral hydrogen column density
        :math:`\\log_{10}(N_{\\mathrm{HI}} / \\mathrm{cm}^{-2})` (finite real number).

    Returns
    -------
    float
        Dimensionless Lyman-limit optical depth :math:`\\tau_{\\mathrm{LL}}`.
    """
    log_n = _require_finite_float(log_n_hi_cm2, "log_n_hi_cm2")
    # Guard against float64 overflow when computing sigma_LL * 10**log_n.
    # log10(sigma_LL) ~ -17.2, so log_n > 325 overflows float64 (~1.8e308).
    try:
        log10_tau = math.log10(LYMAN_LIMIT_CROSS_SECTION_CM2) + log_n
        tau = math.pow(10.0, log10_tau)
    except OverflowError as exc:
        raise ValueError(
            f"log_n_hi_cm2={log_n_hi_cm2!r} overflows float64 optical depth"
        ) from exc
    if not math.isfinite(tau):
        raise ValueError(f"log_n_hi_cm2={log_n_hi_cm2!r} overflows float64 optical depth")
    return tau


def rahmati13_self_shielding_density_cm3(
    gamma_uvb_s: float,
    temp_k: float = 1.0e4,
    *,
    f_g: float = DEFAULT_FG_UNIVERSAL,
    sigma_bar_cm2: float = RAHMATI13_SIGMA_BAR_REF_CM2,
) -> float:
    """Rahmati et al. (2013, Eq. 13) critical H I self-shielding density :math:`n_{\\mathrm{H,SSh}}`.

    Computes the characteristic hydrogen number density at which the H I
    column over a local Jeans length reaches :math:`\\tau \\sim 1`:

    .. math::
        n_{\\mathrm{H,SSh}} = 6.73 \\times 10^{-3}\\,\\mathrm{cm}^{-3}
        \\left(\\frac{\\bar{\\sigma}_\\nu}{2.49 \\times 10^{-18}\\,\\mathrm{cm}^2}\\right)^{-2/3}
        \\left(\\frac{T}{10^4\\,\\mathrm{K}}\\right)^{0.17}
        \\left(\\frac{\\Gamma_{\\mathrm{UVB}}}{10^{-12}\\,\\mathrm{s}^{-1}}\\right)^{2/3}
        \\left(\\frac{f_g}{0.17}\\right)^{-1/3}

    Parameters
    ----------
    gamma_uvb_s:
        Optically thin metagalactic UV background H I photoionization rate
        :math:`\\Gamma_{\\mathrm{UVB}}` [:math:`\\mathrm{s}^{-1}`]
        (finite, strictly positive).
    temp_k:
        Gas temperature in Kelvin (finite, strictly positive; default ``1e4``).
    f_g:
        Gas mass fraction :math:`f_g = M_{\\mathrm{gas}} / M_{\\mathrm{tot}}`
        in :math:`(0, 1]` (default ``0.17``, the universal baryon fraction).
    sigma_bar_cm2:
        Spectrum-averaged (gray) H I photoionization cross-section
        :math:`\\bar{\\sigma}_\\nu` [:math:`\\mathrm{cm}^2`]
        (finite, strictly positive; default ``2.49e-18`` for HM01 UVB).

    Returns
    -------
    float
        Critical self-shielding hydrogen number density
        :math:`n_{\\mathrm{H,SSh}}` in :math:`\\mathrm{cm}^{-3}`.
    """
    gamma_uvb = _validate_positive(gamma_uvb_s, "gamma_uvb_s")
    t_val = _validate_positive(temp_k, "temp_k")
    fg_val = _validate_unit_fraction(f_g, "f_g")
    sigma_bar = _validate_positive(sigma_bar_cm2, "sigma_bar_cm2")
    return (
        RAHMATI13_N_SSH_REF_CM3
        * math.pow(sigma_bar / RAHMATI13_SIGMA_BAR_REF_CM2, -2.0 / 3.0)
        * math.pow(t_val / 1.0e4, 0.17)
        * math.pow(gamma_uvb / 1.0e-12, 2.0 / 3.0)
        * math.pow(fg_val / DEFAULT_FG_UNIVERSAL, -1.0 / 3.0)
    )


def rahmati13_shielded_gamma_ratio(n_h_cm3: float, n_ssh_cm3: float) -> float:
    """Rahmati et al. (2013, Table A1) self-shielding attenuation ratio :math:`\\Gamma_{\\mathrm{phot}} / \\Gamma_{\\mathrm{UVB}}`.

    Computes the empirical radiative-transfer fit:

    .. math::
        \\frac{\\Gamma_{\\mathrm{phot}}}{\\Gamma_{\\mathrm{UVB}}}
        = (1 - f)\\left[1 + \\left(\\frac{n_{\\mathrm{H}}}{n_{\\mathrm{H,SSh}}}\\right)^{\\beta}\\right]^{\\alpha_1}
        + f\\left[1 + \\frac{n_{\\mathrm{H}}}{n_{\\mathrm{H,SSh}}}\\right]^{\\alpha_2}

    with :math:`\\alpha_1 = -2.28`, :math:`\\alpha_2 = -0.84`,
    :math:`\\beta = 1.64`, and :math:`f = 0.02`.

    Parameters
    ----------
    n_h_cm3:
        Local hydrogen number density :math:`n_{\\mathrm{H}}`
        [:math:`\\mathrm{cm}^{-3}`] (finite, non-negative).
    n_ssh_cm3:
        Critical self-shielding hydrogen number density
        :math:`n_{\\mathrm{H,SSh}}` [:math:`\\mathrm{cm}^{-3}`]
        (finite, strictly positive).

    Returns
    -------
    float
        Attenuated photoionization ratio
        :math:`\\Gamma_{\\mathrm{phot}} / \\Gamma_{\\mathrm{UVB}} \\in (0, 1]`
        (may underflow to ``0.0`` only at unphysically extreme density ratios).
    """
    n_h = _validate_non_negative(n_h_cm3, "n_h_cm3")
    n_ssh = _validate_positive(n_ssh_cm3, "n_ssh_cm3")
    if n_h == 0.0:
        return 1.0
    x = n_h / n_ssh
    if x > 1.0e15:
        # Asymptotic evaluation avoids float64 overflow in x**beta while
        # remaining exact to machine precision (x**(-beta) < 1e-24 << eps).
        log_x = math.log(x)
        term1 = (1.0 - RAHMATI13_F) * math.exp(RAHMATI13_ALPHA_1 * RAHMATI13_BETA * log_x)
        term2 = RAHMATI13_F * math.exp(RAHMATI13_ALPHA_2 * math.log1p(x))
        return term1 + term2
    term1 = (1.0 - RAHMATI13_F) * math.pow(
        1.0 + math.pow(x, RAHMATI13_BETA),
        RAHMATI13_ALPHA_1,
    )
    term2 = RAHMATI13_F * math.pow(1.0 + x, RAHMATI13_ALPHA_2)
    return term1 + term2


def _jeans_length_cm_and_rho(
    temp_k: float,
    n_h_cm3: float,
    *,
    mu: float,
    x_h: float,
    gamma: float,
) -> tuple[float, float]:
    t_val = _validate_positive(temp_k, "temp_k")
    n_h = _validate_positive(n_h_cm3, "n_h_cm3")
    mu_val = _validate_positive(mu, "mu")
    x_h_val = _validate_unit_fraction(x_h, "x_h")
    gamma_val = _validate_positive(gamma, "gamma")
    rho_g_cm3 = (n_h * MP_G) / x_h_val
    c_s_cm_s = math.sqrt((gamma_val * KB_ERG_K * t_val) / (mu_val * MP_G))
    lambda_j_cm = c_s_cm_s * math.sqrt(math.pi / (G_CGS * rho_g_cm3))
    return lambda_j_cm, rho_g_cm3


def jeans_length_kpc(
    temp_k: float,
    n_h_cm3: float,
    *,
    mu: float = DEFAULT_MU_IONIZED,
    x_h: float = DEFAULT_X_H,
    gamma: float = DEFAULT_GAMMA_MONATOMIC,
) -> float:
    """Thermal Jeans length :math:`\\lambda_J` in kiloparsecs.

    Computes

    .. math::
        \\lambda_J = c_s \\sqrt{\\frac{\\pi}{G \\rho}},
        \\qquad c_s = \\sqrt{\\frac{\\gamma k_B T}{\\mu m_p}},
        \\qquad \\rho = \\frac{n_{\\mathrm{H}} m_p}{X_{\\mathrm{H}}}

    scaling as :math:`\\lambda_J \\propto T^{1/2} n_{\\mathrm{H}}^{-1/2}`.

    Parameters
    ----------
    temp_k:
        Gas temperature in Kelvin (finite, strictly positive).
    n_h_cm3:
        Hydrogen number density :math:`n_{\\mathrm{H}}`
        [:math:`\\mathrm{cm}^{-3}`] (finite, strictly positive).
    mu:
        Mean molecular weight in units of :math:`m_p` (finite, strictly
        positive; default ``0.59``).
    x_h:
        Hydrogen mass fraction :math:`X_{\\mathrm{H}} \\in (0, 1]`
        (default ``0.76``).
    gamma:
        Adiabatic index :math:`\\gamma` (finite, strictly positive;
        default ``5/3``).

    Returns
    -------
    float
        Thermal Jeans length :math:`\\lambda_J` in kpc.
    """
    lambda_j_cm, _ = _jeans_length_cm_and_rho(
        temp_k,
        n_h_cm3,
        mu=mu,
        x_h=x_h,
        gamma=gamma,
    )
    return lambda_j_cm / KPC_CM


def jeans_mass_msun(
    temp_k: float,
    n_h_cm3: float,
    *,
    mu: float = DEFAULT_MU_IONIZED,
    x_h: float = DEFAULT_X_H,
    gamma: float = DEFAULT_GAMMA_MONATOMIC,
) -> float:
    """Thermal Jeans mass :math:`M_J` in solar masses.

    Defined as the mass enclosed within a sphere of diameter :math:`\\lambda_J`
    (radius :math:`\\lambda_J / 2`):

    .. math::
        M_J = \\frac{4\\pi}{3} \\rho \\left(\\frac{\\lambda_J}{2}\\right)^3
            = \\frac{\\pi}{6} \\rho \\lambda_J^3

    scaling as :math:`M_J \\propto T^{3/2} n_{\\mathrm{H}}^{-1/2}`.

    Parameters
    ----------
    temp_k:
        Gas temperature in Kelvin (finite, strictly positive).
    n_h_cm3:
        Hydrogen number density :math:`n_{\\mathrm{H}}`
        [:math:`\\mathrm{cm}^{-3}`] (finite, strictly positive).
    mu:
        Mean molecular weight in units of :math:`m_p` (finite, strictly
        positive; default ``0.59``).
    x_h:
        Hydrogen mass fraction :math:`X_{\\mathrm{H}} \\in (0, 1]`
        (default ``0.76``).
    gamma:
        Adiabatic index :math:`\\gamma` (finite, strictly positive;
        default ``5/3``).

    Returns
    -------
    float
        Thermal Jeans mass :math:`M_J` in :math:`M_\\odot`.
    """
    lambda_j_cm, rho_g_cm3 = _jeans_length_cm_and_rho(
        temp_k,
        n_h_cm3,
        mu=mu,
        x_h=x_h,
        gamma=gamma,
    )
    m_j_g = (math.pi / 6.0) * rho_g_cm3 * (lambda_j_cm**3)
    return m_j_g / MSUN_G
