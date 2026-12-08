"""Pure-Python halo & galaxy gravitational binding energy, NFW form factor, and Dekel-Silk blowout utilities.

Zero-dependency, offline utilities for dark-matter halo and galactic gravitational
binding energies, gas unbinding energetics, and supernova feedback blowout criteria
without requiring ``astropy`` or ``scipy``:

- Exact gravitational self-binding energy of a uniform-density sphere
  :math:`|W| = \\frac{3}{5} G M^2 / R` in erg (Binney & Tremaine 2008).
- Exact Hernquist (1990, ApJ, 356, 359, Eq. 14) spherical bulge/halo potential
  binding energy :math:`|W| = G M^2 / (6 a)` and virial kinetic energy
  :math:`K = |W|/2 = G M^2 / (12 a)`.
- Exact Mo, Mao & White (1998, MNRAS, 295, 319, Eq. 23) analytical NFW
  concentration-dependent binding-energy form factor :math:`f_c(c)` and total
  virialized NFW halo binding energy
  :math:`E_{\\mathrm{bind}} = \\frac{1}{2} f_c(c) G M_{200}^2 / r_{200}`
  (with a cancellation-free power-series evaluation in the :math:`c \\to 0^+`
  cusp limit where :math:`f_c \\to 2/3`).
- Minimum kinetic energy required to unbind a gas reservoir of mass
  :math:`M_{\\mathrm{gas}}` from a potential with escape speed
  :math:`v_{\\mathrm{esc}}`, :math:`E_{\\mathrm{unbind}} = \\frac{1}{2} M_{\\mathrm{gas}} v_{\\mathrm{esc}}^2`.
- Dekel & Silk (1986, ApJ, 303, 39) supernova gas-blowout criterion for dwarf
  galaxies (:math:`V_{\\mathrm{vir}} < V_{\\mathrm{crit}} \\approx 100\\,\\mathrm{km\\,s^{-1}}`,
  with energy scaling
  :math:`E_{\\mathrm{SN}} / E_{\\mathrm{bind}} \\propto (V_{\\mathrm{crit}} / V_{\\mathrm{vir}})^2`).
- Dimensionless feedback-to-binding energy ratio :math:`E_{\\mathrm{fb}} / E_{\\mathrm{bind}}`.

References
----------
- Dekel, A., & Silk, J. (1986), ApJ, 303, 39 (the origin of dwarf galaxies,
  cold dark matter, and biased galaxy formation; critical virial velocity
  :math:`V_{\\mathrm{crit}} \\approx 100\\,\\mathrm{km\\,s^{-1}}` for supernova blowout).
- Hernquist, L. (1990), ApJ, 356, 359, Eq. 14 (analytical model for spherical
  galaxies and bulges; total potential energy :math:`W = -G M^2 / (6 a)`).
- Mo, H. J., Mao, S., & White, S. D. M. (1998), MNRAS, 295, 319, Eqs. 22–23
  (formation of galactic discs; NFW halo total binding energy and concentration
  form factor :math:`f_c`).
- Binney, J., & Tremaine, S. (2008), *Galactic Dynamics*, 2nd ed., Princeton
  University Press, §2.1–2.2 (gravitational potential energy of uniform spheres
  and spherical density models).
- Mo, H., van den Bosch, F., & White, S. (2010), *Galaxy Formation and Evolution*,
  Cambridge University Press, §5.4 & §8.4 (halo binding energies and supernova
  feedback blowout).
"""

from __future__ import annotations

import math
from dataclasses import dataclass
from typing import Any

__all__ = [
    "AU_CM",
    "DEKEL_SILK86_VCRIT_KMS",
    "G_CGS",
    "GM_SUN_CGS",
    "KM_CM",
    "KPC_CM",
    "MSUN_G",
    "PC_CM",
    "HernquistBindingSummary",
    "NFWHaloBindingSummary",
    "dekel_silk86_blowout_ratio",
    "feedback_to_binding_ratio",
    "gas_unbinding_energy_erg",
    "hernquist_binding_energy_erg",
    "hernquist_binding_summary",
    "nfw_binding_energy_factor_fc",
    "nfw_halo_binding_energy_erg",
    "nfw_halo_binding_summary",
    "uniform_sphere_binding_energy_erg",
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

#: Canonical Dekel & Silk (1986, ApJ, 303, 39) critical virial velocity [km s^-1]
#: below which supernova-driven winds can unbind the ISM of dwarf galaxies.
DEKEL_SILK86_VCRIT_KMS: float = 100.0

#: Energy scale G * M_sun^2 / kpc [erg] = (GM)_sun * M_sun / kpc.
_G_MSUN2_PER_KPC_ERG: float = (GM_SUN_CGS * MSUN_G) / KPC_CM

#: Small-concentration threshold below which the alternating Maclaurin series
#: for f_c(c) is used to avoid catastrophic cancellation in float64.
_NFW_FC_SERIES_THRESHOLD: float = 0.02


@dataclass(frozen=True)
class HernquistBindingSummary:
    """Virial energetics summary for a Hernquist (1990) spherical mass profile.

    For a spherical Hernquist profile :math:`\\rho(r) = \\frac{M}{2\\pi} \\frac{a}{r(r+a)^3}`
    in virial equilibrium (:math:`2K + W = 0`), the total gravitational potential
    energy is :math:`W = -G M^2 / (6 a)` (Hernquist 1990, ApJ, 356, 359, Eq. 14),
    giving virial kinetic energy :math:`K = |W|/2 = G M^2 / (12 a)` and total
    binding energy :math:`|E| = |K + W| = |W|/2 = G M^2 / (12 a)`.

    Attributes
    ----------
    mass_msun : float
        Total Hernquist mass :math:`M` in :math:`M_\\odot`.
    scale_a_kpc : float
        Hernquist scale radius :math:`a` in kpc.
    potential_binding_energy_erg : float
        Magnitude of total gravitational potential energy :math:`|W| = G M^2 / (6 a)`
        in erg.
    virial_kinetic_energy_erg : float
        Virial equilibrium kinetic energy :math:`K = |W|/2 = G M^2 / (12 a)` in erg.
    total_binding_energy_erg : float
        Net virial binding energy :math:`|E| = |W| - K = G M^2 / (12 a)` in erg.
    """

    mass_msun: float
    scale_a_kpc: float
    potential_binding_energy_erg: float
    virial_kinetic_energy_erg: float
    total_binding_energy_erg: float


@dataclass(frozen=True)
class NFWHaloBindingSummary:
    """Gravitational binding energy and Dekel-Silk blowout summary for an NFW halo.

    Combines the Mo, Mao & White (1998, MNRAS, 295, 319, Eqs. 22–23) virialized
    NFW binding energy with the halo virial velocity
    :math:`V_{200} = \\sqrt{G M_{200} / r_{200}}` and the Dekel & Silk (1986)
    supernova blowout criterion.

    Attributes
    ----------
    m200_msun : float
        Halo virial mass :math:`M_{200}` in :math:`M_\\odot`.
    r200_kpc : float
        Halo virial radius :math:`r_{200}` in kpc.
    concentration_c : float
        NFW halo concentration parameter :math:`c = r_{200} / r_s`.
    f_c : float
        Mo, Mao & White (1998, Eq. 23) dimensionless binding-energy form factor
        :math:`f_c(c)`.
    e_bind_erg : float
        Total virialized NFW halo binding energy
        :math:`E_{\\mathrm{bind}} = \\frac{1}{2} f_c G M_{200}^2 / r_{200}` in erg.
    potential_energy_erg : float
        Magnitude of the NFW gravitational potential energy
        :math:`|W| = 2 E_{\\mathrm{bind}} = f_c G M_{200}^2 / r_{200}` in erg.
    virial_velocity_kms : float
        Halo circular velocity at :math:`r_{200}`,
        :math:`V_{200} = \\sqrt{G M_{200} / r_{200}}`, in :math:`\\mathrm{km\\,s^{-1}}`.
    blowout_ratio : float
        Dekel & Silk (1986) blowout energy ratio
        :math:`(V_{\\mathrm{crit}} / V_{200})^2`.
    blowout_susceptible : bool
        ``True`` if :math:`V_{200} < V_{\\mathrm{crit}}`, indicating susceptibility
        to supernova-driven gas blowout.
    """

    m200_msun: float
    r200_kpc: float
    concentration_c: float
    f_c: float
    e_bind_erg: float
    potential_energy_erg: float
    virial_velocity_kms: float
    blowout_ratio: float
    blowout_susceptible: bool


def _is_bool_like(value: Any) -> bool:
    return isinstance(value, bool) or type(value).__name__ == "bool_"


def _validate_positive(value: Any, name: str) -> float:
    if _is_bool_like(value) or not isinstance(value, (int, float)):
        raise ValueError(f"{name} must be a finite positive real number, got {type(value).__name__}")
    out = float(value)
    if not math.isfinite(out) or out <= 0.0:
        raise ValueError(f"{name} must be finite and strictly positive, got {value!r}")
    return out


def _ensure_finite_positive_result(value: float, label: str) -> float:
    if not math.isfinite(value) or value <= 0.0:
        raise ValueError(f"Computed {label} overflowed or underflowed to {value!r}")
    return value


def uniform_sphere_binding_energy_erg(mass_msun: float, radius_kpc: float) -> float:
    """Compute the gravitational self-binding energy of a uniform-density sphere in erg.

    Evaluates the exact classical result (Binney & Tremaine 2008, Eq. 2.41):

    .. math::

        |W| = \\frac{3}{5} \\frac{G M^2}{R}

    Parameters
    ----------
    mass_msun : float
        Total sphere mass :math:`M` in :math:`M_\\odot` (finite, :math:`> 0`).
    radius_kpc : float
        Sphere radius :math:`R` in kpc (finite, :math:`> 0`).

    Returns
    -------
    float
        Gravitational self-binding energy :math:`|W|` in erg.

    Raises
    ------
    ValueError
        If ``mass_msun`` or ``radius_kpc`` is boolean, non-numeric, non-finite,
        or non-positive, or if the result overflows/underflows IEEE-754 float64.
    """
    m = _validate_positive(mass_msun, "mass_msun")
    r = _validate_positive(radius_kpc, "radius_kpc")
    energy = 0.6 * (m / r) * m * _G_MSUN2_PER_KPC_ERG
    return _ensure_finite_positive_result(energy, "uniform_sphere_binding_energy_erg")


def hernquist_binding_energy_erg(mass_msun: float, scale_a_kpc: float) -> float:
    """Compute the Hernquist (1990) total gravitational potential binding energy in erg.

    Evaluates the exact analytical potential binding energy of a spherical
    Hernquist density profile :math:`\\rho(r) = \\frac{M}{2\\pi} \\frac{a}{r(r+a)^3}`
    (Hernquist 1990, ApJ, 356, 359, Eq. 14):

    .. math::

        |W| = \\frac{G M^2}{6 a}

    By the scalar virial theorem (:math:`2K + W = 0`), the corresponding virial
    kinetic energy is :math:`K = |W|/2 = G M^2 / (12 a)`.

    Parameters
    ----------
    mass_msun : float
        Total Hernquist mass :math:`M` in :math:`M_\\odot` (finite, :math:`> 0`).
    scale_a_kpc : float
        Hernquist scale radius :math:`a` in kpc (finite, :math:`> 0`).

    Returns
    -------
    float
        Total gravitational potential binding energy :math:`|W|` in erg.

    Raises
    ------
    ValueError
        If ``mass_msun`` or ``scale_a_kpc`` is boolean, non-numeric, non-finite,
        or non-positive, or if the result overflows/underflows IEEE-754 float64.
    """
    m = _validate_positive(mass_msun, "mass_msun")
    a = _validate_positive(scale_a_kpc, "scale_a_kpc")
    energy = ((m / a) * m * _G_MSUN2_PER_KPC_ERG) / 6.0
    return _ensure_finite_positive_result(energy, "hernquist_binding_energy_erg")


def hernquist_binding_summary(mass_msun: float, scale_a_kpc: float) -> HernquistBindingSummary:
    """Build a complete virial energetics summary for a Hernquist (1990) sphere.

    Parameters
    ----------
    mass_msun : float
        Total Hernquist mass :math:`M` in :math:`M_\\odot` (finite, :math:`> 0`).
    scale_a_kpc : float
        Hernquist scale radius :math:`a` in kpc (finite, :math:`> 0`).

    Returns
    -------
    HernquistBindingSummary
        Frozen dataclass containing :math:`|W|`, virial kinetic energy :math:`K = |W|/2`,
        and net binding energy :math:`|E| = |W|/2`.
    """
    m = _validate_positive(mass_msun, "mass_msun")
    a = _validate_positive(scale_a_kpc, "scale_a_kpc")
    w_abs = hernquist_binding_energy_erg(m, a)
    half_w = _ensure_finite_positive_result(0.5 * w_abs, "virial_kinetic_energy_erg")
    return HernquistBindingSummary(
        mass_msun=m,
        scale_a_kpc=a,
        potential_binding_energy_erg=w_abs,
        virial_kinetic_energy_erg=half_w,
        total_binding_energy_erg=half_w,
    )


def nfw_binding_energy_factor_fc(concentration_c: float) -> float:
    """Compute the Mo, Mao & White (1998, Eq. 23) NFW binding-energy form factor :math:`f_c`.

    For a virialized Navarro-Frenk-White (NFW) halo of mass :math:`M_{200}`, virial
    radius :math:`r_{200}`, and concentration :math:`c = r_{200} / r_s`, the total
    binding energy is :math:`|E_{\\mathrm{bind}}| = \\frac{1}{2} f_c(c) G M_{200}^2 / r_{200}`,
    where (Mo, Mao & White 1998, MNRAS, 295, 319, Eq. 23; Mo, van den Bosch &
    White 2010, §5.4):

    .. math::

        f_c(c) = \\frac{c}{2}
        \\frac{1 - (1 + c)^{-2} - 2 \\ln(1 + c) / (1 + c)}
             {\\left[\\ln(1 + c) - c / (1 + c)\\right]^2}

    For :math:`c < 0.02`, an exact alternating Maclaurin expansion of the
    numerator and denominator is used to avoid catastrophic float64 cancellation,
    smoothly recovering the :math:`\\rho \\propto r^{-1}` cusp limit
    :math:`\\lim_{c \\to 0^+} f_c(c) = 2/3`. The function is strictly increasing
    with :math:`c`, with :math:`f_c(5) \\approx 1.021` and :math:`f_c(10) \\approx 1.254`.

    Parameters
    ----------
    concentration_c : float
        NFW halo concentration parameter :math:`c = r_{200} / r_s` (finite, :math:`> 0`).

    Returns
    -------
    float
        Dimensionless NFW binding-energy form factor :math:`f_c(c) > 2/3`.

    Raises
    ------
    ValueError
        If ``concentration_c`` is boolean, non-numeric, non-finite, or non-positive,
        or if the result overflows IEEE-754 float64.
    """
    c = _validate_positive(concentration_c, "concentration_c")
    inv_one_plus_c = 1.0 / (1.0 + c)

    if c < _NFW_FC_SERIES_THRESHOLD:
        # Exact Taylor factorizations:
        #   1 - (1+c)^(-2) - 2*ln(1+c)/(1+c) = (c^3 / (1+c)^2) * sum_{m>=0} (-1)^m * 2 / ((m+3)*(m+2)) * c^m
        #   ln(1+c) - c/(1+c)                = c^2 * sum_{m>=0} (-1)^m * (m+1) / (m+2) * c^m
        # Canceling c^4 algebraically eliminates all catastrophic subtraction.
        h_sum = 0.0
        g_sum = 0.0
        c_pow = 1.0
        sign = 1.0
        for m in range(12):
            h_sum += sign * (2.0 / ((m + 3) * (m + 2))) * c_pow
            g_sum += sign * ((m + 1) / (m + 2)) * c_pow
            c_pow *= c
            sign = -sign
        fc = 0.5 * (h_sum * inv_one_plus_c * inv_one_plus_c) / (g_sum * g_sum)
        return _ensure_finite_positive_result(fc, "nfw_binding_energy_factor_fc")

    ln_1pc = math.log1p(c)
    numerator = 1.0 - inv_one_plus_c * inv_one_plus_c - 2.0 * ln_1pc * inv_one_plus_c
    denom = ln_1pc - c * inv_one_plus_c
    fc = 0.5 * c * (numerator / (denom * denom))
    return _ensure_finite_positive_result(fc, "nfw_binding_energy_factor_fc")


def nfw_halo_binding_energy_erg(
    m200_msun: float,
    r200_kpc: float,
    concentration_c: float,
) -> float:
    """Compute the total gravitational binding energy of a virialized NFW halo in erg.

    Evaluates Mo, Mao & White (1998, MNRAS, 295, 319, Eqs. 22–23):

    .. math::

        E_{\\mathrm{bind}} = \\frac{1}{2} f_c(c) \\frac{G M_{200}^2}{r_{200}}

    Parameters
    ----------
    m200_msun : float
        Halo virial mass :math:`M_{200}` in :math:`M_\\odot` (finite, :math:`> 0`).
    r200_kpc : float
        Halo virial radius :math:`r_{200}` in kpc (finite, :math:`> 0`).
    concentration_c : float
        NFW halo concentration :math:`c = r_{200} / r_s` (finite, :math:`> 0`).

    Returns
    -------
    float
        Total virialized NFW halo gravitational binding energy :math:`E_{\\mathrm{bind}}`
        in erg.

    Raises
    ------
    ValueError
        If any argument is boolean, non-numeric, non-finite, or non-positive,
        or if the result overflows/underflows IEEE-754 float64.
    """
    m200 = _validate_positive(m200_msun, "m200_msun")
    r200 = _validate_positive(r200_kpc, "r200_kpc")
    fc = nfw_binding_energy_factor_fc(concentration_c)
    energy = 0.5 * fc * (m200 / r200) * m200 * _G_MSUN2_PER_KPC_ERG
    return _ensure_finite_positive_result(energy, "nfw_halo_binding_energy_erg")


def gas_unbinding_energy_erg(m_gas_msun: float, v_esc_kms: float) -> float:
    """Compute the minimum kinetic energy required to unbind a gas reservoir in erg.

    Evaluates the classical escape kinetic energy:

    .. math::

        E_{\\mathrm{unbind}} = \\frac{1}{2} M_{\\mathrm{gas}} v_{\\mathrm{esc}}^2

    Parameters
    ----------
    m_gas_msun : float
        Gas reservoir mass :math:`M_{\\mathrm{gas}}` in :math:`M_\\odot`
        (finite, :math:`> 0`).
    v_esc_kms : float
        Local or halo escape velocity :math:`v_{\\mathrm{esc}}` in
        :math:`\\mathrm{km\\,s^{-1}}` (finite, :math:`> 0`).

    Returns
    -------
    float
        Minimum kinetic energy :math:`E_{\\mathrm{unbind}}` in erg required to
        unbind the gas mass to infinity.

    Raises
    ------
    ValueError
        If ``m_gas_msun`` or ``v_esc_kms`` is boolean, non-numeric, non-finite,
        or non-positive, or if the result overflows/underflows IEEE-754 float64.
    """
    m_gas = _validate_positive(m_gas_msun, "m_gas_msun")
    v_esc = _validate_positive(v_esc_kms, "v_esc_kms")
    v_cm_s = v_esc * KM_CM
    energy = 0.5 * (m_gas * MSUN_G) * v_cm_s * v_cm_s
    return _ensure_finite_positive_result(energy, "gas_unbinding_energy_erg")


def dekel_silk86_blowout_ratio(
    v_vir_kms: float,
    *,
    v_crit_kms: float = DEKEL_SILK86_VCRIT_KMS,
) -> tuple[float, bool]:
    """Evaluate the Dekel & Silk (1986) supernova gas-blowout criterion for dwarf halos.

    Dekel & Silk (1986, ApJ, 303, 39; see also Mo, van den Bosch & White 2010, §8.4)
    showed that the ratio of supernova feedback energy to gas gravitational binding
    energy scales inversely with the square of the halo virial velocity:

    .. math::

        \\frac{E_{\\mathrm{SN}}}{E_{\\mathrm{bind}}}
        \\propto \\left(\\frac{V_{\\mathrm{crit}}}{V_{\\mathrm{vir}}}\\right)^2

    with :math:`V_{\\mathrm{crit}} \\approx 100\\,\\mathrm{km\\,s^{-1}}`. Halos with
    :math:`V_{\\mathrm{vir}} < V_{\\mathrm{crit}}` have ratio :math:`> 1` and are
    susceptible to catastrophic supernova-driven gas blowout.

    Parameters
    ----------
    v_vir_kms : float
        Halo virial circular velocity :math:`V_{\\mathrm{vir}}` in
        :math:`\\mathrm{km\\,s^{-1}}` (finite, :math:`> 0`).
    v_crit_kms : float, optional
        Critical blowout velocity threshold :math:`V_{\\mathrm{crit}}` in
        :math:`\\mathrm{km\\,s^{-1}}` (finite, :math:`> 0`). Default is ``100.0``.

    Returns
    -------
    tuple[float, bool]
        ``(blowout_ratio, blowout_susceptible)``, where
        ``blowout_ratio = (v_crit_kms / v_vir_kms) ** 2`` and
        ``blowout_susceptible = v_vir_kms < v_crit_kms``.

    Raises
    ------
    ValueError
        If ``v_vir_kms`` or ``v_crit_kms`` is boolean, non-numeric, non-finite,
        or non-positive, or if the ratio overflows/underflows IEEE-754 float64.
    """
    v_vir = _validate_positive(v_vir_kms, "v_vir_kms")
    v_crit = _validate_positive(v_crit_kms, "v_crit_kms")
    vel_ratio = v_crit / v_vir
    ratio = _ensure_finite_positive_result(vel_ratio * vel_ratio, "dekel_silk86_blowout_ratio")
    return ratio, (v_vir < v_crit)


def feedback_to_binding_ratio(e_feedback_erg: float, e_binding_erg: float) -> float:
    """Compute the dimensionless feedback-to-binding energy ratio :math:`E_{\\mathrm{fb}} / E_{\\mathrm{bind}}`.

    Values exceeding unity (:math:`> 1`) indicate that the injected feedback energy
    is energetically sufficient to unbind the gas reservoir (neglecting radiative
    cooling losses).

    Parameters
    ----------
    e_feedback_erg : float
        Injected feedback energy :math:`E_{\\mathrm{fb}}` in erg (finite, :math:`> 0`).
    e_binding_erg : float
        Gravitational binding energy :math:`E_{\\mathrm{bind}}` in erg (finite, :math:`> 0`).

    Returns
    -------
    float
        Dimensionless ratio :math:`E_{\\mathrm{fb}} / E_{\\mathrm{bind}}`.

    Raises
    ------
    ValueError
        If ``e_feedback_erg`` or ``e_binding_erg`` is boolean, non-numeric,
        non-finite, or non-positive, or if the ratio overflows/underflows float64.
    """
    e_fb = _validate_positive(e_feedback_erg, "e_feedback_erg")
    e_bind = _validate_positive(e_binding_erg, "e_binding_erg")
    return _ensure_finite_positive_result(e_fb / e_bind, "feedback_to_binding_ratio")


def nfw_halo_binding_summary(
    m200_msun: float,
    r200_kpc: float,
    concentration_c: float,
    *,
    v_crit_kms: float = DEKEL_SILK86_VCRIT_KMS,
) -> NFWHaloBindingSummary:
    """Build a complete NFW halo gravitational binding and blowout summary.

    Computes the Mo, Mao & White (1998) form factor :math:`f_c(c)`, total binding
    energy :math:`E_{\\mathrm{bind}}`, potential energy magnitude :math:`|W| = 2 E_{\\mathrm{bind}}`,
    halo virial circular velocity :math:`V_{200} = \\sqrt{G M_{200} / r_{200}}`,
    and the Dekel & Silk (1986) blowout diagnostic.

    Parameters
    ----------
    m200_msun : float
        Halo virial mass :math:`M_{200}` in :math:`M_\\odot` (finite, :math:`> 0`).
    r200_kpc : float
        Halo virial radius :math:`r_{200}` in kpc (finite, :math:`> 0`).
    concentration_c : float
        NFW halo concentration :math:`c = r_{200} / r_s` (finite, :math:`> 0`).
    v_crit_kms : float, optional
        Dekel & Silk (1986) critical blowout velocity in :math:`\\mathrm{km\\,s^{-1}}`
        (finite, :math:`> 0`). Default is ``100.0``.

    Returns
    -------
    NFWHaloBindingSummary
        Frozen dataclass bundling all NFW binding and blowout quantities.
    """
    m200 = _validate_positive(m200_msun, "m200_msun")
    r200 = _validate_positive(r200_kpc, "r200_kpc")
    c = _validate_positive(concentration_c, "concentration_c")
    fc = nfw_binding_energy_factor_fc(c)
    e_bind = nfw_halo_binding_energy_erg(m200, r200, c)
    w_abs = _ensure_finite_positive_result(2.0 * e_bind, "potential_energy_erg")
    v200_cm_s = math.sqrt((m200 / r200) * (GM_SUN_CGS / KPC_CM))
    v200_kms = _ensure_finite_positive_result(v200_cm_s / KM_CM, "virial_velocity_kms")
    blowout_ratio, susceptible = dekel_silk86_blowout_ratio(v200_kms, v_crit_kms=v_crit_kms)
    return NFWHaloBindingSummary(
        m200_msun=m200,
        r200_kpc=r200,
        concentration_c=c,
        f_c=fc,
        e_bind_erg=e_bind,
        potential_energy_erg=w_abs,
        virial_velocity_kms=v200_kms,
        blowout_ratio=blowout_ratio,
        blowout_susceptible=susceptible,
    )
