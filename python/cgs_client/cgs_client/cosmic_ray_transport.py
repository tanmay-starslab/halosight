"""Pure-Python cosmic-ray transport, diffusion, Alfvén-wave heating, and hadronic cooling physics.

Zero-dependency, offline utilities for computing cosmic-ray (CR) rigidity/energy-dependent
isotropic diffusion coefficients, 1D RMS diffusion length and timescale conversions,
relativistic CR pressure, hadronic inelastic proton-proton pion-production and Coulomb
thermalization loss timescales, Alfvén-wave streaming heating rates, and calorimetric
efficiency fractions in the circumgalactic and interstellar media (CGM/ISM) without
requiring ``astropy`` or ``scipy``.

All physical constants follow CODATA 2018 / SI 2019 exact CGS values and
IAU 2012/2015 astronomical definitions.

References
----------
- Strong, A. W., Moskalenko, I. V., & Ptuskin, V. S. (2007), ARA&A, 45, 221
  (cosmic-ray propagation, diffusion scaling :math:`D(E) = D_0 (E/E_0)^\\delta`,
  and Galactic transport timescales).
- Enßlin, T. A., Pfrommer, C., Springel, V., & Jubelgas, M. (2007), A&A, 473, 41
  (cosmic-ray pressure, hadronic pion-production and Coulomb loss timescales in
  galaxies and galaxy clusters).
- Guo, F., & Oh, S. P. (2008), MNRAS, 384, 251 (feedback heating by cosmic rays
  in clusters of galaxies; hadronic and Coulomb cooling rates).
- Wiener, J., Oh, S. P., & Guo, F. (2013), MNRAS, 434, 2209 (cosmic-ray streaming
  and Alfvén-wave heating :math:`\\mathcal{H}_{\\mathrm{CR}} = v_A |\\nabla P_{\\mathrm{CR}}|`).
- Ruszkowski, M., Yang, H.-Y. K., & Zweibel, E. (2017), ApJ, 834, 208 (global
  simulations of galactic winds driven by cosmic-ray streaming and diffusion).
- Zweibel, E. G. (2017), Physics of Plasmas, 24, 055402 (basis for cosmic-ray
  feedback: streaming instability, Alfvén-wave heating, and microphysics of CR transport).
"""

from __future__ import annotations

import math
from dataclasses import dataclass
from typing import Any

__all__ = [
    "AU_CM",
    "DEFAULT_D0_CM2_S",
    "DEFAULT_DELTA",
    "DEFAULT_E0_GEV",
    "DEFAULT_GAMMA_CR",
    "DEFAULT_T_COUL_1CM3_MYR",
    "DEFAULT_T_HAD_1CM3_MYR",
    "JULIAN_YEAR_S",
    "KM_CM",
    "KPC_CM",
    "MYR_S",
    "PC_CM",
    "CosmicRayTransportParams",
    "CosmicRayTransportSummary",
    "cr_alfven_heating_rate_cgs",
    "cr_calorimetric_fraction",
    "cr_coulomb_loss_time_myr",
    "cr_diffusion_coeff_cm2_s",
    "cr_diffusion_length_kpc",
    "cr_diffusion_time_myr",
    "cr_hadronic_loss_time_myr",
    "cr_pressure_cgs",
    "cr_total_loss_time_myr",
    "cr_transport_summary",
]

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

#: Exact Julian megayear [s] (10^6 Julian years).
MYR_S: float = 1.0e6 * JULIAN_YEAR_S

#: Canonical isotropic Galactic CR diffusion coefficient at 1 GeV [cm^2 s^-1]
#: (Strong, Moskalenko & Ptuskin 2007).
DEFAULT_D0_CM2_S: float = 3.0e28

#: Default reference kinetic energy / rigidity pivot [GeV].
DEFAULT_E0_GEV: float = 1.0

#: Default Kolmogorov turbulence diffusion power-law index (Strong et al. 2007).
DEFAULT_DELTA: float = 0.33

#: Default ultra-relativistic cosmic-ray adiabatic index gamma_CR = 4/3.
DEFAULT_GAMMA_CR: float = 4.0 / 3.0

#: Canonical hadronic p-p pion-production loss timescale at n_H = 1 cm^-3 [Myr]
#: (Enßlin et al. 2007; Guo & Oh 2008).
DEFAULT_T_HAD_1CM3_MYR: float = 50.0

#: Canonical Coulomb thermalization loss timescale for GeV protons at n_e = 1 cm^-3 [Myr]
#: (Enßlin et al. 2007; Guo & Oh 2008).
DEFAULT_T_COUL_1CM3_MYR: float = 150.0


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


def _validate_gamma_cr(value: float, name: str = "gamma_cr") -> float:
    out = _require_finite_float(value, name)
    if out <= 1.0:
        raise ValueError(f"{name} must be strictly greater than 1.0, got {value!r}")
    return out


@dataclass(frozen=True)
class CosmicRayTransportParams:
    """Validated physical parameter bundle for cosmic-ray transport and cooling models.

    Attributes
    ----------
    d0_cm2_s : float
        Normalization of the isotropic CR diffusion coefficient at ``e0_gev``
        in :math:`\\mathrm{cm^2\\,s^{-1}}`.
    e0_gev : float
        Reference pivot energy in :math:`\\mathrm{GeV}`.
    delta : float
        Power-law slope of the diffusion coefficient :math:`D(E) \\propto E^\\delta`
        (non-negative; Kolmogorov turbulence corresponds to :math:`\\delta \\approx 0.33`).
    gamma_cr : float
        Cosmic-ray adiabatic index (:math:`> 1.0`; :math:`4/3` for ultra-relativistic protons).
    t_had_1cm3_myr : float
        Hadronic inelastic :math:`p\\text{--}p` pion-production cooling timescale at
        :math:`n_{\\mathrm{H}} = 1\\,\\mathrm{cm}^{-3}` in :math:`\\mathrm{Myr}`.
    t_coul_1cm3_myr : float
        Coulomb thermalization loss timescale for GeV protons at
        :math:`n_e = 1\\,\\mathrm{cm}^{-3}` in :math:`\\mathrm{Myr}`.
    """

    d0_cm2_s: float = DEFAULT_D0_CM2_S
    e0_gev: float = DEFAULT_E0_GEV
    delta: float = DEFAULT_DELTA
    gamma_cr: float = DEFAULT_GAMMA_CR
    t_had_1cm3_myr: float = DEFAULT_T_HAD_1CM3_MYR
    t_coul_1cm3_myr: float = DEFAULT_T_COUL_1CM3_MYR

    def __post_init__(self) -> None:
        _validate_positive(self.d0_cm2_s, "d0_cm2_s")
        _validate_positive(self.e0_gev, "e0_gev")
        _validate_non_negative(self.delta, "delta")
        _validate_gamma_cr(self.gamma_cr, "gamma_cr")
        _validate_positive(self.t_had_1cm3_myr, "t_had_1cm3_myr")
        _validate_positive(self.t_coul_1cm3_myr, "t_coul_1cm3_myr")


@dataclass(frozen=True)
class CosmicRayTransportSummary:
    """Self-consistent snapshot of CR transport, cooling, heating, and calorimetry.

    Attributes
    ----------
    diffusion_coeff_cm2_s : float
        Isotropic CR diffusion coefficient :math:`D(E)` in :math:`\\mathrm{cm^2\\,s^{-1}}`.
    diffusion_time_myr : float
        Diffusive escape timescale :math:`t_{\\mathrm{diff}} = \\ell^2 / (2 D)`
        in :math:`\\mathrm{Myr}`.
    pressure_cgs : float
        Cosmic-ray pressure :math:`P_{\\mathrm{CR}} = (\\gamma_{\\mathrm{CR}} - 1) e_{\\mathrm{CR}}`
        in :math:`\\mathrm{dyn\\,cm^{-2}}`.
    hadronic_loss_time_myr : float
        Hadronic :math:`p\\text{--}p` cooling timescale :math:`t_{\\mathrm{had}}` in
        :math:`\\mathrm{Myr}`.
    coulomb_loss_time_myr : float
        Coulomb thermalization timescale :math:`t_{\\mathrm{coul}}` in :math:`\\mathrm{Myr}`.
    total_loss_time_myr : float
        Combined cooling timescale :math:`(t_{\\mathrm{had}}^{-1} + t_{\\mathrm{coul}}^{-1})^{-1}`
        in :math:`\\mathrm{Myr}`.
    calorimetric_fraction : float
        Calorimetric efficiency :math:`f_{\\mathrm{cal}} = t_{\\mathrm{esc}} /
        (t_{\\mathrm{esc}} + t_{\\mathrm{loss}}) \\in (0, 1)`.
    alfven_heating_rate_cgs : float
        Alfvén-wave streaming heating rate :math:`\\mathcal{H}_{\\mathrm{CR}} =
        v_A |\\nabla P_{\\mathrm{CR}}|` in :math:`\\mathrm{erg\\,cm^{-3}\\,s^{-1}}`.
    """

    diffusion_coeff_cm2_s: float
    diffusion_time_myr: float
    pressure_cgs: float
    hadronic_loss_time_myr: float
    coulomb_loss_time_myr: float
    total_loss_time_myr: float
    calorimetric_fraction: float
    alfven_heating_rate_cgs: float


def cr_diffusion_coeff_cm2_s(
    energy_gev: float,
    *,
    d0_cm2_s: float = DEFAULT_D0_CM2_S,
    e0_gev: float = DEFAULT_E0_GEV,
    delta: float = DEFAULT_DELTA,
) -> float:
    """Compute energy-dependent isotropic cosmic-ray diffusion coefficient :math:`D(E)`.

    Evaluates the standard power-law diffusion scaling used in Galactic and CGM
    cosmic-ray transport models (Strong, Moskalenko & Ptuskin 2007):

    .. math::

        D(E) = D_0 \\left(\\frac{E}{E_0}\\right)^\\delta

    Parameters
    ----------
    energy_gev : float
        Cosmic-ray particle kinetic energy (or rigidity proxy for relativistic
        protons) in :math:`\\mathrm{GeV}` (strictly positive).
    d0_cm2_s : float, optional
        Diffusion coefficient normalization at ``e0_gev`` in
        :math:`\\mathrm{cm^2\\,s^{-1}}` (default ``3.0e28``).
    e0_gev : float, optional
        Reference energy pivot in :math:`\\mathrm{GeV}` (default ``1.0``).
    delta : float, optional
        Power-law index :math:`\\delta \\ge 0` (default ``0.33``, Kolmogorov scaling).

    Returns
    -------
    float
        Isotropic CR diffusion coefficient :math:`D(E)` in :math:`\\mathrm{cm^2\\,s^{-1}}`.
        Returns exact ``d0_cm2_s`` when ``energy_gev == e0_gev``.
    """
    e = _validate_positive(energy_gev, "energy_gev")
    d0 = _validate_positive(d0_cm2_s, "d0_cm2_s")
    e0 = _validate_positive(e0_gev, "e0_gev")
    slope = _validate_non_negative(delta, "delta")

    if e == e0 or slope == 0.0:
        return d0

    ratio = e / e0
    try:
        scale = math.pow(ratio, slope)
    except OverflowError as exc:
        raise ValueError(
            f"diffusion scaling (energy_gev/e0_gev)**delta overflowed for "
            f"energy_gev={energy_gev!r}, e0_gev={e0_gev!r}, delta={delta!r}"
        ) from exc

    result = d0 * scale
    if not math.isfinite(result):
        raise ValueError(
            f"cr_diffusion_coeff_cm2_s overflowed to non-finite value for "
            f"energy_gev={energy_gev!r}, d0_cm2_s={d0_cm2_s!r}, delta={delta!r}"
        )
    return result


def cr_diffusion_length_kpc(diffusion_cm2_s: float, time_myr: float) -> float:
    """Compute the 1D RMS cosmic-ray diffusion length :math:`\\ell = \\sqrt{2 D t}`.

    Parameters
    ----------
    diffusion_cm2_s : float
        Isotropic CR diffusion coefficient :math:`D` in :math:`\\mathrm{cm^2\\,s^{-1}}`
        (strictly positive).
    time_myr : float
        Diffusion elapsed time :math:`t` in :math:`\\mathrm{Myr}` (strictly positive).

    Returns
    -------
    float
        RMS 1D diffusion length :math:`\\ell` in :math:`\\mathrm{kpc}`.
    """
    d_val = _validate_positive(diffusion_cm2_s, "diffusion_cm2_s")
    t_myr = _validate_positive(time_myr, "time_myr")

    t_s = t_myr * MYR_S
    ell_cm2 = 2.0 * d_val * t_s
    if not math.isfinite(ell_cm2):
        raise ValueError(f"2 * D * t overflowed for diffusion_cm2_s={diffusion_cm2_s!r}, time_myr={time_myr!r}")
    return math.sqrt(ell_cm2) / KPC_CM


def cr_diffusion_time_myr(length_kpc: float, diffusion_cm2_s: float) -> float:
    """Compute the 1D RMS cosmic-ray diffusion timescale :math:`t = \\ell^2 / (2 D)`.

    Exact analytical inverse of :func:`cr_diffusion_length_kpc`.

    Parameters
    ----------
    length_kpc : float
        Characteristic diffusion length scale :math:`\\ell` in :math:`\\mathrm{kpc}`
        (strictly positive).
    diffusion_cm2_s : float
        Isotropic CR diffusion coefficient :math:`D` in :math:`\\mathrm{cm^2\\,s^{-1}}`
        (strictly positive).

    Returns
    -------
    float
        Diffusion timescale :math:`t` in :math:`\\mathrm{Myr}`.
    """
    ell_kpc = _validate_positive(length_kpc, "length_kpc")
    d_val = _validate_positive(diffusion_cm2_s, "diffusion_cm2_s")

    ell_cm = ell_kpc * KPC_CM
    t_s = (ell_cm * ell_cm) / (2.0 * d_val)
    result = t_s / MYR_S
    if not math.isfinite(result):
        raise ValueError(
            f"cr_diffusion_time_myr overflowed for length_kpc={length_kpc!r}, diffusion_cm2_s={diffusion_cm2_s!r}"
        )
    return result


def cr_pressure_cgs(
    energy_density_erg_cm3: float,
    *,
    gamma_cr: float = DEFAULT_GAMMA_CR,
) -> float:
    """Compute relativistic cosmic-ray pressure :math:`P_{\\mathrm{CR}}`.

    Evaluates the ideal relativistic fluid equation of state
    (Enßlin et al. 2007; Zweibel 2017):

    .. math::

        P_{\\mathrm{CR}} = (\\gamma_{\\mathrm{CR}} - 1) e_{\\mathrm{CR}}

    which reduces to :math:`P_{\\mathrm{CR}} = \\tfrac{1}{3} e_{\\mathrm{CR}}` for
    ultra-relativistic cosmic rays (:math:`\\gamma_{\\mathrm{CR}} = 4/3`).

    Parameters
    ----------
    energy_density_erg_cm3 : float
        Cosmic-ray energy density :math:`e_{\\mathrm{CR}}` in
        :math:`\\mathrm{erg\\,cm^{-3}}` (strictly positive).
    gamma_cr : float, optional
        Cosmic-ray adiabatic index :math:`\\gamma_{\\mathrm{CR}} > 1`
        (default ``4.0 / 3.0``).

    Returns
    -------
    float
        Cosmic-ray pressure :math:`P_{\\mathrm{CR}}` in :math:`\\mathrm{dyn\\,cm^{-2}}`.
    """
    e_cr = _validate_positive(energy_density_erg_cm3, "energy_density_erg_cm3")
    gamma = _validate_gamma_cr(gamma_cr, "gamma_cr")

    result = (gamma - 1.0) * e_cr
    if not math.isfinite(result):
        raise ValueError(
            f"cr_pressure_cgs overflowed for energy_density_erg_cm3={energy_density_erg_cm3!r}, gamma_cr={gamma_cr!r}"
        )
    return result


def cr_hadronic_loss_time_myr(
    n_h_cm3: float,
    *,
    t_had_1cm3_myr: float = DEFAULT_T_HAD_1CM3_MYR,
) -> float:
    """Compute hadronic inelastic :math:`p\\text{--}p` pion-production cooling timescale.

    Relativistic cosmic-ray protons collide inelastically with ambient thermal
    nucleons, producing neutral and charged pions that decay into gamma rays,
    neutrinos, and secondary electrons/positrons (Enßlin et al. 2007;
    Guo & Oh 2008):

    .. math::

        t_{\\mathrm{had}} = \\frac{t_{\\mathrm{had},1}}{n_{\\mathrm{H}}}

    Parameters
    ----------
    n_h_cm3 : float
        Ambient hydrogen number density :math:`n_{\\mathrm{H}}` in
        :math:`\\mathrm{cm^{-3}}` (strictly positive).
    t_had_1cm3_myr : float, optional
        Normalization timescale at :math:`n_{\\mathrm{H}} = 1\\,\\mathrm{cm}^{-3}`
        in :math:`\\mathrm{Myr}` (default ``50.0``).

    Returns
    -------
    float
        Hadronic loss timescale :math:`t_{\\mathrm{had}}` in :math:`\\mathrm{Myr}`.
    """
    n_h = _validate_positive(n_h_cm3, "n_h_cm3")
    t0 = _validate_positive(t_had_1cm3_myr, "t_had_1cm3_myr")

    result = t0 / n_h
    if not math.isfinite(result):
        raise ValueError(
            f"cr_hadronic_loss_time_myr overflowed for n_h_cm3={n_h_cm3!r}, t_had_1cm3_myr={t_had_1cm3_myr!r}"
        )
    return result


def cr_coulomb_loss_time_myr(
    n_e_cm3: float,
    *,
    t_coul_1cm3_myr: float = DEFAULT_T_COUL_1CM3_MYR,
) -> float:
    """Compute Coulomb thermalization loss timescale for GeV cosmic-ray protons.

    Evaluates the collisional energy-transfer timescale from relativistic protons
    to thermal free electrons in an ionized plasma (Enßlin et al. 2007;
    Guo & Oh 2008):

    .. math::

        t_{\\mathrm{coul}} = \\frac{t_{\\mathrm{coul},1}}{n_e}

    Parameters
    ----------
    n_e_cm3 : float
        Free electron number density :math:`n_e` in :math:`\\mathrm{cm^{-3}}`
        (strictly positive).
    t_coul_1cm3_myr : float, optional
        Normalization timescale at :math:`n_e = 1\\,\\mathrm{cm}^{-3}` in
        :math:`\\mathrm{Myr}` (default ``150.0``).

    Returns
    -------
    float
        Coulomb loss timescale :math:`t_{\\mathrm{coul}}` in :math:`\\mathrm{Myr}`.
    """
    n_e = _validate_positive(n_e_cm3, "n_e_cm3")
    t0 = _validate_positive(t_coul_1cm3_myr, "t_coul_1cm3_myr")

    result = t0 / n_e
    if not math.isfinite(result):
        raise ValueError(
            f"cr_coulomb_loss_time_myr overflowed for n_e_cm3={n_e_cm3!r}, t_coul_1cm3_myr={t_coul_1cm3_myr!r}"
        )
    return result


def cr_total_loss_time_myr(
    n_h_cm3: float,
    n_e_cm3: float,
    *,
    t_had_1cm3_myr: float = DEFAULT_T_HAD_1CM3_MYR,
    t_coul_1cm3_myr: float = DEFAULT_T_COUL_1CM3_MYR,
) -> float:
    """Compute combined hadronic + Coulomb cosmic-ray cooling timescale.

    Combines the independent hadronic and Coulomb loss rates via harmonic sum
    (Enßlin et al. 2007; Guo & Oh 2008):

    .. math::

        t_{\\mathrm{loss}} = \\left(t_{\\mathrm{had}}^{-1} + t_{\\mathrm{coul}}^{-1}\\right)^{-1}

    Parameters
    ----------
    n_h_cm3 : float
        Ambient hydrogen number density :math:`n_{\\mathrm{H}}` in
        :math:`\\mathrm{cm^{-3}}` (strictly positive).
    n_e_cm3 : float
        Free electron number density :math:`n_e` in :math:`\\mathrm{cm^{-3}}`
        (strictly positive).
    t_had_1cm3_myr : float, optional
        Hadronic loss timescale at :math:`n_{\\mathrm{H}} = 1\\,\\mathrm{cm}^{-3}`
        in :math:`\\mathrm{Myr}` (default ``50.0``).
    t_coul_1cm3_myr : float, optional
        Coulomb loss timescale at :math:`n_e = 1\\,\\mathrm{cm}^{-3}` in
        :math:`\\mathrm{Myr}` (default ``150.0``).

    Returns
    -------
    float
        Combined CR energy loss timescale :math:`t_{\\mathrm{loss}}` in :math:`\\mathrm{Myr}`.
    """
    t_had = cr_hadronic_loss_time_myr(n_h_cm3, t_had_1cm3_myr=t_had_1cm3_myr)
    t_coul = cr_coulomb_loss_time_myr(n_e_cm3, t_coul_1cm3_myr=t_coul_1cm3_myr)

    t_min = min(t_had, t_coul)
    t_max = max(t_had, t_coul)
    return t_min / (1.0 + t_min / t_max)


def cr_alfven_heating_rate_cgs(
    v_alfven_kms: float,
    grad_p_cr_cgs_per_kpc: float,
) -> float:
    """Compute the cosmic-ray Alfvén-wave streaming heating rate :math:`\\mathcal{H}_{\\mathrm{CR}}`.

    Cosmic rays streaming down their pressure gradient excite self-generated
    Alfvén waves via the gyro-resonant streaming instability; wave damping
    transfers energy to the thermal plasma at the volumetric rate
    (Wiener, Oh & Guo 2013; Ruszkowski, Yang & Zweibel 2017; Zweibel 2017):

    .. math::

        \\mathcal{H}_{\\mathrm{CR}} = v_A |\\nabla P_{\\mathrm{CR}}|

    Parameters
    ----------
    v_alfven_kms : float
        Alfvén speed :math:`v_A = B / \\sqrt{4\\pi\\rho}` in
        :math:`\\mathrm{km\\,s^{-1}}` (strictly positive).
    grad_p_cr_cgs_per_kpc : float
        Magnitude of the cosmic-ray pressure gradient :math:`|\\nabla P_{\\mathrm{CR}}|`
        in :math:`\\mathrm{dyn\\,cm^{-2}\\,kpc^{-1}}` (strictly positive).

    Returns
    -------
    float
        Volumetric Alfvén-wave heating rate :math:`\\mathcal{H}_{\\mathrm{CR}}` in
        :math:`\\mathrm{erg\\,cm^{-3}\\,s^{-1}}`.
    """
    v_a_kms = _validate_positive(v_alfven_kms, "v_alfven_kms")
    grad_p_kpc = _validate_positive(grad_p_cr_cgs_per_kpc, "grad_p_cr_cgs_per_kpc")

    v_a_cm_s = v_a_kms * KM_CM
    grad_p_cgs = grad_p_kpc / KPC_CM
    result = v_a_cm_s * grad_p_cgs
    if not math.isfinite(result):
        raise ValueError(
            f"cr_alfven_heating_rate_cgs overflowed for v_alfven_kms={v_alfven_kms!r}, "
            f"grad_p_cr_cgs_per_kpc={grad_p_cr_cgs_per_kpc!r}"
        )
    return result


def cr_calorimetric_fraction(t_escape_myr: float, t_loss_myr: float) -> float:
    """Compute the cosmic-ray calorimetric efficiency fraction :math:`f_{\\mathrm{cal}}`.

    Quantifies the fraction of injected cosmic-ray energy lost to in-situ
    collisional (hadronic + Coulomb) cooling before escaping the galaxy or
    halo via diffusion/streaming/advection (Strong et al. 2007;
    Ruszkowski, Yang & Zweibel 2017):

    .. math::

        f_{\\mathrm{cal}} = \\frac{t_{\\mathrm{esc}}}{t_{\\mathrm{esc}} + t_{\\mathrm{loss}}}
        = \\frac{1}{1 + t_{\\mathrm{loss}} / t_{\\mathrm{esc}}}

    Approaches ``1`` in the calorimetric starburst limit
    (:math:`t_{\\mathrm{loss}} \\ll t_{\\mathrm{esc}}`) and ``0`` in the
    escape-dominated limit (:math:`t_{\\mathrm{esc}} \\ll t_{\\mathrm{loss}}`).

    Parameters
    ----------
    t_escape_myr : float
        Cosmic-ray escape timescale :math:`t_{\\mathrm{esc}}` in :math:`\\mathrm{Myr}`
        (strictly positive).
    t_loss_myr : float
        Cosmic-ray collisional loss timescale :math:`t_{\\mathrm{loss}}` in
        :math:`\\mathrm{Myr}` (strictly positive).

    Returns
    -------
    float
        Dimensionless calorimetric fraction :math:`f_{\\mathrm{cal}} \\in [0, 1]`.
    """
    t_esc = _validate_positive(t_escape_myr, "t_escape_myr")
    t_loss = _validate_positive(t_loss_myr, "t_loss_myr")

    return 1.0 / (1.0 + t_loss / t_esc)


def cr_transport_summary(
    *,
    energy_gev: float,
    length_kpc: float,
    energy_density_erg_cm3: float,
    n_h_cm3: float,
    n_e_cm3: float,
    v_alfven_kms: float,
    grad_p_cr_cgs_per_kpc: float,
    params: CosmicRayTransportParams | None = None,
) -> CosmicRayTransportSummary:
    """Compute a complete cosmic-ray transport, cooling, and heating summary.

    Combines energy-dependent diffusion, diffusive escape over ``length_kpc``,
    relativistic CR pressure, hadronic and Coulomb cooling timescales,
    calorimetric efficiency (using the diffusive escape timescale), and
    Alfvén-wave streaming heating in a single frozen dataclass.

    Parameters
    ----------
    energy_gev : float
        Cosmic-ray particle energy in :math:`\\mathrm{GeV}`.
    length_kpc : float
        Characteristic escape/transport scale height :math:`\\ell` in :math:`\\mathrm{kpc}`.
    energy_density_erg_cm3 : float
        Cosmic-ray energy density :math:`e_{\\mathrm{CR}}` in :math:`\\mathrm{erg\\,cm^{-3}}`.
    n_h_cm3 : float
        Ambient hydrogen number density :math:`n_{\\mathrm{H}}` in :math:`\\mathrm{cm^{-3}}`.
    n_e_cm3 : float
        Free electron number density :math:`n_e` in :math:`\\mathrm{cm^{-3}}`.
    v_alfven_kms : float
        Alfvén speed :math:`v_A` in :math:`\\mathrm{km\\,s^{-1}}`.
    grad_p_cr_cgs_per_kpc : float
        Magnitude of the CR pressure gradient :math:`|\\nabla P_{\\mathrm{CR}}|`
        in :math:`\\mathrm{dyn\\,cm^{-2}\\,kpc^{-1}}`.
    params : CosmicRayTransportParams or None, optional
        Optional validated transport parameter bundle (defaults to canonical
        Milky Way / CGM parameters).

    Returns
    -------
    CosmicRayTransportSummary
        Frozen summary dataclass containing all derived transport quantities.
    """
    cfg = params if params is not None else CosmicRayTransportParams()
    if not isinstance(cfg, CosmicRayTransportParams):
        raise ValueError(f"params must be a CosmicRayTransportParams instance or None, got {type(cfg).__name__}")

    d_cm2_s = cr_diffusion_coeff_cm2_s(
        energy_gev,
        d0_cm2_s=cfg.d0_cm2_s,
        e0_gev=cfg.e0_gev,
        delta=cfg.delta,
    )
    t_diff_myr = cr_diffusion_time_myr(length_kpc, d_cm2_s)
    p_cr = cr_pressure_cgs(energy_density_erg_cm3, gamma_cr=cfg.gamma_cr)
    t_had = cr_hadronic_loss_time_myr(n_h_cm3, t_had_1cm3_myr=cfg.t_had_1cm3_myr)
    t_coul = cr_coulomb_loss_time_myr(n_e_cm3, t_coul_1cm3_myr=cfg.t_coul_1cm3_myr)
    t_loss = cr_total_loss_time_myr(
        n_h_cm3,
        n_e_cm3,
        t_had_1cm3_myr=cfg.t_had_1cm3_myr,
        t_coul_1cm3_myr=cfg.t_coul_1cm3_myr,
    )
    f_cal = cr_calorimetric_fraction(t_diff_myr, t_loss)
    h_alfven = cr_alfven_heating_rate_cgs(v_alfven_kms, grad_p_cr_cgs_per_kpc)

    return CosmicRayTransportSummary(
        diffusion_coeff_cm2_s=d_cm2_s,
        diffusion_time_myr=t_diff_myr,
        pressure_cgs=p_cr,
        hadronic_loss_time_myr=t_had,
        coulomb_loss_time_myr=t_coul,
        total_loss_time_myr=t_loss,
        calorimetric_fraction=f_cal,
        alfven_heating_rate_cgs=h_alfven,
    )
