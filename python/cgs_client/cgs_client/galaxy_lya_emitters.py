"""Pure-Python high-redshift Ly-alpha emitter (LAE) physics utilities for HaloSight.

Zero-dependency, offline utilities implementing canonical analytical diagnostics
for high-redshift Lyman-alpha emitters (LAEs), resonant scattering kinematics,
Case B recombination star-formation rates, and Lyman-continuum (LyC) escape
inference, without requiring ``astropy`` or ``scipy``:

- **Rest-frame equivalent width and classical LAE selection**
  (Ouchi, Ono & Shibuya 2020):
  Rest-frame Ly\\ :math:`\\alpha` equivalent width
  :math:`W_0 = W_{\\mathrm{obs}} / (1 + z)` in Å and the canonical
  :math:`W_0 \\ge 20\\,\\text{\\AA}` selection criterion for classical LAEs.
- **Case B Ly\\ :math:`\\alpha` escape fraction and intrinsic SFR**
  (Osterbrock & Ferland 2006; Hayes et al. 2011; Kennicutt & Evans 2012):
  Empirical escape fraction
  :math:`f_{\\mathrm{esc}}^{\\mathrm{Ly}\\alpha} = L_{\\mathrm{Ly}\\alpha,\\mathrm{obs}} / (8.7\\,L_{\\mathrm{H}\\alpha,\\mathrm{int}})`
  and Case B star-formation rate
  :math:`\\mathrm{SFR} = L_{\\mathrm{Ly}\\alpha} / (f_{\\mathrm{esc}}^{\\mathrm{Ly}\\alpha} \\cdot 8.7 \\cdot C_{\\mathrm{H}\\alpha})`
  using the Kennicutt & Evans (2012) Kroupa-IMF calibration
  :math:`C_{\\mathrm{H}\\alpha} = 1.86 \\times 10^{41}\\,\\mathrm{erg\\,s^{-1}}\\,(M_\\odot\\,\\mathrm{yr}^{-1})^{-1}`.
- **Lyman-continuum escape fraction from Ly\\ :math:`\\alpha` peak separation**
  (Verhamme et al. 2015, 2018; Izotov et al. 2018):
  Empirical relation of Izotov et al. (2018, Eq. 2),
  :math:`f_{\\mathrm{esc}}^{\\mathrm{LyC}} = 3.23 \\times 10^4 / \\Delta v_{\\mathrm{peak}}^2 - 1.05 \\times 10^2 / \\Delta v_{\\mathrm{peak}} + 0.095`,
  clamped to :math:`[0, 1]`, connecting narrow double-peak separations
  (:math:`\\Delta v_{\\mathrm{peak}} \\lesssim 250\\,\\mathrm{km\\,s^{-1}}`)
  to low neutral-hydrogen column densities and high LyC leakage.
- **Systemic velocity offset and Tolman surface brightness dimming**
  (Dijkstra 2014; Verhamme et al. 2018):
  Systemic velocity offset
  :math:`\\Delta v_{\\mathrm{Ly}\\alpha} = c\\,(z_{\\mathrm{Ly}\\alpha} - z_{\\mathrm{sys}}) / (1 + z_{\\mathrm{sys}})`
  (positive for redshifted Ly\\ :math:`\\alpha` peaks driven by galactic outflows)
  and cosmological :math:`(1 + z)^{-4}` bolometric/line surface brightness
  dimming :math:`\\mathrm{SB}_{\\mathrm{obs}} = \\mathrm{SB}_{\\mathrm{rest}} / (1 + z)^4`.

References
----------
- Osterbrock, D. E. & Ferland, G. J. (2006), *Astrophysics of Gaseous Nebulae
  and Active Galactic Nuclei*, 2nd ed., University Science Books (Case B
  recombination :math:`L_{\\mathrm{Ly}\\alpha} / L_{\\mathrm{H}\\alpha} = 8.7`).
- Hayes, M., Schaerer, D., Östlin, G., et al. (2011), ApJ, 730, 8 (empirical
  Ly\\ :math:`\\alpha` escape fraction from Balmer lines and redshift evolution).
- Kennicutt, R. C. & Evans, N. J. (2012), ARA&A, 50, 531 (Kroupa-IMF
  H\\ :math:`\\alpha` SFR calibration :math:`\\log_{10} C_{\\mathrm{H}\\alpha} = 41.27`).
- Dijkstra, M. (2014), PASA, 31, e040 (Ly\\ :math:`\\alpha` radiative transfer,
  resonant scattering, and outflow-driven redshifted velocity offsets).
- Verhamme, A., Orlitová, I., Schaerer, D., & Hayes, M. (2015), A&A, 578, A7
  (Ly\\ :math:`\\alpha` spectral diagnostics of Lyman-continuum leakage).
- Verhamme, A., Garel, T., Ventou, E., et al. (2018), MNRAS, 478, L60
  (recovering systemic redshifts and peak separations from Ly\\ :math:`\\alpha`
  line profiles).
- Izotov, Y. I., Worseck, G., Schaerer, D., et al. (2018), MNRAS, 478, 4851
  (Eq. 2 empirical :math:`f_{\\mathrm{esc}}^{\\mathrm{LyC}}(\\Delta v_{\\mathrm{peak}})`
  calibration for compact star-forming galaxies).
- Ouchi, M., Ono, Y., & Shibuya, T. (2020), ARA&A, 58, 617 (high-redshift
  Ly\\ :math:`\\alpha` emitters review and classical :math:`W_0 \\ge 20\\,\\text{\\AA}`
  selection).
"""

from __future__ import annotations

from dataclasses import dataclass
import math
from typing import Any

__all__ = [
    "CASE_B_LYA_HA_RATIO",
    "DEFAULT_LAE_EW_THRESHOLD_ANGSTROM",
    "IZOTOV18_VSEP_C0",
    "IZOTOV18_VSEP_C1",
    "IZOTOV18_VSEP_C2",
    "KENNICUTT_EVANS12_HA_C_ERG_S_PER_SFR",
    "SPEED_OF_LIGHT_KMS",
    "LyaEmitterDiagnostics",
    "LyaPeakDiagnostics",
    "evaluate_lya_emitter",
    "evaluate_lya_peak_diagnostics",
    "is_classical_lae",
    "lya_escape_fraction_from_balmer",
    "lya_intrinsic_sfr_msun_yr",
    "lya_rest_ew_angstrom",
    "lya_surface_brightness_dimming",
    "lya_velocity_offset_kms",
    "verhamme18_lyc_escape_from_vsep",
]

#: Exact SI speed of light in vacuum [km / s].
SPEED_OF_LIGHT_KMS: float = 299_792.458

#: Canonical Case B recombination luminosity ratio L(Ly-alpha) / L(H-alpha)
#: at T_e = 10^4 K, n_e = 100 cm^-3 (Osterbrock & Ferland 2006; Hayes et al. 2011).
CASE_B_LYA_HA_RATIO: float = 8.7

#: Canonical rest-frame equivalent width threshold [Angstrom] defining
#: classical Ly-alpha emitters (Ouchi, Ono & Shibuya 2020).
DEFAULT_LAE_EW_THRESHOLD_ANGSTROM: float = 20.0

#: Kennicutt & Evans (2012) Kroupa-IMF H-alpha luminosity per unit SFR
#: [erg s^-1 (Msun yr^-1)^-1], corresponding to log10(C_Ha) = 41.27.
KENNICUTT_EVANS12_HA_C_ERG_S_PER_SFR: float = 1.86e41

#: Izotov et al. (2018, MNRAS 478, 4851, Eq. 2) empirical coefficients for
#: f_esc^LyC(Delta v_peak) = C2 / Delta_v^2 - C1 / Delta_v + C0.
IZOTOV18_VSEP_C2: float = 3.23e4
IZOTOV18_VSEP_C1: float = 1.05e2
IZOTOV18_VSEP_C0: float = 0.095

#: Peak separation [km / s] below which the unclamped Izotov+18 quadratic
#: strictly exceeds 1.0 (exact root is ~139.79 km / s), avoiding float overflow
#: for arbitrarily tiny positive velocity separations.
_IZOTOV18_SATURATION_VSEP_KMS: float = 139.0


@dataclass(frozen=True)
class LyaPeakDiagnostics:
    """Kinematic and Lyman-continuum escape summary from Ly\\ :math:`\\alpha` line shape.

    Attributes
    ----------
    z_sys:
        Systemic galaxy redshift :math:`z_{\\mathrm{sys}} \\ge 0`.
    z_lya:
        Measured Ly\\ :math:`\\alpha` peak redshift :math:`z_{\\mathrm{Ly}\\alpha} \\ge 0`.
    v_offset_kms:
        Systemic velocity offset
        :math:`\\Delta v_{\\mathrm{Ly}\\alpha} = c\\,(z_{\\mathrm{Ly}\\alpha} - z_{\\mathrm{sys}}) / (1 + z_{\\mathrm{sys}})`
        [km / s]. Positive values indicate a redshifted Ly\\ :math:`\\alpha` peak.
    v_peak_sep_kms:
        Double-peak velocity separation :math:`\\Delta v_{\\mathrm{peak}}` [km / s],
        or ``None`` if only a single peak was measured.
    f_esc_lyc:
        Izotov et al. (2018) empirical Lyman-continuum escape fraction
        :math:`f_{\\mathrm{esc}}^{\\mathrm{LyC}} \\in [0, 1]` inferred from
        ``v_peak_sep_kms``, or ``None`` if ``v_peak_sep_kms`` is ``None``.
    """

    z_sys: float
    z_lya: float
    v_offset_kms: float
    v_peak_sep_kms: float | None = None
    f_esc_lyc: float | None = None


@dataclass(frozen=True)
class LyaEmitterDiagnostics:
    """Comprehensive diagnostic summary for a high-redshift Ly\\ :math:`\\alpha` emitter.

    Attributes
    ----------
    redshift:
        Galaxy redshift :math:`z \\ge 0`.
    ew_obs_angstrom:
        Observed-frame Ly\\ :math:`\\alpha` equivalent width :math:`W_{\\mathrm{obs}}` [Å].
    ew_rest_angstrom:
        Rest-frame Ly\\ :math:`\\alpha` equivalent width
        :math:`W_0 = W_{\\mathrm{obs}} / (1 + z)` [Å].
    is_classical_lae:
        Whether :math:`W_0` meets or exceeds the classical LAE threshold.
    l_lya_obs_erg_s:
        Observed Ly\\ :math:`\\alpha` luminosity :math:`L_{\\mathrm{Ly}\\alpha,\\mathrm{obs}}`
        [erg / s].
    f_esc_lya:
        Ly\\ :math:`\\alpha` escape fraction :math:`f_{\\mathrm{esc}}^{\\mathrm{Ly}\\alpha}`
        (either supplied directly or inferred from intrinsic H\\ :math:`\\alpha`).
    sfr_lya_msun_yr:
        Intrinsic Case B star-formation rate [Msun / yr].
    v_offset_kms:
        Systemic Ly\\ :math:`\\alpha` velocity offset [km / s], if ``z_lya`` was provided.
    v_peak_sep_kms:
        Ly\\ :math:`\\alpha` double-peak separation [km / s], if provided.
    f_esc_lyc:
        Inferred Lyman-continuum escape fraction :math:`f_{\\mathrm{esc}}^{\\mathrm{LyC}}`,
        if ``v_peak_sep_kms`` was provided.
    """

    redshift: float
    ew_obs_angstrom: float
    ew_rest_angstrom: float
    is_classical_lae: bool
    l_lya_obs_erg_s: float
    f_esc_lya: float
    sfr_lya_msun_yr: float
    v_offset_kms: float | None = None
    v_peak_sep_kms: float | None = None
    f_esc_lyc: float | None = None


# ---------------------------------------------------------------------------
# Input validation helpers
# ---------------------------------------------------------------------------


def _is_bool_like(value: Any) -> bool:
    return isinstance(value, bool) or type(value).__name__ == "bool_"


def _validate_finite_real(value: Any, name: str) -> float:
    if _is_bool_like(value) or not isinstance(value, (int, float)):
        raise ValueError(f"{name} must be a finite real number, got {type(value).__name__}")
    out = float(value)
    if not math.isfinite(out):
        raise ValueError(f"{name} must be finite, got {value!r}")
    return out


def _validate_positive(value: Any, name: str) -> float:
    out = _validate_finite_real(value, name)
    if out <= 0.0:
        raise ValueError(f"{name} must be strictly positive, got {value!r}")
    return out


def _validate_nonnegative(value: Any, name: str) -> float:
    out = _validate_finite_real(value, name)
    if out < 0.0:
        raise ValueError(f"{name} must be non-negative, got {value!r}")
    return out


def _validate_open_left_unit_interval(value: Any, name: str) -> float:
    out = _validate_finite_real(value, name)
    if out <= 0.0 or out > 1.0:
        raise ValueError(f"{name} must lie in (0, 1], got {value!r}")
    return out


# ---------------------------------------------------------------------------
# Rest-frame equivalent width & classical LAE classification
# ---------------------------------------------------------------------------


def lya_rest_ew_angstrom(ew_obs_angstrom: float, redshift: float) -> float:
    """Rest-frame Ly\\ :math:`\\alpha` equivalent width :math:`W_0` [Å].

    Converts an observed-frame equivalent width to the galaxy rest frame via

    .. math::

        W_0 = \\frac{W_{\\mathrm{obs}}}{1 + z}.

    Positive values denote Ly\\ :math:`\\alpha` emission; negative values denote
    absorption (e.g., damped Ly\\ :math:`\\alpha` or Lyman-break galaxy absorption).

    Parameters
    ----------
    ew_obs_angstrom:
        Observed-frame equivalent width :math:`W_{\\mathrm{obs}}` [Å].
    redshift:
        Cosmological redshift :math:`z \\ge 0`.

    Returns
    -------
    float
        Rest-frame equivalent width :math:`W_0` [Å]. Exact ``float(ew_obs_angstrom)``
        when ``redshift == 0``.

    Raises
    ------
    ValueError
        If inputs are non-finite, booleans, or ``redshift < 0``.
    """
    ew_obs = _validate_finite_real(ew_obs_angstrom, "ew_obs_angstrom")
    z = _validate_nonnegative(redshift, "redshift")
    if z == 0.0:
        return ew_obs
    return ew_obs / (1.0 + z)


def is_classical_lae(
    ew_rest_angstrom: float,
    *,
    threshold_angstrom: float = DEFAULT_LAE_EW_THRESHOLD_ANGSTROM,
) -> bool:
    """Test whether a galaxy satisfies the classical LAE equivalent-width cut.

    A galaxy is classified as a classical Ly\\ :math:`\\alpha` emitter when its
    rest-frame equivalent width satisfies :math:`W_0 \\ge W_{0,\\mathrm{min}}`
    (canonically :math:`W_{0,\\mathrm{min}} = 20\\,\\text{\\AA}`; Ouchi, Ono &
    Shibuya 2020).

    Parameters
    ----------
    ew_rest_angstrom:
        Rest-frame Ly\\ :math:`\\alpha` equivalent width :math:`W_0` [Å].
    threshold_angstrom:
        Minimum rest-frame EW threshold :math:`W_{0,\\mathrm{min}} > 0` [Å].
        Defaults to ``20.0``.

    Returns
    -------
    bool
        ``True`` if ``ew_rest_angstrom >= threshold_angstrom``, else ``False``.

    Raises
    ------
    ValueError
        If inputs are non-finite, booleans, or ``threshold_angstrom <= 0``.
    """
    ew_rest = _validate_finite_real(ew_rest_angstrom, "ew_rest_angstrom")
    threshold = _validate_positive(threshold_angstrom, "threshold_angstrom")
    return ew_rest >= threshold


# ---------------------------------------------------------------------------
# Case B escape fraction & intrinsic star-formation rate
# ---------------------------------------------------------------------------


def lya_escape_fraction_from_balmer(
    l_lya_obs_erg_s: float,
    l_ha_intrinsic_erg_s: float,
    *,
    case_b_ratio: float = CASE_B_LYA_HA_RATIO,
) -> float:
    """Empirical Ly\\ :math:`\\alpha` escape fraction from intrinsic H\\ :math:`\\alpha`.

    Computes the Case B recombination escape fraction (Osterbrock & Ferland 2006;
    Hayes et al. 2011):

    .. math::

        f_{\\mathrm{esc}}^{\\mathrm{Ly}\\alpha}
        = \\frac{L_{\\mathrm{Ly}\\alpha,\\mathrm{obs}}}{8.7\\,L_{\\mathrm{H}\\alpha,\\mathrm{int}}}.

    The result is intentionally unclamped so that observational scatter,
    collisional excitation, or anisotropic radiative-transfer boosts
    (:math:`f_{\\mathrm{esc}}^{\\mathrm{Ly}\\alpha} > 1`) are preserved transparently.

    Parameters
    ----------
    l_lya_obs_erg_s:
        Observed Ly\\ :math:`\\alpha` luminosity :math:`L_{\\mathrm{Ly}\\alpha,\\mathrm{obs}} > 0`
        [erg / s].
    l_ha_intrinsic_erg_s:
        Dust-corrected intrinsic H\\ :math:`\\alpha` luminosity
        :math:`L_{\\mathrm{H}\\alpha,\\mathrm{int}} > 0` [erg / s].
    case_b_ratio:
        Intrinsic Case B luminosity ratio :math:`L_{\\mathrm{Ly}\\alpha}/L_{\\mathrm{H}\\alpha} > 0`.
        Defaults to ``8.7``.

    Returns
    -------
    float
        Empirical Ly\\ :math:`\\alpha` escape fraction
        :math:`f_{\\mathrm{esc}}^{\\mathrm{Ly}\\alpha}`. Guaranteed exact ``1.0``
        when ``l_lya_obs_erg_s == case_b_ratio * l_ha_intrinsic_erg_s``.

    Raises
    ------
    ValueError
        If any argument is non-finite, boolean, or non-positive.
    """
    l_lya = _validate_positive(l_lya_obs_erg_s, "l_lya_obs_erg_s")
    l_ha = _validate_positive(l_ha_intrinsic_erg_s, "l_ha_intrinsic_erg_s")
    ratio = _validate_positive(case_b_ratio, "case_b_ratio")

    denom = ratio * l_ha
    if l_lya == denom:
        return 1.0
    return l_lya / denom


def lya_intrinsic_sfr_msun_yr(
    l_lya_erg_s: float,
    *,
    f_esc_lya: float = 1.0,
    case_b_ratio: float = CASE_B_LYA_HA_RATIO,
    c_ha_erg_s_per_sfr: float = KENNICUTT_EVANS12_HA_C_ERG_S_PER_SFR,
) -> float:
    """Case B star-formation rate from Ly\\ :math:`\\alpha` luminosity [Msun / yr].

    Computes

    .. math::

        \\mathrm{SFR} = \\frac{L_{\\mathrm{Ly}\\alpha}}
        {f_{\\mathrm{esc}}^{\\mathrm{Ly}\\alpha} \\cdot (L_{\\mathrm{Ly}\\alpha}/L_{\\mathrm{H}\\alpha})_{\\mathrm{B}} \\cdot C_{\\mathrm{H}\\alpha}},

    using the Kennicutt & Evans (2012) Kroupa-IMF H\\ :math:`\\alpha` calibration
    :math:`C_{\\mathrm{H}\\alpha} = 1.86 \\times 10^{41}\\,\\mathrm{erg\\,s^{-1}}\\,(M_\\odot\\,\\mathrm{yr}^{-1})^{-1}`
    and Case B ratio ``8.7`` (yielding
    :math:`\\approx 1.62 \\times 10^{42}\\,\\mathrm{erg\\,s^{-1}}\\,(M_\\odot\\,\\mathrm{yr}^{-1})^{-1}`
    for Ly\\ :math:`\\alpha` at :math:`f_{\\mathrm{esc}}^{\\mathrm{Ly}\\alpha} = 1`).

    Parameters
    ----------
    l_lya_erg_s:
        Observed Ly\\ :math:`\\alpha` luminosity :math:`L_{\\mathrm{Ly}\\alpha} > 0` [erg / s].
    f_esc_lya:
        Ly\\ :math:`\\alpha` escape fraction :math:`0 < f_{\\mathrm{esc}}^{\\mathrm{Ly}\\alpha} \\le 1`.
        Defaults to ``1.0`` (lower-limit / unobscured Case B SFR).
    case_b_ratio:
        Intrinsic Case B ratio :math:`L_{\\mathrm{Ly}\\alpha}/L_{\\mathrm{H}\\alpha} > 0`.
        Defaults to ``8.7``.
    c_ha_erg_s_per_sfr:
        H\\ :math:`\\alpha` luminosity per unit SFR :math:`C_{\\mathrm{H}\\alpha} > 0`
        [erg s\\ :math:`^{-1}` (Msun yr\\ :math:`^{-1}`)\\ :math:`^{-1}`].
        Defaults to ``1.86e41``.

    Returns
    -------
    float
        Star-formation rate [Msun / yr].

    Raises
    ------
    ValueError
        If any argument is non-finite, boolean, out of domain, or non-positive.
    """
    l_lya = _validate_positive(l_lya_erg_s, "l_lya_erg_s")
    f_esc = _validate_open_left_unit_interval(f_esc_lya, "f_esc_lya")
    ratio = _validate_positive(case_b_ratio, "case_b_ratio")
    c_ha = _validate_positive(c_ha_erg_s_per_sfr, "c_ha_erg_s_per_sfr")

    return l_lya / (f_esc * ratio * c_ha)


# ---------------------------------------------------------------------------
# Verhamme+15/18 & Izotov+18 LyC escape from peak separation
# ---------------------------------------------------------------------------


def verhamme18_lyc_escape_from_vsep(v_peak_sep_kms: float) -> float:
    """Empirical Lyman-continuum escape fraction from Ly\\ :math:`\\alpha` peak separation.

    Implements the Izotov et al. (2018, MNRAS 478, 4851, Eq. 2) empirical
    calibration rooted in the radiative-transfer peak-separation diagnostic of
    Verhamme et al. (2015, 2018):

    .. math::

        f_{\\mathrm{esc}}^{\\mathrm{LyC}}
        = \\frac{3.23 \\times 10^4}{\\Delta v_{\\mathrm{peak}}^2}
        - \\frac{1.05 \\times 10^2}{\\Delta v_{\\mathrm{peak}}}
        + 0.095,

    clamped cleanly to :math:`[0.0, 1.0]` for :math:`\\Delta v_{\\mathrm{peak}} > 0`.
    Narrow peak separations (:math:`\\Delta v_{\\mathrm{peak}} \\lesssim 250\\,\\mathrm{km\\,s^{-1}}`)
    trace low neutral-hydrogen column density and high LyC leakage, whereas wide
    separations (:math:`\\Delta v_{\\mathrm{peak}} \\gtrsim 500\\,\\mathrm{km\\,s^{-1}}`)
    predict low leakage. Note that the underlying polynomial is empirically
    calibrated over :math:`150 \\lesssim \\Delta v_{\\mathrm{peak}} \\lesssim 600\\,\\mathrm{km\\,s^{-1}}`.

    Parameters
    ----------
    v_peak_sep_kms:
        Velocity separation :math:`\\Delta v_{\\mathrm{peak}} > 0` between the
        blue and red Ly\\ :math:`\\alpha` peaks [km / s].

    Returns
    -------
    float
        Estimated Lyman-continuum escape fraction
        :math:`f_{\\mathrm{esc}}^{\\mathrm{LyC}} \\in [0.0, 1.0]`.

    Raises
    ------
    ValueError
        If ``v_peak_sep_kms`` is non-finite, boolean, or non-positive.
    """
    v_sep = _validate_positive(v_peak_sep_kms, "v_peak_sep_kms")
    if v_sep <= _IZOTOV18_SATURATION_VSEP_KMS:
        return 1.0
    inv_v = 1.0 / v_sep
    raw = (IZOTOV18_VSEP_C2 * inv_v - IZOTOV18_VSEP_C1) * inv_v + IZOTOV18_VSEP_C0
    if raw <= 0.0:
        return 0.0
    if raw >= 1.0:
        return 1.0
    return raw


# ---------------------------------------------------------------------------
# Systemic velocity offset & Tolman surface brightness dimming
# ---------------------------------------------------------------------------


def lya_velocity_offset_kms(z_lya: float, z_sys: float) -> float:
    """Systemic velocity offset of the Ly\\ :math:`\\alpha` line peak [km / s].

    Computes the standard cosmological rest-frame velocity shift

    .. math::

        \\Delta v_{\\mathrm{Ly}\\alpha}
        = c\\,\\frac{z_{\\mathrm{Ly}\\alpha} - z_{\\mathrm{sys}}}{1 + z_{\\mathrm{sys}}},

    where :math:`c = 299\\,792.458\\,\\mathrm{km\\,s^{-1}}`. Positive values
    indicate a redshifted Ly\\ :math:`\\alpha` peak relative to the systemic
    frame, characteristic of resonant scattering through expanding galactic
    outflows (Dijkstra 2014; Verhamme et al. 2018).

    Parameters
    ----------
    z_lya:
        Measured Ly\\ :math:`\\alpha` redshift :math:`z_{\\mathrm{Ly}\\alpha} \\ge 0`.
    z_sys:
        Systemic galaxy redshift :math:`z_{\\mathrm{sys}} \\ge 0` (e.g., from
        non-resonant nebular lines such as [O III], H\\ :math:`\\alpha`, or [C II]).

    Returns
    -------
    float
        Velocity offset :math:`\\Delta v_{\\mathrm{Ly}\\alpha}` [km / s]. Exact
        ``0.0`` when ``z_lya == z_sys``.

    Raises
    ------
    ValueError
        If either redshift is non-finite, boolean, or negative.
    """
    zl = _validate_nonnegative(z_lya, "z_lya")
    zs = _validate_nonnegative(z_sys, "z_sys")
    if zl == zs:
        return 0.0
    return SPEED_OF_LIGHT_KMS * (zl - zs) / (1.0 + zs)


def lya_surface_brightness_dimming(sb_rest: float, redshift: float) -> float:
    """Tolman cosmological :math:`(1 + z)^{-4}` surface brightness dimming.

    Computes the observed bolometric or integrated emission-line surface
    brightness of an extended Ly\\ :math:`\\alpha` halo at redshift :math:`z`:

    .. math::

        \\mathrm{SB}_{\\mathrm{obs}} = \\frac{\\mathrm{SB}_{\\mathrm{rest}}}{(1 + z)^4}.

    Parameters
    ----------
    sb_rest:
        Rest-frame surface brightness :math:`\\mathrm{SB}_{\\mathrm{rest}} \\ge 0`
        (in any consistent surface-brightness units, e.g.
        erg s\\ :math:`^{-1}` cm\\ :math:`^{-2}` arcsec\\ :math:`^{-2}`).
    redshift:
        Cosmological redshift :math:`z \\ge 0`.

    Returns
    -------
    float
        Observed surface brightness :math:`\\mathrm{SB}_{\\mathrm{obs}}` in the
        same units as ``sb_rest``. Exact ``float(sb_rest)`` at ``redshift == 0``.

    Raises
    ------
    ValueError
        If inputs are non-finite, booleans, or negative.
    """
    sb = _validate_nonnegative(sb_rest, "sb_rest")
    z = _validate_nonnegative(redshift, "redshift")
    if z == 0.0:
        return sb
    one_plus_z = 1.0 + z
    one_plus_z_sq = one_plus_z * one_plus_z
    return sb / (one_plus_z_sq * one_plus_z_sq)


# ---------------------------------------------------------------------------
# High-level diagnostic evaluators
# ---------------------------------------------------------------------------


def evaluate_lya_peak_diagnostics(
    z_lya: float,
    z_sys: float,
    *,
    v_peak_sep_kms: float | None = None,
) -> LyaPeakDiagnostics:
    """Evaluate Ly\\ :math:`\\alpha` systemic velocity offset and optional LyC escape.

    Parameters
    ----------
    z_lya:
        Measured Ly\\ :math:`\\alpha` redshift :math:`z_{\\mathrm{Ly}\\alpha} \\ge 0`.
    z_sys:
        Systemic galaxy redshift :math:`z_{\\mathrm{sys}} \\ge 0`.
    v_peak_sep_kms:
        Optional Ly\\ :math:`\\alpha` double-peak velocity separation
        :math:`\\Delta v_{\\mathrm{peak}} > 0` [km / s].

    Returns
    -------
    LyaPeakDiagnostics
        Frozen dataclass summarizing systemic velocity offset and (if provided)
        peak separation and inferred :math:`f_{\\mathrm{esc}}^{\\mathrm{LyC}}`.
    """
    zs = _validate_nonnegative(z_sys, "z_sys")
    zl = _validate_nonnegative(z_lya, "z_lya")
    v_offset = lya_velocity_offset_kms(zl, zs)

    v_sep: float | None = None
    f_esc_lyc: float | None = None
    if v_peak_sep_kms is not None:
        v_sep = _validate_positive(v_peak_sep_kms, "v_peak_sep_kms")
        f_esc_lyc = verhamme18_lyc_escape_from_vsep(v_sep)

    return LyaPeakDiagnostics(
        z_sys=zs,
        z_lya=zl,
        v_offset_kms=v_offset,
        v_peak_sep_kms=v_sep,
        f_esc_lyc=f_esc_lyc,
    )


def evaluate_lya_emitter(
    ew_obs_angstrom: float,
    redshift: float,
    l_lya_obs_erg_s: float,
    *,
    f_esc_lya: float | None = None,
    l_ha_intrinsic_erg_s: float | None = None,
    z_lya: float | None = None,
    v_peak_sep_kms: float | None = None,
    threshold_angstrom: float = DEFAULT_LAE_EW_THRESHOLD_ANGSTROM,
    case_b_ratio: float = CASE_B_LYA_HA_RATIO,
    c_ha_erg_s_per_sfr: float = KENNICUTT_EVANS12_HA_C_ERG_S_PER_SFR,
) -> LyaEmitterDiagnostics:
    """Evaluate a complete suite of Ly\\ :math:`\\alpha` emitter diagnostics.

    Parameters
    ----------
    ew_obs_angstrom:
        Observed-frame Ly\\ :math:`\\alpha` equivalent width [Å].
    redshift:
        Systemic galaxy redshift :math:`z \\ge 0`.
    l_lya_obs_erg_s:
        Observed Ly\\ :math:`\\alpha` luminosity [erg / s].
    f_esc_lya:
        Assumed Ly\\ :math:`\\alpha` escape fraction in ``(0, 1]``. Mutually
        exclusive with ``l_ha_intrinsic_erg_s``. If both are ``None``, defaults
        to ``1.0``.
    l_ha_intrinsic_erg_s:
        Optional dust-corrected intrinsic H\\ :math:`\\alpha` luminosity [erg / s].
        When provided, :math:`f_{\\mathrm{esc}}^{\\mathrm{Ly}\\alpha}` is computed
        via :func:`lya_escape_fraction_from_balmer` and the intrinsic SFR is
        :math:`L_{\\mathrm{H}\\alpha,\\mathrm{int}} / C_{\\mathrm{H}\\alpha}`.
        Mutually exclusive with ``f_esc_lya``.
    z_lya:
        Optional Ly\\ :math:`\\alpha` peak redshift :math:`\\ge 0` for computing
        the systemic velocity offset relative to ``redshift``.
    v_peak_sep_kms:
        Optional double-peak velocity separation [km / s] for computing
        :math:`f_{\\mathrm{esc}}^{\\mathrm{LyC}}`.
    threshold_angstrom:
        Rest-frame EW threshold for classical LAE classification [Å].
    case_b_ratio:
        Intrinsic Case B ratio :math:`L_{\\mathrm{Ly}\\alpha} / L_{\\mathrm{H}\\alpha}`.
    c_ha_erg_s_per_sfr:
        H\\ :math:`\\alpha` SFR calibration constant [erg s\\ :math:`^{-1}` (Msun yr\\ :math:`^{-1}`)\\ :math:`^{-1}`].

    Returns
    -------
    LyaEmitterDiagnostics
        Frozen diagnostic summary dataclass.

    Raises
    ------
    ValueError
        If both ``f_esc_lya`` and ``l_ha_intrinsic_erg_s`` are provided, or if
        any numeric argument fails validation.
    """
    if f_esc_lya is not None and l_ha_intrinsic_erg_s is not None:
        raise ValueError("Provide at most one of f_esc_lya or l_ha_intrinsic_erg_s, not both")

    z = _validate_nonnegative(redshift, "redshift")
    ew_obs = _validate_finite_real(ew_obs_angstrom, "ew_obs_angstrom")
    l_lya = _validate_positive(l_lya_obs_erg_s, "l_lya_obs_erg_s")
    ratio = _validate_positive(case_b_ratio, "case_b_ratio")
    c_ha = _validate_positive(c_ha_erg_s_per_sfr, "c_ha_erg_s_per_sfr")

    ew_rest = lya_rest_ew_angstrom(ew_obs, z)
    classical = is_classical_lae(ew_rest, threshold_angstrom=threshold_angstrom)

    if l_ha_intrinsic_erg_s is not None:
        l_ha = _validate_positive(l_ha_intrinsic_erg_s, "l_ha_intrinsic_erg_s")
        f_esc = lya_escape_fraction_from_balmer(l_lya, l_ha, case_b_ratio=ratio)
        sfr = l_ha / c_ha
    else:
        f_esc = 1.0 if f_esc_lya is None else _validate_open_left_unit_interval(f_esc_lya, "f_esc_lya")
        sfr = lya_intrinsic_sfr_msun_yr(
            l_lya,
            f_esc_lya=f_esc,
            case_b_ratio=ratio,
            c_ha_erg_s_per_sfr=c_ha,
        )

    v_offset: float | None = None
    if z_lya is not None:
        v_offset = lya_velocity_offset_kms(z_lya, z)

    v_sep: float | None = None
    f_esc_lyc: float | None = None
    if v_peak_sep_kms is not None:
        v_sep = _validate_positive(v_peak_sep_kms, "v_peak_sep_kms")
        f_esc_lyc = verhamme18_lyc_escape_from_vsep(v_sep)

    return LyaEmitterDiagnostics(
        redshift=z,
        ew_obs_angstrom=ew_obs,
        ew_rest_angstrom=ew_rest,
        is_classical_lae=classical,
        l_lya_obs_erg_s=l_lya,
        f_esc_lya=f_esc,
        sfr_lya_msun_yr=sfr,
        v_offset_kms=v_offset,
        v_peak_sep_kms=v_sep,
        f_esc_lyc=f_esc_lyc,
    )
