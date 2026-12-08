"""Pure-Python cosmic-ray-driven galactic wind launching & transport diagnostics.

Zero-dependency, offline utilities implementing canonical analytical scalings
for cosmic-ray (CR) transport and cosmic-ray-driven galactic outflows:

- Dimensionless streaming-versus-diffusion Peclet number
  :math:`\\mathrm{Pe} = v_A H / D_{\\rm CR}` and transport regime classification
  (Ipavich 1975; Breitschwerdt, McKenzie & Völk 1991; Ruszkowski, Yang &
  Zweibel 2017).
- Socrates, Davis & Ramirez-Ruiz (2008) diffusive cosmic-ray Eddington flux
  :math:`F_{\\rm CR,Edd} = 3 D_{\\rm CR} \\rho g`, equivalent effective CR
  opacity :math:`\\kappa_{\\rm CR} = c / (3 D_{\\rm CR} \\rho)`, opacity-based
  Eddington flux :math:`F_{\\rm CR,Edd} = c g / \\kappa_{\\rm CR}`, and
  dimensionless Eddington ratio :math:`\\Gamma_{\\rm CR} = F_{\\rm CR} / F_{\\rm CR,Edd}`.
- One-sided galactic disk CR energy injection flux
  :math:`F_{\\rm CR,in} = \\tfrac{1}{2} \\epsilon_{\\rm CR} \\Sigma_{\\rm SFR}`
  :math:`(E_{\\rm SN} / M_\\odot)`.
- Hydrostatic CR-supported gas scale height
  :math:`H_{\\rm CR} = P_{\\rm CR} / (\\rho g)`.
- Quataert, Thompson & Jiang (2022) energy-budget upper limit on CR-driven
  wind mass loading
  :math:`\\eta_{M,\\rm CR} = 2 (1 - f_{\\rm loss}) \\epsilon_{\\rm CR}`
  :math:`(E_{\\rm SN} / M_\\odot) / v_{\\rm esc}^2`.

References
----------
- Ipavich, F. M. (1975), ApJ, 196, 107 (galactic winds driven by cosmic-ray
  Alfvén-wave streaming).
- Breitschwerdt, D., McKenzie, J. F., & Völk, H. J. (1991), A&A, 245, 79
  (steady-state cosmic-ray-driven galactic wind solutions and streaming vs.
  diffusion transport).
- Socrates, A., Davis, S. W., & Ramirez-Ruiz, E. (2008), ApJ, 687, 202
  (cosmic-ray Eddington limit for star-forming galaxies).
- Ruszkowski, M., Yang, H.-Y. K., & Zweibel, E. (2017), ApJ, 834, 208
  (global MHD simulations of cosmic-ray-driven winds contrasting streaming
  and diffusive transport).
- Quataert, E., Thompson, T. A., & Jiang, Y.-F. (2022), MNRAS, 510, 1184
  (analytic theory and mass-loading limits of cosmic-ray-driven galactic
  winds in the streaming and diffusive limits).
"""

from __future__ import annotations

from dataclasses import dataclass
import math
from typing import Any

__all__ = [
    "AU_CM",
    "C_CM_S",
    "DAY_S",
    "DEFAULT_CR_EFFICIENCY_EPS",
    "DEFAULT_E_SN_PER_MSUN_ERG",
    "DEFAULT_PECLET_HIGH_THRESHOLD",
    "DEFAULT_PECLET_LOW_THRESHOLD",
    "GM_SUN_CGS",
    "G_CGS",
    "JULIAN_YEAR_S",
    "KM_CM",
    "KPC_CM",
    "MSUN_G",
    "PC_CM",
    "CosmicRayWindLaunchSummary",
    "classify_cr_transport_regime",
    "cosmic_ray_wind_launch_summary",
    "cr_eddington_flux_from_opacity_cgs",
    "cr_eddington_ratio",
    "cr_effective_opacity_cm2_g",
    "cr_injection_flux_from_sigma_sfr_cgs",
    "cr_pressure_scale_height_kpc",
    "cr_streaming_diffusion_peclet",
    "cr_wind_mass_loading_streaming_limit",
    "socrates08_cr_eddington_flux_cgs",
]

#: Exact speed of light in vacuum [cm s^-1] (SI 2019 / CODATA 2018).
C_CM_S: float = 2.997_924_58e10

#: Newtonian gravitational constant [cm^3 g^-1 s^-2] (CODATA 2018).
G_CGS: float = 6.674_30e-8

#: Nominal solar mass parameter (GM)_sun^N [cm^3 s^-2] (IAU 2015 Resolution B3).
GM_SUN_CGS: float = 1.327_124_4e26

#: Nominal solar mass [g] derived from (GM)_sun^N / G.
MSUN_G: float = GM_SUN_CGS / G_CGS

#: Exact astronomical unit [cm] (IAU 2012 Resolution B2).
AU_CM: float = 1.495_978_707e13

#: Parsec [cm] defined as (648000 / pi) au (IAU 2015 Resolution B2).
PC_CM: float = (648_000.0 / math.pi) * AU_CM

#: Kiloparsec [cm] (10^3 pc).
KPC_CM: float = 1.0e3 * PC_CM

#: Exact kilometer [cm].
KM_CM: float = 1.0e5

#: Exact Julian day [s].
DAY_S: float = 86_400.0

#: Exact Julian year [s] (365.25 d).
JULIAN_YEAR_S: float = 365.25 * DAY_S

#: Canonical fraction of supernova kinetic energy accelerated into cosmic rays.
DEFAULT_CR_EFFICIENCY_EPS: float = 0.10

#: Canonical supernova kinetic energy per solar mass of stars formed
#: [erg Msun^-1] (10^51 erg per 100 Msun).
DEFAULT_E_SN_PER_MSUN_ERG: float = 1.0e49

#: Default lower Peclet threshold separating diffusion-dominated and
#: transitional CR transport regimes.
DEFAULT_PECLET_LOW_THRESHOLD: float = 0.5

#: Default upper Peclet threshold separating transitional and
#: streaming-dominated CR transport regimes.
DEFAULT_PECLET_HIGH_THRESHOLD: float = 2.0


def _is_bool_like(value: Any) -> bool:
    return isinstance(value, bool) or type(value).__name__ == "bool_"


def _require_finite_float(value: Any, name: str) -> float:
    if _is_bool_like(value) or not isinstance(value, (int, float)):
        raise TypeError(f"{name} must be a real finite number, got {type(value).__name__}")
    val = float(value)
    if not math.isfinite(val):
        raise ValueError(f"{name} must be finite, got {value!r}")
    return val


def _require_positive(value: Any, name: str) -> float:
    val = _require_finite_float(value, name)
    if val <= 0.0:
        raise ValueError(f"{name} must be strictly positive, got {value!r}")
    return val


def _require_unit_interval_open_zero(value: Any, name: str) -> float:
    val = _require_finite_float(value, name)
    if not (0.0 < val <= 1.0):
        raise ValueError(f"{name} must satisfy 0 < {name} <= 1, got {value!r}")
    return val


def _require_half_open_unit_interval(value: Any, name: str) -> float:
    val = _require_finite_float(value, name)
    if not (0.0 <= val < 1.0):
        raise ValueError(f"{name} must satisfy 0 <= {name} < 1, got {value!r}")
    return val


@dataclass(frozen=True)
class CosmicRayWindLaunchSummary:
    """Combined cosmic-ray wind launching and transport diagnostics.

    Attributes
    ----------
    sigma_sfr_msun_yr_kpc2 : float
        Star formation rate surface density [:math:`M_\\odot\\,{\\rm yr}^{-1}\\,{\\rm kpc}^{-2}`].
    cr_injection_flux_cgs : float
        One-sided disk cosmic-ray energy injection flux
        [:math:`{\\rm erg}\\,{\\rm s}^{-1}\\,{\\rm cm}^{-2}`].
    cr_eddington_flux_cgs : float
        Socrates et al. (2008) diffusive cosmic-ray Eddington flux
        [:math:`{\\rm erg}\\,{\\rm s}^{-1}\\,{\\rm cm}^{-2}`].
    cr_effective_opacity_cm2_g : float
        Effective cosmic-ray opacity
        :math:`\\kappa_{\\rm CR} = c / (3 D_{\\rm CR} \\rho)`
        [:math:`{\\rm cm}^2\\,{\\rm g}^{-1}`].
    cr_eddington_ratio : float
        Dimensionless cosmic-ray Eddington ratio
        :math:`\\Gamma_{\\rm CR} = F_{\\rm CR,in} / F_{\\rm CR,Edd}`.
    launches_cr_wind : bool
        ``True`` if :math:`\\Gamma_{\\rm CR} > 1` (super-Eddington cosmic-ray flux).
    peclet_number : float
        Dimensionless streaming-to-diffusion Peclet number
        :math:`\\mathrm{Pe} = v_A H / D_{\\rm CR}`.
    transport_regime : str
        Transport regime classification: ``"streaming_dominated"``,
        ``"transitional"``, or ``"diffusion_dominated"``.
    cr_scale_height_kpc : float
        Hydrostatic CR-supported gas scale height
        :math:`H_{\\rm CR} = P_{\\rm CR} / (\\rho g)` [kpc].
    max_mass_loading_eta : float
        Quataert et al. (2022) energy-budget upper limit on wind mass loading
        :math:`\\eta_{M,\\rm CR}`.
    """

    sigma_sfr_msun_yr_kpc2: float
    cr_injection_flux_cgs: float
    cr_eddington_flux_cgs: float
    cr_effective_opacity_cm2_g: float
    cr_eddington_ratio: float
    launches_cr_wind: bool
    peclet_number: float
    transport_regime: str
    cr_scale_height_kpc: float
    max_mass_loading_eta: float


def cr_streaming_diffusion_peclet(
    v_alfven_kms: float,
    scale_height_kpc: float,
    diffusion_cm2_s: float,
) -> float:
    """Compute the dimensionless cosmic-ray streaming-to-diffusion Peclet number.

    Evaluates

    .. math::

        \\mathrm{Pe} = \\frac{v_A H}{D_{\\rm CR}}

    comparing cosmic-ray transport by Alfvén-wave streaming at speed
    :math:`v_A` over scale height :math:`H` against spatial diffusion with
    coefficient :math:`D_{\\rm CR}` (Breitschwerdt, McKenzie & Völk 1991;
    Ruszkowski, Yang & Zweibel 2017; Quataert, Thompson & Jiang 2022).
    Values :math:`\\mathrm{Pe} > 1` indicate streaming-dominated transport,
    whereas :math:`\\mathrm{Pe} < 1` indicates diffusion-dominated transport.

    Parameters
    ----------
    v_alfven_kms : float
        Alfvén speed :math:`v_A` [km s^-1]. Must be finite and positive.
    scale_height_kpc : float
        Characteristic CR or gas scale height :math:`H` [kpc]. Must be finite
        and positive.
    diffusion_cm2_s : float
        Cosmic-ray spatial diffusion coefficient :math:`D_{\\rm CR}` [cm^2 s^-1].
        Must be finite and positive.

    Returns
    -------
    float
        Dimensionless Peclet number :math:`\\mathrm{Pe}`.
    """
    v_a = _require_positive(v_alfven_kms, "v_alfven_kms")
    h_kpc = _require_positive(scale_height_kpc, "scale_height_kpc")
    d_cr = _require_positive(diffusion_cm2_s, "diffusion_cm2_s")

    v_a_cm_s = v_a * KM_CM
    h_cm = h_kpc * KPC_CM
    return (v_a_cm_s * h_cm) / d_cr


def classify_cr_transport_regime(
    peclet: float,
    *,
    low_threshold: float = DEFAULT_PECLET_LOW_THRESHOLD,
    high_threshold: float = DEFAULT_PECLET_HIGH_THRESHOLD,
) -> str:
    """Classify the cosmic-ray transport regime from the Peclet number.

    Parameters
    ----------
    peclet : float
        Dimensionless Peclet number :math:`\\mathrm{Pe} = v_A H / D_{\\rm CR}`.
        Must be finite and positive.
    low_threshold : float, optional
        Upper bound for the ``"diffusion_dominated"`` regime (default ``0.5``).
    high_threshold : float, optional
        Lower bound for the ``"streaming_dominated"`` regime (default ``2.0``).

    Returns
    -------
    str
        One of ``"streaming_dominated"``, ``"transitional"``, or
        ``"diffusion_dominated"``.
    """
    pe = _require_positive(peclet, "peclet")
    low = _require_positive(low_threshold, "low_threshold")
    high = _require_positive(high_threshold, "high_threshold")
    if low > high:
        raise ValueError(
            f"low_threshold ({low!r}) must be <= high_threshold ({high!r})"
        )

    if pe > high:
        return "streaming_dominated"
    if pe < low:
        return "diffusion_dominated"
    return "transitional"


def socrates08_cr_eddington_flux_cgs(
    diffusion_cm2_s: float,
    rho_g_cm3: float,
    g_accel_cm_s2: float,
) -> float:
    """Compute the Socrates et al. (2008) diffusive cosmic-ray Eddington flux.

    For relativistic cosmic rays (:math:`\\gamma_{\\rm CR} = 4/3`,
    :math:`e_{\\rm CR} = 3 P_{\\rm CR}`) obeying Fickian diffusion
    :math:`F_{\\rm CR} = -D_{\\rm CR} \\nabla e_{\\rm CR} = -3 D_{\\rm CR} \\nabla P_{\\rm CR}`,
    hydrostatic force balance :math:`-\\nabla P_{\\rm CR} = \\rho g` yields the
    exact cosmic-ray Eddington flux (Socrates, Davis & Ramirez-Ruiz 2008,
    ApJ, 687, 202):

    .. math::

        F_{\\rm CR,Edd} = 3 D_{\\rm CR} \\rho g
        \\quad [{\\rm erg}\\,{\\rm s}^{-1}\\,{\\rm cm}^{-2}].

    Parameters
    ----------
    diffusion_cm2_s : float
        Cosmic-ray spatial diffusion coefficient :math:`D_{\\rm CR}` [cm^2 s^-1].
        Must be finite and positive.
    rho_g_cm3 : float
        Local gas mass density :math:`\\rho` [g cm^-3]. Must be finite and
        positive.
    g_accel_cm_s2 : float
        Local gravitational acceleration :math:`g` [cm s^-2]. Must be finite
        and positive.

    Returns
    -------
    float
        Cosmic-ray Eddington flux :math:`F_{\\rm CR,Edd}` [erg s^-1 cm^-2].
    """
    d_cr = _require_positive(diffusion_cm2_s, "diffusion_cm2_s")
    rho = _require_positive(rho_g_cm3, "rho_g_cm3")
    g_acc = _require_positive(g_accel_cm_s2, "g_accel_cm_s2")
    return 3.0 * d_cr * rho * g_acc


def cr_effective_opacity_cm2_g(
    diffusion_cm2_s: float,
    rho_g_cm3: float,
) -> float:
    """Compute the effective cosmic-ray opacity :math:`\\kappa_{\\rm CR}` [cm^2 g^-1].

    Comparing the diffusive CR Eddington flux
    :math:`F_{\\rm CR,Edd} = 3 D_{\\rm CR} \\rho g` with the radiative form
    :math:`F_{\\rm CR,Edd} = c g / \\kappa_{\\rm CR}` (Socrates, Davis &
    Ramirez-Ruiz 2008) defines the effective cosmic-ray opacity:

    .. math::

        \\kappa_{\\rm CR} = \\frac{c}{3 D_{\\rm CR} \\rho}
        \\quad [{\\rm cm}^2\\,{\\rm g}^{-1}].

    Parameters
    ----------
    diffusion_cm2_s : float
        Cosmic-ray diffusion coefficient :math:`D_{\\rm CR}` [cm^2 s^-1].
        Must be finite and positive.
    rho_g_cm3 : float
        Local gas mass density :math:`\\rho` [g cm^-3]. Must be finite and
        positive.

    Returns
    -------
    float
        Effective cosmic-ray opacity :math:`\\kappa_{\\rm CR}` [cm^2 g^-1].
    """
    d_cr = _require_positive(diffusion_cm2_s, "diffusion_cm2_s")
    rho = _require_positive(rho_g_cm3, "rho_g_cm3")
    return C_CM_S / (3.0 * d_cr * rho)


def cr_eddington_flux_from_opacity_cgs(
    g_accel_cm_s2: float,
    kappa_cr_cm2_g: float,
) -> float:
    """Compute the cosmic-ray Eddington flux from effective opacity :math:`\\kappa_{\\rm CR}`.

    Evaluates the Socrates, Davis & Ramirez-Ruiz (2008) Eddington flux in its
    radiative-analogy form:

    .. math::

        F_{\\rm CR,Edd} = \\frac{c g}{\\kappa_{\\rm CR}}
        \\quad [{\\rm erg}\\,{\\rm s}^{-1}\\,{\\rm cm}^{-2}].

    Parameters
    ----------
    g_accel_cm_s2 : float
        Local gravitational acceleration :math:`g` [cm s^-2]. Must be finite
        and positive.
    kappa_cr_cm2_g : float
        Effective cosmic-ray opacity :math:`\\kappa_{\\rm CR}` [cm^2 g^-1].
        Must be finite and positive.

    Returns
    -------
    float
        Cosmic-ray Eddington flux :math:`F_{\\rm CR,Edd}` [erg s^-1 cm^-2].
    """
    g_acc = _require_positive(g_accel_cm_s2, "g_accel_cm_s2")
    kappa_cr = _require_positive(kappa_cr_cm2_g, "kappa_cr_cm2_g")
    return (C_CM_S * g_acc) / kappa_cr


def cr_eddington_ratio(
    cr_flux_cgs: float,
    cr_edd_flux_cgs: float,
) -> float:
    """Compute the dimensionless cosmic-ray Eddington ratio :math:`\\Gamma_{\\rm CR}`.

    .. math::

        \\Gamma_{\\rm CR} = \\frac{F_{\\rm CR}}{F_{\\rm CR,Edd}}

    When :math:`\\Gamma_{\\rm CR} > 1`, cosmic-ray pressure gradients exceed
    local gravity and can launch a cosmic-ray-driven galactic outflow
    (Socrates, Davis & Ramirez-Ruiz 2008).

    Parameters
    ----------
    cr_flux_cgs : float
        Cosmic-ray energy flux :math:`F_{\\rm CR}` [erg s^-1 cm^-2]. Must be
        finite and positive.
    cr_edd_flux_cgs : float
        Cosmic-ray Eddington flux :math:`F_{\\rm CR,Edd}` [erg s^-1 cm^-2].
        Must be finite and positive.

    Returns
    -------
    float
        Dimensionless Eddington ratio :math:`\\Gamma_{\\rm CR}`.
    """
    f_cr = _require_positive(cr_flux_cgs, "cr_flux_cgs")
    f_edd = _require_positive(cr_edd_flux_cgs, "cr_edd_flux_cgs")
    return f_cr / f_edd


def cr_wind_mass_loading_streaming_limit(
    cr_efficiency_eps: float,
    v_esc_kms: float,
    *,
    e_sn_per_msun_erg: float = DEFAULT_E_SN_PER_MSUN_ERG,
    f_loss: float = 0.0,
) -> float:
    """Compute the Quataert et al. (2022) upper limit on CR-driven wind mass loading.

    Evaluates the energy-budget upper bound on the wind mass-loading factor
    :math:`\\eta_{M,\\rm CR} = \\dot{M}_{\\rm wind} / \\dot{M}_\\star` in the
    cosmic-ray streaming/energy-conserving limit (Quataert, Thompson & Jiang
    2022, MNRAS, 510, 1184; see also Ipavich 1975):

    .. math::

        \\eta_{M,\\rm CR} =
        \\frac{2 (1 - f_{\\rm loss}) \\epsilon_{\\rm CR} (E_{\\rm SN} / M_\\odot)_{\\rm cgs}}
             {v_{\\rm esc}^2}

    where :math:`(E_{\\rm SN} / M_\\odot)_{\\rm cgs} = e_{\\rm sn} / M_\\odot`
    has units of :math:`{\\rm erg}\\,{\\rm g}^{-1} = {\\rm cm}^2\\,{\\rm s}^{-2}`,
    so :math:`\\eta_{M,\\rm CR}` is dimensionless and scales as
    :math:`v_{\\rm esc}^{-2}`.

    Parameters
    ----------
    cr_efficiency_eps : float
        Fraction :math:`\\epsilon_{\\rm CR}` of supernova kinetic energy
        converted into cosmic rays. Must satisfy ``0 < cr_efficiency_eps <= 1``.
    v_esc_kms : float
        Galactic escape speed :math:`v_{\\rm esc}` [km s^-1]. Must be finite
        and positive.
    e_sn_per_msun_erg : float, optional
        Supernova kinetic energy injected per solar mass of stars formed
        [erg Msun^-1] (default ``1.0e49``). Must be finite and positive.
    f_loss : float, optional
        Fraction of injected CR energy lost to hadronic/collisional cooling or
        wave damping before accelerating the wind. Must satisfy
        ``0 <= f_loss < 1`` (default ``0.0``).

    Returns
    -------
    float
        Dimensionless upper-limit wind mass-loading factor
        :math:`\\eta_{M,\\rm CR}`.
    """
    eps = _require_unit_interval_open_zero(cr_efficiency_eps, "cr_efficiency_eps")
    v_esc = _require_positive(v_esc_kms, "v_esc_kms")
    e_sn = _require_positive(e_sn_per_msun_erg, "e_sn_per_msun_erg")
    loss = _require_half_open_unit_interval(f_loss, "f_loss")

    e_sn_per_g = e_sn / MSUN_G
    v_esc_cm_s = v_esc * KM_CM
    return (2.0 * (1.0 - loss) * eps * e_sn_per_g) / (v_esc_cm_s * v_esc_cm_s)


def cr_pressure_scale_height_kpc(
    p_cr_cgs: float,
    rho_g_cm3: float,
    g_accel_cm_s2: float,
) -> float:
    """Compute the hydrostatic cosmic-ray-supported gas scale height [kpc].

    From vertical hydrostatic equilibrium :math:`dP_{\\rm CR}/dz = -\\rho g`,
    the characteristic cosmic-ray pressure scale height is:

    .. math::

        H_{\\rm CR} = \\frac{P_{\\rm CR}}{\\rho g}

    converted from centimeters to kiloparsecs (Breitschwerdt, McKenzie & Völk
    1991; Ruszkowski, Yang & Zweibel 2017).

    Parameters
    ----------
    p_cr_cgs : float
        Cosmic-ray pressure :math:`P_{\\rm CR}` [dyn cm^-2]. Must be finite
        and positive.
    rho_g_cm3 : float
        Local gas mass density :math:`\\rho` [g cm^-3]. Must be finite and
        positive.
    g_accel_cm_s2 : float
        Vertical gravitational acceleration :math:`g` [cm s^-2]. Must be
        finite and positive.

    Returns
    -------
    float
        Hydrostatic CR-supported gas scale height :math:`H_{\\rm CR}` [kpc].
    """
    p_cr = _require_positive(p_cr_cgs, "p_cr_cgs")
    rho = _require_positive(rho_g_cm3, "rho_g_cm3")
    g_acc = _require_positive(g_accel_cm_s2, "g_accel_cm_s2")
    return (p_cr / (rho * g_acc)) / KPC_CM


def cr_injection_flux_from_sigma_sfr_cgs(
    sigma_sfr_msun_yr_kpc2: float,
    *,
    eps_cr: float = DEFAULT_CR_EFFICIENCY_EPS,
    e_sn_per_msun_erg: float = DEFAULT_E_SN_PER_MSUN_ERG,
) -> float:
    """Compute the one-sided disk cosmic-ray energy injection flux [erg s^-1 cm^-2].

    For a two-sided galactic disk with star formation rate surface density
    :math:`\\Sigma_{\\rm SFR}`, half of the supernova-accelerated cosmic-ray
    luminosity per unit area escapes into each hemisphere (Socrates, Davis &
    Ramirez-Ruiz 2008; Quataert, Thompson & Jiang 2022):

    .. math::

        F_{\\rm CR,in} =
        \\frac{1}{2} \\epsilon_{\\rm CR} \\Sigma_{\\rm SFR}
        \\left(\\frac{E_{\\rm SN}}{M_\\odot}\\right)
        \\quad [{\\rm erg}\\,{\\rm s}^{-1}\\,{\\rm cm}^{-2}].

    Parameters
    ----------
    sigma_sfr_msun_yr_kpc2 : float
        Star formation rate surface density :math:`\\Sigma_{\\rm SFR}`
        [Msun yr^-1 kpc^-2]. Must be finite and positive.
    eps_cr : float, optional
        Fraction :math:`\\epsilon_{\\rm CR}` of supernova kinetic energy going
        into cosmic rays. Must satisfy ``0 < eps_cr <= 1`` (default ``0.10``).
    e_sn_per_msun_erg : float, optional
        Supernova kinetic energy per solar mass of stars formed
        [erg Msun^-1] (default ``1.0e49``). Must be finite and positive.

    Returns
    -------
    float
        One-sided disk CR energy injection flux :math:`F_{\\rm CR,in}`
        [erg s^-1 cm^-2].
    """
    sigma_sfr = _require_positive(sigma_sfr_msun_yr_kpc2, "sigma_sfr_msun_yr_kpc2")
    eps = _require_unit_interval_open_zero(eps_cr, "eps_cr")
    e_sn = _require_positive(e_sn_per_msun_erg, "e_sn_per_msun_erg")

    sigma_sfr_msun_s_cm2 = sigma_sfr / (JULIAN_YEAR_S * KPC_CM * KPC_CM)
    return 0.5 * eps * sigma_sfr_msun_s_cm2 * e_sn


def cosmic_ray_wind_launch_summary(
    *,
    sigma_sfr_msun_yr_kpc2: float,
    rho_g_cm3: float,
    g_accel_cm_s2: float,
    diffusion_cm2_s: float,
    v_alfven_kms: float,
    p_cr_cgs: float,
    v_esc_kms: float,
    eps_cr: float = DEFAULT_CR_EFFICIENCY_EPS,
    e_sn_per_msun_erg: float = DEFAULT_E_SN_PER_MSUN_ERG,
    f_loss: float = 0.0,
) -> CosmicRayWindLaunchSummary:
    """Compute a combined cosmic-ray wind launching and transport summary.

    Uses the hydrostatic CR-supported scale height
    :math:`H_{\\rm CR} = P_{\\rm CR} / (\\rho g)` to evaluate the
    streaming-versus-diffusion Peclet number alongside the Socrates et al.
    (2008) Eddington ratio and Quataert et al. (2022) mass-loading upper limit.

    Parameters
    ----------
    sigma_sfr_msun_yr_kpc2 : float
        Star formation rate surface density [Msun yr^-1 kpc^-2].
    rho_g_cm3 : float
        Local gas mass density [g cm^-3].
    g_accel_cm_s2 : float
        Local gravitational acceleration [cm s^-2].
    diffusion_cm2_s : float
        Cosmic-ray diffusion coefficient [cm^2 s^-1].
    v_alfven_kms : float
        Alfvén speed [km s^-1].
    p_cr_cgs : float
        Cosmic-ray pressure [dyn cm^-2].
    v_esc_kms : float
        Galactic escape speed [km s^-1].
    eps_cr : float, optional
        Supernova-to-CR acceleration efficiency (default ``0.10``).
    e_sn_per_msun_erg : float, optional
        Supernova energy per solar mass of stars formed [erg Msun^-1]
        (default ``1.0e49``).
    f_loss : float, optional
        Fraction of CR energy lost prior to wind acceleration (default ``0.0``).

    Returns
    -------
    CosmicRayWindLaunchSummary
        Frozen dataclass containing all derived CR wind diagnostics.
    """
    f_in = cr_injection_flux_from_sigma_sfr_cgs(
        sigma_sfr_msun_yr_kpc2,
        eps_cr=eps_cr,
        e_sn_per_msun_erg=e_sn_per_msun_erg,
    )
    f_edd = socrates08_cr_eddington_flux_cgs(
        diffusion_cm2_s,
        rho_g_cm3,
        g_accel_cm_s2,
    )
    kappa_cr = cr_effective_opacity_cm2_g(diffusion_cm2_s, rho_g_cm3)
    gamma_cr = cr_eddington_ratio(f_in, f_edd)
    h_cr_kpc = cr_pressure_scale_height_kpc(p_cr_cgs, rho_g_cm3, g_accel_cm_s2)
    pe = cr_streaming_diffusion_peclet(v_alfven_kms, h_cr_kpc, diffusion_cm2_s)
    regime = classify_cr_transport_regime(pe)
    eta_max = cr_wind_mass_loading_streaming_limit(
        eps_cr,
        v_esc_kms,
        e_sn_per_msun_erg=e_sn_per_msun_erg,
        f_loss=f_loss,
    )

    return CosmicRayWindLaunchSummary(
        sigma_sfr_msun_yr_kpc2=float(sigma_sfr_msun_yr_kpc2),
        cr_injection_flux_cgs=f_in,
        cr_eddington_flux_cgs=f_edd,
        cr_effective_opacity_cm2_g=kappa_cr,
        cr_eddington_ratio=gamma_cr,
        launches_cr_wind=gamma_cr > 1.0,
        peclet_number=pe,
        transport_regime=regime,
        cr_scale_height_kpc=h_cr_kpc,
        max_mass_loading_eta=eta_max,
    )
