"""Pure-Python Diffuse Ionized Gas (DIG / Reynolds Layer) and warm CGM diagnostics.

Zero-dependency, offline utilities for analyzing diffuse ionized gas (DIG),
the Galactic warm ionized medium (WIM / Reynolds layer), and warm ionized
circumgalactic gas without requiring ``astropy`` or ``scipy``. Provides exact
Rayleigh-to-CGS H-alpha surface brightness conversions, Case B emission measure
relations, pulsar dispersion-measure / emission-measure (DM-EM) volume filling
factors and clump/RMS electron density estimators, empirical DIG-fraction and
DIG-vs-HII classification diagnostics, and minimum ionizing power budgets per
unit disk area.

All physical constants follow CODATA 2018 / SI 2019 exact CGS values and
IAU 2012/2015 astronomical definitions.

References
----------
- Reynolds, R. J. (1990), ApJ, 349, L17 (power requirement for maintaining the
  diffuse ionized hydrogen layer in the Milky Way).
- Reynolds, R. J. (1991), ApJ, 372, L17 (pulsar DM-EM comparison and volume
  filling factor :math:`f_v = \\mathrm{DM}^2 / (\\mathrm{EM}\\,L)` of the
  warm ionized medium).
- Osterbrock, D. E., & Ferland, G. J. (2006), *Astrophysics of Gaseous Nebulae
  and Active Galactic Nuclei*, 2nd ed. (University Science Books; Case B
  hydrogen recombination coefficient :math:`\\alpha_B(T)`).
- Oey, M. S., et al. (2007), ApJ, 661, 801 (H-alpha surface brightness scaling
  of the diffuse ionized gas fraction in nearby star-forming galaxies).
- Berkhuijsen, E. M., & Müller, P. (2008), A&A, 490, 179 (filling factor and
  local electron density structure of the diffuse ionized gas from pulsar DMs
  and H-alpha emission measures).
- Haffner, L. M., Dettmar, R.-J., Beckman, J. E., Wood, K., Slavin, J. D.,
  Giammanco, C., Madsen, G. J., Zurita, A., & Reynolds, R. J. (2009), RvMP,
  81, 969 (comprehensive review of the warm ionized medium in spiral galaxies
  and the Case B relation :math:`\\mathrm{EM} = 2.75\\,T_4^{0.9}\\,I_{\\mathrm{H}\\alpha}`).
- Zhang, K., Yan, R., Bundy, K., Bershady, M., Haffner, L. M., Walterbos, R.,
  Maiolino, R., Tremonti, C., Thomas, D., Drory, N., Jones, A., Belfiore, F.,
  Sánchez, S. F., Diamond-Stanic, A. M., Bizyaev, D., Nitschelm, C., Andrews,
  B., Brinkmann, J., Brownstein, J. R., Cheung, E., Li, C., Law, D. R.,
  Roman Lopes, A., Oravetz, D., Pan, K., Storchi Bergmann, T., & Simmons, A.
  (2017), MNRAS, 466, 3217 (SDSS-IV MaNGA empirical DIG fraction and
  :math:`\\Sigma_{\\mathrm{H}\\alpha} = 10^{39}\\,\\mathrm{erg\\,s^{-1}\\,kpc^{-2}}`
  separation between DIG- and HII-dominated spaxels).
"""

from __future__ import annotations

import math
from dataclasses import dataclass
from typing import Any, Literal

__all__ = [
    "ALPHA_B_1E4K_CM3_S",
    "ALPHA_B_TEMP_EXPONENT",
    "ARCSEC_RAD",
    "AU_CM",
    "C_CM_S",
    "DEFAULT_DIG_BETA",
    "DEFAULT_DIG_SIGMA_0_ERG_S_KPC2",
    "DEFAULT_ENERGY_PER_ION_EV",
    "EM_COEFF_RAYLEIGH_1E4K",
    "EM_TEMP_EXPONENT",
    "EV_ERG",
    "HALPHA_PHOTON_ENERGY_ERG",
    "HALPHA_WAVELENGTH_ANGSTROM",
    "HALPHA_WAVELENGTH_CM",
    "H_ERG_S",
    "KPC_CM",
    "PC_CM",
    "RAYLEIGH_PHOTON_FLUX_CGS_SR",
    "RAYLEIGH_TO_HALPHA_SB_ARCSEC2",
    "RAYLEIGH_TO_HALPHA_SB_CGS",
    "SR_PER_ARCSEC2",
    "DIGClassification",
    "DIGDiagnosticSummary",
    "WarmIonizedGasSightlineSummary",
    "analyze_dig_region",
    "analyze_dm_em_sightline",
    "case_b_recombination_coeff_cm3_s",
    "classify_dig_vs_hii",
    "clump_electron_density_cm3",
    "dig_fraction_from_halpha_sb",
    "emission_measure_from_halpha_rayleigh",
    "halpha_rayleigh_from_emission_measure",
    "halpha_sb_arcsec2_to_rayleigh",
    "halpha_sb_cgs_to_rayleigh",
    "mean_electron_density_cm3",
    "rayleigh_to_halpha_sb_arcsec2",
    "rayleigh_to_halpha_sb_cgs",
    "recombination_power_per_area_erg_s_cm2",
    "rms_electron_density_cm3",
    "volume_filling_factor_dm_em",
]

#: Exact speed of light in vacuum [cm s^-1] (SI 2019 / CODATA 2018).
C_CM_S: float = 2.997_924_58e10

#: Exact Planck constant [erg s] (SI 2019 / CODATA 2018).
H_ERG_S: float = 6.626_070_15e-27

#: Exact electronvolt in CGS energy units [erg] (SI 2019 / CODATA 2018).
EV_ERG: float = 1.602_176_634e-12

#: Exact astronomical unit [cm] (IAU 2012 Resolution B2).
AU_CM: float = 1.495_978_707e13

#: Parsec [cm] defined as (648000 / pi) au (IAU 2015 Resolution B2).
PC_CM: float = (648_000.0 / math.pi) * AU_CM

#: Kiloparsec [cm] (10^3 pc).
KPC_CM: float = 1.0e3 * PC_CM

#: Arcsecond in radians [rad arcsec^-1].
ARCSEC_RAD: float = math.pi / (180.0 * 3600.0)

#: Solid angle of one square arcsecond in steradians [sr arcsec^-2].
SR_PER_ARCSEC2: float = ARCSEC_RAD * ARCSEC_RAD

#: H-alpha rest-frame air wavelength [Angstrom].
HALPHA_WAVELENGTH_ANGSTROM: float = 6562.80

#: H-alpha wavelength in centimeters [cm].
HALPHA_WAVELENGTH_CM: float = HALPHA_WAVELENGTH_ANGSTROM * 1.0e-8

#: Energy of a single H-alpha photon :math:`E_{\mathrm{H}\alpha} = h c / \lambda` [erg].
HALPHA_PHOTON_ENERGY_ERG: float = (H_ERG_S * C_CM_S) / HALPHA_WAVELENGTH_CM

#: Exact photon radiance of 1 Rayleigh: :math:`10^6 / (4\pi)` [photons cm^-2 s^-1 sr^-1].
RAYLEIGH_PHOTON_FLUX_CGS_SR: float = 1.0e6 / (4.0 * math.pi)

#: H-alpha surface brightness of 1 Rayleigh [erg s^-1 cm^-2 sr^-1] (~2.409e-7).
RAYLEIGH_TO_HALPHA_SB_CGS: float = RAYLEIGH_PHOTON_FLUX_CGS_SR * HALPHA_PHOTON_ENERGY_ERG

#: H-alpha surface brightness of 1 Rayleigh [erg s^-1 cm^-2 arcsec^-2] (~5.661e-18).
RAYLEIGH_TO_HALPHA_SB_ARCSEC2: float = RAYLEIGH_TO_HALPHA_SB_CGS * SR_PER_ARCSEC2

#: Reynolds (1991) / Haffner et al. (2009) Case B emission-measure coefficient at 10^4 K [pc cm^-6 R^-1].
EM_COEFF_RAYLEIGH_1E4K: float = 2.75

#: Temperature power-law exponent in :math:`\mathrm{EM} \propto T_4^{0.9}` (Haffner et al. 2009).
EM_TEMP_EXPONENT: float = 0.9

#: Case B hydrogen recombination coefficient at :math:`T = 10^4\,\mathrm{K}` [cm^3 s^-1]
#: (Osterbrock & Ferland 2006, Table 2.1).
ALPHA_B_1E4K_CM3_S: float = 2.59e-13

#: Power-law temperature slope of Case B recombination coefficient near :math:`10^4\,\mathrm{K}`.
ALPHA_B_TEMP_EXPONENT: float = -0.7

#: Canonical H-alpha surface brightness threshold separating DIG and HII regions [erg s^-1 kpc^-2]
#: (Zhang et al. 2017, MNRAS 466, 3217).
DEFAULT_DIG_SIGMA_0_ERG_S_KPC2: float = 1.0e39

#: Canonical power-law index :math:`\beta = 1/3` for empirical DIG fraction scaling
#: (Oey et al. 2007; Zhang et al. 2017).
DEFAULT_DIG_BETA: float = 1.0 / 3.0

#: Hydrogen ionization threshold energy [eV].
DEFAULT_ENERGY_PER_ION_EV: float = 13.6

DIGClassification = Literal["DIG", "HII"]


@dataclass(frozen=True)
class WarmIonizedGasSightlineSummary:
    """Combined DM-EM diagnostic summary for a warm ionized gas sightline.

    Attributes
    ----------
    dm_pc_cm3 : float
        Dispersion measure :math:`\\mathrm{DM} = \\int n_e\\,ds` in
        :math:`\\mathrm{pc\\,cm^{-3}}`.
    em_pc_cm6 : float
        Emission measure :math:`\\mathrm{EM} = \\int n_e^2\\,ds` in
        :math:`\\mathrm{pc\\,cm^{-6}}`.
    path_length_pc : float
        Total line-of-sight path length :math:`L` in :math:`\\mathrm{pc}`.
    volume_filling_factor : float
        Warm ionized gas volume filling factor
        :math:`f_v = \\mathrm{DM}^2 / (\\mathrm{EM}\\,L) \\in (0, 1]`.
    clump_electron_density_cm3 : float
        Characteristic local/clump electron density
        :math:`n_{e,c} = \\mathrm{EM} / \\mathrm{DM}` in :math:`\\mathrm{cm^{-3}}`.
    rms_electron_density_cm3 : float
        Root-mean-square electron density
        :math:`n_{e,\\mathrm{rms}} = \\sqrt{\\mathrm{EM} / L}` in
        :math:`\\mathrm{cm^{-3}}`.
    mean_electron_density_cm3 : float
        Line-of-sight volume-averaged electron density
        :math:`\\langle n_e \\rangle = \\mathrm{DM} / L` in :math:`\\mathrm{cm^{-3}}`.
    halpha_intensity_rayleigh : float
        Predicted Case B H-alpha intensity :math:`I_{\\mathrm{H}\\alpha}` in
        Rayleighs (R) at the specified electron temperature.
    halpha_sb_erg_s_cm2_sr : float
        Corresponding H-alpha surface brightness in
        :math:`\\mathrm{erg\\,s^{-1}\\,cm^{-2}\\,sr^{-1}}`.
    recombination_power_erg_s_cm2 : float
        Minimum ionizing power per unit area
        :math:`\\mathcal{P}_{\\mathrm{ion}} = \\alpha_B(T)\\,\\mathrm{EM}\\,E_{\\mathrm{ion}}`
        in :math:`\\mathrm{erg\\,s^{-1}\\,cm^{-2}}`.
    """

    dm_pc_cm3: float
    em_pc_cm6: float
    path_length_pc: float
    volume_filling_factor: float
    clump_electron_density_cm3: float
    rms_electron_density_cm3: float
    mean_electron_density_cm3: float
    halpha_intensity_rayleigh: float
    halpha_sb_erg_s_cm2_sr: float
    recombination_power_erg_s_cm2: float


@dataclass(frozen=True)
class DIGDiagnosticSummary:
    """Empirical DIG fraction and DIG-vs-HII classification for a galaxy spaxel/region.

    Attributes
    ----------
    sb_halpha_erg_s_kpc2 : float
        H-alpha surface brightness :math:`\\Sigma_{\\mathrm{H}\\alpha}` in
        :math:`\\mathrm{erg\\,s^{-1}\\,kpc^{-2}}`.
    dig_fraction : float
        Estimated diffuse ionized gas fraction :math:`f_{\\mathrm{DIG}} \\in (0, 1]`.
    classification : Literal["DIG", "HII"]
        Region classification (``"DIG"`` for
        :math:`\\Sigma_{\\mathrm{H}\\alpha} \\le \\Sigma_0`, ``"HII"`` otherwise).
    sigma_0_erg_s_kpc2 : float
        Reference surface brightness threshold :math:`\\Sigma_0` in
        :math:`\\mathrm{erg\\,s^{-1}\\,kpc^{-2}}`.
    power_beta : float
        Power-law slope :math:`\\beta` of the DIG fraction relation.
    """

    sb_halpha_erg_s_kpc2: float
    dig_fraction: float
    classification: DIGClassification
    sigma_0_erg_s_kpc2: float
    power_beta: float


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


def rayleigh_to_halpha_sb_cgs(intensity_rayleigh: float) -> float:
    """Convert H-alpha intensity in Rayleighs to CGS surface brightness per steradian.

    Uses the exact definition of the Rayleigh unit:

    .. math::
        1\\,\\mathrm{R} = \\frac{10^6}{4\\pi}\\,\\mathrm{photons\\,cm^{-2}\\,s^{-1}\\,sr^{-1}}

    multiplied by the H-alpha photon energy
    :math:`E_{\\mathrm{H}\\alpha} = h c / \\lambda_{\\mathrm{H}\\alpha}` at
    :math:`\\lambda_{\\mathrm{H}\\alpha} = 6562.80\\,\\text{\\AA}`, yielding
    :math:`1\\,\\mathrm{R} \\approx 2.4087 \\times 10^{-7}\\,\\mathrm{erg\\,s^{-1}\\,cm^{-2}\\,sr^{-1}}`
    (Haffner et al. 2009).

    Parameters
    ----------
    intensity_rayleigh : float
        H-alpha intensity :math:`I_{\\mathrm{H}\\alpha}` in Rayleighs (:math:`> 0`).

    Returns
    -------
    float
        H-alpha surface brightness in :math:`\\mathrm{erg\\,s^{-1}\\,cm^{-2}\\,sr^{-1}}`.
    """
    val = _validate_positive(intensity_rayleigh, "intensity_rayleigh")
    return val * RAYLEIGH_TO_HALPHA_SB_CGS


def halpha_sb_cgs_to_rayleigh(sb_erg_s_cm2_sr: float) -> float:
    """Convert CGS H-alpha surface brightness per steradian to Rayleighs.

    Exact algebraic inverse of :func:`rayleigh_to_halpha_sb_cgs`.

    Parameters
    ----------
    sb_erg_s_cm2_sr : float
        H-alpha surface brightness in
        :math:`\\mathrm{erg\\,s^{-1}\\,cm^{-2}\\,sr^{-1}}` (:math:`> 0`).

    Returns
    -------
    float
        H-alpha intensity in Rayleighs (R).
    """
    val = _validate_positive(sb_erg_s_cm2_sr, "sb_erg_s_cm2_sr")
    return val / RAYLEIGH_TO_HALPHA_SB_CGS


def rayleigh_to_halpha_sb_arcsec2(intensity_rayleigh: float) -> float:
    """Convert H-alpha intensity in Rayleighs to CGS surface brightness per arcsec^2.

    Uses :math:`1\\,\\mathrm{arcsec}^2 = (\\pi / 648000)^2\\,\\mathrm{sr}`, giving
    :math:`1\\,\\mathrm{R} \\approx 5.6614 \\times 10^{-18}\\,\\mathrm{erg\\,s^{-1}\\,cm^{-2}\\,arcsec^{-2}}`.

    Parameters
    ----------
    intensity_rayleigh : float
        H-alpha intensity in Rayleighs (:math:`> 0`).

    Returns
    -------
    float
        H-alpha surface brightness in
        :math:`\\mathrm{erg\\,s^{-1}\\,cm^{-2}\\,arcsec^{-2}}`.
    """
    val = _validate_positive(intensity_rayleigh, "intensity_rayleigh")
    return val * RAYLEIGH_TO_HALPHA_SB_ARCSEC2


def halpha_sb_arcsec2_to_rayleigh(sb_erg_s_cm2_arcsec2: float) -> float:
    """Convert H-alpha surface brightness per arcsec^2 to Rayleighs.

    Exact algebraic inverse of :func:`rayleigh_to_halpha_sb_arcsec2`.

    Parameters
    ----------
    sb_erg_s_cm2_arcsec2 : float
        H-alpha surface brightness in
        :math:`\\mathrm{erg\\,s^{-1}\\,cm^{-2}\\,arcsec^{-2}}` (:math:`> 0`).

    Returns
    -------
    float
        H-alpha intensity in Rayleighs (R).
    """
    val = _validate_positive(sb_erg_s_cm2_arcsec2, "sb_erg_s_cm2_arcsec2")
    return val / RAYLEIGH_TO_HALPHA_SB_ARCSEC2


def emission_measure_from_halpha_rayleigh(
    intensity_rayleigh: float,
    *,
    temp_k: float = 1.0e4,
) -> float:
    """Compute Case B emission measure :math:`\\mathrm{EM}` from H-alpha intensity in Rayleighs.

    Applies the Reynolds (1991) / Haffner et al. (2009, RvMP 81, 969) Case B
    recombination relation for optically thick Lyman-line warm ionized gas:

    .. math::
        \\mathrm{EM} = 2.75 \\left(\\frac{T}{10^4\\,\\mathrm{K}}\\right)^{0.9}
        I_{\\mathrm{H}\\alpha}(\\mathrm{R})

    Parameters
    ----------
    intensity_rayleigh : float
        Extinction-corrected H-alpha intensity :math:`I_{\\mathrm{H}\\alpha}` in
        Rayleighs (:math:`> 0`).
    temp_k : float, optional
        Electron temperature :math:`T` in Kelvin (:math:`> 0`, default ``1.0e4``).

    Returns
    -------
    float
        Emission measure :math:`\\mathrm{EM} = \\int n_e^2\\,ds` in
        :math:`\\mathrm{pc\\,cm^{-6}}`.
    """
    i_ha = _validate_positive(intensity_rayleigh, "intensity_rayleigh")
    t_k = _validate_positive(temp_k, "temp_k")
    return EM_COEFF_RAYLEIGH_1E4K * math.pow(t_k / 1.0e4, EM_TEMP_EXPONENT) * i_ha


def halpha_rayleigh_from_emission_measure(
    em_pc_cm6: float,
    *,
    temp_k: float = 1.0e4,
) -> float:
    """Compute Case B H-alpha intensity in Rayleighs from emission measure :math:`\\mathrm{EM}`.

    Exact algebraic inverse of :func:`emission_measure_from_halpha_rayleigh`.

    Parameters
    ----------
    em_pc_cm6 : float
        Emission measure :math:`\\mathrm{EM}` in :math:`\\mathrm{pc\\,cm^{-6}}`
        (:math:`> 0`).
    temp_k : float, optional
        Electron temperature :math:`T` in Kelvin (:math:`> 0`, default ``1.0e4``).

    Returns
    -------
    float
        H-alpha intensity :math:`I_{\\mathrm{H}\\alpha}` in Rayleighs (R).
    """
    em = _validate_positive(em_pc_cm6, "em_pc_cm6")
    t_k = _validate_positive(temp_k, "temp_k")
    return em / (EM_COEFF_RAYLEIGH_1E4K * math.pow(t_k / 1.0e4, EM_TEMP_EXPONENT))


def volume_filling_factor_dm_em(
    dm_pc_cm3: float,
    em_pc_cm6: float,
    path_length_pc: float,
) -> float:
    """Compute the warm ionized gas volume filling factor :math:`f_v` from DM, EM, and path length.

    Evaluates the classic Reynolds (1991) and Berkhuijsen & Müller (2008)
    two-phase filling factor estimator:

    .. math::
        f_v = \\frac{\\mathrm{DM}^2}{\\mathrm{EM} \\cdot L} \\in (0, 1]

    Enforces the Cauchy-Schwarz inequality
    :math:`\\mathrm{DM}^2 = (\\int_0^L n_e\\,ds)^2 \\le (\\int_0^L n_e^2\\,ds)(\\int_0^L ds) = \\mathrm{EM} \\cdot L`.

    Parameters
    ----------
    dm_pc_cm3 : float
        Dispersion measure :math:`\\mathrm{DM}` in :math:`\\mathrm{pc\\,cm^{-3}}`
        (:math:`> 0`).
    em_pc_cm6 : float
        Emission measure :math:`\\mathrm{EM}` in :math:`\\mathrm{pc\\,cm^{-6}}`
        (:math:`> 0`).
    path_length_pc : float
        Total path length :math:`L` in :math:`\\mathrm{pc}` (:math:`> 0`).

    Returns
    -------
    float
        Dimensionless volume filling factor :math:`f_v \\in (0, 1]`.

    Raises
    ------
    ValueError
        If any input is non-finite, non-positive, boolean, or violates the
        Cauchy-Schwarz bound :math:`\\mathrm{DM}^2 \\le \\mathrm{EM} \\cdot L`.
    """
    dm = _validate_positive(dm_pc_cm3, "dm_pc_cm3")
    em = _validate_positive(em_pc_cm6, "em_pc_cm6")
    length = _validate_positive(path_length_pc, "path_length_pc")

    dm_sq = dm * dm
    em_l = em * length
    if math.isfinite(dm_sq) and math.isfinite(em_l):
        if dm_sq > em_l:
            raise ValueError(
                "Unphysical inputs violating Cauchy-Schwarz inequality "
                f"(DM^2 <= EM * L): DM^2={dm_sq!r} > EM*L={em_l!r}"
            )
        return dm_sq / em_l

    fv = (dm / em) * (dm / length)
    if not math.isfinite(fv) or fv > 1.0:
        raise ValueError(
            "Unphysical inputs violating Cauchy-Schwarz inequality "
            f"(DM^2 <= EM * L): inferred f_v={fv!r} > 1"
        )
    return fv


def clump_electron_density_cm3(dm_pc_cm3: float, em_pc_cm6: float) -> float:
    """Compute the characteristic local/clump electron density :math:`n_{e,c} = \\mathrm{EM}/\\mathrm{DM}`.

    For ionized clouds of uniform internal density :math:`n_{e,c}` occupying a
    volume filling factor :math:`f_v` along path length :math:`L`,
    :math:`\\mathrm{DM} = f_v n_{e,c} L` and
    :math:`\\mathrm{EM} = f_v n_{e,c}^2 L`, yielding
    :math:`n_{e,c} = \\mathrm{EM} / \\mathrm{DM}` independent of :math:`L`
    (Reynolds 1991; Berkhuijsen & Müller 2008).

    Parameters
    ----------
    dm_pc_cm3 : float
        Dispersion measure :math:`\\mathrm{DM}` in :math:`\\mathrm{pc\\,cm^{-3}}`
        (:math:`> 0`).
    em_pc_cm6 : float
        Emission measure :math:`\\mathrm{EM}` in :math:`\\mathrm{pc\\,cm^{-6}}`
        (:math:`> 0`).

    Returns
    -------
    float
        Characteristic clump electron density :math:`n_{e,c}` in
        :math:`\\mathrm{cm^{-3}}`.
    """
    dm = _validate_positive(dm_pc_cm3, "dm_pc_cm3")
    em = _validate_positive(em_pc_cm6, "em_pc_cm6")
    return em / dm


def rms_electron_density_cm3(em_pc_cm6: float, path_length_pc: float) -> float:
    """Compute the root-mean-square electron density :math:`n_{e,\\mathrm{rms}} = \\sqrt{\\mathrm{EM}/L}`.

    Satisfies the exact algebraic identity
    :math:`n_{e,\\mathrm{rms}} = \\sqrt{f_v}\\,n_{e,c}` together with
    :func:`volume_filling_factor_dm_em` and :func:`clump_electron_density_cm3`.

    Parameters
    ----------
    em_pc_cm6 : float
        Emission measure :math:`\\mathrm{EM}` in :math:`\\mathrm{pc\\,cm^{-6}}`
        (:math:`> 0`).
    path_length_pc : float
        Path length :math:`L` in :math:`\\mathrm{pc}` (:math:`> 0`).

    Returns
    -------
    float
        Root-mean-square electron density :math:`n_{e,\\mathrm{rms}}` in
        :math:`\\mathrm{cm^{-3}}`.
    """
    em = _validate_positive(em_pc_cm6, "em_pc_cm6")
    length = _validate_positive(path_length_pc, "path_length_pc")
    return math.sqrt(em / length)


def mean_electron_density_cm3(dm_pc_cm3: float, path_length_pc: float) -> float:
    """Compute the line-of-sight volume-averaged electron density :math:`\\langle n_e \\rangle = \\mathrm{DM}/L`.

    Satisfies :math:`\\langle n_e \\rangle = f_v n_{e,c} = \\sqrt{f_v}\\,n_{e,\\mathrm{rms}}`.

    Parameters
    ----------
    dm_pc_cm3 : float
        Dispersion measure :math:`\\mathrm{DM}` in :math:`\\mathrm{pc\\,cm^{-3}}`
        (:math:`> 0`).
    path_length_pc : float
        Path length :math:`L` in :math:`\\mathrm{pc}` (:math:`> 0`).

    Returns
    -------
    float
        Mean electron density :math:`\\langle n_e \\rangle` in
        :math:`\\mathrm{cm^{-3}}`.
    """
    dm = _validate_positive(dm_pc_cm3, "dm_pc_cm3")
    length = _validate_positive(path_length_pc, "path_length_pc")
    return dm / length


def dig_fraction_from_halpha_sb(
    sb_halpha_erg_s_kpc2: float,
    *,
    sigma_0_erg_s_kpc2: float = DEFAULT_DIG_SIGMA_0_ERG_S_KPC2,
    power_beta: float = DEFAULT_DIG_BETA,
) -> float:
    """Estimate the diffuse ionized gas fraction :math:`f_{\\mathrm{DIG}}` from H-alpha surface brightness.

    Implements the empirical power-law estimator of Oey et al. (2007) and
    Zhang et al. (2017, MNRAS 466, 3217):

    .. math::
        f_{\\mathrm{DIG}} = \\min\\!\\left(1.0,\\,
        \\left(\\frac{\\Sigma_{\\mathrm{H}\\alpha}}{\\Sigma_0}\\right)^{-\\beta}\\right)

    with canonical threshold :math:`\\Sigma_0 = 10^{39}\\,\\mathrm{erg\\,s^{-1}\\,kpc^{-2}}`
    and exponent :math:`\\beta = 1/3`.

    Parameters
    ----------
    sb_halpha_erg_s_kpc2 : float
        H-alpha surface brightness :math:`\\Sigma_{\\mathrm{H}\\alpha}` in
        :math:`\\mathrm{erg\\,s^{-1}\\,kpc^{-2}}` (:math:`> 0`).
    sigma_0_erg_s_kpc2 : float, optional
        Reference surface brightness threshold :math:`\\Sigma_0` in
        :math:`\\mathrm{erg\\,s^{-1}\\,kpc^{-2}}` (:math:`> 0`, default ``1.0e39``).
    power_beta : float, optional
        Positive power-law index :math:`\\beta` (:math:`> 0`, default ``1/3``).

    Returns
    -------
    float
        Empirical DIG fraction :math:`f_{\\mathrm{DIG}} \\in (0, 1]`.
    """
    sb = _validate_positive(sb_halpha_erg_s_kpc2, "sb_halpha_erg_s_kpc2")
    sigma_0 = _validate_positive(sigma_0_erg_s_kpc2, "sigma_0_erg_s_kpc2")
    beta = _validate_positive(power_beta, "power_beta")

    if sb <= sigma_0:
        return 1.0
    return min(1.0, math.pow(sb / sigma_0, -beta))


def classify_dig_vs_hii(
    sb_halpha_erg_s_kpc2: float,
    *,
    threshold_erg_s_kpc2: float = DEFAULT_DIG_SIGMA_0_ERG_S_KPC2,
) -> DIGClassification:
    """Classify an ionized gas spaxel/region as ``"DIG"`` or ``"HII"`` by H-alpha surface brightness.

    Uses the canonical Zhang et al. (2017, MNRAS 466, 3217) threshold
    :math:`\\Sigma_{\\mathrm{H}\\alpha} = 10^{39}\\,\\mathrm{erg\\,s^{-1}\\,kpc^{-2}}`:
    regions with :math:`\\Sigma_{\\mathrm{H}\\alpha} \\le \\Sigma_0` are
    classified as ``"DIG"`` (consistent with :math:`f_{\\mathrm{DIG}} = 1.0`),
    and brighter regions as ``"HII"``.

    Parameters
    ----------
    sb_halpha_erg_s_kpc2 : float
        H-alpha surface brightness :math:`\\Sigma_{\\mathrm{H}\\alpha}` in
        :math:`\\mathrm{erg\\,s^{-1}\\,kpc^{-2}}` (:math:`> 0`).
    threshold_erg_s_kpc2 : float, optional
        Threshold surface brightness in
        :math:`\\mathrm{erg\\,s^{-1}\\,kpc^{-2}}` (:math:`> 0`, default ``1.0e39``).

    Returns
    -------
    Literal["DIG", "HII"]
        ``"DIG"`` if :math:`\\Sigma_{\\mathrm{H}\\alpha} \\le` threshold,
        else ``"HII"``.
    """
    sb = _validate_positive(sb_halpha_erg_s_kpc2, "sb_halpha_erg_s_kpc2")
    threshold = _validate_positive(threshold_erg_s_kpc2, "threshold_erg_s_kpc2")
    return "DIG" if sb <= threshold else "HII"


def case_b_recombination_coeff_cm3_s(temp_k: float = 1.0e4) -> float:
    """Evaluate the Case B hydrogen recombination coefficient :math:`\\alpha_B(T)`.

    Uses the Osterbrock & Ferland (2006, Table 2.1) benchmark value
    :math:`\\alpha_B(10^4\\,\\mathrm{K}) = 2.59 \\times 10^{-13}\\,\\mathrm{cm^3\\,s^{-1}}`
    with standard warm-ISM power-law temperature scaling:

    .. math::
        \\alpha_B(T) = 2.59 \\times 10^{-13}
        \\left(\\frac{T}{10^4\\,\\mathrm{K}}\\right)^{-0.7}\\,\\mathrm{cm^3\\,s^{-1}}

    Parameters
    ----------
    temp_k : float, optional
        Electron temperature :math:`T` in Kelvin (:math:`> 0`, default ``1.0e4``).

    Returns
    -------
    float
        Case B recombination coefficient :math:`\\alpha_B(T)` in
        :math:`\\mathrm{cm^3\\,s^{-1}}`.
    """
    t_k = _validate_positive(temp_k, "temp_k")
    return ALPHA_B_1E4K_CM3_S * math.pow(t_k / 1.0e4, ALPHA_B_TEMP_EXPONENT)


def recombination_power_per_area_erg_s_cm2(
    em_pc_cm6: float,
    *,
    temp_k: float = 1.0e4,
    energy_per_ion_ev: float = DEFAULT_ENERGY_PER_ION_EV,
) -> float:
    """Compute minimum ionizing power per unit disk area to maintain the warm ionized layer.

    Evaluates the Reynolds (1990) / Haffner et al. (2009) ionization energy
    budget per unit area balancing Case B radiative recombinations:

    .. math::
        \\mathcal{P}_{\\mathrm{ion}} = \\alpha_B(T)\\,\\mathrm{EM}_{\\mathrm{cgs}}\\,E_{\\mathrm{ion}}

    where :math:`\\mathrm{EM}_{\\mathrm{cgs}} = \\mathrm{EM}(\\mathrm{pc\\,cm^{-6}}) \\times \\mathrm{pc\\_cm}`
    in :math:`\\mathrm{cm^{-5}}` and :math:`E_{\\mathrm{ion}}` defaults to the
    hydrogen ionization threshold :math:`13.6\\,\\mathrm{eV}`.

    Parameters
    ----------
    em_pc_cm6 : float
        Emission measure :math:`\\mathrm{EM}` in :math:`\\mathrm{pc\\,cm^{-6}}`
        (:math:`> 0`).
    temp_k : float, optional
        Electron temperature :math:`T` in Kelvin (:math:`> 0`, default ``1.0e4``).
    energy_per_ion_ev : float, optional
        Mean energy deposited per ionization event in eV (:math:`> 0`,
        default ``13.6``).

    Returns
    -------
    float
        Minimum ionizing power per unit area :math:`\\mathcal{P}_{\\mathrm{ion}}`
        in :math:`\\mathrm{erg\\,s^{-1}\\,cm^{-2}}`.
    """
    em = _validate_positive(em_pc_cm6, "em_pc_cm6")
    alpha_b = case_b_recombination_coeff_cm3_s(temp_k)
    e_ion_ev = _validate_positive(energy_per_ion_ev, "energy_per_ion_ev")

    em_cgs = em * PC_CM
    e_ion_erg = e_ion_ev * EV_ERG
    return alpha_b * em_cgs * e_ion_erg


def analyze_dm_em_sightline(
    dm_pc_cm3: float,
    em_pc_cm6: float,
    path_length_pc: float,
    *,
    temp_k: float = 1.0e4,
    energy_per_ion_ev: float = DEFAULT_ENERGY_PER_ION_EV,
) -> WarmIonizedGasSightlineSummary:
    """Compute a complete warm ionized gas diagnostic summary for a DM-EM sightline.

    Combines filling factor, clump/RMS/mean electron densities, predicted Case B
    H-alpha intensity and CGS surface brightness, and minimum recombination power
    per unit area into a single immutable :class:`WarmIonizedGasSightlineSummary`.

    Parameters
    ----------
    dm_pc_cm3 : float
        Dispersion measure :math:`\\mathrm{DM}` in :math:`\\mathrm{pc\\,cm^{-3}}`
        (:math:`> 0`).
    em_pc_cm6 : float
        Emission measure :math:`\\mathrm{EM}` in :math:`\\mathrm{pc\\,cm^{-6}}`
        (:math:`> 0`).
    path_length_pc : float
        Total path length :math:`L` in :math:`\\mathrm{pc}` (:math:`> 0`).
    temp_k : float, optional
        Electron temperature :math:`T` in Kelvin (:math:`> 0`, default ``1.0e4``).
    energy_per_ion_ev : float, optional
        Mean energy per ionization event in eV (:math:`> 0`, default ``13.6``).

    Returns
    -------
    WarmIonizedGasSightlineSummary
        Frozen dataclass containing all derived sightline diagnostics.
    """
    fv = volume_filling_factor_dm_em(dm_pc_cm3, em_pc_cm6, path_length_pc)
    n_clump = clump_electron_density_cm3(dm_pc_cm3, em_pc_cm6)
    n_rms = rms_electron_density_cm3(em_pc_cm6, path_length_pc)
    n_mean = mean_electron_density_cm3(dm_pc_cm3, path_length_pc)
    i_ha = halpha_rayleigh_from_emission_measure(em_pc_cm6, temp_k=temp_k)
    sb_cgs = rayleigh_to_halpha_sb_cgs(i_ha)
    p_ion = recombination_power_per_area_erg_s_cm2(
        em_pc_cm6,
        temp_k=temp_k,
        energy_per_ion_ev=energy_per_ion_ev,
    )
    return WarmIonizedGasSightlineSummary(
        dm_pc_cm3=float(dm_pc_cm3),
        em_pc_cm6=float(em_pc_cm6),
        path_length_pc=float(path_length_pc),
        volume_filling_factor=fv,
        clump_electron_density_cm3=n_clump,
        rms_electron_density_cm3=n_rms,
        mean_electron_density_cm3=n_mean,
        halpha_intensity_rayleigh=i_ha,
        halpha_sb_erg_s_cm2_sr=sb_cgs,
        recombination_power_erg_s_cm2=p_ion,
    )


def analyze_dig_region(
    sb_halpha_erg_s_kpc2: float,
    *,
    sigma_0_erg_s_kpc2: float = DEFAULT_DIG_SIGMA_0_ERG_S_KPC2,
    power_beta: float = DEFAULT_DIG_BETA,
) -> DIGDiagnosticSummary:
    """Compute empirical DIG fraction and DIG/HII classification for an H-alpha region.

    Parameters
    ----------
    sb_halpha_erg_s_kpc2 : float
        H-alpha surface brightness :math:`\\Sigma_{\\mathrm{H}\\alpha}` in
        :math:`\\mathrm{erg\\,s^{-1}\\,kpc^{-2}}` (:math:`> 0`).
    sigma_0_erg_s_kpc2 : float, optional
        Reference threshold :math:`\\Sigma_0` in
        :math:`\\mathrm{erg\\,s^{-1}\\,kpc^{-2}}` (:math:`> 0`, default ``1.0e39``).
    power_beta : float, optional
        Power-law exponent :math:`\\beta` (:math:`> 0`, default ``1/3``).

    Returns
    -------
    DIGDiagnosticSummary
        Frozen dataclass containing the DIG fraction and region classification.
    """
    f_dig = dig_fraction_from_halpha_sb(
        sb_halpha_erg_s_kpc2,
        sigma_0_erg_s_kpc2=sigma_0_erg_s_kpc2,
        power_beta=power_beta,
    )
    classification = classify_dig_vs_hii(
        sb_halpha_erg_s_kpc2,
        threshold_erg_s_kpc2=sigma_0_erg_s_kpc2,
    )
    return DIGDiagnosticSummary(
        sb_halpha_erg_s_kpc2=float(sb_halpha_erg_s_kpc2),
        dig_fraction=f_dig,
        classification=classification,
        sigma_0_erg_s_kpc2=float(sigma_0_erg_s_kpc2),
        power_beta=float(power_beta),
    )
