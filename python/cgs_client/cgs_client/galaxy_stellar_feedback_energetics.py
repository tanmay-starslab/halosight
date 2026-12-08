"""Pure-Python integrated stellar feedback momentum and superbubble breakout physics.

Zero-dependency, offline utilities implementing canonical analytic relations for
stellar radiation-pressure momentum injection, clustered supernova superbubble
mechanical luminosity, disk-breakout criteria into the circumgalactic medium
(CGM), supernova momentum-regulated star formation, and energy-conserving
galactic wind mass-loading limits:

- **Radiation-pressure momentum injection rate** (Murray, Quataert & Thompson
  2010; Agertz et al. 2013; Hopkins et al. 2014):
  :math:`\\dot{p}_{\\mathrm{rad}} = (1 + \\tau_{\\mathrm{IR}}) L_{\\mathrm{bol}} / c`
  in :math:`\\mathrm{dyn}`, reducing to the exact single-scattering rate
  :math:`L_{\\mathrm{bol}} / c` at :math:`\\tau_{\\mathrm{IR}} = 0`.
- **Clustered supernova superbubble mechanical luminosity** (Mac Low & McCray
  1988; Kim, Ostriker & Raileanu 2017):
  :math:`L_{\\mathrm{SB}} = N_{\\mathrm{SN}} E_{\\mathrm{SN}} / t_{\\mathrm{dur}}`
  in :math:`\\mathrm{erg\\,s^{-1}}`.
- **Mac Low & McCray (1988) dimensionless disk-breakout parameter**:
  :math:`D_{\\mathrm{SB}} = L_{\\mathrm{SB}} \\rho_0^{1/2} / (P_{\\mathrm{ISM}}^{3/2} H^2)`,
  where :math:`\\rho_0 = \\mu_{\\mathrm{H}} m_p n_{\\mathrm{H}}` is the midplane
  gas mass density and :math:`H` is the disk scale height. Values
  :math:`D_{\\mathrm{SB}} \\gtrsim 100` predict superbubble blowout into the
  CGM rather than confinement within the galactic disk.
- **Specific supernova feedback momentum per unit stellar mass formed**
  (Ostriker & Shetty 2011; Kim & Ostriker 2015; Kim, Ostriker & Raileanu 2017):
  :math:`\\langle p_* / m_* \\rangle = p_{\\mathrm{SN}} / m_{\\mathrm{SN}}` in
  :math:`\\mathrm{km\\,s^{-1}}` (canonical
  :math:`\\approx 3000\\,\\mathrm{km\\,s^{-1}}`).
- **Ostriker & Shetty (2011) self-regulated equilibrium star-formation surface
  density** (Eq. 13):
  :math:`\\Sigma_{\\mathrm{SFR}} = 4 P_{\\mathrm{mid}} / \\langle p_* / m_* \\rangle`,
  converted cleanly from midplane pressure :math:`P_{\\mathrm{mid}} / k_{\\mathrm{B}}`
  in :math:`\\mathrm{K\\,cm^{-3}}` to
  :math:`M_\\odot\\,\\mathrm{yr}^{-1}\\,\\mathrm{kpc}^{-2}`.
- **Energy-conserving galactic wind mass-loading upper limit**:
  :math:`\\eta_{M,\\max} = 2 \\eta_E (E_{\\mathrm{SN}} / M_\\odot) / (M_\\odot v_{\\mathrm{out}}^2)`,
  scaling strictly as :math:`v_{\\mathrm{out}}^{-2}`.

References
----------
- Mac Low, M.-M., & McCray, R. (1988), ApJ, 324, 776, Eq. 11
  (dimensionless superbubble blowout parameter :math:`D_{\\mathrm{SB}}`).
- Murray, N., Quataert, E., & Thompson, T. A. (2010), ApJ, 709, 191
  (radiation pressure on dust in starbursts and giant molecular clouds).
- Ostriker, E. C., & Shetty, R. (2011), ApJ, 731, 41, Eq. 13
  (self-regulated turbulent equilibrium :math:`\\Sigma_{\\mathrm{SFR}}` vs.
  midplane pressure).
- Agertz, O., Kravtsov, A. V., Leitner, S. N., & Gnedin, N. Y. (2013),
  ApJ, 770, 25 (integrated stellar feedback momentum budget in galaxy
  simulations).
- Hopkins, P. F., Kereš, D., Oñorbe, J., et al. (2014), MNRAS, 445, 581
  (FIRE stellar feedback: radiation pressure, supernovae, and mass loading).
- Kim, C.-G., & Ostriker, E. C. (2015), ApJ, 802, 99
  (terminal momentum injection of supernova remnants in inhomogeneous ISM).
- Kim, C.-G., Ostriker, E. C., & Raileanu, R. (2017), ApJ, 834, 25
  (superbubbles from clustered supernovae and momentum/energy loading).
"""

from __future__ import annotations

from dataclasses import dataclass
import math
from typing import Any

__all__ = [
    "C_LIGHT_CM_S",
    "DEFAULT_ETA_E",
    "DEFAULT_E_SN_ERG",
    "DEFAULT_E_SN_PER_MSUN_ERG",
    "DEFAULT_MU_H",
    "DEFAULT_M_PER_SN_MSUN",
    "DEFAULT_P_SN_MSUN_KMS",
    "DEFAULT_P_STAR_OVER_M_STAR_KMS",
    "JULIAN_YEAR_S",
    "KM_CM",
    "KPC_CM",
    "K_BOLTZMANN_ERG_K",
    "MACLOW_MCCRAY88_BREAKOUT_THRESHOLD_D",
    "MSUN_G",
    "MYR_S",
    "M_PROTON_G",
    "PC_CM",
    "StellarFeedbackBudget",
    "SuperbubbleBreakoutAssessment",
    "assess_superbubble_breakout",
    "direct_radiation_momentum_rate_dyn",
    "feedback_mass_loading_energy_limit",
    "maclow_mccray88_breakout_parameter_d",
    "ostriker_shetty11_equilibrium_sigma_sfr",
    "sn_momentum_per_star_formed_kms",
    "stellar_feedback_budget",
    "superbubble_luminosity_erg_s",
]

#: Exact SI speed of light in :math:`\mathrm{cm\,s^{-1}}`.
C_LIGHT_CM_S: float = 2.99792458e10

#: Exact SI Boltzmann constant :math:`k_{\mathrm{B}}` in :math:`\mathrm{erg\,K^{-1}}`.
K_BOLTZMANN_ERG_K: float = 1.380649e-16

#: CODATA proton mass :math:`m_p` in :math:`\mathrm{g}`.
M_PROTON_G: float = 1.67262192369e-24

#: IAU 2015 nominal solar mass :math:`M_\odot` in :math:`\mathrm{g}`.
MSUN_G: float = 1.988409870698051e33

#: IAU 2012 exact parsec in :math:`\mathrm{cm}`.
PC_CM: float = 3.0856775814913673e18

#: Kiloparsec in :math:`\mathrm{cm}`.
KPC_CM: float = 1.0e3 * PC_CM

#: Exact Julian year (:math:`365.25 \times 86400\,\mathrm{s}`) in :math:`\mathrm{s}`.
JULIAN_YEAR_S: float = 31557600.0

#: Megayear (:math:`10^6` Julian years) in :math:`\mathrm{s}`.
MYR_S: float = 1.0e6 * JULIAN_YEAR_S

#: Centimeters per kilometer.
KM_CM: float = 1.0e5

#: Canonical core-collapse supernova mechanical energy :math:`E_{\mathrm{SN}}`
#: in :math:`\mathrm{erg}` (:math:`10^{51}\,\mathrm{erg}`).
DEFAULT_E_SN_ERG: float = 1.0e51

#: Mean gas mass per hydrogen nucleus in units of :math:`m_p` for solar-metallicity
#: ISM (:math:`\rho_0 = \mu_{\mathrm{H}} m_p n_{\mathrm{H}}`).
DEFAULT_MU_H: float = 1.4

#: Canonical terminal radial momentum per supernova in
#: :math:`M_\odot\,\mathrm{km\,s^{-1}}` (Kim & Ostriker 2015; Kim et al. 2017).
DEFAULT_P_SN_MSUN_KMS: float = 3.0e5

#: Canonical stellar mass formed per core-collapse supernova in :math:`M_\odot`
#: for a Kroupa/Chabrier IMF.
DEFAULT_M_PER_SN_MSUN: float = 100.0

#: Canonical specific supernova feedback momentum
#: :math:`\langle p_* / m_* \rangle` in :math:`\mathrm{km\,s^{-1}}`
#: (Ostriker & Shetty 2011; Kim & Ostriker 2015).
DEFAULT_P_STAR_OVER_M_STAR_KMS: float = 3000.0

#: Fiducial supernova energy-loading / thermalization efficiency :math:`\eta_E`.
DEFAULT_ETA_E: float = 0.5

#: Canonical supernova mechanical energy per solar mass of stars formed
#: (:math:`10^{51}\,\mathrm{erg} / 100\,M_\odot = 10^{49}\,\mathrm{erg}\,M_\odot^{-1}`).
DEFAULT_E_SN_PER_MSUN_ERG: float = 1.0e49

#: Mac Low & McCray (1988) dimensionless breakout threshold
#: :math:`D_{\mathrm{SB}} \gtrsim 100` separating superbubble blowout from confinement.
MACLOW_MCCRAY88_BREAKOUT_THRESHOLD_D: float = 100.0

#: Conversion factor from :math:`\mathrm{g\,cm^{-2}\,s^{-1}}` to
#: :math:`M_\odot\,\mathrm{yr}^{-1}\,\mathrm{kpc}^{-2}`.
_CGS_SURFACE_DENSITY_RATE_TO_MSUN_YR_KPC2: float = (
    KPC_CM * KPC_CM * JULIAN_YEAR_S / MSUN_G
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


def _validate_non_negative(value: Any, name: str) -> float:
    out = _require_finite_float(value, name)
    if out < 0.0:
        raise ValueError(f"{name} must be non-negative, got {value!r}")
    return out


def _validate_unit_interval_open_left(value: Any, name: str) -> float:
    out = _validate_positive(value, name)
    if out > 1.0:
        raise ValueError(f"{name} must lie in (0, 1], got {value!r}")
    return out


@dataclass(frozen=True)
class SuperbubbleBreakoutAssessment:
    """Immutable Mac Low & McCray (1988) superbubble disk-breakout assessment.

    Attributes
    ----------
    n_sn : float
        Number of clustered supernovae :math:`N_{\\mathrm{SN}}`.
    duration_myr : float
        Clustered supernova injection duration :math:`t_{\\mathrm{dur}}` in Myr.
    e_sn_erg : float
        Mechanical energy per supernova :math:`E_{\\mathrm{SN}}` in erg.
    l_sb_erg_s : float
        Time-averaged mechanical luminosity :math:`L_{\\mathrm{SB}}` in
        :math:`\\mathrm{erg\\,s^{-1}}`.
    scale_height_pc : float
        Disk gas scale height :math:`H` in pc.
    p_ism_cgs : float
        Ambient midplane ISM pressure :math:`P_{\\mathrm{ISM}}` in
        :math:`\\mathrm{dyn\\,cm^{-2}}`.
    n_h_cm3 : float
        Midplane hydrogen number density :math:`n_{\\mathrm{H}}` in
        :math:`\\mathrm{cm}^{-3}`.
    mu_h : float
        Mean gas mass per hydrogen nucleus in units of :math:`m_p`.
    breakout_parameter_d : float
        Dimensionless Mac Low & McCray (1988) breakout parameter
        :math:`D_{\\mathrm{SB}}`.
    breaks_out : bool
        ``True`` if :math:`D_{\\mathrm{SB}} \\ge 100` (predicted blowout into
        the CGM).
    """

    n_sn: float
    duration_myr: float
    e_sn_erg: float
    l_sb_erg_s: float
    scale_height_pc: float
    p_ism_cgs: float
    n_h_cm3: float
    mu_h: float
    breakout_parameter_d: float
    breaks_out: bool

    def __post_init__(self) -> None:
        _validate_positive(self.n_sn, "n_sn")
        _validate_positive(self.duration_myr, "duration_myr")
        _validate_positive(self.e_sn_erg, "e_sn_erg")
        _validate_positive(self.l_sb_erg_s, "l_sb_erg_s")
        _validate_positive(self.scale_height_pc, "scale_height_pc")
        _validate_positive(self.p_ism_cgs, "p_ism_cgs")
        _validate_positive(self.n_h_cm3, "n_h_cm3")
        _validate_positive(self.mu_h, "mu_h")
        _validate_positive(self.breakout_parameter_d, "breakout_parameter_d")
        if not isinstance(self.breaks_out, bool):
            raise ValueError(
                f"breaks_out must be a bool, got {type(self.breaks_out).__name__}"
            )


@dataclass(frozen=True)
class StellarFeedbackBudget:
    """Immutable integrated stellar feedback momentum and mass-loading summary.

    Attributes
    ----------
    l_bol_erg_s : float
        Bolometric stellar luminosity :math:`L_{\\mathrm{bol}}` in
        :math:`\\mathrm{erg\\,s^{-1}}`.
    tau_ir : float
        Infrared dust optical depth :math:`\\tau_{\\mathrm{IR}}`
        (:math:`\\ge 0`).
    p_dot_rad_dyn : float
        Radiation-pressure momentum injection rate
        :math:`\\dot{p}_{\\mathrm{rad}}` in :math:`\\mathrm{dyn}`.
    p_star_over_m_star_kms : float
        Specific supernova feedback momentum
        :math:`\\langle p_* / m_* \\rangle` in :math:`\\mathrm{km\\,s^{-1}}`.
    p_midplane_k_cm3 : float
        Midplane ISM pressure :math:`P_{\\mathrm{mid}} / k_{\\mathrm{B}}` in
        :math:`\\mathrm{K\\,cm^{-3}}`.
    equilibrium_sigma_sfr_msun_yr_kpc2 : float
        Ostriker & Shetty (2011) equilibrium star-formation surface density
        :math:`\\Sigma_{\\mathrm{SFR}}` in
        :math:`M_\\odot\\,\\mathrm{yr}^{-1}\\,\\mathrm{kpc}^{-2}`.
    v_out_kms : float
        Outflow velocity :math:`v_{\\mathrm{out}}` in :math:`\\mathrm{km\\,s^{-1}}`.
    eta_e : float
        Energy-loading efficiency :math:`\\eta_E \\in (0, 1]`.
    mass_loading_energy_limit : float
        Energy-conserving maximum mass-loading factor
        :math:`\\eta_{M,\\max}`.
    """

    l_bol_erg_s: float
    tau_ir: float
    p_dot_rad_dyn: float
    p_star_over_m_star_kms: float
    p_midplane_k_cm3: float
    equilibrium_sigma_sfr_msun_yr_kpc2: float
    v_out_kms: float
    eta_e: float
    mass_loading_energy_limit: float

    def __post_init__(self) -> None:
        _validate_positive(self.l_bol_erg_s, "l_bol_erg_s")
        _validate_non_negative(self.tau_ir, "tau_ir")
        _validate_positive(self.p_dot_rad_dyn, "p_dot_rad_dyn")
        _validate_positive(self.p_star_over_m_star_kms, "p_star_over_m_star_kms")
        _validate_positive(self.p_midplane_k_cm3, "p_midplane_k_cm3")
        _validate_positive(
            self.equilibrium_sigma_sfr_msun_yr_kpc2,
            "equilibrium_sigma_sfr_msun_yr_kpc2",
        )
        _validate_positive(self.v_out_kms, "v_out_kms")
        _validate_unit_interval_open_left(self.eta_e, "eta_e")
        _validate_positive(
            self.mass_loading_energy_limit, "mass_loading_energy_limit"
        )


def direct_radiation_momentum_rate_dyn(
    l_bol_erg_s: float,
    *,
    tau_ir: float = 0.0,
) -> float:
    """Compute the radiation-pressure momentum injection rate in dyn.

    Evaluates the direct UV/optical plus infrared multi-scattering radiation
    pressure momentum rate (Murray, Quataert & Thompson 2010; Agertz et al.
    2013; Hopkins et al. 2014):

    .. math::

        \\dot{p}_{\\mathrm{rad}} = (1 + \\tau_{\\mathrm{IR}}) \\frac{L_{\\mathrm{bol}}}{c}

    For single-scattering optically thin IR (:math:`\\tau_{\\mathrm{IR}} = 0`),
    this equals :math:`L_{\\mathrm{bol}} / c` exactly.

    Parameters
    ----------
    l_bol_erg_s : float
        Bolometric luminosity :math:`L_{\\mathrm{bol}}` in
        :math:`\\mathrm{erg\\,s^{-1}}` (must be strictly positive).
    tau_ir : float, optional
        Infrared dust optical depth :math:`\\tau_{\\mathrm{IR}}`
        (:math:`\\ge 0`, default ``0.0``).

    Returns
    -------
    float
        Radiation-pressure momentum injection rate :math:`\\dot{p}_{\\mathrm{rad}}`
        in :math:`\\mathrm{dyn}` (:math:`\\mathrm{g\\,cm\\,s^{-2}}`).

    Raises
    ------
    ValueError
        If ``l_bol_erg_s <= 0``, ``tau_ir < 0``, any argument is non-finite or
        boolean, or the result overflows.
    """
    l_bol = _validate_positive(l_bol_erg_s, "l_bol_erg_s")
    tau = _validate_non_negative(tau_ir, "tau_ir")
    out = (1.0 + tau) * (l_bol / C_LIGHT_CM_S)
    if not math.isfinite(out):
        raise ValueError("direct_radiation_momentum_rate_dyn overflowed to a non-finite value")
    return out


def superbubble_luminosity_erg_s(
    n_sn: float,
    duration_myr: float,
    *,
    e_sn_erg: float = DEFAULT_E_SN_ERG,
) -> float:
    """Compute the time-averaged mechanical luminosity of a superbubble.

    Evaluates the mean mechanical power injected by :math:`N_{\\mathrm{SN}}`
    clustered supernovae exploding over a duration :math:`t_{\\mathrm{dur}}`
    (Mac Low & McCray 1988; Kim, Ostriker & Raileanu 2017):

    .. math::

        L_{\\mathrm{SB}} = \\frac{N_{\\mathrm{SN}} E_{\\mathrm{SN}}}{t_{\\mathrm{dur}}}

    Parameters
    ----------
    n_sn : float
        Number of supernovae :math:`N_{\\mathrm{SN}}` (strictly positive).
    duration_myr : float
        Supernova injection timescale :math:`t_{\\mathrm{dur}}` in Myr
        (strictly positive).
    e_sn_erg : float, optional
        Mechanical energy per supernova :math:`E_{\\mathrm{SN}}` in erg
        (default ``1.0e51``).

    Returns
    -------
    float
        Time-averaged mechanical luminosity :math:`L_{\\mathrm{SB}}` in
        :math:`\\mathrm{erg\\,s^{-1}}`.

    Raises
    ------
    ValueError
        If any input is non-positive, non-finite, boolean, or if the result
        overflows.
    """
    n_val = _validate_positive(n_sn, "n_sn")
    t_myr = _validate_positive(duration_myr, "duration_myr")
    e_sn = _validate_positive(e_sn_erg, "e_sn_erg")
    t_s = t_myr * MYR_S
    out = n_val * (e_sn / t_s)
    if not math.isfinite(out):
        raise ValueError("superbubble_luminosity_erg_s overflowed to a non-finite value")
    return out


def maclow_mccray88_breakout_parameter_d(
    l_sb_erg_s: float,
    scale_height_pc: float,
    p_ism_cgs: float,
    n_h_cm3: float,
    *,
    mu_h: float = DEFAULT_MU_H,
) -> float:
    """Compute the Mac Low & McCray (1988) superbubble disk-breakout parameter.

    Evaluates the dimensionless breakout parameter :math:`D_{\\mathrm{SB}}`
    (Mac Low & McCray 1988, ApJ, 324, 776, Eq. 11) comparing superbubble
    mechanical luminosity against the confining pressure and inertia of a
    stratified galactic disk of scale height :math:`H`:

    .. math::

        D_{\\mathrm{SB}} = \\frac{L_{\\mathrm{SB}} \\rho_0^{1/2}}{P_{\\mathrm{ISM}}^{3/2} H^2},
        \\qquad \\rho_0 = \\mu_{\\mathrm{H}} m_p n_{\\mathrm{H}}

    In CGS units, :math:`[L_{\\mathrm{SB}} \\rho_0^{1/2}] = \\mathrm{g^{3/2}\\,cm^{1/2}\\,s^{-3}}`
    and :math:`[P_{\\mathrm{ISM}}^{3/2} H^2] = \\mathrm{g^{3/2}\\,cm^{1/2}\\,s^{-3}}`,
    so :math:`D_{\\mathrm{SB}}` is strictly dimensionless. Superbubbles with
    :math:`D_{\\mathrm{SB}} \\gtrsim 100` accelerate after reaching one scale
    height and blow out into the CGM.

    Parameters
    ----------
    l_sb_erg_s : float
        Superbubble mechanical luminosity :math:`L_{\\mathrm{SB}}` in
        :math:`\\mathrm{erg\\,s^{-1}}` (strictly positive).
    scale_height_pc : float
        Gas disk scale height :math:`H` in pc (strictly positive).
    p_ism_cgs : float
        Ambient midplane ISM pressure :math:`P_{\\mathrm{ISM}}` in
        :math:`\\mathrm{dyn\\,cm^{-2}}` (strictly positive).
    n_h_cm3 : float
        Midplane hydrogen number density :math:`n_{\\mathrm{H}}` in
        :math:`\\mathrm{cm}^{-3}` (strictly positive).
    mu_h : float, optional
        Mean gas mass per hydrogen nucleus in units of :math:`m_p`
        (default ``1.4`` for solar-metallicity ISM).

    Returns
    -------
    float
        Dimensionless breakout parameter :math:`D_{\\mathrm{SB}}`.

    Raises
    ------
    ValueError
        If any input is non-positive, non-finite, boolean, or if the result
        overflows.
    """
    l_sb = _validate_positive(l_sb_erg_s, "l_sb_erg_s")
    h_pc = _validate_positive(scale_height_pc, "scale_height_pc")
    p_ism = _validate_positive(p_ism_cgs, "p_ism_cgs")
    n_h = _validate_positive(n_h_cm3, "n_h_cm3")
    mu = _validate_positive(mu_h, "mu_h")

    rho_0 = mu * M_PROTON_G * n_h
    h_cm = h_pc * PC_CM

    # Compute in log-space to prevent intermediate overflow/underflow across
    # extreme astrophysical parameter regimes while preserving full precision.
    log_d = (
        math.log(l_sb)
        + 0.5 * math.log(rho_0)
        - 1.5 * math.log(p_ism)
        - 2.0 * math.log(h_cm)
    )
    try:
        out = math.exp(log_d)
    except OverflowError as exc:
        raise ValueError(
            "maclow_mccray88_breakout_parameter_d overflowed to a non-finite value"
        ) from exc
    if not math.isfinite(out) or out <= 0.0:
        raise ValueError(
            "maclow_mccray88_breakout_parameter_d produced a non-finite or underflowed value"
        )
    return out


def sn_momentum_per_star_formed_kms(
    p_sn_msun_kms: float = DEFAULT_P_SN_MSUN_KMS,
    *,
    m_per_sn_msun: float = DEFAULT_M_PER_SN_MSUN,
) -> float:
    """Compute the specific supernova feedback momentum per unit stellar mass.

    Evaluates the IMF-averaged radial momentum injected per unit mass of new
    stars formed (Ostriker & Shetty 2011; Kim & Ostriker 2015; Kim, Ostriker &
    Raileanu 2017):

    .. math::

        \\left\\langle \\frac{p_*}{m_*} \\right\\rangle = \\frac{p_{\\mathrm{SN}}}{m_{\\mathrm{SN}}}

    With canonical values :math:`p_{\\mathrm{SN}} = 3 \\times 10^5\\,M_\\odot\\,\\mathrm{km\\,s^{-1}}`
    and :math:`m_{\\mathrm{SN}} = 100\\,M_\\odot`, this yields
    :math:`3000\\,\\mathrm{km\\,s^{-1}}`.

    Parameters
    ----------
    p_sn_msun_kms : float, optional
        Terminal radial momentum per supernova :math:`p_{\\mathrm{SN}}` in
        :math:`M_\\odot\\,\\mathrm{km\\,s^{-1}}` (default ``3.0e5``).
    m_per_sn_msun : float, optional
        Stellar mass formed per core-collapse supernova :math:`m_{\\mathrm{SN}}`
        in :math:`M_\\odot` (default ``100.0``).

    Returns
    -------
    float
        Specific supernova momentum :math:`\\langle p_* / m_* \\rangle` in
        :math:`\\mathrm{km\\,s^{-1}}`.

    Raises
    ------
    ValueError
        If any input is non-positive, non-finite, boolean, or if the result
        overflows.
    """
    p_sn = _validate_positive(p_sn_msun_kms, "p_sn_msun_kms")
    m_sn = _validate_positive(m_per_sn_msun, "m_per_sn_msun")
    out = p_sn / m_sn
    if not math.isfinite(out):
        raise ValueError("sn_momentum_per_star_formed_kms overflowed to a non-finite value")
    return out


def ostriker_shetty11_equilibrium_sigma_sfr(
    p_midplane_k_cm3: float,
    *,
    p_star_over_m_star_kms: float = DEFAULT_P_STAR_OVER_M_STAR_KMS,
) -> float:
    """Compute the Ostriker & Shetty (2011) equilibrium star-formation surface density.

    Evaluates vertical hydrostatic and turbulent momentum-driving equilibrium
    in a self-regulated galactic disk (Ostriker & Shetty 2011, ApJ, 731, 41,
    Eq. 13):

    .. math::

        \\Sigma_{\\mathrm{SFR}} = \\frac{4 P_{\\mathrm{mid}}}{\\langle p_* / m_* \\rangle}

    where :math:`P_{\\mathrm{mid}} = (P_{\\mathrm{mid}} / k_{\\mathrm{B}}) k_{\\mathrm{B}}`
    in :math:`\\mathrm{dyn\\,cm^{-2}}` and :math:`\\langle p_* / m_* \\rangle`
    is converted to :math:`\\mathrm{cm\\,s^{-1}}`, returning
    :math:`\\Sigma_{\\mathrm{SFR}}` in
    :math:`M_\\odot\\,\\mathrm{yr}^{-1}\\,\\mathrm{kpc}^{-2}`.

    Parameters
    ----------
    p_midplane_k_cm3 : float
        Midplane ISM pressure :math:`P_{\\mathrm{mid}} / k_{\\mathrm{B}}` in
        :math:`\\mathrm{K\\,cm^{-3}}` (strictly positive).
    p_star_over_m_star_kms : float, optional
        Specific supernova feedback momentum
        :math:`\\langle p_* / m_* \\rangle` in :math:`\\mathrm{km\\,s^{-1}}`
        (default ``3000.0``).

    Returns
    -------
    float
        Equilibrium star-formation rate surface density
        :math:`\\Sigma_{\\mathrm{SFR}}` in
        :math:`M_\\odot\\,\\mathrm{yr}^{-1}\\,\\mathrm{kpc}^{-2}`.

    Raises
    ------
    ValueError
        If any input is non-positive, non-finite, boolean, or if the result
        overflows.
    """
    p_k_cm3 = _validate_positive(p_midplane_k_cm3, "p_midplane_k_cm3")
    p_over_m_kms = _validate_positive(
        p_star_over_m_star_kms, "p_star_over_m_star_kms"
    )

    p_mid_cgs = p_k_cm3 * K_BOLTZMANN_ERG_K
    p_over_m_cgs = p_over_m_kms * KM_CM
    sigma_sfr_cgs = (4.0 * p_mid_cgs) / p_over_m_cgs
    out = sigma_sfr_cgs * _CGS_SURFACE_DENSITY_RATE_TO_MSUN_YR_KPC2
    if not math.isfinite(out):
        raise ValueError(
            "ostriker_shetty11_equilibrium_sigma_sfr overflowed to a non-finite value"
        )
    return out


def feedback_mass_loading_energy_limit(
    v_out_kms: float,
    *,
    eta_e: float = DEFAULT_ETA_E,
    e_sn_per_msun_erg: float = DEFAULT_E_SN_PER_MSUN_ERG,
) -> float:
    """Compute the energy-conserving maximum galactic wind mass-loading factor.

    Balances the outflow kinetic power :math:`\\frac{1}{2} \\dot{M}_{\\mathrm{out}} v_{\\mathrm{out}}^2`
    against the fraction :math:`\\eta_E` of supernova mechanical energy injected
    per unit star formation (Murray, Quataert & Thompson 2010; Hopkins et al.
    2014; Kim, Ostriker & Raileanu 2017):

    .. math::

        \\eta_{M,\\max} = \\frac{\\dot{M}_{\\mathrm{out}}}{\\mathrm{SFR}}
        = \\frac{2 \\eta_E (E_{\\mathrm{SN}} / M_\\odot)}{M_\\odot v_{\\mathrm{out}}^2}

    which is strictly dimensionless and scales as :math:`v_{\\mathrm{out}}^{-2}`.

    Parameters
    ----------
    v_out_kms : float
        Outflow velocity :math:`v_{\\mathrm{out}}` in :math:`\\mathrm{km\\,s^{-1}}`
        (strictly positive).
    eta_e : float, optional
        Supernova energy-loading efficiency :math:`\\eta_E \\in (0, 1]`
        (default ``0.5``).
    e_sn_per_msun_erg : float, optional
        Supernova mechanical energy injected per solar mass of stars formed in
        :math:`\\mathrm{erg}\\,M_\\odot^{-1}` (default ``1.0e49``, corresponding
        to :math:`10^{51}\\,\\mathrm{erg}` per :math:`100\\,M_\\odot`).

    Returns
    -------
    float
        Dimensionless energy-conserving maximum mass-loading factor
        :math:`\\eta_{M,\\max}`.

    Raises
    ------
    ValueError
        If ``v_out_kms <= 0``, ``eta_e`` is outside ``(0, 1]``,
        ``e_sn_per_msun_erg <= 0``, any argument is non-finite or boolean, or
        the result overflows.
    """
    v_kms = _validate_positive(v_out_kms, "v_out_kms")
    eff = _validate_unit_interval_open_left(eta_e, "eta_e")
    e_per_msun = _validate_positive(e_sn_per_msun_erg, "e_sn_per_msun_erg")

    v_cms = v_kms * KM_CM
    specific_sn_energy_erg_g = e_per_msun / MSUN_G
    out = (2.0 * eff * specific_sn_energy_erg_g) / (v_cms * v_cms)
    if not math.isfinite(out):
        raise ValueError(
            "feedback_mass_loading_energy_limit overflowed to a non-finite value"
        )
    return out


def assess_superbubble_breakout(
    n_sn: float,
    duration_myr: float,
    scale_height_pc: float,
    p_ism_cgs: float,
    n_h_cm3: float,
    *,
    e_sn_erg: float = DEFAULT_E_SN_ERG,
    mu_h: float = DEFAULT_MU_H,
    breakout_threshold_d: float = MACLOW_MCCRAY88_BREAKOUT_THRESHOLD_D,
) -> SuperbubbleBreakoutAssessment:
    """Compute a complete superbubble luminosity and breakout assessment.

    Combines :func:`superbubble_luminosity_erg_s` and
    :func:`maclow_mccray88_breakout_parameter_d` into an immutable
    :class:`SuperbubbleBreakoutAssessment` record.

    Parameters
    ----------
    n_sn : float
        Number of clustered supernovae :math:`N_{\\mathrm{SN}}`.
    duration_myr : float
        Clustered supernova duration :math:`t_{\\mathrm{dur}}` in Myr.
    scale_height_pc : float
        Disk gas scale height :math:`H` in pc.
    p_ism_cgs : float
        Ambient midplane ISM pressure :math:`P_{\\mathrm{ISM}}` in
        :math:`\\mathrm{dyn\\,cm^{-2}}`.
    n_h_cm3 : float
        Midplane hydrogen number density :math:`n_{\\mathrm{H}}` in
        :math:`\\mathrm{cm}^{-3}`.
    e_sn_erg : float, optional
        Mechanical energy per supernova in erg (default ``1.0e51``).
    mu_h : float, optional
        Mean gas mass per hydrogen nucleus in units of :math:`m_p`
        (default ``1.4``).
    breakout_threshold_d : float, optional
        Dimensionless threshold for CGM blowout (default ``100.0``; Mac Low &
        McCray 1988).

    Returns
    -------
    SuperbubbleBreakoutAssessment
        Immutable breakout assessment record.
    """
    n_val = _validate_positive(n_sn, "n_sn")
    t_myr = _validate_positive(duration_myr, "duration_myr")
    h_pc = _validate_positive(scale_height_pc, "scale_height_pc")
    p_ism = _validate_positive(p_ism_cgs, "p_ism_cgs")
    n_h = _validate_positive(n_h_cm3, "n_h_cm3")
    e_sn = _validate_positive(e_sn_erg, "e_sn_erg")
    mu = _validate_positive(mu_h, "mu_h")
    d_thresh = _validate_positive(breakout_threshold_d, "breakout_threshold_d")

    l_sb = superbubble_luminosity_erg_s(n_val, t_myr, e_sn_erg=e_sn)
    d_sb = maclow_mccray88_breakout_parameter_d(
        l_sb, h_pc, p_ism, n_h, mu_h=mu
    )
    return SuperbubbleBreakoutAssessment(
        n_sn=n_val,
        duration_myr=t_myr,
        e_sn_erg=e_sn,
        l_sb_erg_s=l_sb,
        scale_height_pc=h_pc,
        p_ism_cgs=p_ism,
        n_h_cm3=n_h,
        mu_h=mu,
        breakout_parameter_d=d_sb,
        breaks_out=d_sb >= d_thresh,
    )


def stellar_feedback_budget(
    l_bol_erg_s: float,
    p_midplane_k_cm3: float,
    v_out_kms: float,
    *,
    tau_ir: float = 0.0,
    p_sn_msun_kms: float = DEFAULT_P_SN_MSUN_KMS,
    m_per_sn_msun: float = DEFAULT_M_PER_SN_MSUN,
    eta_e: float = DEFAULT_ETA_E,
    e_sn_per_msun_erg: float = DEFAULT_E_SN_PER_MSUN_ERG,
) -> StellarFeedbackBudget:
    """Compute an integrated stellar feedback momentum and mass-loading budget.

    Aggregates radiation-pressure momentum injection, specific supernova
    momentum, Ostriker & Shetty (2011) equilibrium star-formation surface
    density, and energy-conserving wind mass-loading limits into an immutable
    :class:`StellarFeedbackBudget`.

    Parameters
    ----------
    l_bol_erg_s : float
        Bolometric luminosity :math:`L_{\\mathrm{bol}}` in
        :math:`\\mathrm{erg\\,s^{-1}}`.
    p_midplane_k_cm3 : float
        Midplane ISM pressure :math:`P_{\\mathrm{mid}} / k_{\\mathrm{B}}` in
        :math:`\\mathrm{K\\,cm^{-3}}`.
    v_out_kms : float
        Outflow velocity :math:`v_{\\mathrm{out}}` in :math:`\\mathrm{km\\,s^{-1}}`.
    tau_ir : float, optional
        Infrared dust optical depth :math:`\\tau_{\\mathrm{IR}}` (default ``0.0``).
    p_sn_msun_kms : float, optional
        Terminal radial momentum per supernova in
        :math:`M_\\odot\\,\\mathrm{km\\,s^{-1}}` (default ``3.0e5``).
    m_per_sn_msun : float, optional
        Stellar mass formed per core-collapse supernova in :math:`M_\\odot`
        (default ``100.0``).
    eta_e : float, optional
        Supernova energy-loading efficiency :math:`\\eta_E \\in (0, 1]`
        (default ``0.5``).
    e_sn_per_msun_erg : float, optional
        Supernova mechanical energy per solar mass of stars formed in
        :math:`\\mathrm{erg}\\,M_\\odot^{-1}` (default ``1.0e49``).

    Returns
    -------
    StellarFeedbackBudget
        Immutable integrated stellar feedback summary.
    """
    l_bol = _validate_positive(l_bol_erg_s, "l_bol_erg_s")
    p_mid = _validate_positive(p_midplane_k_cm3, "p_midplane_k_cm3")
    v_out = _validate_positive(v_out_kms, "v_out_kms")
    tau = _validate_non_negative(tau_ir, "tau_ir")
    eff = _validate_unit_interval_open_left(eta_e, "eta_e")

    p_dot_rad = direct_radiation_momentum_rate_dyn(l_bol, tau_ir=tau)
    p_over_m = sn_momentum_per_star_formed_kms(
        p_sn_msun_kms, m_per_sn_msun=m_per_sn_msun
    )
    sigma_sfr = ostriker_shetty11_equilibrium_sigma_sfr(
        p_mid, p_star_over_m_star_kms=p_over_m
    )
    eta_m_max = feedback_mass_loading_energy_limit(
        v_out, eta_e=eff, e_sn_per_msun_erg=e_sn_per_msun_erg
    )

    return StellarFeedbackBudget(
        l_bol_erg_s=l_bol,
        tau_ir=tau,
        p_dot_rad_dyn=p_dot_rad,
        p_star_over_m_star_kms=p_over_m,
        p_midplane_k_cm3=p_mid,
        equilibrium_sigma_sfr_msun_yr_kpc2=sigma_sfr,
        v_out_kms=v_out,
        eta_e=eff,
        mass_loading_energy_limit=eta_m_max,
    )
