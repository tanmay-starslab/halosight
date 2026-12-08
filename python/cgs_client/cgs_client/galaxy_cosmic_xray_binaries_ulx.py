"""Pure-Python ultraluminous X-ray source (ULX) super-Eddington accretion models.

Zero-dependency, offline utilities implementing canonical super-Eddington slim
accretion disk radiative scaling, King (2009) geometric funnel beaming,
Shakura-Sunyaev / Poutanen et al. (2007) disk spherization radius, Kaaret,
Feng & Roberts (2017) ULX/HLX luminosity classification, and isotropic
Eddington-limited intermediate-mass black hole (IMBH) lower mass bounds:

- Shakura & Sunyaev (1973) and Poutanen et al. (2007) super-Eddington slim-disk
  true radiative output :math:`L_{\\mathrm{true}} / L_{\\mathrm{Edd}} = \\dot{m}`
  for :math:`0 < \\dot{m} \\le 1` and :math:`1 + a \\ln \\dot{m}` for
  :math:`\\dot{m} > 1`.
- King (2009, Eq. 8) geometric funnel beaming factor
  :math:`b(\\dot{m}) = 1` for :math:`\\dot{m} \\le \\dot{m}_{\\mathrm{crit}}`
  and :math:`b(\\dot{m}) = (\\dot{m}_{\\mathrm{crit}} / \\dot{m})^2` for
  :math:`\\dot{m} > \\dot{m}_{\\mathrm{crit}}` (default
  :math:`\\dot{m}_{\\mathrm{crit}} = 8.5`, with :math:`8.5^2 = 72.25 \\approx 73`).
- Apparent isotropic-equivalent ULX luminosity
  :math:`L_{\\mathrm{app}} = L_{\\mathrm{true}} / b(\\dot{m})`, demonstrating how
  super-Eddington stellar-mass black holes (:math:`\\sim 10\\,M_\\odot`) and
  neutron stars (:math:`\\sim 1.4\\,M_\\odot`) achieve
  :math:`L_{\\mathrm{app}} \\gtrsim 10^{39}\\text{--}10^{41}\\,\\mathrm{erg\\,s^{-1}}`.
- Disk spherization radius
  :math:`R_{\\mathrm{sph}} / r_g = \\max(r_{\\mathrm{in}}, \\tfrac{27}{4}\\dot{m})`
  where local disk radiation pressure equals vertical gravity and outflows
  launch (Shakura & Sunyaev 1973; Poutanen et al. 2007).
- Kaaret, Feng & Roberts (2017) luminosity regime classification
  (``"normal_xrb"``, ``"ulx"``, ``"hlx_hyperluminous"``) and minimum isotropic
  Eddington black-hole mass :math:`M_{\\min} = L_X / L_{\\mathrm{Edd}}(1\\,M_\\odot)`.

All physical constants follow CODATA 2018 / SI 2019 exact CGS values and
IAU 2015 Resolution B3 astronomical definitions, consistent with
``cgs_client.agn_accretion_physics`` and ``cgs_client.units``.

References
----------
- Shakura, N. I., & Sunyaev, R. A. (1973), A&A, 24, 337 (supercritical
  accretion disks, spherization radius, and logarithmic luminosity scaling).
- King, A. R., Davies, M. B., Ward, M. J., Fabbiano, G., & Elvis, M. (2001),
  ApJ, 552, L109 (geometrically beamed stellar-mass X-ray binaries as ULXs).
- Poutanen, J., Lipunova, G., Fabrika, S., Butkevich, A. G., & Abolmasov, P.
  (2007), MNRAS, 377, 1187 (supercritically accreting stellar-mass black holes
  as ULXs: slim-disk luminosity and spherization radius).
- King, A. R. (2009), MNRAS, 393, L41, Eq. 8 (masses, beaming, and Eddington
  ratios in ultraluminous X-ray sources; :math:`b \\simeq 73 / \\dot{m}^2`).
- Kaaret, P., Feng, H., & Roberts, T. P. (2017), ARA&A, 55, 303 (ultraluminous
  X-ray sources review: luminosity regimes, beaming, and compact accretors).
"""

from __future__ import annotations

from dataclasses import dataclass
import math
from typing import Any

__all__ = [
    "C_CM_S",
    "DEFAULT_DISK_R_IN_RG",
    "DEFAULT_KING09_MDOT_CRIT",
    "DEFAULT_MU_E",
    "DEFAULT_SLIM_DISK_COEFF_A",
    "GM_SUN_CGS",
    "G_CGS",
    "HLX_LUMINOSITY_THRESHOLD_ERG_S",
    "L_EDD_HYDROGEN_PER_MSUN_ERG_S",
    "MP_G",
    "SIGMA_T_CM2",
    "SPHERIZATION_COEFF",
    "ULX_LUMINOSITY_THRESHOLD_ERG_S",
    "ULXAccretionState",
    "ULXParameters",
    "classify_ulx_regime",
    "eddington_luminosity_erg_s",
    "gravitational_radius_cm",
    "imbh_min_mass_eddington_msun",
    "king09_beaming_factor",
    "slim_disk_eddington_luminosity_ratio",
    "spherization_radius_rg",
    "ulx_accretion_state",
    "ulx_apparent_luminosity_erg_s",
]

#: Exact speed of light in vacuum [cm s^-1] (SI 2019 / CODATA 2018).
C_CM_S: float = 2.997_924_58e10

#: Newtonian gravitational constant [cm^3 g^-1 s^-2] (CODATA 2018).
G_CGS: float = 6.674_30e-8

#: Nominal solar mass parameter (GM)_sun^N [cm^3 s^-2] (IAU 2015 Resolution B3).
GM_SUN_CGS: float = 1.327_124_4e26

#: Proton mass [g] (CODATA 2018).
MP_G: float = 1.672_621_923_69e-24

#: Thomson scattering cross section [cm^2] (CODATA 2018).
SIGMA_T_CM2: float = 6.652_458_732_1e-25

#: Pure-hydrogen (:math:`\mu_e = 1`) Eddington luminosity per solar mass
#: :math:`4\pi (GM)_\odot m_p c / \sigma_T` in :math:`\mathrm{erg\,s^{-1}\,M_\odot^{-1}}`.
L_EDD_HYDROGEN_PER_MSUN_ERG_S: float = 4.0 * math.pi * GM_SUN_CGS * MP_G * C_CM_S / SIGMA_T_CM2

#: Mean molecular weight per free electron for fully ionized solar-metallicity gas.
DEFAULT_MU_E: float = 1.17

#: Default slim-disk logarithmic luminosity coefficient :math:`a`
#: (Shakura & Sunyaev 1973; Poutanen et al. 2007).
DEFAULT_SLIM_DISK_COEFF_A: float = 0.6

#: Default King (2009, Eq. 8) critical Eddington accretion ratio
#: :math:`\dot{m}_{\mathrm{crit}} = 8.5` (:math:`8.5^2 = 72.25 \approx 73`).
DEFAULT_KING09_MDOT_CRIT: float = 8.5

#: Default inner disk edge in gravitational radii (Schwarzschild ISCO = 6 r_g).
DEFAULT_DISK_R_IN_RG: float = 6.0

#: Shakura & Sunyaev (1973) / Poutanen et al. (2007) spherization radius
#: proportionality constant :math:`R_{\mathrm{sph}} / r_g = \frac{27}{4} \dot{m}`.
SPHERIZATION_COEFF: float = 27.0 / 4.0

#: Lower X-ray luminosity threshold for ULXs [erg s^-1]
#: (Kaaret, Feng & Roberts 2017).
ULX_LUMINOSITY_THRESHOLD_ERG_S: float = 1.0e39

#: Lower X-ray luminosity threshold for hyperluminous X-ray sources (HLXs)
#: [erg s^-1] (Kaaret, Feng & Roberts 2017).
HLX_LUMINOSITY_THRESHOLD_ERG_S: float = 1.0e41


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
        raise ValueError(f"{name} must be > 0, got {out!r}")
    return out


def gravitational_radius_cm(m_compact_msun: float) -> float:
    """Compute the gravitational radius :math:`r_g = G M / c^2` in centimeters.

    Parameters
    ----------
    m_compact_msun:
        Compact-object mass :math:`M` in solar masses (:math:`M > 0`).

    Returns
    -------
    float
        Gravitational radius :math:`r_g` in :math:`\\mathrm{cm}`.
    """
    mass = _validate_positive(m_compact_msun, "m_compact_msun")
    return mass * GM_SUN_CGS / (C_CM_S * C_CM_S)


def eddington_luminosity_erg_s(
    m_compact_msun: float,
    *,
    mu_e: float = DEFAULT_MU_E,
) -> float:
    """Compute the classical Eddington luminosity :math:`L_{\\mathrm{Edd}}`.

    .. math::
        L_{\\mathrm{Edd}}(M, \\mu_e) = \\frac{4 \\pi G M \\mu_e m_p c}{\\sigma_T}

    Parameters
    ----------
    m_compact_msun:
        Compact-object mass :math:`M` in solar masses (:math:`M > 0`).
    mu_e:
        Mean molecular weight per free electron (:math:`\\mu_e > 0`;
        default ``1.17`` for fully ionized solar-metallicity gas, or ``1.0``
        for pure hydrogen).

    Returns
    -------
    float
        Eddington luminosity :math:`L_{\\mathrm{Edd}}` in
        :math:`\\mathrm{erg\\,s^{-1}}`.
    """
    mass = _validate_positive(m_compact_msun, "m_compact_msun")
    mu_e_val = _validate_positive(mu_e, "mu_e")
    return mass * mu_e_val * L_EDD_HYDROGEN_PER_MSUN_ERG_S


def slim_disk_eddington_luminosity_ratio(
    mdot_over_mdot_edd: float,
    *,
    coeff_a: float = DEFAULT_SLIM_DISK_COEFF_A,
) -> float:
    """Compute the Shakura-Sunyaev / Poutanen et al. slim-disk luminosity ratio.

    Implements the canonical super-Eddington slim-disk true radiative output
    relative to the Eddington luminosity (Shakura & Sunyaev 1973; Poutanen
    et al. 2007):

    .. math::
        \\frac{L_{\\mathrm{true}}}{L_{\\mathrm{Edd}}} =
        \\begin{cases}
            \\dot{m}, & 0 < \\dot{m} \\le 1, \\\\
            1 + a \\ln \\dot{m}, & \\dot{m} > 1.
        \\end{cases}

    The prescription is continuous at :math:`\\dot{m} = 1` (where
    :math:`L_{\\mathrm{true}} / L_{\\mathrm{Edd}} = 1`) and strictly
    monotonically increasing for all :math:`\\dot{m} > 0` and :math:`a > 0`.

    Parameters
    ----------
    mdot_over_mdot_edd:
        Dimensionless Eddington-normalized mass accretion rate
        :math:`\\dot{m} = \\dot{M} / \\dot{M}_{\\mathrm{Edd}} > 0`.
    coeff_a:
        Logarithmic advection/outflow suppression coefficient :math:`a > 0`
        (default ``0.6`` per Poutanen et al. 2007).

    Returns
    -------
    float
        True radiative luminosity ratio
        :math:`L_{\\mathrm{true}} / L_{\\mathrm{Edd}}`.
    """
    mdot = _validate_positive(mdot_over_mdot_edd, "mdot_over_mdot_edd")
    a_val = _validate_positive(coeff_a, "coeff_a")
    if mdot <= 1.0:
        return mdot
    return 1.0 + a_val * math.log(mdot)


def king09_beaming_factor(
    mdot_over_mdot_edd: float,
    *,
    mdot_crit: float = DEFAULT_KING09_MDOT_CRIT,
) -> float:
    """Compute the King (2009) super-Eddington geometric beaming factor.

    Implements King (2009, MNRAS, 393, L41, Eq. 8), where geometrically thick
    supercritical outflows collimate radiation into a solid angle fraction
    :math:`b = \\Omega / (4\\pi) \\in (0, 1]`:

    .. math::
        b(\\dot{m}) =
        \\begin{cases}
            1, & 0 < \\dot{m} \\le \\dot{m}_{\\mathrm{crit}}, \\\\
            \\left(\\frac{\\dot{m}_{\\mathrm{crit}}}{\\dot{m}}\\right)^2,
            & \\dot{m} > \\dot{m}_{\\mathrm{crit}}.
        \\end{cases}

    With the canonical :math:`\\dot{m}_{\\mathrm{crit}} = 8.5`,
    :math:`\\dot{m}_{\\mathrm{crit}}^2 = 72.25 \\approx 73`, matching King (2009)
    while maintaining exact continuity at :math:`\\dot{m} = 8.5`.

    Parameters
    ----------
    mdot_over_mdot_edd:
        Dimensionless Eddington-normalized mass accretion rate
        :math:`\\dot{m} = \\dot{M} / \\dot{M}_{\\mathrm{Edd}} > 0`.
    mdot_crit:
        Critical accretion rate ratio :math:`\\dot{m}_{\\mathrm{crit}} > 0`
        above which geometric beaming sets in (default ``8.5``).

    Returns
    -------
    float
        Geometric beaming factor :math:`b \\in (0, 1]`.
    """
    mdot = _validate_positive(mdot_over_mdot_edd, "mdot_over_mdot_edd")
    crit = _validate_positive(mdot_crit, "mdot_crit")
    if mdot <= crit:
        return 1.0
    ratio = crit / mdot
    return ratio * ratio


def ulx_apparent_luminosity_erg_s(
    m_compact_msun: float,
    mdot_over_mdot_edd: float,
    *,
    coeff_a: float = DEFAULT_SLIM_DISK_COEFF_A,
    mdot_crit: float = DEFAULT_KING09_MDOT_CRIT,
    mu_e: float = DEFAULT_MU_E,
) -> float:
    """Compute the apparent isotropic-equivalent ULX luminosity.

    Combines the Eddington luminosity, the Shakura-Sunyaev / Poutanen et al.
    (2007) slim-disk true radiative output, and King (2009) geometric funnel
    beaming (King et al. 2001; King 2009; Kaaret, Feng & Roberts 2017):

    .. math::
        L_{\\mathrm{app}} = \\frac{L_{\\mathrm{true}}}{b(\\dot{m})}
        = L_{\\mathrm{Edd}}(M, \\mu_e) \\,
        \\frac{L_{\\mathrm{true}} / L_{\\mathrm{Edd}}}{b(\\dot{m})}.

    For a face-on observer looking down the outflow funnel, strong beaming
    (:math:`b \\ll 1`) enables stellar-mass black holes
    (:math:`M \\sim 10\\,M_\\odot`) and neutron stars
    (:math:`M \\sim 1.4\\,M_\\odot`) accreting at :math:`\\dot{m} \\sim 30`
    to exhibit apparent luminosities
    :math:`L_{\\mathrm{app}} \\gtrsim 10^{40}\\,\\mathrm{erg\\,s^{-1}}`.

    Parameters
    ----------
    m_compact_msun:
        Compact-object mass :math:`M` in solar masses (:math:`M > 0`).
    mdot_over_mdot_edd:
        Dimensionless Eddington-normalized mass accretion rate
        :math:`\\dot{m} > 0`.
    coeff_a:
        Slim-disk logarithmic luminosity coefficient :math:`a > 0`
        (default ``0.6``).
    mdot_crit:
        King (2009) critical beaming accretion ratio
        :math:`\\dot{m}_{\\mathrm{crit}} > 0` (default ``8.5``).
    mu_e:
        Mean molecular weight per free electron (:math:`\\mu_e > 0`,
        default ``1.17``).

    Returns
    -------
    float
        Apparent isotropic-equivalent luminosity :math:`L_{\\mathrm{app}}`
        in :math:`\\mathrm{erg\\,s^{-1}}`.
    """
    l_edd = eddington_luminosity_erg_s(m_compact_msun, mu_e=mu_e)
    l_ratio = slim_disk_eddington_luminosity_ratio(
        mdot_over_mdot_edd,
        coeff_a=coeff_a,
    )
    b_factor = king09_beaming_factor(
        mdot_over_mdot_edd,
        mdot_crit=mdot_crit,
    )
    return l_edd * (l_ratio / b_factor)


def spherization_radius_rg(
    mdot_over_mdot_edd: float,
    *,
    r_in_rg: float = DEFAULT_DISK_R_IN_RG,
) -> float:
    """Compute the super-Eddington disk spherization radius in units of :math:`r_g`.

    Inside the spherization radius, local radiation pressure balances vertical
    gravity, the disk thickens to :math:`H / R \\sim 1`, and radiation-driven
    winds are launched (Shakura & Sunyaev 1973; Poutanen et al. 2007):

    .. math::
        \\frac{R_{\\mathrm{sph}}}{r_g} =
        \\max\\left(r_{\\mathrm{in}}, \\frac{27}{4} \\dot{m}\\right).

    Parameters
    ----------
    mdot_over_mdot_edd:
        Dimensionless Eddington-normalized mass accretion rate
        :math:`\\dot{m} > 0`.
    r_in_rg:
        Inner disk edge radius in gravitational radii :math:`r_{\\mathrm{in}} > 0`
        (default ``6.0``, the Schwarzschild ISCO).

    Returns
    -------
    float
        Spherization radius :math:`R_{\\mathrm{sph}} / r_g` in gravitational
        radii.
    """
    mdot = _validate_positive(mdot_over_mdot_edd, "mdot_over_mdot_edd")
    r_in = _validate_positive(r_in_rg, "r_in_rg")
    return max(r_in, SPHERIZATION_COEFF * mdot)


def classify_ulx_regime(l_x_erg_s: float) -> str:
    """Classify an off-nuclear X-ray source luminosity regime.

    Follows Kaaret, Feng & Roberts (2017, ARA&A, 55, 303):

    - ``"normal_xrb"``: :math:`L_X < 10^{39}\\,\\mathrm{erg\\,s^{-1}}`
    - ``"ulx"``: :math:`10^{39} \\le L_X < 10^{41}\\,\\mathrm{erg\\,s^{-1}}`
    - ``"hlx_hyperluminous"``: :math:`L_X \\ge 10^{41}\\,\\mathrm{erg\\,s^{-1}}`

    Parameters
    ----------
    l_x_erg_s:
        Observed or apparent X-ray luminosity :math:`L_X` in
        :math:`\\mathrm{erg\\,s^{-1}}` (:math:`L_X > 0`).

    Returns
    -------
    str
        One of ``"normal_xrb"``, ``"ulx"``, or ``"hlx_hyperluminous"``.
    """
    lx = _validate_positive(l_x_erg_s, "l_x_erg_s")
    if lx < ULX_LUMINOSITY_THRESHOLD_ERG_S:
        return "normal_xrb"
    if lx < HLX_LUMINOSITY_THRESHOLD_ERG_S:
        return "ulx"
    return "hlx_hyperluminous"


def imbh_min_mass_eddington_msun(
    l_x_erg_s: float,
    *,
    mu_e: float = DEFAULT_MU_E,
) -> float:
    """Compute the minimum isotropic Eddington-limited black-hole mass.

    If an observed X-ray luminosity :math:`L_X` is produced isotropically
    (:math:`b = 1`) at or below the Eddington limit
    (:math:`L_X \\le L_{\\mathrm{Edd}}(M)`), the compact object must have mass
    at least:

    .. math::
        M_{\\min} = \\frac{L_X}{L_{\\mathrm{Edd}}(1\\,M_\\odot, \\mu_e)}.

    Parameters
    ----------
    l_x_erg_s:
        X-ray luminosity :math:`L_X` in :math:`\\mathrm{erg\\,s^{-1}}`
        (:math:`L_X > 0`).
    mu_e:
        Mean molecular weight per free electron (:math:`\\mu_e > 0`,
        default ``1.17``).

    Returns
    -------
    float
        Minimum Eddington-limited black-hole mass :math:`M_{\\min}` in
        :math:`M_\\odot`.
    """
    lx = _validate_positive(l_x_erg_s, "l_x_erg_s")
    l_edd_1msun = eddington_luminosity_erg_s(1.0, mu_e=mu_e)
    return lx / l_edd_1msun


@dataclass(frozen=True)
class ULXParameters:
    """Validated input parameters for a super-Eddington ULX accretion model.

    Attributes
    ----------
    m_compact_msun:
        Compact-object mass :math:`M` in :math:`M_\\odot` (:math:`> 0`).
    mdot_over_mdot_edd:
        Eddington-normalized mass accretion rate :math:`\\dot{m}` (:math:`> 0`).
    coeff_a:
        Slim-disk logarithmic luminosity coefficient :math:`a` (:math:`> 0`,
        default ``0.6``).
    mdot_crit:
        King (2009) critical beaming accretion ratio
        :math:`\\dot{m}_{\\mathrm{crit}}` (:math:`> 0`, default ``8.5``).
    r_in_rg:
        Inner disk edge in gravitational radii :math:`r_{\\mathrm{in}}`
        (:math:`> 0`, default ``6.0``).
    mu_e:
        Mean molecular weight per free electron :math:`\\mu_e` (:math:`> 0`,
        default ``1.17``).
    """

    m_compact_msun: float
    mdot_over_mdot_edd: float
    coeff_a: float = DEFAULT_SLIM_DISK_COEFF_A
    mdot_crit: float = DEFAULT_KING09_MDOT_CRIT
    r_in_rg: float = DEFAULT_DISK_R_IN_RG
    mu_e: float = DEFAULT_MU_E

    def __post_init__(self) -> None:
        object.__setattr__(
            self,
            "m_compact_msun",
            _validate_positive(self.m_compact_msun, "m_compact_msun"),
        )
        object.__setattr__(
            self,
            "mdot_over_mdot_edd",
            _validate_positive(self.mdot_over_mdot_edd, "mdot_over_mdot_edd"),
        )
        object.__setattr__(
            self,
            "coeff_a",
            _validate_positive(self.coeff_a, "coeff_a"),
        )
        object.__setattr__(
            self,
            "mdot_crit",
            _validate_positive(self.mdot_crit, "mdot_crit"),
        )
        object.__setattr__(
            self,
            "r_in_rg",
            _validate_positive(self.r_in_rg, "r_in_rg"),
        )
        object.__setattr__(
            self,
            "mu_e",
            _validate_positive(self.mu_e, "mu_e"),
        )


@dataclass(frozen=True)
class ULXAccretionState:
    """Evaluated super-Eddington slim-disk and beaming state for a ULX.

    Attributes
    ----------
    m_compact_msun:
        Compact-object mass :math:`M` in :math:`M_\\odot`.
    mdot_over_mdot_edd:
        Eddington-normalized mass accretion rate :math:`\\dot{m}`.
    eddington_luminosity_erg_s:
        Eddington luminosity :math:`L_{\\mathrm{Edd}}(M, \\mu_e)` in
        :math:`\\mathrm{erg\\,s^{-1}}`.
    true_luminosity_ratio:
        Slim-disk true radiative output ratio
        :math:`L_{\\mathrm{true}} / L_{\\mathrm{Edd}}`.
    true_luminosity_erg_s:
        True bolometric radiative luminosity :math:`L_{\\mathrm{true}}` in
        :math:`\\mathrm{erg\\,s^{-1}}`.
    beaming_factor:
        King (2009) geometric beaming factor :math:`b(\\dot{m}) \\in (0, 1]`.
    apparent_luminosity_erg_s:
        Apparent isotropic-equivalent luminosity
        :math:`L_{\\mathrm{app}} = L_{\\mathrm{true}} / b` in
        :math:`\\mathrm{erg\\,s^{-1}}`.
    spherization_radius_rg:
        Spherization radius :math:`R_{\\mathrm{sph}} / r_g` in gravitational
        radii.
    spherization_radius_cm:
        Physical spherization radius :math:`R_{\\mathrm{sph}}` in
        :math:`\\mathrm{cm}`.
    imbh_min_mass_msun:
        Minimum isotropic Eddington-limited black-hole mass inferred from
        :math:`L_{\\mathrm{app}}`, in :math:`M_\\odot`.
    regime:
        Kaaret, Feng & Roberts (2017) luminosity classification of
        :math:`L_{\\mathrm{app}}`.
    """

    m_compact_msun: float
    mdot_over_mdot_edd: float
    eddington_luminosity_erg_s: float
    true_luminosity_ratio: float
    true_luminosity_erg_s: float
    beaming_factor: float
    apparent_luminosity_erg_s: float
    spherization_radius_rg: float
    spherization_radius_cm: float
    imbh_min_mass_msun: float
    regime: str


def ulx_accretion_state(params: ULXParameters) -> ULXAccretionState:
    """Evaluate the full super-Eddington slim-disk and beaming state.

    Parameters
    ----------
    params:
        Validated :class:`ULXParameters` instance.

    Returns
    -------
    ULXAccretionState
        Frozen summary containing Eddington, true, and apparent luminosities,
        beaming factor, spherization radius, implied isotropic IMBH lower mass
        bound, and ULX luminosity classification.
    """
    if not isinstance(params, ULXParameters):
        raise ValueError(f"params must be a ULXParameters instance, got {type(params).__name__}")

    l_edd = eddington_luminosity_erg_s(params.m_compact_msun, mu_e=params.mu_e)
    l_ratio = slim_disk_eddington_luminosity_ratio(
        params.mdot_over_mdot_edd,
        coeff_a=params.coeff_a,
    )
    l_true = l_edd * l_ratio
    b_factor = king09_beaming_factor(
        params.mdot_over_mdot_edd,
        mdot_crit=params.mdot_crit,
    )
    l_app = l_true / b_factor
    r_sph_rg = spherization_radius_rg(
        params.mdot_over_mdot_edd,
        r_in_rg=params.r_in_rg,
    )
    r_sph_cm = r_sph_rg * gravitational_radius_cm(params.m_compact_msun)
    m_imbh_min = imbh_min_mass_eddington_msun(l_app, mu_e=params.mu_e)
    regime = classify_ulx_regime(l_app)

    return ULXAccretionState(
        m_compact_msun=params.m_compact_msun,
        mdot_over_mdot_edd=params.mdot_over_mdot_edd,
        eddington_luminosity_erg_s=l_edd,
        true_luminosity_ratio=l_ratio,
        true_luminosity_erg_s=l_true,
        beaming_factor=b_factor,
        apparent_luminosity_erg_s=l_app,
        spherization_radius_rg=r_sph_rg,
        spherization_radius_cm=r_sph_cm,
        imbh_min_mass_msun=m_imbh_min,
        regime=regime,
    )
