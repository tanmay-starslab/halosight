"""Pure-Python high-z violent disk instability, two-component Toomre Q, and clump migration.

Zero-dependency, offline utilities for evaluating gravitational stability of
multi-component (stars + gas) galactic disks and the properties of giant
star-forming clumps formed via violent disk instability (VDI), without
requiring ``astropy`` or ``scipy``.

Implements:

- Single-component gas and stellar Toomre :math:`Q` stability parameters
  (Toomre 1964).
- Two-component Wang & Silk (1994) harmonic-sum stability parameter
  :math:`Q_{\\mathrm{WS}} = (Q_\\star^{-1} + Q_{\\mathrm{gas}}^{-1})^{-1}`.
- Two-component Romeo & Wiegert (2011) velocity-dispersion-weighted stability
  parameter :math:`Q_{\\mathrm{RW}}`.
- Maximum unstable Toomre wavelength :math:`\\lambda_T`, characteristic clump
  radius :math:`R_T = \\lambda_T / 4`, and Toomre giant-clump mass
  :math:`M_T = \\Sigma (\\lambda_T / 2)^2` (Toomre 1964; Dekel, Sari & Ceverino
  2009; Genzel et al. 2011).
- Dekel, Sari & Ceverino (2009) giant-clump mass fraction
  :math:`M_{\\mathrm{clump}} / M_{\\mathrm{disk}} \\approx \\delta_d^2 / 16`
  and inward migration timescale
  :math:`t_{\\mathrm{mig}} \\approx 2.1\\,Q^2\\,\\delta_d^{-2}\\,t_{\\mathrm{orb}}`.

All physical constants follow CODATA 2018 / SI 2019 exact CGS values and
IAU 2012/2015 astronomical definitions.

References
----------
- Toomre, A. (1964), ApJ, 139, 1217 (local axisymmetric gravitational
  instability criterion :math:`Q` for gaseous and collisionless stellar disks
  and maximum unstable wavelength :math:`\\lambda_T = 4\\pi^2 G\\Sigma / \\kappa^2`).
- Wang, B., & Silk, J. (1994), ApJ, 427, 759 (two-component star+gas disk
  stability approximation :math:`Q_{\\mathrm{WS}}^{-1} = Q_\\star^{-1} + Q_g^{-1}`).
- Dekel, A., Sari, R., & Ceverino, D. (2009), ApJ, 703, 785 (violent disk
  instability in high-redshift gas-rich disks, clump mass fraction Eq. 7,
  and inward migration timescale Eq. 19).
- Romeo, A. B., & Wiegert, J. (2011), MNRAS, 416, 1191 (exact weight-corrected
  two-component thin-disk stability parameter :math:`Q_{\\mathrm{RW}}`, Eq. 9).
- Genzel, R., et al. (2011), ApJ, 733, 101 (giant star-forming clumps and
  Toomre stability in :math:`z \\sim 2` star-forming disks).
"""

from __future__ import annotations

import math
from dataclasses import dataclass
from typing import Any

__all__ = [
    "AU_CM",
    "DEKEL09_CLUMP_MASS_COEFF",
    "DEKEL09_MIGRATION_COEFF",
    "G_CGS",
    "G_KPC_KMS2_MSUN",
    "GM_SUN_CGS",
    "GYR_S",
    "JULIAN_YEAR_S",
    "KM_CM",
    "KPC_CM",
    "MSUN_G",
    "PC_CM",
    "TOOMRE_STELLAR_COEFF",
    "DiskInstabilitySummary",
    "TwoComponentStabilitySummary",
    "dekel09_clump_mass_fraction",
    "dekel09_clump_migration_time_gyr",
    "evaluate_disk_instability",
    "evaluate_two_component_stability",
    "romeo_wiegert11_two_component_q",
    "romeo_wiegert11_weight",
    "toomre_clump_mass_msun",
    "toomre_clump_radius_kpc",
    "toomre_q_gas",
    "toomre_q_stars",
    "toomre_wavelength_kpc",
    "wang_silk94_two_component_q",
]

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

#: Exact Julian year [s] (365.25 * 86400 s, IAU).
JULIAN_YEAR_S: float = 31_557_600.0

#: Gigayear [s] (10^9 Julian years).
GYR_S: float = 1.0e9 * JULIAN_YEAR_S

#: Gravitational constant in astrophysical units [kpc (km s^-1)^2 M_sun^-1].
G_KPC_KMS2_MSUN: float = GM_SUN_CGS / (KPC_CM * KM_CM * KM_CM)

#: Dimensionless coefficient for a collisionless stellar disk (Toomre 1964, Eq. 66).
TOOMRE_STELLAR_COEFF: float = 3.36

#: Prefactor in Dekel, Sari & Ceverino (2009, Eq. 19) clump migration timescale.
DEKEL09_MIGRATION_COEFF: float = 2.1

#: Prefactor in Dekel, Sari & Ceverino (2009, Eq. 7) clump-to-disk mass fraction.
DEKEL09_CLUMP_MASS_COEFF: float = 1.0 / 16.0

_PC2_PER_KPC2: float = 1.0e6


@dataclass(frozen=True)
class TwoComponentStabilitySummary:
    """Two-component star + gas disk gravitational stability diagnostic summary.

    Attributes
    ----------
    q_stars : float
        Single-component stellar Toomre parameter :math:`Q_\\star`.
    q_gas : float
        Single-component gaseous Toomre parameter :math:`Q_{\\mathrm{gas}}`.
    sigma_stars_kms : float
        Stellar radial velocity dispersion :math:`\\sigma_\\star` in
        :math:`\\mathrm{km\\,s^{-1}}`.
    sigma_gas_kms : float
        Gas turbulent velocity dispersion / sound speed :math:`\\sigma_g` in
        :math:`\\mathrm{km\\,s^{-1}}`.
    weight_w : float
        Romeo & Wiegert (2011) velocity-dispersion weight factor
        :math:`W = 2\\sigma_\\star\\sigma_g / (\\sigma_\\star^2 + \\sigma_g^2) \\in (0, 1]`.
    q_wang_silk : float
        Wang & Silk (1994) two-component stability parameter :math:`Q_{\\mathrm{WS}}`.
    q_romeo_wiegert : float
        Romeo & Wiegert (2011) weight-corrected stability parameter
        :math:`Q_{\\mathrm{RW}}`.
    is_unstable : bool
        ``True`` if :math:`Q_{\\mathrm{RW}} < 1`, indicating local axisymmetric
        gravitational instability.
    dominant_component : str
        Less stable component driving the instability: ``"gas"`` if
        :math:`Q_{\\mathrm{gas}} < Q_\\star`, ``"stars"`` if
        :math:`Q_\\star < Q_{\\mathrm{gas}}`, or ``"equal"`` if tied.
    """

    q_stars: float
    q_gas: float
    sigma_stars_kms: float
    sigma_gas_kms: float
    weight_w: float
    q_wang_silk: float
    q_romeo_wiegert: float
    is_unstable: bool
    dominant_component: str


@dataclass(frozen=True)
class DiskInstabilitySummary:
    """Combined violent disk instability, giant-clump, and migration summary.

    Attributes
    ----------
    q_wang_silk : float
        Wang & Silk (1994) two-component stability parameter :math:`Q_{\\mathrm{WS}}`.
    q_romeo_wiegert : float
        Romeo & Wiegert (2011) two-component stability parameter :math:`Q_{\\mathrm{RW}}`.
    weight_w : float
        Romeo & Wiegert (2011) velocity-dispersion weight :math:`W \\in (0, 1]`.
    toomre_wavelength_kpc : float
        Maximum unstable Toomre wavelength :math:`\\lambda_T` in :math:`\\mathrm{kpc}`.
    clump_radius_kpc : float
        Characteristic Toomre clump radius :math:`R_T = \\lambda_T / 4` in
        :math:`\\mathrm{kpc}`.
    clump_mass_msun : float
        Characteristic giant-clump mass :math:`M_T = \\Sigma (\\lambda_T / 2)^2` in
        :math:`M_\\odot`.
    clump_mass_fraction : float
        Dekel et al. (2009) clump-to-disk mass ratio
        :math:`M_{\\mathrm{clump}} / M_{\\mathrm{disk}} = \\delta_d^2 / 16`.
    migration_time_gyr : float
        Dekel et al. (2009) inward clump migration timescale :math:`t_{\\mathrm{mig}}`
        in :math:`\\mathrm{Gyr}`, evaluated at :math:`Q = Q_{\\mathrm{RW}}`.
    is_unstable : bool
        ``True`` if :math:`Q_{\\mathrm{RW}} < 1`.
    """

    q_wang_silk: float
    q_romeo_wiegert: float
    weight_w: float
    toomre_wavelength_kpc: float
    clump_radius_kpc: float
    clump_mass_msun: float
    clump_mass_fraction: float
    migration_time_gyr: float
    is_unstable: bool


def _is_bool_like(value: Any) -> bool:
    return isinstance(value, bool) or type(value).__name__ == "bool_"


def _require_finite_float(value: Any, name: str) -> float:
    if _is_bool_like(value) or not isinstance(value, (int, float)):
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


def _validate_disk_fraction(value: float, name: str = "delta_disk_fraction") -> float:
    out = _require_finite_float(value, name)
    if out <= 0.0 or out > 1.0:
        raise ValueError(f"{name} must lie in (0, 1], got {value!r}")
    return out


def toomre_q_gas(
    sound_speed_kms: float,
    epicyclic_kappa_kms_kpc: float,
    sigma_gas_msun_pc2: float,
) -> float:
    """Compute the single-component gaseous Toomre stability parameter :math:`Q_{\\mathrm{gas}}`.

    Evaluates the thin-disk axisymmetric stability parameter for a collisional
    fluid disk (Toomre 1964):

    .. math::
        Q_{\\mathrm{gas}} = \\frac{\\kappa\\,c_s}{\\pi\\,G\\,\\Sigma_{\\mathrm{gas}}}

    where :math:`c_s` is the effective sound speed or turbulent velocity
    dispersion, :math:`\\kappa` is the epicyclic frequency, and
    :math:`\\Sigma_{\\mathrm{gas}}` is the gas mass surface density.

    Parameters
    ----------
    sound_speed_kms : float
        Gas sound speed or 1D turbulent velocity dispersion :math:`c_s` in
        :math:`\\mathrm{km\\,s^{-1}}` (:math:`> 0`).
    epicyclic_kappa_kms_kpc : float
        Epicyclic frequency :math:`\\kappa` in
        :math:`\\mathrm{km\\,s^{-1}\\,kpc^{-1}}` (:math:`> 0`).
    sigma_gas_msun_pc2 : float
        Gas mass surface density :math:`\\Sigma_{\\mathrm{gas}}` in
        :math:`M_\\odot\\,\\mathrm{pc}^{-2}` (:math:`> 0`).

    Returns
    -------
    float
        Dimensionless gaseous Toomre parameter :math:`Q_{\\mathrm{gas}}`.
    """
    cs = _validate_positive(sound_speed_kms, "sound_speed_kms")
    kappa = _validate_positive(epicyclic_kappa_kms_kpc, "epicyclic_kappa_kms_kpc")
    sigma = _validate_positive(sigma_gas_msun_pc2, "sigma_gas_msun_pc2")

    sigma_kpc2 = sigma * _PC2_PER_KPC2
    return (kappa * cs) / (math.pi * G_KPC_KMS2_MSUN * sigma_kpc2)


def toomre_q_stars(
    sigma_r_kms: float,
    epicyclic_kappa_kms_kpc: float,
    sigma_stars_msun_pc2: float,
) -> float:
    """Compute the single-component stellar Toomre stability parameter :math:`Q_\\star`.

    Evaluates the local axisymmetric stability parameter for a razor-thin
    collisionless stellar disk (Toomre 1964, Eq. 66):

    .. math::
        Q_\\star = \\frac{\\kappa\\,\\sigma_R}{3.36\\,G\\,\\Sigma_\\star}

    Parameters
    ----------
    sigma_r_kms : float
        Stellar radial velocity dispersion :math:`\\sigma_R` in
        :math:`\\mathrm{km\\,s^{-1}}` (:math:`> 0`).
    epicyclic_kappa_kms_kpc : float
        Epicyclic frequency :math:`\\kappa` in
        :math:`\\mathrm{km\\,s^{-1}\\,kpc^{-1}}` (:math:`> 0`).
    sigma_stars_msun_pc2 : float
        Stellar mass surface density :math:`\\Sigma_\\star` in
        :math:`M_\\odot\\,\\mathrm{pc}^{-2}` (:math:`> 0`).

    Returns
    -------
    float
        Dimensionless stellar Toomre parameter :math:`Q_\\star`.
    """
    sigma_r = _validate_positive(sigma_r_kms, "sigma_r_kms")
    kappa = _validate_positive(epicyclic_kappa_kms_kpc, "epicyclic_kappa_kms_kpc")
    sigma = _validate_positive(sigma_stars_msun_pc2, "sigma_stars_msun_pc2")

    sigma_kpc2 = sigma * _PC2_PER_KPC2
    return (kappa * sigma_r) / (TOOMRE_STELLAR_COEFF * G_KPC_KMS2_MSUN * sigma_kpc2)


def wang_silk94_two_component_q(q_stars: float, q_gas: float) -> float:
    """Compute the Wang & Silk (1994) two-component star+gas Toomre parameter.

    Evaluates the harmonic-sum effective stability parameter (Wang & Silk 1994,
    ApJ, 427, 759):

    .. math::
        Q_{\\mathrm{WS}} = \\left(\\frac{1}{Q_\\star} + \\frac{1}{Q_{\\mathrm{gas}}}\\right)^{-1}

    Note that :math:`Q_{\\mathrm{WS}} < \\min(Q_\\star, Q_{\\mathrm{gas}})`,
    reflecting the destabilizing gravitational coupling between stellar and
    gaseous components even when each component is individually stable.

    Parameters
    ----------
    q_stars : float
        Stellar Toomre parameter :math:`Q_\\star` (:math:`> 0`).
    q_gas : float
        Gaseous Toomre parameter :math:`Q_{\\mathrm{gas}}` (:math:`> 0`).

    Returns
    -------
    float
        Effective two-component stability parameter :math:`Q_{\\mathrm{WS}}`.
    """
    qs = _validate_positive(q_stars, "q_stars")
    qg = _validate_positive(q_gas, "q_gas")

    q_min = min(qs, qg)
    q_max = max(qs, qg)
    return q_min / (1.0 + q_min / q_max)


def romeo_wiegert11_weight(sigma_stars_kms: float, sigma_gas_kms: float) -> float:
    """Compute the Romeo & Wiegert (2011) velocity-dispersion weight factor :math:`W`.

    Evaluates (Romeo & Wiegert 2011, MNRAS, 416, 1191, Eq. 9):

    .. math::
        W = \\frac{2\\,\\sigma_\\star\\,\\sigma_g}{\\sigma_\\star^2 + \\sigma_g^2} \\in (0, 1]

    Parameters
    ----------
    sigma_stars_kms : float
        Stellar radial velocity dispersion :math:`\\sigma_\\star` in
        :math:`\\mathrm{km\\,s^{-1}}` (:math:`> 0`).
    sigma_gas_kms : float
        Gas velocity dispersion :math:`\\sigma_g` in
        :math:`\\mathrm{km\\,s^{-1}}` (:math:`> 0`).

    Returns
    -------
    float
        Dimensionless weight factor :math:`W \\in (0, 1]`. Equals ``1.0`` when
        :math:`\\sigma_\\star = \\sigma_g`.
    """
    ss = _validate_positive(sigma_stars_kms, "sigma_stars_kms")
    sg = _validate_positive(sigma_gas_kms, "sigma_gas_kms")

    ratio = min(ss, sg) / max(ss, sg)
    return (2.0 * ratio) / (1.0 + ratio * ratio)


def romeo_wiegert11_two_component_q(
    q_stars: float,
    q_gas: float,
    sigma_stars_kms: float,
    sigma_gas_kms: float,
) -> float:
    """Compute the Romeo & Wiegert (2011) weight-corrected two-component :math:`Q_{\\mathrm{RW}}`.

    Evaluates the thin-disk two-component stability parameter of Romeo & Wiegert
    (2011, MNRAS, 416, 1191, Eq. 9):

    .. math::
        \\frac{1}{Q_{\\mathrm{RW}}} = \\begin{cases}
            \\dfrac{W}{Q_\\star} + \\dfrac{1}{Q_g}, & Q_\\star \\ge Q_g \\\\[6pt]
            \\dfrac{1}{Q_\\star} + \\dfrac{W}{Q_g}, & Q_g > Q_\\star
        \\end{cases}

    where :math:`W = 2\\sigma_\\star\\sigma_g / (\\sigma_\\star^2 + \\sigma_g^2) \\in (0, 1]`.

    This formulation satisfies :math:`Q_{\\mathrm{WS}} \\le Q_{\\mathrm{RW}} \\le \\min(Q_\\star, Q_g)`
    and reduces identically to :math:`Q_{\\mathrm{WS}}` when
    :math:`\\sigma_\\star = \\sigma_g` (:math:`W = 1`).

    Parameters
    ----------
    q_stars : float
        Stellar Toomre parameter :math:`Q_\\star` (:math:`> 0`).
    q_gas : float
        Gaseous Toomre parameter :math:`Q_{\\mathrm{gas}}` (:math:`> 0`).
    sigma_stars_kms : float
        Stellar radial velocity dispersion :math:`\\sigma_\\star` in
        :math:`\\mathrm{km\\,s^{-1}}` (:math:`> 0`).
    sigma_gas_kms : float
        Gas velocity dispersion :math:`\\sigma_g` in
        :math:`\\mathrm{km\\,s^{-1}}` (:math:`> 0`).

    Returns
    -------
    float
        Effective two-component stability parameter :math:`Q_{\\mathrm{RW}}`.
    """
    qs = _validate_positive(q_stars, "q_stars")
    qg = _validate_positive(q_gas, "q_gas")
    weight = romeo_wiegert11_weight(sigma_stars_kms, sigma_gas_kms)

    q_min = min(qs, qg)
    q_max = max(qs, qg)
    return q_min / (1.0 + weight * (q_min / q_max))


def toomre_wavelength_kpc(
    sigma_disk_msun_pc2: float,
    epicyclic_kappa_kms_kpc: float,
) -> float:
    """Compute the maximum unstable Toomre wavelength :math:`\\lambda_T` in kpc.

    Evaluates the largest axisymmetric perturbation wavelength that rotation
    cannot stabilize against self-gravity (Toomre 1964):

    .. math::
        \\lambda_T = \\frac{4\\pi^2\\,G\\,\\Sigma}{\\kappa^2}

    Parameters
    ----------
    sigma_disk_msun_pc2 : float
        Disk mass surface density :math:`\\Sigma` in
        :math:`M_\\odot\\,\\mathrm{pc}^{-2}` (:math:`> 0`).
    epicyclic_kappa_kms_kpc : float
        Epicyclic frequency :math:`\\kappa` in
        :math:`\\mathrm{km\\,s^{-1}\\,kpc^{-1}}` (:math:`> 0`).

    Returns
    -------
    float
        Maximum unstable Toomre wavelength :math:`\\lambda_T` in
        :math:`\\mathrm{kpc}`.
    """
    sigma = _validate_positive(sigma_disk_msun_pc2, "sigma_disk_msun_pc2")
    kappa = _validate_positive(epicyclic_kappa_kms_kpc, "epicyclic_kappa_kms_kpc")

    sigma_kpc2 = sigma * _PC2_PER_KPC2
    two_pi_over_kappa = (2.0 * math.pi) / kappa
    return (two_pi_over_kappa * two_pi_over_kappa) * (G_KPC_KMS2_MSUN * sigma_kpc2)


def toomre_clump_radius_kpc(
    sigma_disk_msun_pc2: float,
    epicyclic_kappa_kms_kpc: float,
) -> float:
    """Compute the characteristic Toomre clump radius :math:`R_T = \\lambda_T / 4` in kpc.

    Corresponds to half of the characteristic unstable patch diameter
    :math:`\\lambda_T / 2` (Toomre 1964; Dekel, Sari & Ceverino 2009;
    Genzel et al. 2011):

    .. math::
        R_T = \\frac{\\lambda_T}{4} = \\frac{\\pi^2\\,G\\,\\Sigma}{\\kappa^2}

    Parameters
    ----------
    sigma_disk_msun_pc2 : float
        Disk mass surface density :math:`\\Sigma` in
        :math:`M_\\odot\\,\\mathrm{pc}^{-2}` (:math:`> 0`).
    epicyclic_kappa_kms_kpc : float
        Epicyclic frequency :math:`\\kappa` in
        :math:`\\mathrm{km\\,s^{-1}\\,kpc^{-1}}` (:math:`> 0`).

    Returns
    -------
    float
        Characteristic clump radius :math:`R_T` in :math:`\\mathrm{kpc}`.
    """
    return 0.25 * toomre_wavelength_kpc(sigma_disk_msun_pc2, epicyclic_kappa_kms_kpc)


def toomre_clump_mass_msun(
    sigma_disk_msun_pc2: float,
    epicyclic_kappa_kms_kpc: float,
) -> float:
    """Compute the characteristic Toomre giant-clump mass :math:`M_T` in :math:`M_\\odot`.

    Evaluates the mass enclosed within a Toomre-unstable patch of linear size
    :math:`\\lambda_T / 2` (Dekel, Sari & Ceverino 2009; Genzel et al. 2011):

    .. math::
        M_T = \\Sigma \\left(\\frac{\\lambda_T}{2}\\right)^2
            = \\frac{4\\pi^4\\,G^2\\,\\Sigma^3}{\\kappa^4}

    For high-redshift gas-rich disks (:math:`\\Sigma \\sim 100\\text{--}300\\,M_\\odot\\,\\mathrm{pc}^{-2}`,
    :math:`\\kappa \\sim 50\\text{--}100\\,\\mathrm{km\\,s^{-1}\\,kpc^{-1}}`), this
    yields giant clumps of :math:`M_T \\sim 10^8\\text{--}10^9\\,M_\\odot`.

    Parameters
    ----------
    sigma_disk_msun_pc2 : float
        Disk mass surface density :math:`\\Sigma` in
        :math:`M_\\odot\\,\\mathrm{pc}^{-2}` (:math:`> 0`).
    epicyclic_kappa_kms_kpc : float
        Epicyclic frequency :math:`\\kappa` in
        :math:`\\mathrm{km\\,s^{-1}\\,kpc^{-1}}` (:math:`> 0`).

    Returns
    -------
    float
        Characteristic giant-clump mass :math:`M_T` in :math:`M_\\odot`.
    """
    sigma = _validate_positive(sigma_disk_msun_pc2, "sigma_disk_msun_pc2")
    lam_t = toomre_wavelength_kpc(sigma, epicyclic_kappa_kms_kpc)

    sigma_kpc2 = sigma * _PC2_PER_KPC2
    half_lam = 0.5 * lam_t
    return sigma_kpc2 * (half_lam * half_lam)


def dekel09_clump_migration_time_gyr(
    t_orb_gyr: float,
    delta_disk_fraction: float,
    *,
    toomre_q: float = 1.0,
) -> float:
    """Compute the Dekel, Sari & Ceverino (2009) inward clump migration timescale.

    Evaluates the timescale for giant clumps in a violently unstable disk to
    migrate inward to the galactic center via clump-clump encounters and
    dynamical friction (Dekel, Sari & Ceverino 2009, ApJ, 703, 785, Eq. 19):

    .. math::
        t_{\\mathrm{mig}} \\approx 2.1\\,Q^2\\,\\delta_d^{-2}\\,t_{\\mathrm{orb}}

    where :math:`\\delta_d = M_{\\mathrm{disk}} / M_{\\mathrm{tot}}(< R_d) \\in (0, 1]`
    is the cold-disk-to-total mass fraction within the disk radius :math:`R_d`
    and :math:`t_{\\mathrm{orb}}` is the disk orbital period.

    Parameters
    ----------
    t_orb_gyr : float
        Disk orbital time :math:`t_{\\mathrm{orb}}` in :math:`\\mathrm{Gyr}`
        (:math:`> 0`).
    delta_disk_fraction : float
        Disk-to-total mass fraction :math:`\\delta_d = M_{\\mathrm{disk}} / M_{\\mathrm{tot}}(< R_d)`
        in :math:`(0, 1]`.
    toomre_q : float, optional
        Effective Toomre stability parameter :math:`Q` (:math:`> 0`), by
        default ``1.0``.

    Returns
    -------
    float
        Inward clump migration timescale :math:`t_{\\mathrm{mig}}` in
        :math:`\\mathrm{Gyr}`.
    """
    t_orb = _validate_positive(t_orb_gyr, "t_orb_gyr")
    delta_d = _validate_disk_fraction(delta_disk_fraction, "delta_disk_fraction")
    q_val = _validate_positive(toomre_q, "toomre_q")

    ratio = q_val / delta_d
    return DEKEL09_MIGRATION_COEFF * (ratio * ratio) * t_orb


def dekel09_clump_mass_fraction(delta_disk_fraction: float) -> float:
    """Compute the Dekel, Sari & Ceverino (2009) clump-to-disk mass ratio.

    Evaluates the characteristic fraction of the cold disk mass contained in
    a single Toomre giant clump (Dekel, Sari & Ceverino 2009, ApJ, 703, 785,
    Eq. 7):

    .. math::
        \\frac{M_{\\mathrm{clump}}}{M_{\\mathrm{disk}}} \\approx \\frac{1}{16}\\,\\delta_d^2

    Parameters
    ----------
    delta_disk_fraction : float
        Disk-to-total mass fraction :math:`\\delta_d = M_{\\mathrm{disk}} / M_{\\mathrm{tot}}(< R_d)`
        in :math:`(0, 1]`.

    Returns
    -------
    float
        Dimensionless clump-to-disk mass ratio in :math:`(0, 1/16]`.
    """
    delta_d = _validate_disk_fraction(delta_disk_fraction, "delta_disk_fraction")
    return DEKEL09_CLUMP_MASS_COEFF * (delta_d * delta_d)


def evaluate_two_component_stability(
    q_stars: float,
    q_gas: float,
    sigma_stars_kms: float,
    sigma_gas_kms: float,
) -> TwoComponentStabilitySummary:
    """Evaluate two-component star+gas stability diagnostics in a single summary.

    Computes both the Wang & Silk (1994) and Romeo & Wiegert (2011) two-component
    Toomre parameters, the dispersion weight :math:`W`, an instability flag
    (:math:`Q_{\\mathrm{RW}} < 1`), and which component is less stable.

    Parameters
    ----------
    q_stars : float
        Stellar Toomre parameter :math:`Q_\\star` (:math:`> 0`).
    q_gas : float
        Gaseous Toomre parameter :math:`Q_{\\mathrm{gas}}` (:math:`> 0`).
    sigma_stars_kms : float
        Stellar radial velocity dispersion :math:`\\sigma_\\star` in
        :math:`\\mathrm{km\\,s^{-1}}` (:math:`> 0`).
    sigma_gas_kms : float
        Gas velocity dispersion :math:`\\sigma_g` in
        :math:`\\mathrm{km\\,s^{-1}}` (:math:`> 0`).

    Returns
    -------
    TwoComponentStabilitySummary
        Frozen summary dataclass of two-component disk stability metrics.
    """
    qs = _validate_positive(q_stars, "q_stars")
    qg = _validate_positive(q_gas, "q_gas")
    ss = _validate_positive(sigma_stars_kms, "sigma_stars_kms")
    sg = _validate_positive(sigma_gas_kms, "sigma_gas_kms")

    weight = romeo_wiegert11_weight(ss, sg)
    q_ws = wang_silk94_two_component_q(qs, qg)
    q_rw = romeo_wiegert11_two_component_q(qs, qg, ss, sg)

    if qg < qs:
        dominant = "gas"
    elif qs < qg:
        dominant = "stars"
    else:
        dominant = "equal"

    return TwoComponentStabilitySummary(
        q_stars=qs,
        q_gas=qg,
        sigma_stars_kms=ss,
        sigma_gas_kms=sg,
        weight_w=weight,
        q_wang_silk=q_ws,
        q_romeo_wiegert=q_rw,
        is_unstable=q_rw < 1.0,
        dominant_component=dominant,
    )


def evaluate_disk_instability(
    q_stars: float,
    q_gas: float,
    sigma_stars_kms: float,
    sigma_gas_kms: float,
    sigma_disk_msun_pc2: float,
    epicyclic_kappa_kms_kpc: float,
    t_orb_gyr: float,
    delta_disk_fraction: float,
) -> DiskInstabilitySummary:
    """Evaluate full violent disk instability, giant-clump, and migration diagnostics.

    Combines two-component Romeo & Wiegert (2011) stability, Toomre (1964)
    instability scale and giant-clump mass, and Dekel, Sari & Ceverino (2009)
    clump mass fraction and inward migration timescale (evaluated at
    :math:`Q = Q_{\\mathrm{RW}}`).

    Parameters
    ----------
    q_stars : float
        Stellar Toomre parameter :math:`Q_\\star` (:math:`> 0`).
    q_gas : float
        Gaseous Toomre parameter :math:`Q_{\\mathrm{gas}}` (:math:`> 0`).
    sigma_stars_kms : float
        Stellar radial velocity dispersion :math:`\\sigma_\\star` in
        :math:`\\mathrm{km\\,s^{-1}}` (:math:`> 0`).
    sigma_gas_kms : float
        Gas velocity dispersion :math:`\\sigma_g` in
        :math:`\\mathrm{km\\,s^{-1}}` (:math:`> 0`).
    sigma_disk_msun_pc2 : float
        Total unstable disk surface density :math:`\\Sigma` in
        :math:`M_\\odot\\,\\mathrm{pc}^{-2}` (:math:`> 0`).
    epicyclic_kappa_kms_kpc : float
        Epicyclic frequency :math:`\\kappa` in
        :math:`\\mathrm{km\\,s^{-1}\\,kpc^{-1}}` (:math:`> 0`).
    t_orb_gyr : float
        Disk orbital time :math:`t_{\\mathrm{orb}}` in :math:`\\mathrm{Gyr}`
        (:math:`> 0`).
    delta_disk_fraction : float
        Disk-to-total mass fraction :math:`\\delta_d \\in (0, 1]`.

    Returns
    -------
    DiskInstabilitySummary
        Frozen summary dataclass of stability, clump, and migration properties.
    """
    stability = evaluate_two_component_stability(
        q_stars=q_stars,
        q_gas=q_gas,
        sigma_stars_kms=sigma_stars_kms,
        sigma_gas_kms=sigma_gas_kms,
    )
    lam_t = toomre_wavelength_kpc(sigma_disk_msun_pc2, epicyclic_kappa_kms_kpc)
    r_clump = 0.25 * lam_t
    m_clump = toomre_clump_mass_msun(sigma_disk_msun_pc2, epicyclic_kappa_kms_kpc)
    f_clump = dekel09_clump_mass_fraction(delta_disk_fraction)
    t_mig = dekel09_clump_migration_time_gyr(
        t_orb_gyr=t_orb_gyr,
        delta_disk_fraction=delta_disk_fraction,
        toomre_q=stability.q_romeo_wiegert,
    )

    return DiskInstabilitySummary(
        q_wang_silk=stability.q_wang_silk,
        q_romeo_wiegert=stability.q_romeo_wiegert,
        weight_w=stability.weight_w,
        toomre_wavelength_kpc=lam_t,
        clump_radius_kpc=r_clump,
        clump_mass_msun=m_clump,
        clump_mass_fraction=f_clump,
        migration_time_gyr=t_mig,
        is_unstable=stability.is_unstable,
    )
