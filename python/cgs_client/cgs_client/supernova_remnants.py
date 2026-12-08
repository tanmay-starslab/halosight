"""Pure-Python supernova remnant (SNR) Sedov-Taylor blastwave, shell formation, and terminal momentum utilities.

Zero-dependency, offline routines for modeling the multi-stage evolution of a
point-explosion supernova remnant expanding into a uniform interstellar medium
(ISM):

1. **Sedov-Taylor (energy-conserving) phase**: self-similar blastwave radius
   :math:`R_{\\mathrm{ST}}(t) = \\xi_0 (E_0 / \\rho_0)^{1/5} t^{2/5}`, shock
   velocity :math:`v_s(t) = (2/5)\\,R_{\\mathrm{ST}}(t) / t`, and strong-shock
   Rankine-Hugoniot post-shock temperature
   :math:`T_s = (3 \\mu m_p / 16 k_B)\\,v_s^2` for :math:`\\gamma = 5/3`.
2. **Radiative cooling & shell formation**: Kim & Ostriker (2015) shell-formation
   time :math:`t_{\\mathrm{sf}}`, radius :math:`R_{\\mathrm{sf}}`, swept-up
   mass :math:`M_{\\mathrm{sf}}`, and terminal radial momentum
   :math:`p_{\\mathrm{term}}` (with Thornton et al. 1998 metallicity scaling).
3. **Post-cooling snowplow phase**: pressure-driven snowplow
   (:math:`R \\propto t^{2/7}`) and momentum-conserving snowplow
   (:math:`R \\propto t^{1/4}`) expansion for :math:`t \\ge t_{\\mathrm{sf}}`.
4. **Fade-away / ISM merge time**: Draine (2011) fade-away timescale
   :math:`t_{\\mathrm{fade}}` when the shock decelerates to the ambient ISM
   sound speed :math:`c_{s,\\mathrm{ISM}}`.

All physical constants follow CODATA 2018 / SI 2019 exact CGS values and IAU
2012/2015 astronomical definitions.

References
----------
- Taylor, G. I. (1950), Proc. R. Soc. A, 201, 159
  (self-similar blastwave solution).
- Sedov, L. I. (1959), *Similarity and Dimensional Methods in Mechanics*,
  Academic Press (point-explosion similarity constant :math:`\\xi_0`).
- Cioffi, D. F., McKee, C. F., & Bertschinger, E. (1988), ApJ, 334, 252
  (pressure-driven snowplow evolution of radiative supernova remnants).
- Thornton, K., Gaudlitz, M., Janka, H.-Th., & Steinmetz, M. (1998),
  ApJ, 500, 95 (metallicity dependence of radiative SNR cooling and
  terminal momentum).
- Draine, B. T. (2011), *Physics of the Interstellar and Intergalactic Medium*,
  Princeton University Press, Ch. 39, Eq. 39.32 (SNR fade-away time).
- Kim, C.-G., & Ostriker, E. C. (2015), ApJ, 802, 99, Eqs. 7-9 & 22
  (shell-formation scales and terminal momentum injection in a uniform ISM).
"""

from __future__ import annotations

import math
from dataclasses import dataclass
from typing import Any, Literal

__all__ = [
    "AU_CM",
    "DEFAULT_CS_ISM_KMS",
    "DEFAULT_MU_H",
    "DEFAULT_MU_IONIZED",
    "DEFAULT_SEDOV_XI0",
    "E51_ERG",
    "JULIAN_YEAR_S",
    "KB_ERG_K",
    "KM_CM",
    "KO15_M_SF_REF_MSUN",
    "KO15_P_TERM_REF_MSUN_KMS",
    "KO15_R_SF_REF_PC",
    "KO15_T_SF_REF_KYR",
    "KYR_S",
    "MP_G",
    "PC_CM",
    "SNOWPLOW_EXPONENT_MOMENTUM_CONSERVING",
    "SNOWPLOW_EXPONENT_PRESSURE_DRIVEN",
    "ShellFormationState",
    "SnowplowMode",
    "fade_away_time_myr",
    "kim_ostriker15_shell_formation",
    "sedov_taylor_postshock_temp_k",
    "sedov_taylor_radius_pc",
    "sedov_taylor_velocity_kms",
    "snowplow_radius_pc",
]

#: Exact Boltzmann constant [erg K^-1] (SI 2019 / CODATA 2018).
KB_ERG_K: float = 1.380_649e-16

#: Proton mass [g] (CODATA 2018).
MP_G: float = 1.672_621_923_69e-24

#: Exact astronomical unit [cm] (IAU 2012 Resolution B2).
AU_CM: float = 1.495_978_707e13

#: Parsec [cm] defined as (648000 / pi) au (IAU 2015 Resolution B2).
PC_CM: float = (648_000.0 / math.pi) * AU_CM

#: Exact kilometer [cm].
KM_CM: float = 1.0e5

#: Exact Julian year [s] (365.25 * 86400 s, IAU).
JULIAN_YEAR_S: float = 31_557_600.0

#: Exact kiloyear [s] (10^3 Julian years).
KYR_S: float = 1.0e3 * JULIAN_YEAR_S

#: Canonical supernova explosion energy unit [erg] (10^51 erg = 1 foe).
E51_ERG: float = 1.0e51

#: Exact Sedov-Taylor similarity constant xi_0 for adiabatic index gamma = 5/3.
DEFAULT_SEDOV_XI0: float = 1.15167

#: Default mean mass per hydrogen nucleus (solar/cosmic ISM with n_He/n_H ~ 0.1).
DEFAULT_MU_H: float = 1.4

#: Default mean molecular weight per free particle for fully ionized solar-Z gas.
DEFAULT_MU_IONIZED: float = 0.61

#: Default warm ISM sound speed [km s^-1] in Draine (2011, Eq. 39.32).
DEFAULT_CS_ISM_KMS: float = 10.0

#: Kim & Ostriker (2015, Eq. 7) reference shell-formation time [kyr] (4.4e4 yr).
KO15_T_SF_REF_KYR: float = 44.0

#: Kim & Ostriker (2015, Eq. 8) reference shell-formation radius [pc].
KO15_R_SF_REF_PC: float = 22.6

#: Kim & Ostriker (2015, Eq. 9) reference swept-up shell mass [Msun].
KO15_M_SF_REF_MSUN: float = 1680.0

#: Kim & Ostriker (2015, Eq. 22) / Thornton et al. (1998) terminal radial momentum [Msun km s^-1].
KO15_P_TERM_REF_MSUN_KMS: float = 2.95e5

#: Pressure-driven snowplow expansion exponent alpha = 2/7 (Cioffi et al. 1988).
SNOWPLOW_EXPONENT_PRESSURE_DRIVEN: float = 2.0 / 7.0

#: Momentum-conserving snowplow expansion exponent alpha = 1/4.
SNOWPLOW_EXPONENT_MOMENTUM_CONSERVING: float = 1.0 / 4.0

#: Supported post-cooling snowplow expansion regimes.
SnowplowMode = Literal["pressure_driven", "momentum_conserving"]

_SNOWPLOW_EXPONENT_BY_MODE: dict[str, float] = {
    "pressure_driven": SNOWPLOW_EXPONENT_PRESSURE_DRIVEN,
    "momentum_conserving": SNOWPLOW_EXPONENT_MOMENTUM_CONSERVING,
}


@dataclass(frozen=True)
class ShellFormationState:
    """Supernova remnant shell-formation and terminal-momentum scales.

    Encapsulates the radiative cooling / shell-formation epoch and terminal
    radial momentum injection for a single supernova exploding into a uniform
    ISM following Kim & Ostriker (2015, ApJ, 802, 99, Eqs. 7-9 & 22) and
    Thornton et al. (1998, ApJ, 500, 95).

    Attributes
    ----------
    n_h_cm3 : float
        Ambient ISM hydrogen number density :math:`n_{\\mathrm{H}}` [cm^-3].
    energy_1e51_erg : float
        Supernova explosion energy :math:`E_{51} = E_0 / 10^{51}\\,\\mathrm{erg}`.
    z_solar : float
        Ambient gas metallicity :math:`Z / Z_\\odot` in solar units.
    t_sf_kyr : float
        Shell-formation time :math:`t_{\\mathrm{sf}}` [kyr].
    r_sf_pc : float
        Shell-formation radius :math:`R_{\\mathrm{sf}}` [pc].
    m_sf_msun : float
        Swept-up mass at shell formation :math:`M_{\\mathrm{sf}}` [:math:`M_\\odot`].
    p_term_msun_kms : float
        Terminal radial momentum :math:`p_{\\mathrm{term}}` [:math:`M_\\odot\\,\\mathrm{km\\,s^{-1}}`].
    """

    n_h_cm3: float
    energy_1e51_erg: float
    z_solar: float
    t_sf_kyr: float
    r_sf_pc: float
    m_sf_msun: float
    p_term_msun_kms: float

    @property
    def t_sf_yr(self) -> float:
        """Shell-formation time :math:`t_{\\mathrm{sf}}` in Julian years [yr]."""
        return self.t_sf_kyr * 1.0e3


def _is_bool_like(value: Any) -> bool:
    return isinstance(value, bool) or type(value).__name__ == "bool_"


def _validate_positive(value: Any, name: str) -> float:
    if _is_bool_like(value) or not isinstance(value, (int, float)):
        raise ValueError(f"{name} must be a finite real number, got {type(value).__name__}")
    out = float(value)
    if not math.isfinite(out):
        raise ValueError(f"{name} must be finite, got {value!r}")
    if out <= 0.0:
        raise ValueError(f"{name} must be strictly positive, got {value!r}")
    return out


def sedov_taylor_radius_pc(
    time_kyr: float,
    *,
    energy_1e51_erg: float = 1.0,
    n_h_cm3: float = 1.0,
    mu_h: float = DEFAULT_MU_H,
    xi0: float = DEFAULT_SEDOV_XI0,
) -> float:
    """Self-similar Sedov-Taylor blastwave radius :math:`R_{\\mathrm{ST}}(t)` in pc.

    Evaluates the adiabatic point-explosion similarity solution (Taylor 1950;
    Sedov 1959):

    .. math::
        R_{\\mathrm{ST}}(t)
        = \\xi_0 \\left(\\frac{E_0}{\\rho_0}\\right)^{1/5} t^{2/5},
        \\qquad \\rho_0 = \\mu_{\\mathrm{H}} m_p n_{\\mathrm{H}}.

    For canonical parameters (:math:`t = 1\\,\\mathrm{kyr}`,
    :math:`E_{51} = 1`, :math:`n_{\\mathrm{H}} = 1\\,\\mathrm{cm}^{-3}`,
    :math:`\\mu_{\\mathrm{H}} = 1.4`, :math:`\\xi_0 = 1.15167`),
    :math:`R_{\\mathrm{ST}} \\approx 4.98\\,\\mathrm{pc}`.

    Parameters
    ----------
    time_kyr : float
        Elapsed time since explosion in kiloyears (:math:`> 0`).
    energy_1e51_erg : float, optional
        Explosion energy in units of :math:`10^{51}\\,\\mathrm{erg}` (:math:`> 0`).
        Default is ``1.0``.
    n_h_cm3 : float, optional
        Ambient hydrogen number density :math:`n_{\\mathrm{H}}` in
        :math:`\\mathrm{cm}^{-3}` (:math:`> 0`). Default is ``1.0``.
    mu_h : float, optional
        Mean mass per hydrogen nucleus in units of :math:`m_p` (:math:`> 0`).
        Default is ``1.4``.
    xi0 : float, optional
        Dimensionless Sedov-Taylor similarity constant (:math:`> 0`).
        Default is ``1.15167`` (exact for :math:`\\gamma = 5/3`).

    Returns
    -------
    float
        Blastwave radius :math:`R_{\\mathrm{ST}}(t)` in parsecs.

    Raises
    ------
    ValueError
        If any argument is not a finite strictly positive real number.
    """
    t_kyr = _validate_positive(time_kyr, "time_kyr")
    e51 = _validate_positive(energy_1e51_erg, "energy_1e51_erg")
    n_h = _validate_positive(n_h_cm3, "n_h_cm3")
    mu_h_val = _validate_positive(mu_h, "mu_h")
    xi0_val = _validate_positive(xi0, "xi0")

    e0_erg = e51 * E51_ERG
    rho0_g_cm3 = mu_h_val * MP_G * n_h
    t_s = t_kyr * KYR_S
    r_cm = xi0_val * math.pow(e0_erg / rho0_g_cm3, 0.2) * math.pow(t_s, 0.4)
    return r_cm / PC_CM


def sedov_taylor_velocity_kms(
    time_kyr: float,
    *,
    energy_1e51_erg: float = 1.0,
    n_h_cm3: float = 1.0,
    mu_h: float = DEFAULT_MU_H,
    xi0: float = DEFAULT_SEDOV_XI0,
) -> float:
    """Self-similar Sedov-Taylor shock velocity :math:`v_s(t)` in km/s.

    Computed as the exact analytical time derivative of
    :func:`sedov_taylor_radius_pc`:

    .. math::
        v_s(t) = \\frac{\\mathrm{d} R_{\\mathrm{ST}}}{\\mathrm{d} t}
               = \\frac{2}{5} \\frac{R_{\\mathrm{ST}}(t)}{t}.

    Parameters
    ----------
    time_kyr : float
        Elapsed time since explosion in kiloyears (:math:`> 0`).
    energy_1e51_erg : float, optional
        Explosion energy in units of :math:`10^{51}\\,\\mathrm{erg}` (:math:`> 0`).
        Default is ``1.0``.
    n_h_cm3 : float, optional
        Ambient hydrogen number density :math:`n_{\\mathrm{H}}` in
        :math:`\\mathrm{cm}^{-3}` (:math:`> 0`). Default is ``1.0``.
    mu_h : float, optional
        Mean mass per hydrogen nucleus in units of :math:`m_p` (:math:`> 0`).
        Default is ``1.4``.
    xi0 : float, optional
        Dimensionless Sedov-Taylor similarity constant (:math:`> 0`).
        Default is ``1.15167``.

    Returns
    -------
    float
        Blastwave shock velocity :math:`v_s(t)` in :math:`\\mathrm{km\\,s^{-1}}`.

    Raises
    ------
    ValueError
        If any argument is not a finite strictly positive real number.
    """
    r_pc = sedov_taylor_radius_pc(
        time_kyr,
        energy_1e51_erg=energy_1e51_erg,
        n_h_cm3=n_h_cm3,
        mu_h=mu_h,
        xi0=xi0,
    )
    t_s = float(time_kyr) * KYR_S
    r_cm = r_pc * PC_CM
    return 0.4 * (r_cm / t_s) / KM_CM


def sedov_taylor_postshock_temp_k(
    shock_velocity_kms: float,
    *,
    mu: float = DEFAULT_MU_IONIZED,
) -> float:
    """Strong-shock Rankine-Hugoniot post-shock temperature :math:`T_s` in K.

    Evaluates the strong-shock (:math:`M \\gg 1`) post-shock temperature for a
    monatomic ideal gas (:math:`\\gamma = 5/3`):

    .. math::
        T_s = \\frac{3 \\mu m_p}{16 k_B} v_s^2.

    Parameters
    ----------
    shock_velocity_kms : float
        Shock speed :math:`v_s` in :math:`\\mathrm{km\\,s^{-1}}` (:math:`> 0`).
    mu : float, optional
        Mean molecular weight per free particle in units of :math:`m_p`
        (:math:`> 0`). Default is ``0.61`` (fully ionized solar-metallicity gas).

    Returns
    -------
    float
        Immediate post-shock gas temperature :math:`T_s` in Kelvin.

    Raises
    ------
    ValueError
        If ``shock_velocity_kms`` or ``mu`` is not a finite strictly positive
        real number.
    """
    v_kms = _validate_positive(shock_velocity_kms, "shock_velocity_kms")
    mu_val = _validate_positive(mu, "mu")
    v_cm_s = v_kms * KM_CM
    return (3.0 / 16.0) * (mu_val * MP_G / KB_ERG_K) * (v_cm_s * v_cm_s)


def kim_ostriker15_shell_formation(
    n_h_cm3: float,
    *,
    energy_1e51_erg: float = 1.0,
    z_solar: float = 1.0,
) -> ShellFormationState:
    """Radiative shell-formation scales and terminal momentum (Kim & Ostriker 2015).

    Evaluates the uniform-ISM shell-formation time, radius, swept-up mass, and
    terminal radial momentum for a supernova remnant following Kim & Ostriker
    (2015, ApJ, 802, 99, Eqs. 7-9 & 22) with the Thornton et al. (1998, ApJ,
    500, 95) metallicity scaling on terminal momentum:

    .. math::
        t_{\\mathrm{sf}} = 4.4 \\times 10^4\\,\\mathrm{yr}\\,
            E_{51}^{0.22} n_{\\mathrm{H}}^{-0.55}, \\\\
        R_{\\mathrm{sf}} = 22.6\\,\\mathrm{pc}\\,
            E_{51}^{0.29} n_{\\mathrm{H}}^{-0.42}, \\\\
        M_{\\mathrm{sf}} = 1680\\,M_\\odot\\,
            E_{51}^{0.87} n_{\\mathrm{H}}^{-0.26}, \\\\
        p_{\\mathrm{term}} = 2.95 \\times 10^5\\,M_\\odot\\,\\mathrm{km\\,s^{-1}}\\,
            E_{51}^{16/17} n_{\\mathrm{H}}^{-2/17} (Z / Z_\\odot)^{-0.14}.

    Note that :math:`t_{\\mathrm{sf}}`, :math:`R_{\\mathrm{sf}}`, and
    :math:`M_{\\mathrm{sf}}` follow the solar-metallicity calibrations of
    Kim & Ostriker (2015, Eqs. 7-9), while ``z_solar`` explicitly scales
    :math:`p_{\\mathrm{term}} \\propto (Z / Z_\\odot)^{-0.14}`.

    Parameters
    ----------
    n_h_cm3 : float
        Ambient hydrogen number density :math:`n_{\\mathrm{H}}` in
        :math:`\\mathrm{cm}^{-3}` (:math:`> 0`).
    energy_1e51_erg : float, optional
        Explosion energy in units of :math:`10^{51}\\,\\mathrm{erg}` (:math:`> 0`).
        Default is ``1.0``.
    z_solar : float, optional
        Ambient gas metallicity :math:`Z / Z_\\odot` in solar units (:math:`> 0`).
        Default is ``1.0``.

    Returns
    -------
    ShellFormationState
        Frozen dataclass containing :math:`t_{\\mathrm{sf}}` [kyr],
        :math:`R_{\\mathrm{sf}}` [pc], :math:`M_{\\mathrm{sf}}` [:math:`M_\\odot`],
        and :math:`p_{\\mathrm{term}}` [:math:`M_\\odot\\,\\mathrm{km\\,s^{-1}}`].

    Raises
    ------
    ValueError
        If any argument is not a finite strictly positive real number.
    """
    n_h = _validate_positive(n_h_cm3, "n_h_cm3")
    e51 = _validate_positive(energy_1e51_erg, "energy_1e51_erg")
    z_val = _validate_positive(z_solar, "z_solar")

    t_sf_kyr = KO15_T_SF_REF_KYR * math.pow(e51, 0.22) * math.pow(n_h, -0.55)
    r_sf_pc = KO15_R_SF_REF_PC * math.pow(e51, 0.29) * math.pow(n_h, -0.42)
    m_sf_msun = KO15_M_SF_REF_MSUN * math.pow(e51, 0.87) * math.pow(n_h, -0.26)
    p_term_msun_kms = (
        KO15_P_TERM_REF_MSUN_KMS
        * math.pow(e51, 16.0 / 17.0)
        * math.pow(n_h, -2.0 / 17.0)
        * math.pow(z_val, -0.14)
    )

    return ShellFormationState(
        n_h_cm3=n_h,
        energy_1e51_erg=e51,
        z_solar=z_val,
        t_sf_kyr=t_sf_kyr,
        r_sf_pc=r_sf_pc,
        m_sf_msun=m_sf_msun,
        p_term_msun_kms=p_term_msun_kms,
    )


def snowplow_radius_pc(
    time_kyr: float,
    t_sf_kyr: float,
    r_sf_pc: float,
    *,
    mode: SnowplowMode = "pressure_driven",
) -> float:
    """Post-cooling snowplow blastwave radius :math:`R(t)` in pc.

    Evaluates power-law radiative shell expansion for :math:`t \\ge t_{\\mathrm{sf}}`:

    .. math::
        R(t) = R_{\\mathrm{sf}} \\left(\\frac{t}{t_{\\mathrm{sf}}}\\right)^\\alpha,

    where :math:`\\alpha = 2/7` for a pressure-driven snowplow (Cioffi, McKee &
    Bertschinger 1988) or :math:`\\alpha = 1/4` for a momentum-conserving
    snowplow.

    Parameters
    ----------
    time_kyr : float
        Elapsed time since explosion in kiloyears (:math:`\\ge t_{\\mathrm{sf}}`).
    t_sf_kyr : float
        Shell-formation time :math:`t_{\\mathrm{sf}}` in kiloyears (:math:`> 0`).
    r_sf_pc : float
        Shell-formation radius :math:`R_{\\mathrm{sf}}` in parsecs (:math:`> 0`).
    mode : {"pressure_driven", "momentum_conserving"}, optional
        Snowplow expansion regime. Default is ``"pressure_driven"``.

    Returns
    -------
    float
        Snowplow shell radius :math:`R(t)` in parsecs.

    Raises
    ------
    ValueError
        If any numeric input is not a finite strictly positive real number, if
        ``time_kyr < t_sf_kyr``, or if ``mode`` is not a supported regime.
    """
    t_kyr = _validate_positive(time_kyr, "time_kyr")
    t_sf = _validate_positive(t_sf_kyr, "t_sf_kyr")
    r_sf = _validate_positive(r_sf_pc, "r_sf_pc")

    if t_kyr < t_sf:
        raise ValueError(
            f"time_kyr ({t_kyr!r}) must be >= t_sf_kyr ({t_sf!r}) in the snowplow phase"
        )
    if not isinstance(mode, str) or mode not in _SNOWPLOW_EXPONENT_BY_MODE:
        valid = ", ".join(sorted(_SNOWPLOW_EXPONENT_BY_MODE))
        raise ValueError(f"mode must be one of ({valid}), got {mode!r}")

    alpha = _SNOWPLOW_EXPONENT_BY_MODE[mode]
    return r_sf * math.pow(t_kyr / t_sf, alpha)


def fade_away_time_myr(
    energy_1e51_erg: float = 1.0,
    n_h_cm3: float = 1.0,
    c_s_ism_kms: float = DEFAULT_CS_ISM_KMS,
) -> float:
    """Supernova remnant fade-away / ISM merge time :math:`t_{\\mathrm{fade}}` in Myr.

    Evaluates Draine (2011, *Physics of the Interstellar and Intergalactic
    Medium*, Eq. 39.32) for the epoch when the radiative SNR shock slows to the
    ambient ISM sound speed (:math:`v_s \\approx c_{s,\\mathrm{ISM}}`) and
    merges into ISM turbulence:

    .. math::
        t_{\\mathrm{fade}} = 1.87\\,\\mathrm{Myr}\\,
            E_{51}^{0.32} n_{\\mathrm{H}}^{-0.37}
            \\left(\\frac{c_{s,\\mathrm{ISM}}}{10\\,\\mathrm{km\\,s^{-1}}}\\right)^{-7/5}.

    Parameters
    ----------
    energy_1e51_erg : float, optional
        Explosion energy in units of :math:`10^{51}\\,\\mathrm{erg}` (:math:`> 0`).
        Default is ``1.0``.
    n_h_cm3 : float, optional
        Ambient hydrogen number density :math:`n_{\\mathrm{H}}` in
        :math:`\\mathrm{cm}^{-3}` (:math:`> 0`). Default is ``1.0``.
    c_s_ism_kms : float, optional
        Ambient ISM sound speed :math:`c_{s,\\mathrm{ISM}}` in
        :math:`\\mathrm{km\\,s^{-1}}` (:math:`> 0`). Default is ``10.0``.

    Returns
    -------
    float
        Fade-away / merge time :math:`t_{\\mathrm{fade}}` in Myr.

    Raises
    ------
    ValueError
        If any argument is not a finite strictly positive real number.
    """
    e51 = _validate_positive(energy_1e51_erg, "energy_1e51_erg")
    n_h = _validate_positive(n_h_cm3, "n_h_cm3")
    c_s = _validate_positive(c_s_ism_kms, "c_s_ism_kms")

    return (
        1.87
        * math.pow(e51, 0.32)
        * math.pow(n_h, -0.37)
        * math.pow(c_s / DEFAULT_CS_ISM_KMS, -7.0 / 5.0)
    )
