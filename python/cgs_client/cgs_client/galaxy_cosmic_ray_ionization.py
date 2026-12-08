"""Pure-Python cosmic-ray ionization attenuation, cloud heating, and H3+ balance.

Zero-dependency, offline utilities for molecular- and diffuse-cloud cosmic-ray
(CR) ionization physics without requiring ``astropy`` or ``scipy``:

- Volumetric cosmic-ray heating rate in molecular gas
  :math:`\\Gamma_{\\mathrm{CR}} = \\zeta_{\\mathrm{H}_2} n_{\\mathrm{H}_2}
  \\Delta Q_{\\mathrm{CR}}` (Goldsmith & Langer 1978; Glassgold et al. 2012).
- Column-density attenuation of the cosmic-ray ionization rate from diffuse
  envelopes into dense molecular cores (Padovani, Galli & Glassgold 2009).
- Steady-state dense-core fractional electron abundance
  :math:`x_e = \\sqrt{\\zeta_{\\mathrm{H}_2} / (\\alpha_{\\mathrm{rec}}
  n_{\\mathrm{H}_2})}` (Dalgarno 2006; Draine 2011).
- Diffuse-cloud cosmic-ray ionization rate inferred from :math:`\\mathrm{H}_3^+`
  infrared absorption spectroscopy (Indriolo & McCall 2012, Eq. 5).
- Classical magnetically subcritical core ambipolar diffusion timescale
  :math:`t_{\\mathrm{AD}} \\propto x_e` (Mouschovias 1979; Shu et al. 1987).
- Conversion between total molecular hydrogen ionization rate
  :math:`\\zeta_{\\mathrm{H}_2}` and primary atomic hydrogen ionization rate
  :math:`\\zeta_p` (Glassgold & Langer 1974; Indriolo & McCall 2012).

References
----------
- Glassgold, A. E., & Langer, W. D. (1974), ApJ, 193, 73 (secondary electron
  ionization yields and :math:`\\zeta_{\\mathrm{H}_2} \\approx 2.3\\,\\zeta_p`).
- Goldsmith, P. F., & Langer, W. D. (1978), ApJ, 222, 881 (molecular-cloud
  cosmic-ray heating rate with :math:`\\Delta Q_{\\mathrm{CR}} \\approx 20\\,\\mathrm{eV}`
  per primary :math:`\\mathrm{H}_2` ionization).
- Mouschovias, T. Ch. (1979), ApJ, 228, 475 (ambipolar diffusion timescale in
  self-gravitating magnetized molecular cloud cores).
- Shu, F. H., Adams, F. C., & Lizano, S. (1987), ARA&A, 25, 23 (star formation
  in molecular clouds; canonical :math:`t_{\\mathrm{AD}} \\approx 2.5 \\times 10^{13}
  \\, x_e\\,\\mathrm{yr}`).
- Dalgarno, A. (2006), PNAS, 103, 12269 (interstellar cosmic-ray ionization
  rates and molecular-cloud ionization balance).
- Padovani, M., Galli, D., & Glassgold, A. E. (2009), A&A, 501, 619
  (cosmic-ray propagation and column-density attenuation into dense cores).
- Draine, B. T. (2011), *Physics of the Interstellar and Intergalactic Medium*
  (Princeton Univ. Press), Ch. 16 & 30 (cosmic-ray heating and ionization
  equilibrium in molecular gas).
- Glassgold, A. E., Galli, D., & Padovani, M. (2012), ApJ, 756, 157 (detailed
  cosmic-ray heating efficiency in dense and diffuse molecular clouds).
- Indriolo, N., & McCall, B. J. (2012), ApJ, 745, 91, Eq. 5 (diffuse-cloud
  cosmic-ray ionization rate from :math:`\\mathrm{H}_3^+` absorption with
  :math:`k_e \\approx 6.7 \\times 10^{-8}\\,\\mathrm{cm^3\\,s^{-1}}` at
  :math:`T \\approx 70\\,\\mathrm{K}`).
"""

from __future__ import annotations

import math
from dataclasses import dataclass
from typing import Any

__all__ = [
    "DEFAULT_AMBIPOLAR_COEFF_MYR",
    "DEFAULT_CR_HEAT_PER_IONIZATION_EV",
    "DEFAULT_DENSE_CORE_ALPHA_REC_CM3_S",
    "DEFAULT_H2_TO_PRIMARY_HI_FACTOR",
    "DEFAULT_H3PLUS_KE_70K_CM3_S",
    "DEFAULT_PADOVANI09_N_PIVOT_CM2",
    "DEFAULT_PADOVANI09_SLOPE_A",
    "DEFAULT_PADOVANI09_ZETA0_S",
    "EV_TO_ERG",
    "CosmicRayCloudState",
    "ambipolar_diffusion_time_myr",
    "cr_ionization_equilibrium_xe",
    "cr_volumetric_heating_rate_cgs",
    "evaluate_cr_cloud_state",
    "h2_zeta_from_primary_hi_s",
    "indriolo12_zeta_from_h3plus_s",
    "padovani09_attenuated_zeta_s",
    "primary_hi_zeta_from_h2_s",
]

#: Exact SI 2019 CODATA conversion factor from eV to erg [erg eV^-1].
EV_TO_ERG: float = 1.602_176_634e-12

#: Canonical cosmic-ray heating energy deposited per H2 ionization [eV]
#: (Goldsmith & Langer 1978, ApJ, 222, 881).
DEFAULT_CR_HEAT_PER_IONIZATION_EV: float = 20.0

#: Reference unattenuated diffuse-cloud H2 CR ionization rate [s^-1]
#: (Padovani, Galli & Glassgold 2009; Indriolo & McCall 2012).
DEFAULT_PADOVANI09_ZETA0_S: float = 2.0e-16

#: Reference molecular hydrogen column-density pivot for CR attenuation [cm^-2].
DEFAULT_PADOVANI09_N_PIVOT_CM2: float = 1.0e20

#: Power-law attenuation slope for CR ionization rate vs. column density.
DEFAULT_PADOVANI09_SLOPE_A: float = 0.5

#: Effective dissociative recombination coefficient in dense cores [cm^3 s^-1]
#: (Dalgarno 2006; Draine 2011).
DEFAULT_DENSE_CORE_ALPHA_REC_CM3_S: float = 1.0e-7

#: H3+ dissociative recombination rate coefficient at T ~ 70 K [cm^3 s^-1]
#: (Indriolo & McCall 2012, ApJ, 745, 91, Eq. 5).
DEFAULT_H3PLUS_KE_70K_CM3_S: float = 6.7e-8

#: Classical ambipolar diffusion timescale prefactor [Myr]
#: (2.5e13 yr = 2.5e7 Myr; Mouschovias 1979; Shu et al. 1987).
DEFAULT_AMBIPOLAR_COEFF_MYR: float = 2.5e7

#: Ratio of total H2 ionization rate to primary H I ionization rate
#: (Glassgold & Langer 1974, ApJ, 193, 73; Indriolo & McCall 2012).
DEFAULT_H2_TO_PRIMARY_HI_FACTOR: float = 2.3


@dataclass(frozen=True)
class CosmicRayCloudState:
    """Bundled cosmic-ray ionization, heating, and coupling state of a cloud parcel.

    Attributes
    ----------
    n_h2_cm3 : float
        Local molecular hydrogen number density :math:`n_{\\mathrm{H}_2}` in
        :math:`\\mathrm{cm}^{-3}`.
    n_h2_col_cm2 : float
        Shielding molecular hydrogen column density :math:`N_{\\mathrm{H}_2}` in
        :math:`\\mathrm{cm}^{-2}`.
    zeta_h2_s : float
        Attenuated total :math:`\\mathrm{H}_2` cosmic-ray ionization rate
        :math:`\\zeta_{\\mathrm{H}_2}` in :math:`\\mathrm{s}^{-1}`.
    zeta_primary_hi_s : float
        Corresponding primary atomic hydrogen ionization rate :math:`\\zeta_p`
        in :math:`\\mathrm{s}^{-1}`.
    heating_rate_cgs : float
        Volumetric cosmic-ray heating rate :math:`\\Gamma_{\\mathrm{CR}}` in
        :math:`\\mathrm{erg\\,cm^{-3}\\,s^{-1}}`.
    ionization_fraction_xe : float
        Steady-state fractional electron abundance :math:`x_e \\in (0, 1]`.
    ambipolar_diffusion_time_myr : float
        Core ambipolar diffusion timescale :math:`t_{\\mathrm{AD}}` in
        :math:`\\mathrm{Myr}`.
    """

    n_h2_cm3: float
    n_h2_col_cm2: float
    zeta_h2_s: float
    zeta_primary_hi_s: float
    heating_rate_cgs: float
    ionization_fraction_xe: float
    ambipolar_diffusion_time_myr: float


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
        raise ValueError(f"{name} must satisfy 0 < {name} <= 1, got {value!r}")
    return out


def cr_volumetric_heating_rate_cgs(
    zeta_h2_s: float,
    n_h2_cm3: float,
    *,
    heat_per_ionization_ev: float = DEFAULT_CR_HEAT_PER_IONIZATION_EV,
) -> float:
    """Compute molecular-cloud volumetric cosmic-ray heating rate in CGS.

    Implements the Goldsmith & Langer (1978, ApJ, 222, 881) / Glassgold et al.
    (2012, ApJ, 756, 157) prescription:

    .. math::

        \\Gamma_{\\mathrm{CR}} = \\zeta_{\\mathrm{H}_2}\\, n_{\\mathrm{H}_2}\\,
        \\Delta Q_{\\mathrm{CR}}

    Parameters
    ----------
    zeta_h2_s : float
        Total :math:`\\mathrm{H}_2` cosmic-ray ionization rate
        :math:`\\zeta_{\\mathrm{H}_2}` in :math:`\\mathrm{s}^{-1}` (strictly positive).
    n_h2_cm3 : float
        Molecular hydrogen number density :math:`n_{\\mathrm{H}_2}` in
        :math:`\\mathrm{cm}^{-3}` (strictly positive).
    heat_per_ionization_ev : float, optional
        Thermal energy deposited per :math:`\\mathrm{H}_2` ionization
        :math:`\\Delta Q_{\\mathrm{CR}}` in :math:`\\mathrm{eV}` (default ``20.0``).

    Returns
    -------
    float
        Volumetric heating rate :math:`\\Gamma_{\\mathrm{CR}}` in
        :math:`\\mathrm{erg\\,cm^{-3}\\,s^{-1}}`.
    """
    zeta = _validate_positive(zeta_h2_s, "zeta_h2_s")
    n_h2 = _validate_positive(n_h2_cm3, "n_h2_cm3")
    dq_ev = _validate_positive(heat_per_ionization_ev, "heat_per_ionization_ev")
    return zeta * n_h2 * dq_ev * EV_TO_ERG


def padovani09_attenuated_zeta_s(
    n_h2_col_cm2: float,
    *,
    zeta_0_s: float = DEFAULT_PADOVANI09_ZETA0_S,
    n_pivot_cm2: float = DEFAULT_PADOVANI09_N_PIVOT_CM2,
    slope_a: float = DEFAULT_PADOVANI09_SLOPE_A,
) -> float:
    """Compute column-density attenuated cosmic-ray ionization rate.

    Evaluates a smooth power-law attenuation profile motivated by Padovani,
    Galli & Glassgold (2009, A&A, 501, 619):

    .. math::

        \\zeta(N_{\\mathrm{H}_2}) = \\zeta_0 \\left(1 +
        \\frac{N_{\\mathrm{H}_2}}{N_0}\\right)^{-a}

    This equals ``zeta_0_s`` exactly at ``n_h2_col_cm2 == 0.0`` and decreases
    monotonically with increasing shielding column density into dense cores.

    Parameters
    ----------
    n_h2_col_cm2 : float
        Shielding molecular hydrogen column density :math:`N_{\\mathrm{H}_2}` in
        :math:`\\mathrm{cm}^{-2}` (non-negative).
    zeta_0_s : float, optional
        Unattenuated surface cosmic-ray ionization rate :math:`\\zeta_0` in
        :math:`\\mathrm{s}^{-1}` (default ``2.0e-16``).
    n_pivot_cm2 : float, optional
        Pivot column density :math:`N_0` in :math:`\\mathrm{cm}^{-2}`
        (default ``1.0e20``).
    slope_a : float, optional
        Positive attenuation power-law index :math:`a` (default ``0.5``).

    Returns
    -------
    float
        Attenuated :math:`\\mathrm{H}_2` cosmic-ray ionization rate in
        :math:`\\mathrm{s}^{-1}`.
    """
    n_col = _validate_non_negative(n_h2_col_cm2, "n_h2_col_cm2")
    zeta_0 = _validate_positive(zeta_0_s, "zeta_0_s")
    n_pivot = _validate_positive(n_pivot_cm2, "n_pivot_cm2")
    slope = _validate_positive(slope_a, "slope_a")
    if n_col == 0.0:
        return zeta_0
    return zeta_0 * math.pow(1.0 + n_col / n_pivot, -slope)


def cr_ionization_equilibrium_xe(
    zeta_h2_s: float,
    n_h2_cm3: float,
    *,
    alpha_rec_cm3_s: float = DEFAULT_DENSE_CORE_ALPHA_REC_CM3_S,
    clamp: bool = True,
) -> float:
    """Compute steady-state dense-core fractional electron abundance :math:`x_e`.

    Balances cosmic-ray ionization against dissociative recombination
    (Dalgarno 2006; Draine 2011):

    .. math::

        x_e = \\sqrt{\\frac{\\zeta_{\\mathrm{H}_2}}
        {\\alpha_{\\mathrm{rec}}\\, n_{\\mathrm{H}_2}}}

    For canonical dense-core conditions
    (:math:`\\zeta_{\\mathrm{H}_2} = 10^{-17}\\,\\mathrm{s}^{-1}`,
    :math:`n_{\\mathrm{H}_2} = 10^4\\,\\mathrm{cm}^{-3}`,
    :math:`\\alpha_{\\mathrm{rec}} = 10^{-7}\\,\\mathrm{cm^3\\,s^{-1}}`),
    this yields :math:`x_e = 10^{-7}`.

    Parameters
    ----------
    zeta_h2_s : float
        Total :math:`\\mathrm{H}_2` cosmic-ray ionization rate in
        :math:`\\mathrm{s}^{-1}` (strictly positive).
    n_h2_cm3 : float
        Molecular hydrogen number density in :math:`\\mathrm{cm}^{-3}`
        (strictly positive).
    alpha_rec_cm3_s : float, optional
        Effective recombination rate coefficient :math:`\\alpha_{\\mathrm{rec}}`
        in :math:`\\mathrm{cm^3\\,s^{-1}}` (default ``1.0e-7``).
    clamp : bool, optional
        If ``True`` (default), clamp the returned fractional abundance to
        ``(0.0, 1.0]`` so it cannot exceed unity in extreme low-density or
        high-ionization regimes.

    Returns
    -------
    float
        Fractional electron abundance :math:`x_e = n_e / n_{\\mathrm{H}_2}`.
    """
    if not isinstance(clamp, bool):
        raise ValueError(f"clamp must be a bool, got {type(clamp).__name__}")
    zeta = _validate_positive(zeta_h2_s, "zeta_h2_s")
    n_h2 = _validate_positive(n_h2_cm3, "n_h2_cm3")
    alpha = _validate_positive(alpha_rec_cm3_s, "alpha_rec_cm3_s")
    xe = math.sqrt(zeta / (alpha * n_h2))
    if clamp and xe > 1.0:
        return 1.0
    return xe


def indriolo12_zeta_from_h3plus_s(
    n_h3plus_col_cm2: float,
    n_h2_col_cm2: float,
    n_e_cm3: float,
    *,
    k_e_cm3_s: float = DEFAULT_H3PLUS_KE_70K_CM3_S,
) -> float:
    """Infer diffuse-cloud CR ionization rate from :math:`\\mathrm{H}_3^+` absorption.

    Implements Indriolo & McCall (2012, ApJ, 745, 91, Eq. 5) in the limit where
    :math:`\\mathrm{H}_3^+` is formed rapidly from :math:`\\mathrm{H}_2^+` and
    destroyed predominantly by dissociative recombination with electrons:

    .. math::

        \\zeta_2 = \\frac{k_e\\, n_e\\, N(\\mathrm{H}_3^+)}{N(\\mathrm{H}_2)}

    Parameters
    ----------
    n_h3plus_col_cm2 : float
        Observed :math:`\\mathrm{H}_3^+` column density
        :math:`N(\\mathrm{H}_3^+)` in :math:`\\mathrm{cm}^{-2}` (strictly positive).
    n_h2_col_cm2 : float
        Molecular hydrogen column density :math:`N(\\mathrm{H}_2)` in
        :math:`\\mathrm{cm}^{-2}` (strictly positive).
    n_e_cm3 : float
        Free electron number density :math:`n_e` in :math:`\\mathrm{cm}^{-3}`
        (strictly positive).
    k_e_cm3_s : float, optional
        :math:`\\mathrm{H}_3^+` dissociative recombination rate coefficient
        :math:`k_e` in :math:`\\mathrm{cm^3\\,s^{-1}}` (default ``6.7e-8``,
        appropriate for :math:`T \\approx 70\\,\\mathrm{K}`).

    Returns
    -------
    float
        Inferred :math:`\\mathrm{H}_2` cosmic-ray ionization rate :math:`\\zeta_2`
        in :math:`\\mathrm{s}^{-1}`.
    """
    n_h3p = _validate_positive(n_h3plus_col_cm2, "n_h3plus_col_cm2")
    n_h2 = _validate_positive(n_h2_col_cm2, "n_h2_col_cm2")
    n_e = _validate_positive(n_e_cm3, "n_e_cm3")
    k_e = _validate_positive(k_e_cm3_s, "k_e_cm3_s")
    return k_e * n_e * (n_h3p / n_h2)


def ambipolar_diffusion_time_myr(
    ionization_fraction_xe: float,
    *,
    coeff_myr: float = DEFAULT_AMBIPOLAR_COEFF_MYR,
) -> float:
    """Compute classical dense-core ambipolar diffusion timescale in Myr.

    Implements the Mouschovias (1979, ApJ, 228, 475) / Shu, Adams & Lizano
    (1987, ARA&A, 25, 23) scaling for a self-gravitating magnetically
    subcritical core:

    .. math::

        t_{\\mathrm{AD}} \\approx 2.5 \\times 10^{13}\\, x_e\\,\\mathrm{yr}
        = 2.5 \\times 10^7\\, x_e\\,\\mathrm{Myr}

    For :math:`x_e = 10^{-7}`, this yields :math:`t_{\\mathrm{AD}} = 2.5\\,\\mathrm{Myr}`.

    Parameters
    ----------
    ionization_fraction_xe : float
        Fractional electron abundance :math:`x_e` satisfying ``0 < x_e <= 1``.
    coeff_myr : float, optional
        Ambipolar diffusion timescale prefactor in :math:`\\mathrm{Myr}`
        (default ``2.5e7`` Myr, corresponding to ``2.5e13`` yr).

    Returns
    -------
    float
        Ambipolar diffusion timescale :math:`t_{\\mathrm{AD}}` in
        :math:`\\mathrm{Myr}`.
    """
    xe = _validate_unit_interval_open_left(ionization_fraction_xe, "ionization_fraction_xe")
    coeff = _validate_positive(coeff_myr, "coeff_myr")
    return coeff * xe


def primary_hi_zeta_from_h2_s(
    zeta_h2_s: float,
    *,
    factor: float = DEFAULT_H2_TO_PRIMARY_HI_FACTOR,
) -> float:
    """Convert total :math:`\\mathrm{H}_2` ionization rate to primary H I rate.

    Uses the standard Glassgold & Langer (1974, ApJ, 193, 73) / Indriolo &
    McCall (2012, ApJ, 745, 91) conversion :math:`\\zeta_{\\mathrm{H}_2}
    \\approx 2.3\\,\\zeta_p`, returning :math:`\\zeta_p = \\zeta_{\\mathrm{H}_2}
    / \\mathrm{factor}`.

    Parameters
    ----------
    zeta_h2_s : float
        Total :math:`\\mathrm{H}_2` cosmic-ray ionization rate
        :math:`\\zeta_{\\mathrm{H}_2}` in :math:`\\mathrm{s}^{-1}` (strictly positive).
    factor : float, optional
        Ratio :math:`\\zeta_{\\mathrm{H}_2} / \\zeta_p` (default ``2.3``).

    Returns
    -------
    float
        Primary atomic hydrogen cosmic-ray ionization rate :math:`\\zeta_p` in
        :math:`\\mathrm{s}^{-1}`.
    """
    zeta_h2 = _validate_positive(zeta_h2_s, "zeta_h2_s")
    ratio = _validate_positive(factor, "factor")
    return zeta_h2 / ratio


def h2_zeta_from_primary_hi_s(
    zeta_p_s: float,
    *,
    factor: float = DEFAULT_H2_TO_PRIMARY_HI_FACTOR,
) -> float:
    """Convert primary H I ionization rate to total :math:`\\mathrm{H}_2` rate.

    Exact inverse of :func:`primary_hi_zeta_from_h2_s`:
    :math:`\\zeta_{\\mathrm{H}_2} = \\mathrm{factor} \\times \\zeta_p`.

    Parameters
    ----------
    zeta_p_s : float
        Primary atomic hydrogen cosmic-ray ionization rate :math:`\\zeta_p` in
        :math:`\\mathrm{s}^{-1}` (strictly positive).
    factor : float, optional
        Ratio :math:`\\zeta_{\\mathrm{H}_2} / \\zeta_p` (default ``2.3``).

    Returns
    -------
    float
        Total :math:`\\mathrm{H}_2` cosmic-ray ionization rate
        :math:`\\zeta_{\\mathrm{H}_2}` in :math:`\\mathrm{s}^{-1}`.
    """
    zeta_p = _validate_positive(zeta_p_s, "zeta_p_s")
    ratio = _validate_positive(factor, "factor")
    return zeta_p * ratio


def evaluate_cr_cloud_state(
    n_h2_cm3: float,
    n_h2_col_cm2: float,
    *,
    zeta_0_s: float = DEFAULT_PADOVANI09_ZETA0_S,
    n_pivot_cm2: float = DEFAULT_PADOVANI09_N_PIVOT_CM2,
    slope_a: float = DEFAULT_PADOVANI09_SLOPE_A,
    heat_per_ionization_ev: float = DEFAULT_CR_HEAT_PER_IONIZATION_EV,
    alpha_rec_cm3_s: float = DEFAULT_DENSE_CORE_ALPHA_REC_CM3_S,
    ambipolar_coeff_myr: float = DEFAULT_AMBIPOLAR_COEFF_MYR,
    h2_to_hi_factor: float = DEFAULT_H2_TO_PRIMARY_HI_FACTOR,
) -> CosmicRayCloudState:
    """Evaluate a complete cosmic-ray ionization and heating state for a cloud parcel.

    Combines Padovani et al. (2009) column-density attenuation, Goldsmith &
    Langer (1978) volumetric CR heating, steady-state dense-core ionization
    equilibrium, and Mouschovias (1979) / Shu et al. (1987) ambipolar diffusion
    into a single immutable :class:`CosmicRayCloudState`.

    Parameters
    ----------
    n_h2_cm3 : float
        Local molecular hydrogen number density :math:`n_{\\mathrm{H}_2}` in
        :math:`\\mathrm{cm}^{-3}` (strictly positive).
    n_h2_col_cm2 : float
        Shielding molecular hydrogen column density :math:`N_{\\mathrm{H}_2}` in
        :math:`\\mathrm{cm}^{-2}` (non-negative).
    zeta_0_s : float, optional
        Unattenuated surface :math:`\\mathrm{H}_2` CR ionization rate in
        :math:`\\mathrm{s}^{-1}` (default ``2.0e-16``).
    n_pivot_cm2 : float, optional
        Attenuation pivot column density in :math:`\\mathrm{cm}^{-2}`
        (default ``1.0e20``).
    slope_a : float, optional
        Attenuation power-law index (default ``0.5``).
    heat_per_ionization_ev : float, optional
        Heat deposited per :math:`\\mathrm{H}_2` ionization in :math:`\\mathrm{eV}`
        (default ``20.0``).
    alpha_rec_cm3_s : float, optional
        Effective recombination rate coefficient in :math:`\\mathrm{cm^3\\,s^{-1}}`
        (default ``1.0e-7``).
    ambipolar_coeff_myr : float, optional
        Ambipolar diffusion timescale prefactor in :math:`\\mathrm{Myr}`
        (default ``2.5e7``).
    h2_to_hi_factor : float, optional
        Ratio :math:`\\zeta_{\\mathrm{H}_2} / \\zeta_p` (default ``2.3``).

    Returns
    -------
    CosmicRayCloudState
        Immutable summary of the parcel's cosmic-ray ionization, heating, and
        magnetic coupling properties.
    """
    n_h2 = _validate_positive(n_h2_cm3, "n_h2_cm3")
    n_col = _validate_non_negative(n_h2_col_cm2, "n_h2_col_cm2")
    zeta_h2 = padovani09_attenuated_zeta_s(
        n_col,
        zeta_0_s=zeta_0_s,
        n_pivot_cm2=n_pivot_cm2,
        slope_a=slope_a,
    )
    zeta_p = primary_hi_zeta_from_h2_s(zeta_h2, factor=h2_to_hi_factor)
    heating = cr_volumetric_heating_rate_cgs(
        zeta_h2,
        n_h2,
        heat_per_ionization_ev=heat_per_ionization_ev,
    )
    xe = cr_ionization_equilibrium_xe(
        zeta_h2,
        n_h2,
        alpha_rec_cm3_s=alpha_rec_cm3_s,
        clamp=True,
    )
    t_ad = ambipolar_diffusion_time_myr(xe, coeff_myr=ambipolar_coeff_myr)
    return CosmicRayCloudState(
        n_h2_cm3=n_h2,
        n_h2_col_cm2=n_col,
        zeta_h2_s=zeta_h2,
        zeta_primary_hi_s=zeta_p,
        heating_rate_cgs=heating,
        ionization_fraction_xe=xe,
        ambipolar_diffusion_time_myr=t_ad,
    )
