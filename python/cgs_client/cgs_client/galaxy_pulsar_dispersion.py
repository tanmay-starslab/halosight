"""Pure-Python FRB and pulsar dispersion measure, sweep delay, and CGM/IGM DM budget.

Zero-dependency, offline utilities for fast radio burst (FRB) and pulsar cold-plasma
dispersion physics and cosmological intergalactic medium (IGM) baryon accounting
without requiring ``astropy`` or ``scipy``:

- Cold-plasma radio dispersion sweep delay between two observing frequencies
  (Lorimer & Kramer 2004, *Handbook of Pulsar Astronomy*, Eq. 4.7).
- Mean cosmic IGM dispersion measure :math:`\\langle\\mathrm{DM}_{\\mathrm{cosmic}}(z)\\rangle`
  from the Macquart relation via 16-point Gauss-Legendre quadrature
  (Inoue 2004; Prochaska & Zheng 2019; Macquart et al. 2020, Eq. 2).
- Cosmological redshift dilution of rest-frame host galaxy dispersion measure
  :math:`\\mathrm{DM}_{\\mathrm{host,obs}} = \\mathrm{DM}_{\\mathrm{host,rest}} / (1 + z)`.
- Sightline dispersion measure budget decomposition into Milky Way ISM, Milky Way
  CGM halo, cosmic IGM, and observer-/rest-frame excess/host contributions
  (Prochaska & Zheng 2019; Macquart et al. 2020).
- Exact free-electron column density :math:`N_e` conversion from dispersion measure
  and its exact round-trip inverse.
- Turbulent plasma multipath scattering pulse broadening scaling
  :math:`\\tau_s(\\nu) = \\tau_{\\mathrm{ref}} (\\nu / \\nu_{\\mathrm{ref}})^{\\alpha_s}`
  with default Kolmogorov index :math:`\\alpha_s = -4.4`
  (Lorimer & Kramer 2004; Cordes & Chatterjee 2019).

References
----------
- Inoue, S. (2004), MNRAS, 348, 999 (probing the cosmic reionization history and
  local environment of gamma-ray bursts through radio dispersion).
- Lorimer, D. R., & Kramer, M. (2004), *Handbook of Pulsar Astronomy* (Cambridge
  Univ. Press), Chapter 4 (cold-plasma dispersion constant
  :math:`D = 4.148808 \\times 10^3\\,\\mathrm{MHz^2\\,pc^{-1}\\,cm^3\\,s}` and
  Kolmogorov multipath scattering scaling).
- Cordes, J. M., & Chatterjee, S. (2019), ARA&A, 57, 417 (fast radio bursts:
  dispersion, scattering, and propagation through ionized media).
- Prochaska, J. X., & Zheng, Y. (2019), MNRAS, 485, 648 (probing Galactic halos
  with fast radio bursts and the Milky Way CGM halo DM contribution).
- Macquart, J.-P., Prochaska, J. X., McQuinn, M., et al. (2020), Nature, 581, 391,
  Eq. 2 (a census of baryons in the Universe from localized fast radio bursts).
"""

from __future__ import annotations

import math
from dataclasses import dataclass
from typing import Any

__all__ = [
    "C_CM_S",
    "DEFAULT_F_DIFFUSE",
    "DEFAULT_F_E",
    "DEFAULT_H0_KMS_MPC",
    "DEFAULT_KOLMOGOROV_ALPHA_SCAT",
    "DEFAULT_OMEGA_B",
    "DEFAULT_OMEGA_LAMBDA",
    "DEFAULT_OMEGA_M",
    "DISPERSION_CONSTANT_MS_GHZ2",
    "G_CGS",
    "MPC_CM",
    "M_PROTON_G",
    "PC_CM",
    "FrbDmBudget",
    "column_density_from_dm_cm2",
    "dispersion_delay_ms",
    "dm_from_column_density_pc_cm3",
    "frb_dm_budget_decomposition",
    "frb_host_dm_observed",
    "macquart20_cosmic_dm_pc_cm3",
    "scattering_broadening_ms",
]

#: Cold-plasma dispersion constant in ms GHz^2 (pc cm^-3)^-1
#: (Lorimer & Kramer 2004, Eq. 4.7; 4.148808e3 s MHz^2 (pc cm^-3)^-1).
DISPERSION_CONSTANT_MS_GHZ2: float = 4.148_808

#: Exact IAU 2012 parsec in cm [cm pc^-1].
PC_CM: float = 3.085_677_581_491_367_3e18

#: Exact IAU 2012 megaparsec in cm [cm Mpc^-1].
MPC_CM: float = PC_CM * 1.0e6

#: Exact speed of light in vacuum [cm s^-1].
C_CM_S: float = 2.997_924_58e10

#: CODATA 2018 Newtonian gravitational constant [cm^3 g^-1 s^-2].
G_CGS: float = 6.674_30e-8

#: CODATA 2018 proton mass [g].
M_PROTON_G: float = 1.672_621_923_69e-24

#: Planck 2018 / Macquart et al. (2020) default baryon density parameter Omega_b.
DEFAULT_OMEGA_B: float = 0.04897

#: Planck 2018 / Macquart et al. (2020) default Hubble constant H_0 [km s^-1 Mpc^-1].
DEFAULT_H0_KMS_MPC: float = 67.66

#: Planck 2018 / Macquart et al. (2020) default total matter density parameter Omega_m.
DEFAULT_OMEGA_M: float = 0.3111

#: Planck 2018 / Macquart et al. (2020) default dark energy density parameter Omega_Lambda.
DEFAULT_OMEGA_LAMBDA: float = 0.6889

#: Macquart et al. (2020) default diffuse cosmic baryon fraction f_d.
DEFAULT_F_DIFFUSE: float = 0.844

#: Macquart et al. (2020) default free electrons per baryon f_e (fully ionized H + He).
DEFAULT_F_E: float = 0.875

#: Default Kolmogorov turbulent plasma multipath scattering spectral index alpha_s.
DEFAULT_KOLMOGOROV_ALPHA_SCAT: float = -4.4

# Positive half-nodes and weights for 16-point Gauss-Legendre quadrature on [-1, 1].
_GL16_NODES_HALF: tuple[float, ...] = (
    0.095_012_509_837_637_440_185,
    0.281_603_550_779_258_913_230,
    0.458_016_777_657_227_386_342,
    0.617_876_244_402_643_748_447,
    0.755_404_408_355_003_033_895,
    0.865_631_202_387_831_743_880,
    0.944_575_023_073_232_576_078,
    0.989_400_934_991_649_932_596,
)
_GL16_WEIGHTS_HALF: tuple[float, ...] = (
    0.189_450_610_455_068_496_285,
    0.182_603_415_044_923_588_867,
    0.169_156_519_395_002_538_189,
    0.149_595_988_816_576_732_081,
    0.124_628_971_255_533_872_052,
    0.095_158_511_682_492_784_810,
    0.062_253_523_938_647_892_863,
    0.027_152_459_411_754_094_852,
)


@dataclass(frozen=True)
class FrbDmBudget:
    """Decomposed dispersion measure budget along an FRB sightline.

    Follows the standard decomposition of Prochaska & Zheng (2019) and
    Macquart et al. (2020):

    .. math::
        \\mathrm{DM}_{\\mathrm{tot}} = \\mathrm{DM}_{\\mathrm{MW,ISM}}
        + \\mathrm{DM}_{\\mathrm{MW,halo}} + \\mathrm{DM}_{\\mathrm{IGM}}
        + \\frac{\\mathrm{DM}_{\\mathrm{host,rest}}}{1 + z}

    Attributes
    ----------
    dm_total_pc_cm3 : float
        Total observed dispersion measure :math:`\\mathrm{DM}_{\\mathrm{tot}}`
        in :math:`\\mathrm{pc\\,cm^{-3}}`.
    dm_mw_ism_pc_cm3 : float
        Milky Way interstellar medium contribution
        :math:`\\mathrm{DM}_{\\mathrm{MW,ISM}}` in :math:`\\mathrm{pc\\,cm^{-3}}`.
    dm_mw_halo_pc_cm3 : float
        Milky Way circumgalactic halo contribution
        :math:`\\mathrm{DM}_{\\mathrm{MW,halo}}` in :math:`\\mathrm{pc\\,cm^{-3}}`.
    dm_igm_pc_cm3 : float
        Cosmic intergalactic medium contribution
        :math:`\\mathrm{DM}_{\\mathrm{IGM}}` in :math:`\\mathrm{pc\\,cm^{-3}}`.
    redshift : float
        Host galaxy redshift :math:`z \\ge 0`.
    dm_mw_total_pc_cm3 : float
        Combined Milky Way contribution
        :math:`\\mathrm{DM}_{\\mathrm{MW,ISM}} + \\mathrm{DM}_{\\mathrm{MW,halo}}`
        in :math:`\\mathrm{pc\\,cm^{-3}}`.
    dm_extragalactic_pc_cm3 : float
        Extragalactic dispersion measure
        :math:`\\mathrm{DM}_{\\mathrm{tot}} - \\mathrm{DM}_{\\mathrm{MW,total}}`
        in :math:`\\mathrm{pc\\,cm^{-3}}`.
    dm_excess_pc_cm3 : float
        Observer-frame excess / host dispersion measure
        :math:`\\mathrm{DM}_{\\mathrm{tot}} - \\mathrm{DM}_{\\mathrm{MW,ISM}}
        - \\mathrm{DM}_{\\mathrm{MW,halo}} - \\mathrm{DM}_{\\mathrm{IGM}}`
        in :math:`\\mathrm{pc\\,cm^{-3}}`. May be negative for sightlines
        underdense relative to the mean Macquart relation.
    dm_host_rest_pc_cm3 : float
        Rest-frame excess / host dispersion measure
        :math:`(1 + z)\\,\\mathrm{DM}_{\\mathrm{excess}}` in
        :math:`\\mathrm{pc\\,cm^{-3}}`. May be negative when
        ``dm_excess_pc_cm3 < 0``.
    """

    dm_total_pc_cm3: float
    dm_mw_ism_pc_cm3: float
    dm_mw_halo_pc_cm3: float
    dm_igm_pc_cm3: float
    redshift: float
    dm_mw_total_pc_cm3: float
    dm_extragalactic_pc_cm3: float
    dm_excess_pc_cm3: float
    dm_host_rest_pc_cm3: float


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


def _validate_non_negative(value: float, name: str) -> float:
    out = _require_finite_float(value, name)
    if out < 0.0:
        raise ValueError(f"{name} must be non-negative, got {value!r}")
    return out


def _validate_unit_interval_open_left(value: float, name: str) -> float:
    out = _require_finite_float(value, name)
    if out <= 0.0 or out > 1.0:
        raise ValueError(f"{name} must lie in (0, 1], got {value!r}")
    return out


def _ensure_finite_result(value: float, label: str) -> float:
    if not math.isfinite(value):
        raise ValueError(f"Computed {label} overflowed to {value!r}")
    return value


def dispersion_delay_ms(
    dm_pc_cm3: float,
    freq_low_ghz: float,
    freq_high_ghz: float,
) -> float:
    """Compute cold-plasma radio dispersion sweep delay between two frequencies.

    Implements the exact cold-plasma group-velocity delay (Lorimer & Kramer 2004,
    *Handbook of Pulsar Astronomy*, Eq. 4.7):

    .. math::
        \\Delta t = 4.148808 \\times \\mathrm{DM}
        \\left(\\nu_{\\mathrm{low,GHz}}^{-2} - \\nu_{\\mathrm{high,GHz}}^{-2}\\right)
        \\;\\mathrm{ms}

    Parameters
    ----------
    dm_pc_cm3 : float
        Dispersion measure :math:`\\mathrm{DM}` in :math:`\\mathrm{pc\\,cm^{-3}}`
        (:math:`\\ge 0`).
    freq_low_ghz : float
        Lower observing frequency :math:`\\nu_{\\mathrm{low}}` in
        :math:`\\mathrm{GHz}` (:math:`> 0`).
    freq_high_ghz : float
        Upper observing frequency :math:`\\nu_{\\mathrm{high}}` in
        :math:`\\mathrm{GHz}` (must satisfy ``freq_high_ghz > freq_low_ghz``).

    Returns
    -------
    float
        Dispersion sweep delay :math:`\\Delta t` in milliseconds (:math:`\\ge 0`).
        Returns exact ``0.0`` when ``dm_pc_cm3 == 0.0``.

    Raises
    ------
    ValueError
        If any input is non-finite, boolean, out of domain, or if
        ``freq_high_ghz <= freq_low_ghz``.
    """
    dm = _validate_non_negative(dm_pc_cm3, "dm_pc_cm3")
    f_low = _validate_positive(freq_low_ghz, "freq_low_ghz")
    f_high = _validate_positive(freq_high_ghz, "freq_high_ghz")
    if f_high <= f_low:
        raise ValueError(
            f"freq_high_ghz ({freq_high_ghz!r}) must be strictly greater than freq_low_ghz ({freq_low_ghz!r})"
        )
    if dm == 0.0:
        return 0.0

    # Factored form avoids catastrophic cancellation when f_high ~ f_low.
    prod = f_low * f_high
    inv_sq_diff = ((f_high - f_low) / prod) * ((f_high + f_low) / prod)
    delay = DISPERSION_CONSTANT_MS_GHZ2 * dm * inv_sq_diff
    return _ensure_finite_result(delay, "dispersion_delay_ms")


def macquart20_cosmic_dm_pc_cm3(
    redshift: float,
    *,
    omega_b: float = DEFAULT_OMEGA_B,
    h0_kms_mpc: float = DEFAULT_H0_KMS_MPC,
    omega_m: float = DEFAULT_OMEGA_M,
    omega_lambda: float = DEFAULT_OMEGA_LAMBDA,
    f_diffuse: float = DEFAULT_F_DIFFUSE,
    f_e: float = DEFAULT_F_E,
) -> float:
    """Compute mean cosmic IGM dispersion measure via the Macquart et al. (2020) relation.

    Evaluates Eq. 2 of Macquart et al. (2020, Nature, 581, 391; see also
    Inoue 2004 and Prochaska & Zheng 2019) using 16-point Gauss-Legendre
    quadrature:

    .. math::
        \\langle\\mathrm{DM}_{\\mathrm{cosmic}}(z)\\rangle =
        \\frac{3 c H_0 \\Omega_b}{8 \\pi G m_p} f_d f_e
        \\int_0^z \\frac{(1 + z')\\,dz'}{\\sqrt{\\Omega_m (1 + z')^3 + \\Omega_\\Lambda}}

    With the default Planck 2018 / Macquart et al. (2020) parameters, this yields
    :math:`\\langle\\mathrm{DM}_{\\mathrm{cosmic}}(z=1)\\rangle \\approx 916\\,\\mathrm{pc\\,cm^{-3}}`.

    Parameters
    ----------
    redshift : float
        Source redshift :math:`z \\ge 0`.
    omega_b : float, optional
        Cosmic baryon density parameter :math:`\\Omega_b > 0`
        (default ``0.04897``).
    h0_kms_mpc : float, optional
        Hubble constant :math:`H_0` in :math:`\\mathrm{km\\,s^{-1}\\,Mpc^{-1}}`
        (:math:`> 0`, default ``67.66``).
    omega_m : float, optional
        Total matter density parameter :math:`\\Omega_m > 0`
        (default ``0.3111``).
    omega_lambda : float, optional
        Dark energy density parameter :math:`\\Omega_\\Lambda > 0`
        (default ``0.6889``).
    f_diffuse : float, optional
        Fraction of cosmic baryons in the diffuse ionized IGM/CGM,
        :math:`0 < f_d \\le 1` (default ``0.844``).
    f_e : float, optional
        Number of free electrons per baryon, :math:`0 < f_e \\le 1`
        (default ``0.875`` for fully ionized primordial H + He).

    Returns
    -------
    float
        Mean cosmic IGM dispersion measure in :math:`\\mathrm{pc\\,cm^{-3}}`.
        Returns exact ``0.0`` at ``redshift == 0.0``.

    Raises
    ------
    ValueError
        If any input is non-finite, boolean, or outside its physical domain.
    """
    z = _validate_non_negative(redshift, "redshift")
    ob = _validate_positive(omega_b, "omega_b")
    h0 = _validate_positive(h0_kms_mpc, "h0_kms_mpc")
    om = _validate_positive(omega_m, "omega_m")
    ol = _validate_positive(omega_lambda, "omega_lambda")
    fd = _validate_unit_interval_open_left(f_diffuse, "f_diffuse")
    fe = _validate_unit_interval_open_left(f_e, "f_e")

    if z == 0.0:
        return 0.0

    # H_0 in s^-1 (1 km/s/Mpc = 1e5 cm/s / MPC_CM).
    h0_s_inv = (h0 * 1.0e5) / MPC_CM
    # Prefactor in cm^-2 divided by PC_CM -> pc cm^-3.
    prefactor_pc_cm3 = (3.0 * C_CM_S * h0_s_inv * ob) / (8.0 * math.pi * G_CGS * M_PROTON_G) * fd * fe / PC_CM

    half_z = 0.5 * z
    integral = 0.0
    for node, weight in zip(_GL16_NODES_HALF, _GL16_WEIGHTS_HALF):
        for sign in (-1.0, 1.0):
            zp = half_z * (1.0 + sign * node)
            one_plus_zp = 1.0 + zp
            e_z = math.sqrt(om * (one_plus_zp**3) + ol)
            integral += weight * (one_plus_zp / e_z)

    dm_cosmic = prefactor_pc_cm3 * half_z * integral
    return _ensure_finite_result(dm_cosmic, "macquart20_cosmic_dm_pc_cm3")


def frb_host_dm_observed(
    dm_host_rest_pc_cm3: float,
    redshift: float,
) -> float:
    """Compute observer-frame host galaxy dispersion measure.

    Accounts for cosmological redshift dilution of a local host-galaxy
    dispersion measure (Inoue 2004; Macquart et al. 2020):

    .. math::
        \\mathrm{DM}_{\\mathrm{host,obs}} = \\frac{\\mathrm{DM}_{\\mathrm{host,rest}}}{1 + z}

    Parameters
    ----------
    dm_host_rest_pc_cm3 : float
        Rest-frame host galaxy dispersion measure
        :math:`\\mathrm{DM}_{\\mathrm{host,rest}}` in :math:`\\mathrm{pc\\,cm^{-3}}`
        (:math:`\\ge 0`).
    redshift : float
        Host galaxy redshift :math:`z \\ge 0`.

    Returns
    -------
    float
        Observer-frame host galaxy dispersion measure in
        :math:`\\mathrm{pc\\,cm^{-3}}`. Returns exact ``dm_host_rest_pc_cm3``
        at ``redshift == 0.0``.

    Raises
    ------
    ValueError
        If any input is non-finite, boolean, or negative.
    """
    dm_rest = _validate_non_negative(dm_host_rest_pc_cm3, "dm_host_rest_pc_cm3")
    z = _validate_non_negative(redshift, "redshift")
    if z == 0.0:
        return dm_rest
    return _ensure_finite_result(dm_rest / (1.0 + z), "frb_host_dm_observed")


def frb_dm_budget_decomposition(
    dm_total_pc_cm3: float,
    dm_mw_ism_pc_cm3: float,
    dm_mw_halo_pc_cm3: float,
    dm_igm_pc_cm3: float,
    redshift: float,
) -> FrbDmBudget:
    """Decompose an FRB sightline dispersion measure into foreground and host terms.

    Solves for the observer-frame excess/host dispersion measure and the
    corresponding rest-frame host dispersion measure (Prochaska & Zheng 2019;
    Macquart et al. 2020):

    .. math::
        \\mathrm{DM}_{\\mathrm{excess}} = \\mathrm{DM}_{\\mathrm{tot}}
        - \\mathrm{DM}_{\\mathrm{MW,ISM}} - \\mathrm{DM}_{\\mathrm{MW,halo}}
        - \\mathrm{DM}_{\\mathrm{IGM}}

    .. math::
        \\mathrm{DM}_{\\mathrm{host,rest}} = (1 + z)\\,\\mathrm{DM}_{\\mathrm{excess}}

    Negative ``dm_excess_pc_cm3`` (and ``dm_host_rest_pc_cm3``) values are
    permitted cleanly, as individual FRB sightlines traversing cosmic voids
    can fall below the mean Macquart relation.

    Parameters
    ----------
    dm_total_pc_cm3 : float
        Total observed dispersion measure in :math:`\\mathrm{pc\\,cm^{-3}}`
        (:math:`\\ge 0`).
    dm_mw_ism_pc_cm3 : float
        Milky Way ISM dispersion measure in :math:`\\mathrm{pc\\,cm^{-3}}`
        (:math:`\\ge 0`).
    dm_mw_halo_pc_cm3 : float
        Milky Way CGM halo dispersion measure in :math:`\\mathrm{pc\\,cm^{-3}}`
        (:math:`\\ge 0`).
    dm_igm_pc_cm3 : float
        Cosmic IGM dispersion measure in :math:`\\mathrm{pc\\,cm^{-3}}`
        (:math:`\\ge 0`).
    redshift : float
        Host galaxy redshift :math:`z \\ge 0`.

    Returns
    -------
    FrbDmBudget
        Frozen dataclass containing all input components and derived Milky Way
        total, extragalactic, observer-frame excess, and rest-frame host DMs.

    Raises
    ------
    ValueError
        If any input is non-finite, boolean, or negative, or if any derived
        quantity overflows.
    """
    dm_tot = _validate_non_negative(dm_total_pc_cm3, "dm_total_pc_cm3")
    dm_ism = _validate_non_negative(dm_mw_ism_pc_cm3, "dm_mw_ism_pc_cm3")
    dm_halo = _validate_non_negative(dm_mw_halo_pc_cm3, "dm_mw_halo_pc_cm3")
    dm_igm = _validate_non_negative(dm_igm_pc_cm3, "dm_igm_pc_cm3")
    z = _validate_non_negative(redshift, "redshift")

    dm_mw_total = _ensure_finite_result(dm_ism + dm_halo, "dm_mw_total_pc_cm3")
    dm_extragalactic = _ensure_finite_result(dm_tot - dm_mw_total, "dm_extragalactic_pc_cm3")
    dm_excess = _ensure_finite_result(dm_extragalactic - dm_igm, "dm_excess_pc_cm3")
    dm_host_rest = _ensure_finite_result((1.0 + z) * dm_excess, "dm_host_rest_pc_cm3")

    return FrbDmBudget(
        dm_total_pc_cm3=dm_tot,
        dm_mw_ism_pc_cm3=dm_ism,
        dm_mw_halo_pc_cm3=dm_halo,
        dm_igm_pc_cm3=dm_igm,
        redshift=z,
        dm_mw_total_pc_cm3=dm_mw_total,
        dm_extragalactic_pc_cm3=dm_extragalactic,
        dm_excess_pc_cm3=dm_excess,
        dm_host_rest_pc_cm3=dm_host_rest,
    )


def column_density_from_dm_cm2(dm_pc_cm3: float) -> float:
    """Convert dispersion measure to free-electron column density.

    Computes :math:`N_e = \\mathrm{DM} \\times 3.0856775814913673 \\times 10^{18}\\,\\mathrm{cm}^{-2}`
    using the exact IAU 2012 definition of the parsec.

    Parameters
    ----------
    dm_pc_cm3 : float
        Dispersion measure :math:`\\mathrm{DM}` in :math:`\\mathrm{pc\\,cm^{-3}}`
        (:math:`\\ge 0`).

    Returns
    -------
    float
        Free-electron column density :math:`N_e` in :math:`\\mathrm{cm}^{-2}`.
        Returns exact ``0.0`` when ``dm_pc_cm3 == 0.0``.

    Raises
    ------
    ValueError
        If ``dm_pc_cm3`` is non-finite, boolean, or negative, or if the
        converted column density overflows.
    """
    dm = _validate_non_negative(dm_pc_cm3, "dm_pc_cm3")
    if dm == 0.0:
        return 0.0
    return _ensure_finite_result(dm * PC_CM, "column_density_from_dm_cm2")


def dm_from_column_density_pc_cm3(n_e_col_cm2: float) -> float:
    """Convert free-electron column density to dispersion measure.

    Exact round-trip inverse of :func:`column_density_from_dm_cm2`:
    :math:`\\mathrm{DM} = N_e / (3.0856775814913673 \\times 10^{18})\\,\\mathrm{pc\\,cm^{-3}}`.

    Parameters
    ----------
    n_e_col_cm2 : float
        Free-electron column density :math:`N_e` in :math:`\\mathrm{cm}^{-2}`
        (:math:`\\ge 0`).

    Returns
    -------
    float
        Dispersion measure :math:`\\mathrm{DM}` in :math:`\\mathrm{pc\\,cm^{-3}}`.
        Returns exact ``0.0`` when ``n_e_col_cm2 == 0.0``.

    Raises
    ------
    ValueError
        If ``n_e_col_cm2`` is non-finite, boolean, or negative.
    """
    n_e = _validate_non_negative(n_e_col_cm2, "n_e_col_cm2")
    if n_e == 0.0:
        return 0.0
    return _ensure_finite_result(n_e / PC_CM, "dm_from_column_density_pc_cm3")


def scattering_broadening_ms(
    tau_ref_ms: float,
    freq_ghz: float,
    *,
    freq_ref_ghz: float = 1.0,
    alpha_scat: float = DEFAULT_KOLMOGOROV_ALPHA_SCAT,
) -> float:
    """Compute turbulent plasma multipath scattering pulse broadening timescale.

    Implements power-law frequency scaling of the scattering tail
    (Lorimer & Kramer 2004; Cordes & Chatterjee 2019, ARA&A, 57, 417):

    .. math::
        \\tau_s(\\nu) = \\tau_{\\mathrm{ref}}
        \\left(\\frac{\\nu}{\\nu_{\\mathrm{ref}}}\\right)^{\\alpha_s}

    where :math:`\\alpha_s = -4.4` is the canonical Kolmogorov turbulence index
    (and :math:`\\alpha_s = -4.0` corresponds to a thin Gaussian screen).

    Parameters
    ----------
    tau_ref_ms : float
        Reference scattering timescale :math:`\\tau_{\\mathrm{ref}}` in
        milliseconds (:math:`\\ge 0`).
    freq_ghz : float
        Observing frequency :math:`\\nu` in :math:`\\mathrm{GHz}` (:math:`> 0`).
    freq_ref_ghz : float, optional
        Reference frequency :math:`\\nu_{\\mathrm{ref}}` in :math:`\\mathrm{GHz}`
        (:math:`> 0`, default ``1.0``).
    alpha_scat : float, optional
        Scattering spectral index :math:`\\alpha_s` (finite real number,
        default ``-4.4`` for Kolmogorov turbulence).

    Returns
    -------
    float
        Scattering broadening timescale :math:`\\tau_s(\\nu)` in milliseconds.
        Returns exact ``0.0`` when ``tau_ref_ms == 0.0``, and exact
        ``tau_ref_ms`` when ``freq_ghz == freq_ref_ghz``.

    Raises
    ------
    ValueError
        If any input is non-finite, boolean, or outside its domain, or if the
        power-law scaling overflows.
    """
    tau_ref = _validate_non_negative(tau_ref_ms, "tau_ref_ms")
    freq = _validate_positive(freq_ghz, "freq_ghz")
    freq_ref = _validate_positive(freq_ref_ghz, "freq_ref_ghz")
    alpha = _require_finite_float(alpha_scat, "alpha_scat")

    if tau_ref == 0.0:
        return 0.0
    if freq == freq_ref:
        return tau_ref

    try:
        tau = tau_ref * ((freq / freq_ref) ** alpha)
    except OverflowError as exc:
        raise ValueError(
            f"Computed scattering_broadening_ms overflowed for freq_ghz={freq_ghz!r}, "
            f"freq_ref_ghz={freq_ref_ghz!r}, alpha_scat={alpha_scat!r}"
        ) from exc
    return _ensure_finite_result(tau, "scattering_broadening_ms")
