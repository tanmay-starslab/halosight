"""Pure-Python submm/FIR galaxy diagnostics: confusion beams, negative K-correction, IRX, and obscured SFR.

Zero-dependency, offline utilities for far-infrared (FIR) and submillimetre
(submm) extragalactic astronomy and cosmic infrared background (CIB) studies
without requiring ``astropy`` or ``scipy``:

- Diffraction-limited single-dish / primary beam FWHM from Rayleigh-criterion
  aperture diffraction :math:`\\theta = k_{\\mathrm{taper}} (\\lambda / D)`.
- Elliptical and circular 2-D Gaussian beam solid angle
  :math:`\\Omega_b = \\frac{\\pi}{4 \\ln 2} \\theta_{\\mathrm{maj}} \\theta_{\\mathrm{min}}`.
- Condon (1974) / Dole et al. (2006) confusion-limit diagnostics: beams per
  source :math:`N_{\\mathrm{beams}} = (\\Omega_b \\, n_{\\mathrm{src}})^{-1}`
  and boolean confusion-regime classification (:math:`N_{\\mathrm{beams}} < 30`).
- Rayleigh-Jeans submm negative :math:`K`-correction boost factor
  :math:`(1 + z)^{3 + \\beta}` (Blain et al. 2002; Casey, Narayanan & Cooray
  2014).
- Dust-obscured star-formation fraction
  :math:`f_{\\mathrm{obscured}} = \\mathrm{SFR}_{\\mathrm{IR}} / (\\mathrm{SFR}_{\\mathrm{IR}} + \\mathrm{SFR}_{\\mathrm{UV,uncorr}})`
  and the universal stellar-mass relation of Whitaker et al. (2017, Eq. 1).
- Infrared excess :math:`\\mathrm{IRX} = L_{\\mathrm{IR}} / L_{\\mathrm{UV}}`
  and UV dust attenuation :math:`A_{\\mathrm{UV}} = 2.5 \\log_{10}(1 + \\mathrm{IRX} / b_{\\mathrm{IRX}})`
  (Meurer et al. 1999; Hao et al. 2011).

References
----------
- Condon, J. J. (1974), ApJ, 188, 279 (confusion noise and beams-per-source
  criterion for source-count-limited radio and submm surveys).
- Meurer, G. R., Heckman, T. M., & Calzetti, D. (1999), ApJ, 521, 64 (IRX-beta
  relation and UV attenuation from infrared excess with
  :math:`\\mathrm{BC}_{1600} = 1.68`).
- Blain, A. W., Smail, I., Ivison, R. J., Kneib, J.-P., & Frayer, D. T. (2002),
  Phys. Rep., 369, 111 (submillimetre galaxies and the negative
  :math:`K`-correction across :math:`z \\sim 1\\text{--}8`).
- Dole, H., Lagache, G., Puget, J.-L., et al. (2006), A&A, 451, 417 (cosmic
  infrared background and confusion limits in Spitzer/FIR surveys).
- Hao, C.-N., Kennicutt, R. C., Johnson, B. D., Calzetti, D., Dale, D. A., &
  Moustakas, J. (2011), ApJ, 741, 124, Eq. 2 (empirical calibration
  :math:`A_{\\mathrm{FUV}} = 2.5 \\log_{10}(1 + 0.46\\,\\mathrm{IRX})`).
- Casey, C. M., Narayanan, D., & Cooray, A. (2014), Phys. Rep., 541, 45 (review
  of dusty star-forming galaxies at high redshift).
- Whitaker, K. E., Pope, A., Cybulski, R., Casey, C. M., Popping, G., & Yun,
  M. S. (2017), ApJ, 850, 208, Eq. 1 (constant stellar-mass dependence of the
  obscured fraction of star formation from :math:`z = 0` to :math:`z = 2.5`).
"""

from __future__ import annotations

import math
from dataclasses import dataclass
from typing import Any

__all__ = [
    "ARCSEC_PER_RADIAN",
    "DEFAULT_CONFUSION_BEAMS_PER_SOURCE",
    "DEFAULT_DUST_BETA",
    "DEG2_PER_SR",
    "GAUSSIAN_BEAM_FACTOR",
    "HAO11_A_FUV",
    "HAO11_B_IRX",
    "MEURER99_B_IRX",
    "RADIANS_PER_ARCSEC",
    "RAYLEIGH_K_TAPER",
    "WHITAKER17_A_PARAM",
    "WHITAKER17_B_PARAM",
    "ObscuredSFRSummary",
    "SubmmConfusionSummary",
    "a_uv_from_irx_mag",
    "beams_per_source",
    "diffraction_beam_fwhm_arcsec",
    "gaussian_beam_solid_angle_sr",
    "irx_from_luminosities",
    "is_confusion_limited",
    "obscured_sfr_fraction",
    "submm_negative_k_correction_factor",
    "summarize_obscured_sfr",
    "summarize_submm_confusion",
    "whitaker17_obscured_fraction_from_mstar",
]

#: Number of arcseconds per radian.
ARCSEC_PER_RADIAN: float = (180.0 * 3600.0) / math.pi

#: Number of radians per arcsecond.
RADIANS_PER_ARCSEC: float = math.pi / (180.0 * 3600.0)

#: Number of square degrees per steradian.
DEG2_PER_SR: float = (180.0 / math.pi) ** 2

#: 2-D Gaussian beam solid-angle factor :math:`\\pi / (4 \\ln 2) \\approx 1.13309`.
GAUSSIAN_BEAM_FACTOR: float = math.pi / (4.0 * math.log(2.0))

#: Rayleigh diffraction criterion aperture taper factor :math:`1.22`.
RAYLEIGH_K_TAPER: float = 1.22

#: Standard Condon (1974) / Dole et al. (2006) confusion threshold in beams per source.
DEFAULT_CONFUSION_BEAMS_PER_SOURCE: float = 30.0

#: Typical Rayleigh-Jeans dust emissivity spectral index :math:`\\beta` (Casey et al. 2014).
DEFAULT_DUST_BETA: float = 1.8

#: Whitaker et al. (2017, ApJ, 850, 208, Eq. 1) parameter :math:`a`.
WHITAKER17_A_PARAM: float = 1.96e9

#: Whitaker et al. (2017, ApJ, 850, 208, Eq. 1) parameter :math:`b`.
WHITAKER17_B_PARAM: float = -2.277

#: Meurer et al. (1999, ApJ, 521, 64) UV bolometric correction denominator :math:`b_{\\mathrm{IRX}} = 1.68`.
MEURER99_B_IRX: float = 1.68

#: Hao et al. (2011, ApJ, 741, 124, Eq. 2) FUV attenuation coefficient :math:`a_{\\mathrm{FUV}} = 0.46`.
HAO11_A_FUV: float = 0.46

#: Equivalent :math:`b_{\\mathrm{IRX}} = 1 / 0.46` reproducing Hao et al. (2011, Eq. 2).
HAO11_B_IRX: float = 1.0 / HAO11_A_FUV

_LN10: float = math.log(10.0)


@dataclass(frozen=True)
class SubmmConfusionSummary:
    """Summary of single-dish submm/FIR diffraction beam and confusion diagnostics.

    Attributes
    ----------
    wavelength_um : float
        Observing wavelength :math:`\\lambda` in microns.
    dish_diameter_m : float
        Telescope primary dish diameter :math:`D` in meters.
    k_taper : float
        Aperture illumination / diffraction taper factor (default ``1.22``).
    fwhm_arcsec : float
        Diffraction-limited beam FWHM in arcseconds.
    beam_solid_angle_sr : float
        Circular 2-D Gaussian beam solid angle :math:`\\Omega_b` in steradians.
    source_density_deg2 : float
        Cumulative source surface density :math:`n_{\\mathrm{src}}` in
        :math:`\\mathrm{deg}^{-2}`.
    beams_per_source : float
        Number of resolution beams per source
        :math:`N_{\\mathrm{beams}} = (\\Omega_b \\, n_{\\mathrm{src}})^{-1}`.
    min_beams_per_source : float
        Confusion-limit threshold in beams per source (default ``30.0``).
    is_confusion_limited : bool
        ``True`` if ``beams_per_source < min_beams_per_source``.
    """

    wavelength_um: float
    dish_diameter_m: float
    k_taper: float
    fwhm_arcsec: float
    beam_solid_angle_sr: float
    source_density_deg2: float
    beams_per_source: float
    min_beams_per_source: float
    is_confusion_limited: bool


@dataclass(frozen=True)
class ObscuredSFRSummary:
    """Summary of dust-obscured star formation and UV attenuation diagnostics.

    Attributes
    ----------
    sfr_ir_msun_yr : float
        Infrared-traced (dust-obscured) SFR in :math:`M_\\odot\\,\\mathrm{yr}^{-1}`.
    sfr_uv_uncorr_msun_yr : float
        Dust-uncorrected UV SFR in :math:`M_\\odot\\,\\mathrm{yr}^{-1}`.
    sfr_total_msun_yr : float
        Total SFR :math:`\\mathrm{SFR}_{\\mathrm{IR}} + \\mathrm{SFR}_{\\mathrm{UV,uncorr}}`
        in :math:`M_\\odot\\,\\mathrm{yr}^{-1}`.
    f_obscured : float
        Observed dust-obscured SFR fraction in :math:`[0, 1]`.
    irx : float | None
        Infrared excess :math:`\\mathrm{IRX} = L_{\\mathrm{IR}} / L_{\\mathrm{UV}}`,
        or ``None`` if luminosities were not supplied.
    a_uv_mag : float | None
        UV dust attenuation :math:`A_{\\mathrm{UV}}` in magnitudes derived from
        :math:`\\mathrm{IRX}`, or ``None`` if luminosities were not supplied.
    whitaker17_f_obscured : float | None
        Expected obscured SFR fraction from Whitaker et al. (2017, Eq. 1), or
        ``None`` if stellar mass was not supplied.
    """

    sfr_ir_msun_yr: float
    sfr_uv_uncorr_msun_yr: float
    sfr_total_msun_yr: float
    f_obscured: float
    irx: float | None = None
    a_uv_mag: float | None = None
    whitaker17_f_obscured: float | None = None


def _is_bool_like(value: Any) -> bool:
    return isinstance(value, bool) or type(value).__name__ == "bool_"


def _require_finite_float(value: Any, name: str) -> float:
    if _is_bool_like(value) or not isinstance(value, (int, float)):
        raise ValueError(f"{name} must be a finite real number, got {type(value).__name__}")
    out = float(value)
    if not math.isfinite(out):
        raise ValueError(f"{name} must be finite, got {value!r}")
    return out


def _require_positive(value: Any, name: str) -> float:
    out = _require_finite_float(value, name)
    if out <= 0.0:
        raise ValueError(f"{name} must be > 0, got {out!r}")
    return out


def _require_non_negative(value: Any, name: str) -> float:
    out = _require_finite_float(value, name)
    if out < 0.0:
        raise ValueError(f"{name} must be >= 0, got {out!r}")
    return out


def _require_finite_result(value: float, label: str) -> float:
    if not math.isfinite(value):
        raise ValueError(f"{label} overflowed to a non-finite value ({value!r})")
    return value


def diffraction_beam_fwhm_arcsec(
    wavelength_um: float,
    dish_diameter_m: float,
    *,
    k_taper: float = RAYLEIGH_K_TAPER,
) -> float:
    """Compute diffraction-limited single-dish / primary beam FWHM in arcseconds.

    Uses the standard aperture diffraction scaling:

    .. math::

        \\theta_{\\mathrm{FWHM}} = k_{\\mathrm{taper}} \\frac{\\lambda}{D}

    converted from radians to arcseconds. With the default Rayleigh criterion
    ``k_taper = 1.22``, a 15-m dish (JCMT) at :math:`850\\,\\mu\\mathrm{m}`
    yields :math:`\\theta_{\\mathrm{FWHM}} \\approx 14.26^{\\prime\\prime}`.

    Parameters
    ----------
    wavelength_um : float
        Observing wavelength :math:`\\lambda` in microns (must be ``> 0``).
    dish_diameter_m : float
        Primary dish diameter :math:`D` in meters (must be ``> 0``).
    k_taper : float, optional
        Dimensionless diffraction / edge-taper factor (must be ``> 0``;
        default ``1.22`` for an unapodized circular aperture).

    Returns
    -------
    float
        Beam full width at half maximum in arcseconds.
    """
    lam_um = _require_positive(wavelength_um, "wavelength_um")
    diam_m = _require_positive(dish_diameter_m, "dish_diameter_m")
    taper = _require_positive(k_taper, "k_taper")

    lam_m = lam_um * 1.0e-6
    theta_rad = taper * (lam_m / diam_m)
    return _require_finite_result(theta_rad * ARCSEC_PER_RADIAN, "diffraction_beam_fwhm_arcsec")


def gaussian_beam_solid_angle_sr(
    fwhm_maj_arcsec: float,
    fwhm_min_arcsec: float | None = None,
) -> float:
    """Compute the solid angle of an elliptical or circular 2-D Gaussian beam.

    .. math::

        \\Omega_b = \\frac{\\pi}{4 \\ln 2} \\, \\theta_{\\mathrm{maj}} \\, \\theta_{\\mathrm{min}}

    with :math:`\\theta_{\\mathrm{maj}}` and :math:`\\theta_{\\mathrm{min}}`
    converted from arcseconds to radians.

    Parameters
    ----------
    fwhm_maj_arcsec : float
        Major-axis FWHM in arcseconds (must be ``> 0``).
    fwhm_min_arcsec : float | None, optional
        Minor-axis FWHM in arcseconds (must be ``> 0`` if provided). Defaults
        to ``None``, corresponding to a circular beam with
        :math:`\\theta_{\\mathrm{min}} = \\theta_{\\mathrm{maj}}`.

    Returns
    -------
    float
        Gaussian beam solid angle :math:`\\Omega_b` in steradians.
    """
    maj_arcsec = _require_positive(fwhm_maj_arcsec, "fwhm_maj_arcsec")
    min_arcsec = (
        maj_arcsec
        if fwhm_min_arcsec is None
        else _require_positive(fwhm_min_arcsec, "fwhm_min_arcsec")
    )

    maj_rad = maj_arcsec * RADIANS_PER_ARCSEC
    min_rad = min_arcsec * RADIANS_PER_ARCSEC
    return _require_finite_result(
        GAUSSIAN_BEAM_FACTOR * maj_rad * min_rad,
        "gaussian_beam_solid_angle_sr",
    )


def beams_per_source(source_density_deg2: float, fwhm_arcsec: float) -> float:
    """Compute the number of Gaussian resolution beams per source (Condon 1974).

    .. math::

        N_{\\mathrm{beams}} = \\frac{1}{\\Omega_b \\, n_{\\mathrm{src}}}

    where :math:`\\Omega_b` is the circular Gaussian beam solid angle in
    steradians and :math:`n_{\\mathrm{src}}` is the cumulative source density
    converted from :math:`\\mathrm{deg}^{-2}` to :math:`\\mathrm{sr}^{-1}`
    (Condon 1974, ApJ, 188, 279; Dole et al. 2006, A&A, 451, 417).

    Parameters
    ----------
    source_density_deg2 : float
        Cumulative source surface density in :math:`\\mathrm{deg}^{-2}` (must be ``> 0``).
    fwhm_arcsec : float
        Circular beam FWHM in arcseconds (must be ``> 0``).

    Returns
    -------
    float
        Number of resolution beams per source :math:`N_{\\mathrm{beams}}`.
    """
    n_deg2 = _require_positive(source_density_deg2, "source_density_deg2")
    omega_b_sr = gaussian_beam_solid_angle_sr(fwhm_arcsec)
    omega_b_deg2 = omega_b_sr * DEG2_PER_SR
    denom = omega_b_deg2 * n_deg2
    if denom <= 0.0 or not math.isfinite(denom):
        raise ValueError(f"beams_per_source denominator is invalid ({denom!r})")
    return _require_finite_result(1.0 / denom, "beams_per_source")


def is_confusion_limited(
    source_density_deg2: float,
    fwhm_arcsec: float,
    *,
    min_beams_per_source: float = DEFAULT_CONFUSION_BEAMS_PER_SOURCE,
) -> bool:
    """Return ``True`` if a survey is confusion-limited (Condon 1974; Dole et al. 2006).

    A single-dish or FIR/submm survey is conventionally considered confusion-limited
    when the number of resolution beams per source drops below
    ``min_beams_per_source`` (typically 30 beams per source).

    Parameters
    ----------
    source_density_deg2 : float
        Cumulative source surface density in :math:`\\mathrm{deg}^{-2}` (must be ``> 0``).
    fwhm_arcsec : float
        Circular beam FWHM in arcseconds (must be ``> 0``).
    min_beams_per_source : float, optional
        Minimum beams per source required to avoid confusion (must be ``> 0``;
        default ``30.0``).

    Returns
    -------
    bool
        ``True`` if :math:`N_{\\mathrm{beams}} < \\mathrm{min\\_beams\\_per\\_source}`,
        otherwise ``False``.
    """
    threshold = _require_positive(min_beams_per_source, "min_beams_per_source")
    n_beams = beams_per_source(source_density_deg2, fwhm_arcsec)
    return n_beams < threshold


def submm_negative_k_correction_factor(
    redshift: float,
    *,
    beta_dust: float = DEFAULT_DUST_BETA,
) -> float:
    """Compute the Rayleigh-Jeans submm negative K-correction boost factor.

    On the Rayleigh-Jeans tail of optically-thin modified blackbody dust
    emission (:math:`L_\\nu \\propto \\nu^{2 + \\beta}`), the observed flux
    density scales as

    .. math::

        S_\\nu \\propto \\frac{(1 + z)\\, \\nu_{\\mathrm{rest}}^{2 + \\beta}}{D_L^2(z)}
        \\propto \\frac{(1 + z)^{3 + \\beta}}{D_L^2(z)}

    (Blain et al. 2002, Phys. Rep., 369, 111; Casey, Narayanan & Cooray 2014,
    Phys. Rep., 541, 45). This steep :math:`(1 + z)^{3 + \\beta}` boost nearly
    cancels cosmological dimming :math:`D_L^{-2}(z)` across
    :math:`z \\sim 1\\text{--}8`.

    Parameters
    ----------
    redshift : float
        Source redshift :math:`z \\ge 0`.
    beta_dust : float, optional
        Dust emissivity spectral index :math:`\\beta \\ge 0` (default ``1.8``).

    Returns
    -------
    float
        Dimensionless boost factor :math:`(1 + z)^{3 + \\beta}` (equals ``1.0``
        at :math:`z = 0`).
    """
    z = _require_non_negative(redshift, "redshift")
    beta = _require_non_negative(beta_dust, "beta_dust")

    try:
        factor = math.pow(1.0 + z, 3.0 + beta)
    except OverflowError as exc:
        raise ValueError(
            f"submm_negative_k_correction_factor overflowed for redshift={z!r}, beta_dust={beta!r}"
        ) from exc
    return _require_finite_result(factor, "submm_negative_k_correction_factor")


def obscured_sfr_fraction(
    sfr_ir_msun_yr: float,
    sfr_uv_uncorr_msun_yr: float,
) -> float:
    """Compute the dust-obscured star-formation fraction :math:`f_{\\mathrm{obscured}}`.

    .. math::

        f_{\\mathrm{obscured}} =
            \\frac{\\mathrm{SFR}_{\\mathrm{IR}}}
                  {\\mathrm{SFR}_{\\mathrm{IR}} + \\mathrm{SFR}_{\\mathrm{UV,uncorr}}}

    (Whitaker et al. 2017, ApJ, 850, 208).

    Parameters
    ----------
    sfr_ir_msun_yr : float
        Infrared-traced (dust-obscured) SFR in :math:`M_\\odot\\,\\mathrm{yr}^{-1}`
        (must be ``>= 0``).
    sfr_uv_uncorr_msun_yr : float
        Dust-uncorrected UV SFR in :math:`M_\\odot\\,\\mathrm{yr}^{-1}`
        (must be ``>= 0``).

    Returns
    -------
    float
        Dust-obscured SFR fraction in :math:`[0, 1]`.

    Raises
    ------
    ValueError
        If either input is negative/non-finite or if their sum is zero.
    """
    sfr_ir = _require_non_negative(sfr_ir_msun_yr, "sfr_ir_msun_yr")
    sfr_uv = _require_non_negative(sfr_uv_uncorr_msun_yr, "sfr_uv_uncorr_msun_yr")
    total = sfr_ir + sfr_uv
    if total <= 0.0:
        raise ValueError("sfr_ir_msun_yr + sfr_uv_uncorr_msun_yr must be > 0")
    if not math.isfinite(total):
        raise ValueError("sfr_ir_msun_yr + sfr_uv_uncorr_msun_yr overflowed to infinity")
    return sfr_ir / total


def whitaker17_obscured_fraction_from_mstar(
    m_star_msun: float,
    *,
    a_param: float = WHITAKER17_A_PARAM,
    b_param: float = WHITAKER17_B_PARAM,
) -> float:
    """Compute the Whitaker et al. (2017) dust-obscured SFR fraction from stellar mass.

    Evaluates Eq. 1 of Whitaker et al. (2017, ApJ, 850, 208):

    .. math::

        f_{\\mathrm{obscured}}(M_\\star) =
            \\frac{1}{1 + a \\, \\exp\\!\\left(b \\log_{10}(M_\\star / M_\\odot)\\right)}

    using an overflow-safe log-domain logistic evaluation so extreme stellar
    masses never trigger floating-point overflow.

    Parameters
    ----------
    m_star_msun : float
        Galaxy stellar mass :math:`M_\\star` in :math:`M_\\odot` (must be ``> 0``).
    a_param : float, optional
        Whitaker et al. (2017) amplitude parameter :math:`a > 0`
        (default ``1.96e9``).
    b_param : float, optional
        Whitaker et al. (2017) slope parameter :math:`b` (default ``-2.277``).

    Returns
    -------
    float
        Predicted obscured SFR fraction :math:`f_{\\mathrm{obscured}} \\in [0, 1]`
        (strictly in :math:`(0, 1)` across physical galaxy masses).
    """
    m_star = _require_positive(m_star_msun, "m_star_msun")
    a = _require_positive(a_param, "a_param")
    b = _require_finite_float(b_param, "b_param")

    exponent = math.log(a) + b * math.log10(m_star)
    if exponent >= 0.0:
        e_neg = math.exp(-exponent)
        return e_neg / (1.0 + e_neg)
    e_pos = math.exp(exponent)
    return 1.0 / (1.0 + e_pos)


def irx_from_luminosities(l_ir_erg_s: float, l_uv_erg_s: float) -> float:
    """Compute the infrared excess :math:`\\mathrm{IRX} = L_{\\mathrm{IR}} / L_{\\mathrm{UV}}`.

    Parameters
    ----------
    l_ir_erg_s : float
        Total infrared luminosity :math:`L_{\\mathrm{IR}}` in
        :math:`\\mathrm{erg\\,s^{-1}}` (must be ``>= 0``).
    l_uv_erg_s : float
        Observed (dust-uncorrected) UV luminosity :math:`L_{\\mathrm{UV}}` in
        :math:`\\mathrm{erg\\,s^{-1}}` (must be ``> 0``).

    Returns
    -------
    float
        Dimensionless infrared excess :math:`\\mathrm{IRX} \\ge 0`.
    """
    l_ir = _require_non_negative(l_ir_erg_s, "l_ir_erg_s")
    l_uv = _require_positive(l_uv_erg_s, "l_uv_erg_s")
    return _require_finite_result(l_ir / l_uv, "irx_from_luminosities")


def a_uv_from_irx_mag(
    irx: float,
    *,
    b_irx: float = MEURER99_B_IRX,
) -> float:
    """Compute UV dust attenuation :math:`A_{\\mathrm{UV}}` in magnitudes from IRX.

    Uses the energy-balance relation (Meurer et al. 1999, ApJ, 521, 64;
    Hao et al. 2011, ApJ, 741, 124, Eq. 2):

    .. math::

        A_{\\mathrm{UV}} = 2.5 \\log_{10}\\!\\left(1 + \\frac{\\mathrm{IRX}}{b_{\\mathrm{IRX}}}\\right)

    computed via ``math.log1p`` for high accuracy at small :math:`\\mathrm{IRX}`
    and exact ``0.0`` at :math:`\\mathrm{IRX} = 0`.

    With the default ``b_irx = 1.68`` (Meurer et al. 1999 bolometric correction
    :math:`\\mathrm{BC}_{1600} = 1.68`), the linear coefficient is
    :math:`1 / 1.68 \\approx 0.5952`. Passing ``b_irx = HAO11_B_IRX``
    (:math:`1 / 0.46`) yields the Hao et al. (2011, Eq. 2) FUV calibration
    :math:`A_{\\mathrm{FUV}} = 2.5 \\log_{10}(1 + 0.46\\,\\mathrm{IRX})`.

    Parameters
    ----------
    irx : float
        Infrared excess :math:`\\mathrm{IRX} = L_{\\mathrm{IR}} / L_{\\mathrm{UV}}`
        (must be ``>= 0``).
    b_irx : float, optional
        Effective UV bolometric correction denominator :math:`b_{\\mathrm{IRX}} > 0`
        (default ``1.68``).

    Returns
    -------
    float
        UV dust attenuation :math:`A_{\\mathrm{UV}}` in magnitudes (``>= 0``).
    """
    irx_val = _require_non_negative(irx, "irx")
    b_val = _require_positive(b_irx, "b_irx")
    ratio = irx_val / b_val
    if not math.isfinite(ratio):
        raise ValueError(f"irx / b_irx overflowed to a non-finite value ({ratio!r})")
    return 2.5 * (math.log1p(ratio) / _LN10)


def summarize_submm_confusion(
    wavelength_um: float,
    dish_diameter_m: float,
    source_density_deg2: float,
    *,
    k_taper: float = RAYLEIGH_K_TAPER,
    min_beams_per_source: float = DEFAULT_CONFUSION_BEAMS_PER_SOURCE,
) -> SubmmConfusionSummary:
    """Compute a complete diffraction-beam and Condon confusion summary.

    Parameters
    ----------
    wavelength_um : float
        Observing wavelength in microns (must be ``> 0``).
    dish_diameter_m : float
        Primary dish diameter in meters (must be ``> 0``).
    source_density_deg2 : float
        Cumulative source surface density in :math:`\\mathrm{deg}^{-2}` (must be ``> 0``).
    k_taper : float, optional
        Aperture diffraction taper factor (default ``1.22``).
    min_beams_per_source : float, optional
        Confusion threshold in beams per source (default ``30.0``).

    Returns
    -------
    SubmmConfusionSummary
        Frozen dataclass containing beam FWHM, solid angle, beams per source,
        and confusion status.
    """
    lam = _require_positive(wavelength_um, "wavelength_um")
    diam = _require_positive(dish_diameter_m, "dish_diameter_m")
    n_src = _require_positive(source_density_deg2, "source_density_deg2")
    taper = _require_positive(k_taper, "k_taper")
    threshold = _require_positive(min_beams_per_source, "min_beams_per_source")

    fwhm = diffraction_beam_fwhm_arcsec(lam, diam, k_taper=taper)
    omega_b = gaussian_beam_solid_angle_sr(fwhm)
    n_beams = beams_per_source(n_src, fwhm)
    return SubmmConfusionSummary(
        wavelength_um=lam,
        dish_diameter_m=diam,
        k_taper=taper,
        fwhm_arcsec=fwhm,
        beam_solid_angle_sr=omega_b,
        source_density_deg2=n_src,
        beams_per_source=n_beams,
        min_beams_per_source=threshold,
        is_confusion_limited=n_beams < threshold,
    )


def summarize_obscured_sfr(
    sfr_ir_msun_yr: float,
    sfr_uv_uncorr_msun_yr: float,
    *,
    l_ir_erg_s: float | None = None,
    l_uv_erg_s: float | None = None,
    m_star_msun: float | None = None,
    b_irx: float = MEURER99_B_IRX,
) -> ObscuredSFRSummary:
    """Compute a complete obscured star-formation and UV attenuation summary.

    Parameters
    ----------
    sfr_ir_msun_yr : float
        IR-traced SFR in :math:`M_\\odot\\,\\mathrm{yr}^{-1}` (must be ``>= 0``).
    sfr_uv_uncorr_msun_yr : float
        Dust-uncorrected UV SFR in :math:`M_\\odot\\,\\mathrm{yr}^{-1}` (must be ``>= 0``).
    l_ir_erg_s : float | None, optional
        Infrared luminosity in :math:`\\mathrm{erg\\,s^{-1}}`. Must be provided
        together with ``l_uv_erg_s`` to compute ``irx`` and ``a_uv_mag``.
    l_uv_erg_s : float | None, optional
        Observed UV luminosity in :math:`\\mathrm{erg\\,s^{-1}}`. Must be provided
        together with ``l_ir_erg_s``.
    m_star_msun : float | None, optional
        Stellar mass in :math:`M_\\odot` for computing the Whitaker et al. (2017)
        expected obscured fraction.
    b_irx : float, optional
        Bolometric correction denominator for :func:`a_uv_from_irx_mag`
        (default ``1.68``).

    Returns
    -------
    ObscuredSFRSummary
        Frozen dataclass summarizing obscured SFR, optional IRX/attenuation,
        and optional Whitaker et al. (2017) reference obscured fraction.

    Raises
    ------
    ValueError
        If only one of ``l_ir_erg_s`` / ``l_uv_erg_s`` is provided, or if any
        supplied quantity fails physical validation.
    """
    sfr_ir = _require_non_negative(sfr_ir_msun_yr, "sfr_ir_msun_yr")
    sfr_uv = _require_non_negative(sfr_uv_uncorr_msun_yr, "sfr_uv_uncorr_msun_yr")
    f_obs = obscured_sfr_fraction(sfr_ir, sfr_uv)
    sfr_tot = sfr_ir + sfr_uv

    if (l_ir_erg_s is None) != (l_uv_erg_s is None):
        raise ValueError("l_ir_erg_s and l_uv_erg_s must either both be provided or both be None")

    irx_val: float | None = None
    a_uv_val: float | None = None
    if l_ir_erg_s is not None and l_uv_erg_s is not None:
        irx_val = irx_from_luminosities(l_ir_erg_s, l_uv_erg_s)
        a_uv_val = a_uv_from_irx_mag(irx_val, b_irx=b_irx)

    w17_f_obs: float | None = None
    if m_star_msun is not None:
        w17_f_obs = whitaker17_obscured_fraction_from_mstar(m_star_msun)

    return ObscuredSFRSummary(
        sfr_ir_msun_yr=sfr_ir,
        sfr_uv_uncorr_msun_yr=sfr_uv,
        sfr_total_msun_yr=sfr_tot,
        f_obscured=f_obs,
        irx=irx_val,
        a_uv_mag=a_uv_val,
        whitaker17_f_obscured=w17_f_obs,
    )
